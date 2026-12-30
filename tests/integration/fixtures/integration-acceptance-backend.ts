import { observedSnapshot } from "../../helpers/observed-snapshot";
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Effect, Layer, Schedule, Stream } from "effect";
import { chosenIntegrationSessions } from "./chosen-integration-sessions";
import { defaultIntegrationSessions } from "./default-integration-sessions";
import { privateWorkers } from "./private-integration-workers";
import { makeBackendLive } from "../../../src/backend/BackendLive";
import { resolveCakePaths } from "../../../src/config/CakePaths";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { shortId } from "../../../src/contracts/project-sessions/session-reference";
import { acquireOptions } from "../../../src/domain/project-sessions/projectSessionRuntime";
import { ChatMemoryStorage } from "../../../src/services/storage/ChatMemoryStorage";
import { rememberUserMessage } from "../../../src/domain/cake-chats/chatMemory";
import { handoff } from "../../../src/domain/project-sessions/sessionHandoff";
import { lookup, inspect } from "../../../src/domain/project-sessions/projectSessionMetadata";
import { ProjectSessionPreview } from "../../../src/contracts/project-sessions/project-session-data";
import * as lifecycleOperations from "../../../src/domain/project-sessions/projectSessionLifecycle";
import { start } from "../../../src/domain/project-sessions/projectSessionOperations";
import * as todos from "../../../src/domain/projects/projectTodos";
import {
  CAKE_CHAT_TODO_SCOPE,
  type ProjectTodoDetail,
  type ProjectTodoReadOutcome,
} from "../../../src/contracts/projects/project-todos";
import { acquireOptions as chatOptions } from "../../../src/domain/cake-chats/cakeChatRuntime";
import {
  projectChatSessionId,
  projectLocation,
} from "../../../src/domain/cake-chats/cakeChatLocations";
import { CakeChatConfiguration } from "../../../src/services/cake-chats/CakeChatConfiguration";
import {
  CakeSessionRuntimes,
  type CakeSessionHandle,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import { IntegrationPlugins } from "../../../src/services/integrations/plugins/IntegrationPlugins";
import { SessionBindingStorage } from "../../../src/services/storage/SessionBindingStorage";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import {
  fleet,
  pi,
  scripted,
  piReply,
  seedColdMetadata,
  restoreObligation,
  type Call,
} from "../../fixtures/integration-acceptance";
import {
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "../../electron/fixtures/fixture-model";

const home = process.env.CAKE_HOME;
assert.ok(home && home === process.env.HOME && process.env.CAKE_SCRIPTED_DIRECTORY === home);
const scenario = process.argv[2];
const paths = resolveCakePaths({ env: { CAKE_HOME: home }, piAgentDirectory: join(home, "pi") });
const project = join(home, "project");
const sessionId = "10000000-0000-4000-8000-000000000001";
const chosen =
  scenario === "chosen-sessions" ? chosenIntegrationSessions(home, project) : undefined;
const plugin = resolve(`tests/fixtures/${chosen ? "catalog" : "scripted"}-integration.ts`);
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
const mySessions = scenario === "my-sessions";
const subjectHandoff = scenario === "subject-handoff";
const testHandoff = scenario === "handoff" || subjectHandoff;
const defaults =
  scenario === "default-sessions" ? defaultIntegrationSessions(home, project) : undefined;
const server = await startFixtureModelServer({
  assistant:
    mySessions || testHandoff
      ? () => fixtureTextReply("Pi reply")
      : (chosen?.assistant ?? defaults?.assistant ?? workers?.assistant ?? piReply),
});
const piParent = scenario === "pi-parent";
const preset = piParent || workers || chosen ? pi : scripted;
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
  return yield* observedSnapshot(
    handle,
    (snapshot) =>
      snapshot.streaming === streaming &&
      snapshot.parts.some(
        (part) => part.kind === "text" && part.role === "assistant" && part.text === text,
      ),
  ).pipe(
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
  yield* families.changes().pipe(
    Stream.mapEffect(() => families.state()),
    Stream.filter((state) => state.turns.length === 0),
    Stream.runHead,
    Effect.flatMap(Effect.fromOption),
    Effect.timeout("10 seconds"),
  );
});
// The answer is visible before its settlement is saved. A restart in between rightly reopens the
// session to reconcile the turn; only a settled session stays cold.
const waitForSettlement = Effect.gen(function* () {
  const bindings = yield* SessionBindingStorage;
  yield* bindings.get(sessionId).pipe(
    Effect.repeat({
      // test-time: process — Observe the saved binding, not the earlier in-memory answer, before killing Cake.
      schedule: Schedule.spaced("50 millis"),
      until: (binding) => binding !== undefined && !binding.pendingTurns?.length,
    }),
    Effect.timeout("10 seconds"),
  );
});
// Bind the real Project Chat controls before admission, without opening a chat or sending it a turn.
const checkMySessions = Effect.fn("fixture.checkMySessions")(function* () {
  const config = yield* CakeChatConfiguration;
  const { runtime } = yield* chatOptions({
    configuration: { ...config, location: projectLocation(config.location, project) },
    target: { sessionId: projectChatSessionId(project) },
    newSession: false,
  });
  const control = runtime.projectTodos;
  assert.ok(control);
  const signal = new AbortController().signal;
  const list = (offset = 0) =>
    Effect.promise(() => control.list({ state: "open", view: "reconciliation", offset }, signal));
  const pluginStart = {
    sessionId,
    workingDirectory: project,
    configuration: scripted,
    text: "Review plugin imports.\nKeep this detail in the session.",
    attachments: [],
    renderUserMessageAsMarkdown: false,
  };
  const rejected = yield* start({ ...pluginStart, text: "  " }).pipe(Effect.flip);
  assert.match(rejected.message, /message or attachment/);
  assert.equal((yield* list()).total, 0);
  const piId = crypto.randomUUID();
  const emptyStart = yield* start({
    sessionId: piId,
    workingDirectory: project,
    text: "",
    attachments: [],
    renderUserMessageAsMarkdown: false,
    configuration: pi,
  }).pipe(Effect.flip);
  assert.match(emptyStart.message, /message or attachment/);
  assert.equal((yield* list()).total, 0);
  yield* start({
    sessionId: piId,
    workingDirectory: project,
    configuration: pi,
    text: "Check startup latency.\nUse a cold launch.",
    attachments: [],
    renderUserMessageAsMarkdown: false,
    automaticTitle: false,
  });
  const preview = runtime.cakeChatSystemPrompt?.() ?? "";
  assert.ok(preview.includes(shortId(piId)));
  assert.ok(preview.includes("Check startup latency"));
  for (let i = 1; i < 20; i++)
    yield* todos.create(project, { title: `Older item ${i}`, description: "Existing work" });
  yield* start(pluginStart);
  const directId = crypto.randomUUID();
  yield* start({
    sessionId: directId,
    workingDirectory: project,
    configuration: scripted,
    text: "Review caches",
    name: "Cache behavior",
    attachments: [],
    renderUserMessageAsMarkdown: false,
  });
  const outside = runtime.cakeChatSystemPrompt?.() ?? "";
  assert.ok(!outside.includes(shortId(sessionId)));
  assert.ok(outside.includes("reconciliation"));
  const first = yield* list();
  assert.equal(first.total, 22);
  assert.equal(first.nextOffset, 20);
  const later = yield* list(first.nextOffset);
  assert.deepEqual(
    later.items.map((item) => item.title),
    ["Review plugin imports", "Cache behavior"],
  );
  for (const [item, id] of [
    [first.items[0], piId],
    [later.items[0], sessionId],
    [later.items[1], directId],
  ] as const) {
    assert.ok(item);
    const outcomes: readonly ProjectTodoReadOutcome[] = yield* Effect.promise(() =>
      control.read([item.id], signal),
    );
    const [outcome] = outcomes;
    assert.ok(outcome && "todo" in outcome);
    const detail: ProjectTodoDetail = outcome.todo;
    assert.deepEqual(detail.associations, [{ kind: "session", sessionId: id, title: item.title }]);
    assert.deepEqual(detail.sessions, [{ sessionId: id, resolved: false }]);
    const handle = yield* (yield* CakeSessionRuntimes).acquire(
      yield* acquireOptions({ location, sessionId: id, newSession: false }),
    );
    yield* waitForAnswer(
      handle,
      id === piId
        ? "Pi reply"
        : `Scripted answer: ${id === sessionId ? pluginStart.text : "Review caches"}`,
    );
  }
  assert.equal((yield* list()).total, 22);
  assert.equal((yield* todos.list(CAKE_CHAT_TODO_SCOPE)).items.length, 0);
  const state = yield* (yield* SessionFamilyStorage).state();
  assert.equal(state.sessionPurposes?.filter((item) => item.purpose === "user").length, 3);
  assert.deepEqual(state.passiveNotices ?? [], []);
  assert.deepEqual(state.turns, []);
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
        modelPresets: chosen ? [pi, fleet] : [pi, scripted],
        defaultModelPresetId: preset.id,
        ...(workers?.setting
          ? {
              cakeChatPreferences: {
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
      if (mySessions) return yield* checkMySessions();
      if (chosen) return yield* chosen.run;
      if (defaults) return yield* defaults.beforeRestart;
      if (workers) {
        if (workers.missing) yield* plugins.remove(scripted.integration, approve);
        return yield* workers.run;
      }
      if (subjectHandoff) {
        const chatId = projectChatSessionId(project);
        const sourceSessionId = crypto.randomUUID();
        yield* (yield* ChatMemoryStorage).startSource({
          chatId,
          sessionId: sourceSessionId,
          integration: "pi",
          startedAt: 1,
          reason: "first",
        });
        yield* rememberUserMessage(
          { chatId },
          {
            sourceSessionId,
            turnId: "t1",
            createdAt: 2,
            text: "Prior Project Chat detail",
            subject: { _tag: "NewTopic", id: "topic-linked", title: "Linked" },
          },
        );
        const retry = {
          sessionId: crypto.randomUUID(),
          workingDirectory: project,
          subject: { chatId, subjectId: "topic-linked" },
          clientId: crypto.randomUUID(),
          text: "Refuse this first send",
          attachments: [],
          renderUserMessageAsMarkdown: false,
        };
        const refusal = yield* Effect.flip(start({ ...retry, configuration: scripted }));
        assert.match(refusal.message, /Scripted rejection/);
        assert.equal(yield* (yield* SessionBindingStorage).get(retry.sessionId), undefined);
        assert.equal(yield* start({ ...retry, configuration: pi }), retry.clientId);
        const retried = yield* (yield* CakeSessionRuntimes).acquire(
          yield* acquireOptions({ location, sessionId: retry.sessionId, newSession: false }),
        );
        yield* waitForAnswer(retried, "Pi reply");
        assert.equal(
          (yield* retried.snapshot()).parts.filter(
            (part) => part.kind === "text" && part.role === "user",
          ).length,
          1,
        );
        yield* start({
          sessionId,
          workingDirectory: project,
          subject: { chatId, subjectId: "topic-linked" },
          configuration: scripted,
          clientId: crypto.randomUUID(),
          text: "Remember the lilac door",
          attachments: [],
          renderUserMessageAsMarkdown: false,
        });
      }
      const handle = yield* acquire(!subjectHandoff);
      if (testHandoff) {
        if (!subjectHandoff) yield* handle.prompt("Remember the lilac door");
        yield* waitForAnswer(
          handle,
          `Scripted answer: Remember the lilac door ${"x".repeat(60_000)} last detail`,
        );
        yield* waitForSettlement;
        const config = yield* CakeChatConfiguration;
        const { runtime } = yield* chatOptions({
          configuration: { ...config, location: projectLocation(config.location, project) },
          target: { sessionId: projectChatSessionId(project) },
          newSession: false,
        });
        const move = runtime.handoffSession;
        assert.ok(move);
        const next = yield* Effect.promise((signal) =>
          move({ sessionId, configuration: pi }, signal),
        );
        assert.equal((yield* lookup(next)).handoff?.index, 2);
        assert.match((yield* Effect.flip(handle.prompt("stale"))).message, /read-only/);
        return;
      }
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
      if (lifecycle) yield* waitForSettlement;
      else yield* waitForDelivery;
    }).pipe(Effect.scoped, Effect.provide(backend())),
  );
  if (testHandoff) {
    await Effect.runPromise(
      Effect.gen(function* () {
        const first = yield* lookup({ sessionId });
        assert.ok(first.handoff);
        const empty = { sessionId: first.handoff.currentSessionId };
        const preview = ProjectSessionPreview.make(yield* inspect(empty));
        assert.equal(preview.awaitingTranscript, true);
        assert.deepEqual(preview.parts, []);
        yield* lifecycleOperations.resolve(empty);
        assert.equal((yield* lookup(empty)).resolved, true);
        assert.equal((yield* lookup({ sessionId })).resolved, true);
        yield* lifecycleOperations.restore(empty);
        assert.equal((yield* lookup(empty)).resolved, false);
        assert.equal((yield* lookup({ sessionId })).resolved, false);
        const repeated = yield* handoff({ ...empty, configuration: scripted });
        assert.deepEqual((yield* inspect(empty)).parts, []);
        const { sessionId: current } = yield* handoff({ ...repeated, configuration: pi });
        assert.equal((yield* lookup({ sessionId: current })).handoff?.index, 4);
        const sessions = yield* CakeSessionRuntimes;
        const handle = yield* sessions.acquire(
          yield* acquireOptions({ location, sessionId: current, newSession: false }),
        );
        yield* handle.prompt("What color?");
        yield* waitForAnswer(handle, "Pi reply");
        const body = server.assistantRequests.at(-1) ?? "";
        if (subjectHandoff) {
          assert.equal((yield* lookup({ sessionId: current })).subject?.subjectId, "topic-linked");
          assert.equal(body.split("Prior Project Chat detail").length, 2);
        }
        assert.equal(body.split("Remember the lilac door").length, 3);
        assert.ok(
          body.includes(
            `Scripted answer: Remember the lilac door ${"x".repeat(60_000)} last detail`,
          ),
        );
        assert.match(body, /sessions.handoffs/);
        yield* sessions.currentStatus({ ...location, sessionId: current }).pipe(
          Effect.repeat({
            // test-time: process — Wait for a session owned by another backend to finish writing.
            schedule: Schedule.spaced("50 millis"),
            until: (s) => !s?.streaming && !s?.writing && !s?.pending,
          }),
          Effect.timeout("5 seconds"),
        );
        const last = yield* handoff({ sessionId: current, configuration: scripted });
        assert.equal((yield* lookup({ sessionId })).handoff?.currentSessionId, last.sessionId);
        const options = yield* acquireOptions({ location, ...last, newSession: false });
        const dialogue = options.runtime.handoffDialogue;
        assert.ok(dialogue);
        const prompt = yield* Effect.promise(() => dialogue());
        if (subjectHandoff) {
          assert.ok(prompt.length <= 16_000);
          assert.match(prompt, /last detail/);
        }
        assert.equal(prompt.split("Scripted answer: Remember the lilac door").length, 2);
        assert.match(prompt, /memory\.read \{subjectId:/);
        assert.ok(prompt.indexOf("What color?") > prompt.indexOf("Remember the lilac door"));
        assert.match(prompt, /Pi reply/);
        const finalHandle = yield* sessions.acquire(options);
        yield* finalHandle.prompt("Check inherited dialogue");
        yield* waitForAnswer(finalHandle, "Dialogue intact");
        {
          const memory = yield* ChatMemoryStorage;
          const records = yield* memory.handoffRecords(projectChatSessionId(project), sessionId);
          const subjectId = records.find((row) => row._tag === "Dialogue")?.message.subjectId;
          assert.ok(subjectId);
          if (subjectHandoff) assert.equal(subjectId, "topic-linked");
          const page = yield* memory
            .subjectMessages({
              chatId: projectChatSessionId(project),
              subjectId,
              limit: 50,
            })
            .pipe(
              Effect.repeat({
                // test-time: process — Observe the transcript on disk after the external worker finishes.
                schedule: Schedule.spaced("50 millis"),
                until: (p) => p.messages.some((m) => m.text === "Dialogue intact"),
              }),
              Effect.timeout("5 seconds"),
            );
          for (const [id, question, response] of [
            [sessionId, "Remember the lilac door", "Scripted answer:"],
            [current, "What color?", "Pi reply"],
            [last.sessionId, "Check inherited dialogue", "Dialogue intact"],
          ] as const) {
            const entries = page.messages.filter((m) => m.sourceSessionId === id);
            assert.equal(entries.length, 2);
            assert.equal(entries[0]?.text, question);
            assert.ok(entries[1]?.text.startsWith(response));
            assert.equal(new Set(entries.map((m) => m.messageId).filter(Boolean)).size, 2);
          }
        }
      }).pipe(Effect.scoped, Effect.provide(backend())),
    );
  } else if (defaults) {
    await Effect.runPromise(defaults.afterRestart.pipe(Effect.scoped, Effect.provide(backend())));
  } else if (mySessions) {
    assert.equal((await calls()).filter((call) => call.operation === "submit").length, 2);
    assert.equal(server.assistantRequests.length, 1);
  } else if (workers) {
    assert.equal(
      (await calls()).filter((call) => call.operation === "submit").length,
      workers.inherit || workers.missing ? 0 : 2,
    );
  } else if (!chosen) await checkRestart();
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
        // Memory recovery reads the saved history of every session once, also of those the person
        // never opens: it cannot tell otherwise whether an external history changed. It starts none.
        const sinceRestart = Effect.promise(calls).pipe(Effect.map((log) => log.slice(before)));
        const recovered = yield* sinceRestart.pipe(
          Effect.repeat({
            // test-time: process — Count distinct calls in the restarted integration's external log.
            schedule: Schedule.spaced("50 millis"),
            until: (log) => new Set(log.map((call) => call.nativeRef)).size >= 129,
          }),
          Effect.timeout("15 seconds"),
        );
        assert.equal(recovered.length, 129);
        assert.deepEqual(new Set(recovered.map((call) => call.operation)), new Set(["inspect"]));
        const rows = yield* sessions.catalog(location).pipe(Stream.runCollect);
        assert.equal(rows.length, 129);
        assert.deepEqual(yield* sinceRestart, recovered);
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
      new Set(
        log
          .filter((call) => call.operation !== "inspect")
          .map((call) => call.nativeRef)
          .filter(Boolean),
      ),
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
