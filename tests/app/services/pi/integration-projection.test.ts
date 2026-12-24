import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { Effect, Layer, Schema, Stream } from "effect";
import {
  conversationSnapshotSchema,
  type ConversationSnapshot,
  type UiPart,
} from "../../../../src/contracts/conversations/session-contract";
import { CakeSessionRuntimes } from "../../../../src/services/integrations/CakeSessionRuntimes";
import { projectSnapshot } from "../../../../src/services/integrations/projection";
import { openIntegrationSession } from "../../../../src/services/integrations/session";
import { makeCakeSessionRuntimesLayer } from "../../../../src/services/pi/CakeSessionRuntimes";
import { makePiIntegration } from "../../../../src/services/pi/integration";
import { piSnapshot } from "../../../../src/services/pi/integration-projection";
import { partsFromMessage } from "../../../../src/services/pi/runtime/message-projection";
import { promptText } from "../../../../src/services/pi/runtime/user-message-transport";
import { PiModels } from "../../../../src/services/pi/PiModels";
import { ProjectSessionConfiguration } from "../../../../src/services/project-sessions/ProjectSessionConfiguration";
import { SessionBindingStorage } from "../../../../src/services/storage/SessionBindingStorage";
import {
  fakeRuntime,
  makeRuntimeRecoveryStorageTestLayer,
  options,
  snapshot,
} from "../../helpers/piRuntimeFixture";

const { sessionId, workspacePath } = snapshot;
const binding = { sessionId, integrationId: "pi", nativeRef: sessionId };
const usage = {
  tokens: { input: 21, output: 12, cacheRead: 6, cacheWrite: 2, total: 41 },
  cost: 0.0034,
  context: { tokens: 29, contextWindow: 1000, percent: 2.9 },
  cakeChatContext: {
    systemTokens: 2,
    memoryTokens: 3,
    messageTokens: 24,
    totalTokens: 29,
    limitTokens: 1000,
    configuredLimitTokens: 1200,
    modelLimitTokens: 1000,
  },
};
const tool = {
  id: "tool-call-1",
  kind: "tool",
  name: "edit",
  input: '{"path":"a.ts"}',
  state: "error",
  filePath: "a.ts",
  diff: "-a\n+b",
  output: "Conflict",
  outputContent: [
    { type: "text", text: "Conflict" },
    { type: "image", mimeType: "image/png", data: "AA==" },
  ],
  startedAt: 25,
  durationMs: 9,
  nestedCalls: {
    calls: [
      {
        id: "nested-1",
        name: "read",
        input: "a.ts",
        state: "success",
        outputAvailability: "unavailable",
        argumentsBytes: 13,
        durationMs: 6,
      },
    ],
    complete: true,
  },
} satisfies UiPart;
const rich = {
  ...snapshot,
  model: { provider: "provider", id: "model-id", name: "Model label" },
  sessionListed: true,
  historyCursor: "prior:page",
  queuePaused: true,
  fastMode: true,
  usage,
  diagnostics: ["A diagnostic"],
  extensionUi: {
    title: "Task",
    statuses: [{ key: "jobs", text: "Done" }],
    companions: [
      {
        id: "jobs",
        name: "Jobs",
        slot: "composer.above",
        moduleUrl: "cake://jobs",
        actions: ["show"],
        state: { count: 1 },
      },
    ],
  },
  tree: [{ id: "msg-1", type: "message", preview: "Look here", active: true }],
  parts: [
    {
      kind: "text",
      id: "user-1",
      role: "user",
      entryId: "msg-1",
      text: "Look here",
      status: "complete",
      renderAs: "markdown",
    },
    {
      kind: "attachment",
      id: "photo",
      name: "shot.png",
      mediaType: "image/png",
      attachmentKind: "image",
      data: "AA==",
    },
    {
      kind: "annotation",
      id: "note",
      annotations: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          messageId: "msg-1",
          selectedText: "Look",
          startOffset: 0,
          endOffset: 4,
          contextBefore: "",
          contextAfter: " here",
        },
      ],
    },
    { kind: "context", id: "context", title: "Instructions", text: "Use tests" },
    { kind: "skill", id: "skill", name: "test", content: "Run tests" },
    { kind: "reasoning", id: "reason", text: "Check assumptions", status: "complete" },
    {
      kind: "command",
      id: "cmd",
      command: "pwd",
      output: "/project",
      excludeFromContext: false,
      state: "success",
    },
    tool,
    {
      kind: "notice",
      id: "error",
      tone: "error",
      title: "Conflict",
      detail: "Try again",
      retryAt: 500,
    },
    {
      kind: "review-run",
      id: "review",
      operationId: "00000000-0000-4000-8000-000000000002",
      threadIds: ["thread"],
      commentCount: 1,
      status: "complete",
    },
    { kind: "compaction", id: "compaction", summary: "Edited a.ts", tokensBefore: 370 },
    {
      kind: "text",
      id: "reply",
      renderKey: "assistant-1",
      role: "assistant",
      text: "Partial",
      status: "error",
      responseToTurnIds: ["turn-a", "turn-b"],
    },
    {
      kind: "text",
      id: "queued",
      role: "user",
      text: "Next",
      status: "complete",
      deliveryState: "queued",
    },
  ],
} satisfies ConversationSnapshot;

