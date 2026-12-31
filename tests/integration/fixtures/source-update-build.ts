import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Effect, Layer, ManagedRuntime, Schema, Stream } from "effect";
import { makeBackendLive } from "../../../src/backend/BackendLive";
import { resolveCakePaths } from "../../../src/config/CakePaths";
import { ArtifactLineageId } from "../../../src/contracts/artifacts/artifact-lineage";
import type { ProjectTodo } from "../../../src/contracts/projects/project-todos";
import * as todos from "../../../src/domain/projects/projectTodos";
import { makeSourceUpdatesLive } from "../../../src/layers/SourceUpdatesLive";
import { BootstrapLive } from "../../../src/main/BootstrapLive";
import {
  previousBuildMayReturn,
  readSourceLaunch,
  sourceLaunch,
} from "../../../src/main/source-launch";
import { ClientConnections } from "../../../src/services/clients/ClientConnections";
import type { DesktopSharing } from "../../../src/services/electron/DesktopSharing";
import { SourceUpdates } from "../../../src/services/electron/SourceUpdates";
import { makeSourceBuildsLive } from "../../../src/services/source-builds/SourceBuildsLive";
import { BackendRecovery } from "../../../src/services/startup/BackendRecovery";
import { ArtifactStorage } from "../../../src/services/storage/ArtifactStorage";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";

// One build of Cake that the source launcher started: its real backend and update service, with the
// launch information that the desktop reads. `MODE` says how its start ends.
const home = process.env.CAKE_HOME;
const project = process.env.PROJECT;
const mode = process.env.MODE;
assert.ok(home && project && process.argv[1]);
readSourceLaunch(process, dirname(process.argv[1]));
const launch = sourceLaunch(false);
assert.ok(launch);
const paths = resolveCakePaths({ env: { CAKE_HOME: home }, piAgentDirectory: join(home, "pi") });
const backend = makeBackendLive(
  { paths, homeDirectory: home, builtinIntegrations: [], previousBuildMayReturn },
  () => Layer.empty,
);
const announced = Promise.withResolvers<void>();
const runtime = ManagedRuntime.make(
  makeSourceUpdatesLive({
    ...launch,
    started: () => {
      const accepted = launch.started();
      announced.resolve();
      return accepted;
    },
    quit: () => {},
    abandon: () => process.exit(1),
  }).pipe(
    Layer.provide(makeSourceBuildsLive(launch).pipe(Layer.provide(BootstrapLive))),
    Layer.provideMerge(backend),
  ),
);
// SAFETY: without a handoff, settling only resumes sharing.
const sharing = { resume: () => Effect.void } as unknown as DesktopSharing["Service"];

const drawing = Schema.decodeUnknownSync(ArtifactLineageId)("drawing");

/** Saves a widget's state and a session record, and completes to-dos so that older archive generations are deleted. */
const work = Effect.fnUntraced(function* (name: string) {
  const families = yield* SessionFamilyStorage;
  const artifacts = yield* ArtifactStorage;
  const { version } = yield* artifacts.readState(drawing);
  yield* artifacts.replaceState({ lineageId: drawing, expectedVersion: version, value: name });
  for (let index = 0; index < 3; index++) {
    const turnId = `${process.env.NEXT ? "next-" : ""}${name}-${index}`;
    yield* families.recordTurn({
      sessionId: `session-${turnId}`,
      senderSessionId: "root",
      turnId,
      requestMessageId: `request-${turnId}`,
      threadId: `thread-${turnId}`,
      reported: true,
      outcome: "complete",
      resultDelivery: "notification",
    });
    const [open]: readonly ProjectTodo[] = (yield* todos.list(project)).items;
    assert.ok(open);
    yield* todos.update(project, { id: open.id, expectedRevision: open.revision, state: "done" });
  }
});

const report = Effect.fnUntraced(function* () {
  const turns = (yield* (yield* SessionFamilyStorage).state()).turns.map(({ turnId }) => turnId);
  const open = (yield* todos.list(project)).items.length;
  const drawn = (yield* (yield* ArtifactStorage).readState(drawing)).value;
  appendFileSync(
    join(home, "results.jsonl"),
    `${JSON.stringify({ mode, turns: turns.slice(200), open, drawn })}\n`,
  );
});

await runtime.runPromise(
  Effect.gen(function* () {
    yield* (yield* BackendRecovery).awaitReady();
    if (launch.trial) {
      yield* work("trial");
      yield* report();
    }
    if (mode === "exit") process.exit(1);
    if (mode === "kill") process.kill(process.pid, "SIGKILL");
    const updates = yield* SourceUpdates;
    const window = (yield* ClientConnections).desktop(1);
    yield* updates.observe(window).pipe(Stream.runHead);
    const settling = updates.settle(sharing);
    if (mode === "lost") {
      // It works and says so, but no answer comes before it is killed.
      yield* settling.pipe(Effect.forkScoped);
      yield* Effect.promise(() => announced.promise);
      yield* work("waiting");
      yield* report();
      process.kill(process.pid, "SIGKILL");
    }
    yield* settling;
    if (mode === "unanswered") {
      yield* work("waiting");
      yield* report();
      process.kill(process.pid, "SIGKILL");
    }
    yield* work("settled");
    yield* report();
  }).pipe(Effect.scoped),
);
await runtime.dispose();
process.disconnect?.();
