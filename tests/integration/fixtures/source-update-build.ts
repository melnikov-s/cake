import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Effect, Layer, ManagedRuntime } from "effect";
import { makeBackendLive } from "../../../src/backend/BackendLive";
import { resolveCakePaths } from "../../../src/config/CakePaths";
import * as todos from "../../../src/domain/projects/projectTodos";
import { readSourceLaunch, sourceLaunch, startsUpdate } from "../../../src/main/source-launch";
import { BackendRecovery } from "../../../src/services/startup/BackendRecovery";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";

// One build of Cake that the source launcher started: its real backend, with the launch
// information that the desktop reads. `MODE` says how its start ends.
const home = process.env.CAKE_HOME;
const project = process.env.PROJECT;
const mode = process.env.MODE;
assert.ok(home && project && process.argv[1]);
readSourceLaunch(process, dirname(process.argv[1]));
const launch = sourceLaunch(false);
const paths = resolveCakePaths({ env: { CAKE_HOME: home }, piAgentDirectory: join(home, "pi") });
const runtime = ManagedRuntime.make(
  makeBackendLive(
    {
      paths,
      homeDirectory: home,
      builtinIntegrations: [],
      previousBuildMayReturn: startsUpdate,
    },
    () => Layer.empty,
  ),
);

/** Saves a session record, and completes to-dos so that older archive generations are deleted. */
const work = Effect.fnUntraced(function* (name: string) {
  const families = yield* SessionFamilyStorage;
  for (let index = 0; index < 3; index++) {
    const turnId = `${name}-${index}`;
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
    const [open] = (yield* todos.list(project)).items;
    assert.ok(open);
    yield* todos.update(project, { id: open.id, expectedRevision: open.revision, state: "done" });
  }
});

const report = Effect.fnUntraced(function* () {
  const turns = (yield* (yield* SessionFamilyStorage).state()).turns.map(({ turnId }) => turnId);
  const open = (yield* todos.list(project)).items.length;
  appendFileSync(
    join(home, "results.jsonl"),
    `${JSON.stringify({ mode, turns: turns.slice(200), open })}\n`,
  );
});

await runtime.runPromise(
  Effect.gen(function* () {
    yield* (yield* BackendRecovery).awaitReady();
    yield* work("trial");
    yield* report();
    if (mode === "exit") process.exit(1);
    if (mode === "kill") process.kill(process.pid, "SIGKILL");
    assert.equal(launch?.send({ type: "cake:started" }), true);
    yield* work("accepted");
    yield* report();
  }),
);
await runtime.dispose();
process.disconnect?.();