it("round-trips Pi parts once, including native-only context, queue and extension metadata", () => {
  const sdk = piSnapshot(rich);
  assert.ok(!("presentation" in sdk));
  assert.equal(sdk.messages.filter((message) => message.text === "Next").length, 0);
  assert.deepEqual(sdk.parts, rich.parts);
  assert.deepEqual(
    projectSnapshot(binding, sdk, undefined, workspacePath),
    Schema.decodeUnknownSync(conversationSnapshotSchema)(rich),
  );
});

it("offers Cake's commands that an integration supports, unless it has its own", () => {
  const offered = (commands: readonly { name: string }[], capabilities = {}) =>
    projectSnapshot(
      { ...binding, integrationId: "agent" },
      { messages: [], streaming: false, commands },
      capabilities,
    ).commands.map(({ name, sourceInfo }) => `${name} ${sourceInfo.source}`);
  assert.deepEqual(offered([]), ["name Cake", "sidechat Cake"]);
  assert.deepEqual(
    offered([{ name: "schedule" }], { configure: true, receipts: true, toolPrune: true }),
    ["model Cake", "name Cake", "sidechat Cake", "toolprune Cake", "schedule agent"],
  );
});

it.effect(
  "streams ordered native updates, replaces rich state and preserves an older unpinned attachment page",
  () =>
    Effect.gen(function* () {
      const runtime = yield* CakeSessionRuntimes;
      const scope = yield* Effect.scope;
      const integration = (yield* makePiIntegration(runtime)).forSession(options(), scope);
      const { handle } = yield* openIntegrationSession({
        integration,
        binding,
        cleanupScope: scope,
        storage: yield* SessionBindingStorage,
        options: options(),
        host: { resources: async () => ({ instructions: "" }) },
      });
      const updates = yield* handle.updates.pipe(Stream.take(7), Stream.runCollect);
      assert.deepEqual(updates[0], { _tag: "Snapshot", snapshot });
      assert.deepEqual(
        updates.slice(1, 6).map((row) => (row._tag === "Event" ? row.event : undefined)),
        deltas,
      );
      const last = updates.at(-1);
      assert.ok(last?._tag === "Event" && last.event.type === "snapshot-updated");
      assert.deepEqual(last.event.snapshot, rich);
      assert.deepEqual(yield* handle.snapshot(), rich);
      assert.ok(handle.history);
      const page = yield* handle.history("prior:page");
      assert.equal(page.cursor, "earlier");
      const file = page.parts.find((part) => part.kind === "attachment");
      assert.ok(file && file.name === "legacy.txt" && !("inputReference" in file));
      assert.deepEqual(page.parts, older);
      const merged = [...page.parts, ...last.event.snapshot.parts];
      assert.equal(new Set(merged.map((part) => part.id)).size, merged.length);
    }).pipe(Effect.provide(testLayer)),
);

const older = partsFromMessage(
  {
    role: "user",
    content: promptText("Inspect", [
      { kind: "file", name: "legacy.txt", path: "/project/legacy.txt" },
    ]),
  },
  "legacy",
);
const deltas = [
  { type: "part-updated", sessionId, part: tool, projectionRevision: 2 },
  { type: "usage-updated", sessionId, usage, projectionRevision: 3, diagnostics: ["A diagnostic"] },
  {
    type: "extension-ui",
    sessionId,
    event: { kind: "companion-state", id: "jobs", state: { count: 1 } },
  },
  { type: "part-removed", sessionId, partId: "old" },
  { type: "streaming", sessionId, streaming: false },
] as const;
const testLayer = Layer.mergeAll(
  Layer.mock(SessionBindingStorage, {}),
  Layer.mock(PiModels, {}),
  Layer.succeed(ProjectSessionConfiguration, {
    agentDirectory: "/agent",
    sessionDirectory: "/sessions",
    resolvedSessionDirectory: "/resolved",
  }),
  makeCakeSessionRuntimesLayer({
    sessionIds: () => Stream.empty,
    catalog: () => Stream.empty,
    catalogEntry: () => Effect.succeed(undefined),
    inspect: () => Effect.succeed(undefined),
    changelog: () => Effect.succeed(""),
    createRuntime(runtime) {
      let initial = true;
      return Effect.succeed({
        ...fakeRuntime(runtime, () => undefined),
        async snapshot() {
          if (!initial) return rich;
          initial = false;
          for (const event of deltas) runtime.onEvent(event);
          runtime.onEvent({ type: "snapshot", snapshot: { ...rich, projectionRevision: 4 } });
          return snapshot;
        },
        async history(cursor) {
          assert.equal(cursor, "prior:page");
          return { parts: older, cursor: "earlier" };
        },
      });
    },
  }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
);
