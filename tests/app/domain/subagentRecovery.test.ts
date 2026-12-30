import { AgentControlTestLive } from "../helpers/agentControlTestLayer";
import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { Effect, Layer, Stream, SubscriptionRef } from "effect";
import { describe } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { SubagentHandleId } from "../../../src/contracts/subagents/subagent-data";
import * as chatLocations from "../../../src/domain/cake-chats/cakeChatLocations";
import { open } from "../../../src/domain/cake-chats/cakeChatOperations";
import { deliver } from "../../../src/domain/conversations/sessionChats";
import { initialize, recoverWorkerIntent } from "../../../src/domain/subagents/subagentRecovery";
import { wait } from "../../../src/domain/subagents/subagents";
import { close } from "../../../src/domain/subagents/subagentLifetime";
import { makeCakeSessionRuntimesLayer } from "../../../src/services/pi/CakeSessionRuntimes";
import {
  CakeSessionRuntimes,
  type CakeSessionRuntimeSetup,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import { CakeChatConfiguration } from "../../../src/services/cake-chats/CakeChatConfiguration";
import { SessionCatalogChanges } from "../../../src/services/session-catalogs/SessionCatalogChanges";
import type { SubagentRecord } from "../../../src/services/storage/SubagentStorage";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import { RuntimeRecoveryStorage } from "../../../src/services/storage/RuntimeRecoveryStorage";
import type { ConversationSnapshot } from "../../../src/contracts/conversations/session-contract";
import { SubagentCoordinator } from "../../../src/services/subagents/SubagentCoordinator";
import { familyStorageHarness } from "../helpers/familyStorageHarness";
import {
  fakeRuntime,
  makeRuntimeRecoveryStorageTestLayer,
  snapshot,
} from "../helpers/piRuntimeFixture";
import { subagentHistoryFixture } from "../helpers/subagentStorageFixture";
import { makeHeadlessProjectSessionRuntimeMechanismTestLayer } from "./projectSessionRuntimeTestLayer";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakeRendererRequestCoordinator } from "../../helpers/fakes/rendererRequestCoordinator";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";
import { fakeTaskInputStorage } from "../../helpers/fakes/taskInputStorage";

const configuration = {
  location: { workingDirectory: "/home/user", sessionDirectory: "/cake/pi/global-chat" },
  agentDirectory: "/cake/agent",
};

const cases = ["global", "project"].flatMap((scope) =>
  (["pending", "notified"] as const).map((disposition) => ({ scope, disposition })),
);

/** `saved` is the worker's transcript. */
const recoveryLayer = (
  saved: Pick<ConversationSnapshot, "parts">,
  constructions: CakeSessionRuntimeSetup[] = [],
  messages: { sessionId: string; text: string }[] = [],
) => {
  const recoveryStorage = makeRuntimeRecoveryStorageTestLayer();
  return Layer.mergeAll(
    AgentControlTestLive,
    makeHeadlessProjectSessionRuntimeMechanismTestLayer(),
    familyStorageHarness().layer,
    recoveryStorage,
    Layer.succeed(CakeChatConfiguration, configuration),
    fakeApplicationState({
      snapshot: () => ({
        ...defaultApplicationState(),
        projects: [{ path: "/project", name: "Project", addedAt: "now", lastOpenedAt: "now" }],
      }),
    }),
    fakeManagedWorktrees({ records: () => Effect.succeed([]) }),
    fakeSessionArchiveStorage(),
    fakeTaskInputStorage({
      authorizeForward: () => Effect.succeed([]),
      grant: () => Effect.succeed([]),
    }),
    fakeRendererRequestCoordinator({ releaseSession: () => Effect.void }),
    SessionCatalogChanges.layer,
    makeCakeSessionRuntimesLayer({
      sessionIds: () => Stream.empty,
      catalog: () => Stream.empty,
      catalogEntry: () => Effect.succeed(undefined),
      inspect: (target) =>
        Effect.succeed(
          saved === snapshot
            ? undefined
            : {
                ...target,
                workspacePath: target.workingDirectory,
                sessionFile: "/private/worker",
                parts: saved.parts,
              },
        ),
      changelog: () => Effect.succeed(""),
      createRuntime: (options) =>
        Effect.sync(() => {
          constructions.push(options);
          const id = options.sessionId ?? "unexpected";
          return {
            ...fakeRuntime(options, () => undefined),
            sessionId: id,
            sessionFile: `${options.sessionDir}/${id}`,
            snapshot: async () => ({
              ...snapshot,
              parts: options.auxiliary ? saved.parts : [],
              workspacePath: options.cwd,
              sessionId: id,
              sessionFile: `${options.sessionDir}/${id}`,
            }),
            prompt: async (text) => {
              messages.push({ sessionId: id, text });
            },
          };
        }),
    }).pipe(Layer.provide(recoveryStorage)),
  );
};

