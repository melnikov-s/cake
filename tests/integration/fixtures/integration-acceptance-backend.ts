import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Effect, Layer, Schedule, Stream } from "effect";
import { privateWorkers } from "./private-integration-workers";
import { makeBackendLive } from "../../../src/backend/BackendLive";
import { resolveCakePaths } from "../../../src/config/CakePaths";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { acquireOptions } from "../../../src/domain/project-sessions/projectSessionRuntime";
import {
  CakeSessionRuntimes,
  type CakeSessionHandle,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import { IntegrationPlugins } from "../../../src/services/integrations/plugins/IntegrationPlugins";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import {
  pi,
  scripted,
  piReply,
  seedColdMetadata,
  restoreObligation,
  type Call,
} from "../../fixtures/integration-acceptance";
import { startFixtureModelServer, writeFixtureModels } from "../../electron/fixtures/fixture-model";

const home = process.env.CAKE_HOME;
assert.ok(home && home === process.env.HOME && process.env.CAKE_SCRIPTED_DIRECTORY === home);
const scenario = process.argv[2];
const paths = resolveCakePaths({ env: { CAKE_HOME: home }, piAgentDirectory: join(home, "pi") });
const project = join(home, "project");
const sessionId = "10000000-0000-4000-8000-000000000001";
const plugin = resolve("tests/fixtures/scripted-integration.ts");
const location = {
  projectPath: project,
  projectName: "Project",
  workingDirectory: project,
  sessionDirectory: paths.piSessions,
  resolvedSessionDirectory: paths.piResolvedSessions,
};
const workers = scenario?.startsWith("worker-")
  ? privateWorkers(scenario, home, project)
  : undefined;
const server = await startFixtureModelServer({ assistant: workers?.assistant ?? piReply });
const piParent = scenario === "pi-parent";
const preset = piParent || workers ? pi : scripted;
const lifecycle = scenario === "lifecycle";
const answer = lifecycle
  ? "Scripted answer: Second turn"
  : piParent
    ? "Pi received scripted result"
    : "Scripted received Pi result";
const calls = async () =>
  (await readFile(join(paths.home, "calls.jsonl"), "utf8"))
    .split("\n")
    .filter(Boolean)
    .map((line): Call => JSON.parse(line));
const backend = () => makeBackendLive({ paths, homeDirectory: paths.home }, () => Layer.empty);
const approve = () => Effect.succeed(true);
const acquire = Effect.fn("fixture.acquire")(function* (newSession: boolean) {
  const options = yield* acquireOptions({
    location,
    sessionId,
    newSession,
    initialConfiguration: newSession ? preset : undefined,
  });
  return yield* (yield* CakeSessionRuntimes).acquire(options);
});
const waitForAnswer = Effect.fn("fixture.waitForAnswer")(function* (
  handle: CakeSessionHandle,
  text: string,
  streaming = false,
) {
  return yield* handle.snapshot().pipe(
    Effect.repeat({
      schedule: Schedule.spaced("50 millis"),
      until: (snapshot) =>
        snapshot.streaming === streaming &&
        snapshot.parts.some(
          (part) => part.kind === "text" && part.role === "assistant" && part.text === text,
        ),
    }),
    Effect.timeout("15 seconds"),
    Effect.tapError(() =>
      handle.snapshot().pipe(
        Effect.tap((snapshot) =>
          Effect.sync(() => console.error("Missing", text, snapshot.parts.slice(-5))),
        ),
        Effect.ignore,
      ),
    ),
  );
});
const waitForDelivery = Effect.gen(function* () {
  const families = yield* SessionFamilyStorage;
  yield* families.state().pipe(
    Effect.repeat({
      schedule: Schedule.spaced("50 millis"),
      until: (state) => state.turns.length === 0,
    }),
    Effect.timeout("10 seconds"),
  );
});
try {
  await Promise.all([
    mkdir(project),
    mkdir(paths.state),
    writeFixtureModels(home, { baseUrl: server.baseUrl }),
    writeFile(join(home, "calls.jsonl"), ""),
  ]);
  const timestamp = new Date(0).toISOString();
  await writeFile(
    join(paths.state, "application.json"),
    JSON.stringify({
      version: 7,
      data: {
        ...defaultApplicationState(),
        projects: [{ path: project, name: "Project", addedAt: timestamp, lastOpenedAt: timestamp }],
        modelPresets: [pi, scripted],
        defaultModelPresetId: preset.id,
        ...(workers?.setting
          ? {
              cakeChatPreferences: {
                memoryViewBytes: 128000,
                instructions: "",
                subagentDefaultModel: workers.setting,
              },
            }
          : null),
      },
    }),
  );
  await Effect.runPromise(
    Effect.gen(function* () {
      const plugins = yield* IntegrationPlugins;
      yield* plugins.install(plugin, approve);
      if (workers) {
        if (workers.missing) yield* plugins.remove(scripted.integration, approve);
        return yield* workers.run;
      }
      const handle = yield* acquire(true);
      if (lifecycle) {
        const turn = yield* handle.prompt("Hold this turn");
        yield* waitForAnswer(handle, "Partial scripted response", true);
        assert.ok(handle.inputReceipt);
        assert.equal(yield* handle.inputReceipt(turn), "consumed");
        yield* handle.abort({ by: "user" });
        assert.equal(yield* handle.inputReceipt(turn), "canceled");
        assert.equal((yield* handle.snapshot()).streaming, false);
        yield* handle.prompt("Second turn");
      } else {
        yield* handle.prompt(piParent ? "Delegate to scripted" : "Delegate to Pi");
      }
      yield* waitForAnswer(handle, answer);
      if (!lifecycle) yield* waitForDelivery;
    }).pipe(Effect.scoped, Effect.provide(backend())),
  );
  if (workers) {
    assert.equal(
      (await calls()).filter((call) => call.operation === "submit").length,
      workers.inherit || workers.missing ? 0 : 2,
    );
  } else await checkRestart();
  console.log("integration-acceptance-ok", scenario);
} finally {
  await server.close();
}

async function checkRestart() {
  if (lifecycle) await seedColdMetadata(paths.home, project);
  else
    await restoreObligation(
      paths.sessionFamilies,
      sessionId,
      piParent
        ? "SCRIPTED_RESULT: completed the assigned scripted check."
        : "PI_RESULT: completed the assigned Pi check.",
    );
  const before = (await calls()).length;
  await Effect.runPromise(
    Effect.gen(function* () {
      const sessions = yield* CakeSessionRuntimes;
      if (lifecycle) {
        const rows = yield* sessions.catalog(location).pipe(Stream.runCollect);
        assert.equal(rows.length, 129);
        assert.deepEqual((yield* Effect.promise(calls)).slice(before), []);
      }
      const restored = yield* Effect.scoped(
        Effect.gen(function* () {
          const handle = yield* acquire(false);
          if (!lifecycle) yield* waitForDelivery;
          return yield* handle.snapshot();
        }),
      );
      assert.equal(
        restored.parts.filter(
          (part) => part.kind === "text" && part.role === "assistant" && part.text === answer,
        ).length,
        1,
      );
      if (lifecycle) {
        const plugins = yield* IntegrationPlugins;
        yield* plugins.remove(scripted.integration, approve);
        const unavailable = yield* Effect.result(Effect.scoped(acquire(false)));
        assert.equal(unavailable._tag, "Failure");
        if (unavailable._tag === "Failure")
          assert.match(unavailable.failure.message, /unavailable/i);
        yield* plugins.install(plugin, approve);
        const handle = yield* acquire(false);
        yield* waitForAnswer(handle, answer);
        yield* handle.prompt("Restored");
        yield* waitForAnswer(handle, "Scripted answer: Restored");
      }
    }).pipe(Effect.scoped, Effect.provide(backend())),
  );
  const log = await calls();
  const inputs = log.filter((call) => call.operation === "submit");
  assert.equal(inputs.length, lifecycle ? 3 : piParent ? 1 : 2);
  assert.equal(server.assistantRequests.length, lifecycle ? 0 : piParent ? 3 : 1);
  if (lifecycle)
    assert.deepEqual(
      new Set(log.map((call) => call.nativeRef).filter(Boolean)),
      new Set([`remote://fixture/${sessionId}:1`]),
    );
  else if (!piParent)
    assert.ok(
      log
        .slice(before)
        .some(
          (call) =>
            call.operation === "receipt" &&
            call.turnId === inputs[1]?.turnId &&
            call.status === "consumed",
        ),
    );
}