describe("private worker restart recovery", () => {
  it.effect.each(cases.flatMap((item) => [false, true].map((released) => ({ ...item, released }))))(
    "recovers $scope $disposition workers without identity collisions or resurrecting released capabilities (released=$released)",
    ({ scope, disposition, released }) => {
      const sessionId =
        scope === "global" ? CAKE_CHAT_SESSION_ID : chatLocations.projectChatSessionId("/project");
      const location =
        scope === "global"
          ? configuration.location
          : chatLocations.projectLocation(configuration.location, "/project");
      const record: SubagentRecord = {
        handleId: SubagentHandleId.make("00000000-0000-4000-8000-000000000001"),
        privateSessionId: "00000000-0000-4000-8000-000000000002",
        parentSessionId: sessionId,
        parentProfile: "CakeChatSession",
        parentWorkingDirectory: location.workingDirectory,
        parentSessionDirectory: location.sessionDirectory,
        anchorPartId: "worker-call",
        workingDirectory: "/project",
        task: "Inspect the project",
        allowMutations: false,
        resolvedModel: {
          requested: "exact",
          source: "exact",
          provider: "test",
          modelId: "test-model",
          thinkingLevel: "off",
          fallbacks: [],
        },
        fastMode: false,
        tools: ["read"],
        inputReferences: [],
        messageReferences: [],
        continuation: "none",
        notifyOnCompletion: true,
        completionId: "00000000-0000-4000-8000-000000000003",
        completionDisposition: disposition,
        status: "complete",
        pendingInputs: [],
      };
      const stale = {
        ...record,
        status: "running" as const,
        pendingInputs: [
          {
            turnId: "withdrawn",
            delivery: "prompt" as const,
            text: "Never replay",
            attachments: [],
            markdown: false,
          },
        ],
      };
      const journal = {
        sessionId: record.privateSessionId,
        workingDirectory: record.workingDirectory,
        sessionDirectory: "/private",
        profile: "SubagentSession" as const,
        transcriptPersisted: true,
        inputs: [],
        state: "stopped" as const,
      };
      assert.equal(recoverWorkerIntent(stale, journal).status, "aborted");
      assert.deepEqual(
        recoverWorkerIntent(stale, { ...journal, state: "active", canceledInputIds: ["withdrawn"] })
          .pendingInputs,
        [],
      );
      assert.equal(recoverWorkerIntent(stale, { ...journal, state: "blocked" }).status, "error");
      const constructions: CakeSessionRuntimeSetup[] = [];
      const messages: { sessionId: string; text: string }[] = [];
      const layer = recoveryLayer(snapshot, constructions, messages);
      return Effect.gen(function* () {
        // Keep continuations paused, just like backend initialization, while opening the pane.
        const coordinator = yield* SubagentCoordinator;
        yield* coordinator.storage.update(record);
        if (released)
          yield* coordinator.storage.history.update(
            subagentHistoryFixture({
              handleId: record.handleId,
              privateSessionId: record.privateSessionId,
              parentSessionId: record.parentSessionId,
              parentWorkingDirectory: record.parentWorkingDirectory,
            }),
          );
        const _activateRecovery = yield* initialize();
        if (released) {
          assert.equal((yield* SubscriptionRef.get(coordinator.state)).handles.size, 0);
          assert.equal(constructions.length, 0);
          assert.deepEqual(yield* coordinator.storage.list(), []);
          assert.equal((yield* coordinator.storage.history.list()).length, 1);
          return;
        }
        assert.equal((yield* SubscriptionRef.get(coordinator.state)).handles.size, 1);
        if (disposition === "notified") {
          assert.equal(constructions.length, 0);
          // Inspecting a dormant recovered worker hydrates its parent on demand.
          yield* wait(sessionId, record.handleId);
        }
        const recoveredParents = constructions.filter((item) => item.sessionId === sessionId);
        assert.equal(recoveredParents.length, 1);
        yield* open({ sessionId }, configuration);
        const handle = yield* (yield* CakeSessionRuntimes).acquireSession(sessionId);
        assert.equal((yield* handle.snapshot()).sessionId, sessionId);
        yield* deliver(
          {
            sessionId,
            text: "Hello after restart",
            attachments: [],
            renderUserMessageAsMarkdown: false,
          },
          "prompt",
        );
        assert.equal(constructions.filter((item) => item.sessionId === sessionId).length, 1);
        assert.deepEqual(messages, [{ sessionId, text: "Hello after restart" }]);
        assert.equal(recoveredParents[0]?.cwd, location.workingDirectory);
        assert.equal(recoveredParents[0]?.sessionDir, location.sessionDirectory);
        yield* close(sessionId, record.handleId);
      }).pipe(Effect.provide(layer));
    },
  );
});

const answered = {
  parts: [
    {
      id: "a",
      entryId: "a",
      kind: "text",
      role: "user",
      text: "Task",
      status: "complete",
      turnId: "task",
    },
    {
      id: "b",
      entryId: "b",
      kind: "text",
      role: "assistant",
      text: "Main finding.",
      status: "complete",
    },
    {
      id: "c",
      entryId: "c",
      kind: "text",
      role: "user",
      text: "And?",
      status: "complete",
      turnId: "more",
    },
    { id: "d", kind: "tool", name: "read", input: "", state: "interrupted" },
  ],
} as const satisfies Pick<ConversationSnapshot, "parts">;

it.effect.each([
  // The worker's own checkpoint says that it was stopped, or only its runtime's does.
  { status: "aborted", state: "active", expected: "aborted", answers: true },
  { status: "running", state: "stopped", expected: "aborted", answers: true },
  { status: "running", state: "blocked", expected: "error", answers: true },
  { status: "running", state: "blocked", expected: "error", answers: false },
] as const)(
  "a worker that ends with the process ($status, $state, answered: $answers) still reports to its parent",
  ({ status, state, expected, answers }) => {
    const sessionId = CAKE_CHAT_SESSION_ID;
    const input = (turnId: string) => ({
      turnId,
      delivery: "follow-up" as const,
      text: turnId,
      attachments: [],
      markdown: false,
    });
    const record: SubagentRecord = {
      handleId: SubagentHandleId.make("00000000-0000-4000-8000-000000000001"),
      privateSessionId: "00000000-0000-4000-8000-000000000002",
      privateSessionDirectory: "/private",
      parentSessionId: sessionId,
      parentProfile: "CakeChatSession",
      parentWorkingDirectory: configuration.location.workingDirectory,
      parentSessionDirectory: configuration.location.sessionDirectory,
      anchorPartId: "worker-call",
      workingDirectory: "/project",
      task: "Inspect the project",
      allowMutations: false,
      resolvedModel: {
        requested: "exact",
        source: "exact",
        provider: "test",
        modelId: "test-model",
        thinkingLevel: "off",
        fallbacks: [],
      },
      fastMode: false,
      tools: ["read"],
      inputReferences: [],
      messageReferences: [],
      continuation: "none",
      notifyOnCompletion: true,
      completionId: "00000000-0000-4000-8000-000000000003",
      completionDisposition: "pending",
      status,
      pendingInputs: [input("task"), input("more")],
      runInputIds: ["task", "more"],
    };
    return Effect.gen(function* () {
      const coordinator = yield* SubagentCoordinator;
      yield* coordinator.storage.update(record);
      yield* (yield* RuntimeRecoveryStorage).update({
        sessionId: record.privateSessionId,
        workingDirectory: record.workingDirectory,
        sessionDirectory: "/private",
        profile: "SubagentSession",
        transcriptPersisted: true,
        inputs: state === "stopped" ? [] : [input("more")],
        state,
      });
      yield* yield* initialize();
      yield* SubscriptionRef.changes(coordinator.state).pipe(
        Stream.filter(
          (state) => !(state.handles.get(record.handleId)?.completionDisposition !== "notified"),
        ),
        Stream.runHead,
      );
      const reports = (yield* (yield* SessionFamilyStorage).state()).deferredReferences ?? [];
      assert.equal(reports.length, 1);
      assert.equal(reports[0]?.id, record.completionId);
      assert.equal(reports[0]?.source?.status, expected);
      assert.equal(reports[0]?.text.includes("Answer 1:\n\nMain finding."), answers);
      const ending = answers
        ? { aborted: "Its last follow-up was stopped.", error: "Its last follow-up failed." }
        : { aborted: "Subagent aborted", error: "Subagent error: Review interrupted" };
      assert.ok(reports[0]?.text.includes(ending[expected]));
    }).pipe(Effect.provide(recoveryLayer(answers ? answered : snapshot)));
  },
);
