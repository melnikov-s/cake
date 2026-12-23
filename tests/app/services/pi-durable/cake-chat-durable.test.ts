import { projectDurableResponseOrigins } from "../../../../src/services/pi-durable/durable-response-origin";
import {
  projectTodoReminder,
  emptyProjectTodos,
} from "../../../../src/contracts/projects/project-todos";
import { passiveNoticeContext } from "../../../../src/contracts/conversations/passive-notice";
import { updateBatchReminder } from "../../../../src/contracts/conversations/update-batch";
import { sessionNotificationEntries } from "../../../../src/contracts/cake-chats/session-digest-reminder";
import { projectTodoReceipt } from "../../../../src/contracts/projects/project-todo-context";
import { createDurableConversationQueue } from "../../../../src/services/pi-durable/durable-chat-queue";
import type { UiPart } from "../../../../src/contracts/conversations/session-contract";
import { addReferenceNotifications } from "../../../../src/contracts/conversations/reference-notification";
import * as pendingReports from "../../../../src/domain/conversations/pendingReports";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import { createDurableSideChats } from "../../../../src/services/pi-durable/durable-side-chats";
import {
  createRegistry,
  defineExtension,
  defineTool,
  MemoryStorage,
  InboxDoc,
  LiveDoc,
  ResetEntry,
  type Storage,
  type HarnessSettings,
  type EntryId,
  UserEntry,
  AssistantEntry,
  ToolResultEntry,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Context,
} from "@earendil-works/pi-durable-ai";
import {
  estimateContextTokens,
  estimateMessageTokens,
} from "@earendil-works/pi-durable-ai/utils/estimate";
import { isContextOverflow } from "@earendil-works/pi-durable-ai/utils/overflow";
import { isRetryableAssistantError } from "@earendil-works/pi-durable-ai/utils/retry";
import { afterEach, expect, it, vi } from "vitest";
import { Effect } from "effect";
import { SessionRuntimeError } from "../../../../src/services/integrations/CakeSessionRuntimes";
import { snapshot as emptySnapshot } from "../../helpers/piRuntimeFixture";
import { ChatMetadataDoc } from "../../../../src/services/pi-durable/durable-chat-metadata";
import { durableContextMetadata } from "../../../../src/services/pi-durable/durable-context-metadata";
import {
  durableAdmission,
  openDurableChatEngine,
} from "../../../../src/services/pi-durable/durable-chat-engine";
import {
  readDurableActiveTools,
  readDurableOriginalPage,
} from "../../../../src/services/pi-durable/durable-chat-history";
import { abortDurableActiveTurn } from "../../../../src/services/pi-durable/durable-chat-queue";
import {
  durableInputText,
  durableInputPresentation,
  markDurableInputSteering,
  durableQueuedParts,
} from "../../../../src/services/pi-durable/durable-input-presentation";
import {
  investigatorOrigin,
  researchOrigin,
  researchMarkdown,
} from "../../../fixtures/subagent-report";
import { projectSessionEntries } from "../../../../src/services/pi/runtime/session-projection";
import {
  scheduledInputReceipt,
  acknowledgeScheduledInputs,
} from "../../../../src/services/pi-durable/durable-scheduled-inputs";
import { encodeScheduledMessage } from "../../../../src/contracts/conversations/scheduled-message-envelope";
import { promptText } from "../../../../src/services/pi/runtime/user-message-transport";
import { subagentCompletionMessage } from "../../../../src/contracts/subagents/subagent-report";
import { durableAnswer, durableModel, durableModels } from "../../../fixtures/durable-chat";
import {
  cakeChatCacheFreshness,
  contextTooLargeMessage,
} from "../../../../src/contracts/cake-chats/context-policy";
import {
  durableInputResponse,
  previousDurableInputModes,
} from "../../../../src/services/pi-durable/durable-input-modes";
import {
  addPresentationModeReminder,
  presentationModeFromReminder,
} from "../../../../src/contracts/conversations/presentation-mode-reminders";
import type { ProjectSessionPresentationMode } from "../../../../src/contracts/project-sessions/project-session-presentation";
import {
  addResponseModeReminder,
  responseModeReminders,
  type ConversationResponseMode,
  type ResponseStyle,
} from "../../../../src/contracts/conversations/response-mode-reminders";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});
async function fixture(
  answer?: Parameters<typeof durableModels>[0],
  keepRecentTokens = 20_000,
  storage: Storage = new MemoryStorage(),
  onLookup?: (parts: readonly UiPart[]) => Promise<void>,
  retainWarm = false,
  sdkCompaction = false,
  setup: {
    instructions?: string;
    retry?: HarnessSettings["retry"];
    toolExecution?: HarnessSettings["toolExecution"];
    onInputConsumed?: Parameters<typeof openDurableChatEngine>[0]["onInputConsumed"];
    lookupText?: () => string;
  } = {},
) {
  const f = durableModels(answer);
  const onReport = vi.fn();
  let clock = Date.now();
  let contextLimit = 300_000;
  const registry = createRegistry();
  const fixture_lookup = defineTool({
    name: "fixture_lookup",
    description: "Retrieve original detail",
    parameters: Type.Object({ fail: Type.Optional(Type.Boolean()) }),
    replay: "safe",
    async execute({ fail }) {
      if (onLookup)
        await onLookup(
          (
            await engine.root.commit(async (tx) => {
              const live = await tx.doc(LiveDoc, engine.root.id);
              return readDurableOriginalPage(
                {
                  entries: (query, limit, cursor) =>
                    tx.scanEntries({ ...query, conversationId: engine.root.id }, limit, cursor),
                },
                undefined,
                await readDurableActiveTools(tx, engine.root.id),
                undefined,
                undefined,
                undefined,
                undefined,
                live?.generation?.message
                  ? { id: `live-${live.run?.taskId}`, message: live.generation.message }
                  : undefined,
              );
            }, BACKGROUND_CONTEXT)
          ).parts,
        );
      if (fail) throw new Error("Fixture lookup failed");
      return { output: [{ type: "text", text: setup.lookupText?.() ?? "Fixture tool result" }] };
    },
  });
  registry.install(defineExtension({ name: "fixture-tools", tools: [fixture_lookup] }));
  const engine = await openDurableChatEngine({
    storage,
    models: f.models,
    registry,
    agent: {
      model: { provider: "fixture", modelId: "fixture" },
      instructions:
        setup.instructions ??
        "<cake-chat-instructions>Always use worktrees</cake-chat-instructions>",
      tools: [fixture_lookup],
    },
    topics: { existing: false, handoff: async () => undefined },
    contextLimitTokens: () => contextLimit,
    now: () => clock,
    settings: {
      contextRetentionMs: 0,
      compaction: { enabled: sdkCompaction, keepRecentTokens },
      retry: setup.retry,
      toolExecution: setup.toolExecution,
    },
    onChanged: vi.fn(),
    onInputConsumed: setup.onInputConsumed,
    onReport,
  });
  cleanup.push(() => engine.close());
  const submit = (text: string, requestId: string) => {
    // Existing memory/provenance cases exercise cold-cache boundaries; warm
    // retention cases below advance the injected request clock explicitly.
    if (!retainWarm) clock += 6 * 60_000;
    return engine.root.submit({ type: "input", content: text, requestId }, BACKGROUND_CONTEXT);
  };
  const send = async (text: string, requestId: string) => {
    const input = await submit(text, requestId);
    return input.wait(BACKGROUND_CONTEXT);
  };
  return {
    ...f,
    engine,
    storage,
    onReport,
    submit,
    send,
    advance: (ms: number) => {
      clock += ms;
    },
    limit: (tokens: number) => {
      contextLimit = tokens;
    },
  };
}

it("projects exact SDK response receipts for completed answers and the active streamed response", async () => {
  const f = await fixture();
  const attentionTurn = "c47760a4-ad81-49e0-bb14-a7d6c021d180";
  const otherTurn = "0357f6bd-b446-47b7-be3f-fb0aa69c5b06";
  await f.send("Explain attention", attentionTurn);
  await f.send("A different human request", otherTurn);
  const page = await readDurableOriginalPage(f.engine.root);
  const submissions = (
    await f.storage.scanSubmissions(
      { conversationId: f.engine.root.id, status: "done" },
      200,
      undefined,
      BACKGROUND_CONTEXT,
    )
  ).items;
  const parts = projectDurableResponseOrigins(page.parts, [], submissions);
  for (const turnId of [attentionTurn, otherTurn]) {
    const receipt = await f.storage.submissionByRequest(
      f.engine.root.id,
      turnId,
      BACKGROUND_CONTEXT,
    );
    expect(receipt?.status).toBe("done");
    const answer = parts.find(
      (part) =>
        part.kind === "text" &&
        part.role === "assistant" &&
        part.responseToTurnIds?.includes(turnId),
    );
    expect(answer).toMatchObject({ entryId: String(receipt?.answer) });
  }
  const live: UiPart = {
    kind: "text",
    id: "live",
    role: "assistant",
    text: "Explanation start",
    status: "streaming",
  };
  expect(projectDurableResponseOrigins([live], [attentionTurn], [])[0]).toMatchObject({
    responseToTurnIds: [attentionTurn],
  });
});

it("acknowledges scheduled input at the generation boundary, not placement or response completion", async () => {
  const preparing = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const requested = Promise.withResolvers<void>();
  const heldStream = createAssistantMessageEventStream();
  const f = await fixture(undefined, 20_000, undefined, undefined, true, false, {
    onInputConsumed: async () => {
      preparing.resolve();
      await release.promise;
    },
  });
  vi.mocked(f.models.streamSimple).mockImplementation(() => {
    requested.resolve();
    return heldStream;
  });
  const text = encodeScheduledMessage("Check the build", {
    version: 1,
    id: "8de1a807-dc99-49ee-8d35-7a3ed20bef06",
    createdAt: new Date(0).toISOString(),
    sendAt: new Date(5_000).toISOString(),
  });
  const id = "b4e2a064-09ab-428b-a479-33546d017746";
  const submission = await f.submit(durableInputText(text, [], false), id);
  await preparing.promise;
  expect(await scheduledInputReceipt(f.engine.root, id)).toEqual({ status: "pending" });
  f.advance(60 * 60_000);
  release.resolve();
  await requested.promise;
  const receipt = await scheduledInputReceipt(f.engine.root, id);
  expect(receipt).toMatchObject({ status: "consumed", consumedAt: expect.any(Number) });
  // The model stream is still pending: no response/settlement was necessary.
  expect(
    (await f.storage.submissionByRequest(f.engine.root.id, id, BACKGROUND_CONTEXT))?.status,
  ).toBe("placed");
  await acknowledgeScheduledInputs(f.engine.root, f.storage, Date.now() + 1_000_000);
  expect(await scheduledInputReceipt(f.engine.root, id)).toEqual(receipt);
  heldStream.push({ type: "done", reason: "stop", message: durableAnswer("Done") });
  await submission.wait(BACKGROUND_CONTEXT);
});

it("acknowledges a scheduled Side Chat input in the fork before its response finishes", async () => {
  const f = await fixture();
  await f.send("Fork from this reply", "anchor");
  const chats = createDurableSideChats({
    harness: f.engine.harness,
    root: f.engine.root,
    storage: f.storage,
    sessionFile: "/fixture/chat.sqlite",
    catalog: { getModel: () => durableModel },
    settings: SettingsManager.inMemory(),
    models: () => [],
    fastMode: () => false,
  });
  const side = await chats.open({
    sessionId: await chats.fork(),
    cwd: "/fixture",
    agentDir: "/agent",
    sessionDir: "/sessions",
    requestUi: async () => undefined,
    onEvent: () => {},
  });
  const requested = Promise.withResolvers<void>();
  const heldStream = createAssistantMessageEventStream();
  vi.mocked(f.models.streamSimple).mockImplementation(() => {
    requested.resolve();
    return heldStream;
  });
  const text = encodeScheduledMessage("Check the build in the fork", {
    version: 1,
    id: "8de1a807-dc99-49ee-8d35-7a3ed20bef06",
    createdAt: new Date(0).toISOString(),
    sendAt: new Date(5_000).toISOString(),
  });
  const id = "b4e2a064-09ab-428b-a479-33546d017746";
  const running = side.prompt(text, "steer", [], false, id);
  try {
    await Promise.race([
      requested.promise,
      running.then(() => {
        throw new Error("Scheduled input finished without a model request");
      }),
    ]);
    expect(await side.scheduledInputReceipt?.(id)).toMatchObject({
      status: "consumed",
      consumedAt: expect.any(Number),
    });
    expect(await scheduledInputReceipt(f.engine.root, id)).toBeUndefined();
  } finally {
    heldStream.push({ type: "done", reason: "stop", message: durableAnswer("Done") });
    await running.finally(() => side.dispose());
  }
});

it("retains the exact scheduled consumption receipt and submission identity across SQLite reopen", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cake-scheduled-reopen-"));
  cleanup.unshift(() => rm(directory, { recursive: true, force: true }));
  const database = join(directory, "chat.sqlite");
  const first = await fixture(undefined, 20_000, await openNodeSqliteStorage(database));
  const id = "b4e2a064-09ab-428b-a479-33546d017746";
  const text = encodeScheduledMessage("Check once", {
    version: 1,
    id: "8de1a807-dc99-49ee-8d35-7a3ed20bef06",
    createdAt: new Date(0).toISOString(),
    sendAt: new Date(5_000).toISOString(),
  });
  await first.send(durableInputText(text, [], false), id);
  const receipt = await scheduledInputReceipt(first.engine.root, id);
  expect(receipt?.status).toBe("consumed");
  await first.engine.close();
  const reopened = await fixture(undefined, 20_000, await openNodeSqliteStorage(database));
  expect(await scheduledInputReceipt(reopened.engine.root, id)).toEqual(receipt);
  await reopened.send(durableInputText(text, [], false), id);
  expect(reopened.requests).toEqual([]);
  expect(await scheduledInputReceipt(reopened.engine.root, id)).toEqual(receipt);
});

it("reports existing SDK execution duration only on new Cake tool-result commits", async () => {
  const f = await fixture();
  const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  try {
    await f.engine.root.commit(
      (tx) =>
        tx.appendEntry(ToolResultEntry, f.engine.root.id, {
          model: [
            {
              role: "toolResult",
              toolName: "cake",
              toolCallId: "PRIVATE_CALL_ID",
              content: [{ type: "text", text: "PRIVATE_FAILURE" }],
              details: { secret: "PRIVATE_CREDENTIAL" },
              isError: true,
              durationMs: 1_234,
              timestamp: 900_000,
            },
          ],
          data: { diagnostics: [] },
        }),
      BACKGROUND_CONTEXT,
    );
    expect(warning).toHaveBeenCalledExactlyOnceWith("Slow Cake tool execution", {
      runtime: "durable",
      boundary: "sdk-execute",
      call: expect.stringMatching(/^[0-9a-f]{16}$/),
      durationMs: 1_234,
      isError: true,
      unmeasured: [
        "model-generation",
        "sdk-admission",
        "environment-acquisition",
        "result-settlement-delivery",
      ],
    });
    expect(JSON.stringify(warning.mock.calls)).not.toContain("PRIVATE");
    // Reading projections and metadata publications must not replay diagnostics.
    await readDurableOriginalPage(f.engine.root);
    await f.engine.root.commit(async (tx) => {
      await tx.doc(ChatMetadataDoc, f.engine.root.id);
    }, BACKGROUND_CONTEXT);
    expect(warning).toHaveBeenCalledTimes(1);
  } finally {
    warning.mockRestore();
  }
});

it("delivers Project Chat context only on consumed originals, not preparation, canceled queues, or runtime metadata wrappers", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const receipts: number[] = [];
  let holding = true;
  const f = await fixture(undefined, 20_000, undefined, undefined, true, false, {
    onInputConsumed: async (text) => {
      const receipt = projectTodoReceipt(text);
      if (receipt !== undefined) receipts.push(receipt.sequence);
      if (holding) {
        entered.resolve();
        await release.promise;
      }
    },
  });
  const id = "00000000-0000-4000-8000-000000000001";
  const reminder = projectTodoReminder({
    ...emptyProjectTodos(),
    sequence: 1,
    deliveryToken: "00000000-0000-4000-8000-000000000002",
    items: [
      {
        id,
        title: "Follow up",
        description: "Follow up.",
        status: "Awaiting review",
        state: "open",
        revision: 0,
        associations: [],
      },
    ],
    pending: [{ _tag: "Attention", id, title: "Follow up", needsAttention: true, sequence: 1 }],
  });
  const text = durableInputText(`${reminder}\n\nNext user input`, [], false);
  const active = await f.submit("Active input", "active-input");
  await entered.promise;
  const queue = createDurableConversationQueue({
    harness: f.engine.harness,
    conversation: f.engine.root,
    storage: f.storage,
    kind: "root",
    executingTurnIds: () => ["active-input"],
  });
  try {
    const pending = await f.submit(text, "queued-todo");
    expect(receipts).toEqual([]);
    expect((await queue.operations.pendingMessages()).items[0]?.text).toContain(
      "Project Chat user changes",
    );
    await queue.operations.removeQueuedMessage("queued-todo");
    expect((await pending.wait(BACKGROUND_CONTEXT)).status).toBe("unanswered");
    expect(receipts).toEqual([]);
  } finally {
    holding = false;
    release.resolve();
  }
  await active.wait(BACKGROUND_CONTEXT);
  await f.send(text, "retry-todo");
  expect(receipts).toEqual([1]);
  expect(JSON.stringify(f.requests.at(-1))).toContain("Follow up");
  expect(JSON.stringify(f.requests.at(-1))).not.toContain("cake-input-presentation");
});

it("projects persisted running-only and mixed session digests without losing results or originals", async () => {
  const f = await fixture();
  const running = "2 sessions you launched are still running.";
  const wrap = (text: string) =>
    `<system-reminder>\nCake session updates\n${text}\n</system-reminder>`;
  const link = "cake://session/worker?message=exact-result";
  const result = `- [Full agent response — Build fix](${link}) (worker) finished: Ready`;
  const inputs = [wrap(running), wrap(`${result}\n${running}`), running];
  await f.engine.root.commit(async (tx) => {
    for (const [index, input] of inputs.entries())
      await tx.appendEntry(UserEntry, f.engine.root.id, {
        model: [
          { role: "user", content: durableInputText(input, [], false), timestamp: index + 1 },
        ],
      });
  }, BACKGROUND_CONTEXT);
  const before = await f.engine.root.entries({}, 200, undefined, BACKGROUND_CONTEXT);
  const page = await readDurableOriginalPage(f.engine.root);
  const notices = page.parts.filter((part) => part.kind === "context");
  expect(notices).toHaveLength(1);
  expect(sessionNotificationEntries(notices[0]!.text)).toEqual([
    { key: link, title: "Build fix", text: result, reference: link, sessionId: "worker" },
  ]);
  expect(page.parts.filter((part) => part.kind === "text")).toMatchObject([
    { role: "user", text: running },
  ]);
  expect(await f.engine.root.entries({}, 200, undefined, BACKGROUND_CONTEXT)).toEqual(before);
});

it("records only the active bounded head for listing, and inspection never starts another request", async () => {
  const f = await fixture();
  let record!: () => void;
  const recorded = new Promise<void>((resolve) => {
    record = resolve;
  });
  const commits = f.engine.harness.observeCommits({
    advance(publication) {
      if (
        publication.changes.some(
          (change) => change.type === "document" && change.record.kind === "cake.chat-metadata",
        )
      )
        void f.engine.harness
          .snapshot(ChatMetadataDoc, f.engine.root.id, BACKGROUND_CONTEXT)
          .then((metadata) => {
            if (metadata?.contextMetadata) {
              if (metadata.contextMetadata.estimatedTokens < 100) record();
            }
          });
    },
    end() {},
  });
  try {
    await f.send("original ".repeat(20_000), "large-original");
    const before = f.requests.length;
    // A reset is the same SDK boundary used by Cake's bounded memory runs.
    await f.engine.root.commit(async (tx) => {
      await tx.appendEntry(ResetEntry, f.engine.root.id, {
        head: "self",
        model: [
          { role: "user", content: "Small summary of the old original", timestamp: Date.now() },
        ],
      });
    }, BACKGROUND_CONTEXT);
    const active = await f.engine.root.context(BACKGROUND_CONTEXT);
    const context = durableContextMetadata(active);
    expect(context.estimatedTokens).toBeLessThan(100);
    expect(context).not.toHaveProperty("cacheObservation");
    await recorded;
    // Wait for the metadata commit for this exact reset, not wall-clock polling.
    const stored = await f.engine.harness.snapshot(
      ChatMetadataDoc,
      f.engine.root.id,
      BACKGROUND_CONTEXT,
    );
    expect(stored?.contextMetadata?.estimatedTokens).toBeLessThan(100);
    expect(stored?.contextMetadata?.lastModelActivityAt).toBeDefined();
    expect(f.requests).toHaveLength(before);
  } finally {
    commits.detach();
  }
});

it("keeps abandoned calls interrupted even while a later tool is active", async () => {
  let activeParts: UiPart[] = [];
  const f = await fixture(
    (_request, index) =>
      index === 1
        ? durableAnswer("", [
            { type: "toolCall", id: "current", name: "fixture_lookup", arguments: { fail: true } },
          ])
        : durableAnswer("Done"),
    20_000,
    new MemoryStorage(),
    async () => {
      activeParts = await f.engine.root.commit(
        async (tx) =>
          (
            await readDurableOriginalPage(
              {
                entries: (query, limit, cursor) =>
                  tx.scanEntries({ ...query, conversationId: f.engine.root.id }, limit, cursor),
              },
              undefined,
              await readDurableActiveTools(tx, f.engine.root.id),
            )
          ).parts,
        BACKGROUND_CONTEXT,
      );
    },
  );
  await f.engine.root.commit(
    (tx) =>
      tx.appendEntry(AssistantEntry, f.engine.root.id, {
        model: [
          durableAnswer("", [
            { type: "toolCall", id: "abandoned", name: "fixture_lookup", arguments: {} },
          ]),
        ],
      }),
    BACKGROUND_CONTEXT,
  );
  expect((await readDurableOriginalPage(f.engine.root)).parts).toMatchObject([
    { state: "interrupted" },
  ]);
  await f.send("Continue", "current");
  expect(activeParts.filter((part) => part.kind === "tool")).toMatchObject([
    { id: "tool-abandoned", state: "interrupted" },
    { id: "tool-current", state: "running", startedAt: expect.any(Number) },
  ]);
  expect(
    (await readDurableOriginalPage(f.engine.root)).parts.filter((part) => part.kind === "tool"),
  ).toMatchObject([
    { id: "tool-abandoned", state: "interrupted" },
    { id: "tool-current", state: "error", durationMs: expect.any(Number) },
  ]);
});

it.each(["before", "after"] as const)(
  "finds persisted report evidence emitted %s a 200-original tool round",
  async (position) => {
    const notice =
      "The investigation found a reporting regression. [Full agent response](cake://session/worker?message=result)";
    let calls = 0;
    const f = await fixture(
      (_context, index) =>
        index === 1
          ? durableAnswer("", [
              ...(position === "before" ? [{ type: "text" as const, text: notice }] : []),
              ...Array.from({ length: 205 }, (_, i) => ({
                type: "toolCall" as const,
                id: `ack-${i}`,
                name: "fixture_lookup",
                arguments: {},
              })),
            ])
          : index === 2 && position === "after"
            ? durableAnswer("", [
                { type: "text", text: notice },
                { type: "toolCall", id: "ack-latest", name: "fixture_lookup", arguments: {} },
              ])
            : durableAnswer("Done"),
      20_000,
      new MemoryStorage(),
      async () => {
        if (++calls !== (position === "before" ? 205 : 206)) return;
        const page = await readDurableOriginalPage(f.engine.root);
        expect(page.cursor).toBeDefined();
        expect(page.parts.some((part) => part.kind === "text" && part.role === "user")).toBe(false);
        // Snapshot-only validation rejects when the persisted report and input are outside the GUI page.
        expect(pendingReports.communicationEvidence(page.parts, notice)).toBeUndefined();
        const handle = {
          snapshot: () =>
            Effect.succeed({ ...emptySnapshot, parts: page.parts, historyCursor: page.cursor }),
          history: (cursor: string) =>
            Effect.tryPromise({
              try: () => readDurableOriginalPage(f.engine.root, cursor),
              catch: (cause) =>
                new SessionRuntimeError({ operation: "history", message: String(cause) }),
            }),
        };
        expect(
          await Effect.runPromise(pendingReports.readCommunicationEvidence(handle, notice)),
        ).toEqual(expect.any(String));
        expect(
          await Effect.runPromise(
            pendingReports.readCommunicationEvidence(handle, "Planned final answer"),
          ),
        ).toBeUndefined();
      },
      false,
      false,
      { toolExecution: "sequential" },
    );
    await f.send("Report the investigation", "long-tool-round");
    expect(calls).toBe(position === "before" ? 205 : 206);
    // A newer consumed input must invalidate the earlier report, even if it is loaded from history.
    await f.send("Next question", "next-input");
    const page = await readDurableOriginalPage(f.engine.root);
    expect(
      await Effect.runPromise(
        pendingReports.readCommunicationEvidence(
          {
            snapshot: () =>
              Effect.succeed({ ...emptySnapshot, parts: page.parts, historyCursor: page.cursor }),
            history: () => Effect.die("Must not page beyond the latest consumed input"),
          },
          notice,
        ),
      ),
    ).toBeUndefined();
  },
);

it.each(["memory", "sqlite"] as const)(
  "anchors report acknowledgment to persisted user-visible Pi text before a tool runs (%s)",
  async (backend) => {
    let storage: Storage = new MemoryStorage();
    if (backend === "sqlite") {
      const directory = await mkdtemp(join(tmpdir(), "cake-report-evidence-"));
      cleanup.push(() => rm(directory, { recursive: true, force: true }));
      storage = await openNodeSqliteStorage(join(directory, "chat.sqlite"));
    }
    const item = {
      id: "quiet-report",
      recipientSessionId: "chat",
      text: "Investigation found a lifecycle regression.",
    };
    const notice =
      "The background investigation found a reporting lifecycle regression; no performance changes were made.";
    let checked = false;
    const f = await fixture(
      (_context, index) =>
        index === 1
          ? durableAnswer("", [
              { type: "text", text: notice },
              { type: "toolCall", id: "ack", name: "fixture_lookup", arguments: {} },
            ])
          : durableAnswer("That answers your question."),
      20_000,
      storage,
      async (parts) => {
        expect(parts).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              kind: "text",
              role: "assistant",
              text: notice,
              status: "complete",
              entryId: expect.any(String),
            }),
          ]),
        );
        expect(pendingReports.communicationEvidence(parts, notice)).toEqual(expect.any(String));
        expect(
          pendingReports.communicationEvidence(parts, "A future final answer"),
        ).toBeUndefined();
        checked = true;
      },
    );
    await f.send(
      durableInputText(
        addReferenceNotifications("What does the s: prefix mean?", [item]),
        [],
        false,
      ),
      "with-report",
    );
    expect(checked).toBe(true);
    // This verifies evidence/lifecycle plumbing, not the semantic quality of an LLM-written notice.
  },
);

it("projects Cake-authored report provenance from originals without classifying spoofed user text", async () => {
  const f = await fixture();
  const report = durableInputText(researchMarkdown, [], true, false, researchOrigin);
  expect(durableInputPresentation(markDurableInputSteering(report)).subagentReport).toEqual(
    researchOrigin,
  );
  await f.send(report, "report");
  const spoof = report + "\nWorker provenance: " + JSON.stringify(researchOrigin);
  await f.send(durableInputText(spoof, [], false), "spoof");
  const page = await readDurableOriginalPage(f.engine.root);
  const originals = page.parts.filter((part) => part.kind === "text" && part.role === "user");
  expect(originals).toHaveLength(2);
  expect(originals[0]).toMatchObject({
    text: researchMarkdown,
    renderAs: "markdown",
    subagentReport: researchOrigin,
  });
  expect(originals[1]).toMatchObject({ text: spoof });
  expect(
    originals[1] && "subagentReport" in originals[1] ? originals[1].subagentReport : undefined,
  ).toBeUndefined();
  expect((await readDurableOriginalPage(f.engine.root)).parts).toEqual(page.parts);
  expect(JSON.stringify(f.requests)).toContain('"cost":0.25'.replaceAll('"', '\\"'));
});

it("projects Cake Chat annotations to the same transcript part as Project Sessions", async () => {
  const f = await fixture();
  const annotation = {
    id: "30000000-0000-4000-8000-000000000003",
    messageId: "entry-7-text-0",
    entryId: "7",
    selectedText: "database migration",
    startOffset: 25,
    endOffset: 43,
    contextBefore: "after the ",
    contextAfter: " finishes.",
    comment: "Confirm the window with ops",
  };
  const attachments = [{ kind: "annotation" as const, annotations: [annotation] }];
  await f.send(durableInputText("", attachments, false), "annotation");
  const cakeChat = (await readDurableOriginalPage(f.engine.root)).parts.filter(
    (part) => part.kind === "annotation" || part.kind === "attachment",
  );
  const projectSession = projectSessionEntries([
    {
      type: "message",
      id: "project-entry",
      parentId: null,
      timestamp: new Date(0).toISOString(),
      message: { role: "user", content: promptText("", attachments), timestamp: 0 },
    },
  ]).filter((part) => part.kind === "annotation" || part.kind === "attachment");
  // Both surfaces render the shared AnnotationSummary, never an opaque input reference.
  const withoutIds = (values: typeof cakeChat) =>
    values.map((part) => Object.fromEntries(Object.entries(part).filter(([key]) => key !== "id")));
  expect(withoutIds(cakeChat)).toEqual(withoutIds(projectSession));
  expect(cakeChat).toEqual([
    expect.objectContaining({ kind: "annotation", annotations: [annotation] }),
  ]);
  // The model also sees the annotated passage and comment inline.
  expect(JSON.stringify(f.requests)).toContain("Confirm the window with ops");
});

it.each(["complete", "error", "aborted"] as const)(
  "retains the full assignment, provenance and %s findings through durable delivery and replay",
  async (status) => {
    const f = await fixture();
    const origin = { ...investigatorOrigin, status };
    const findings =
      status === "complete"
        ? "Verified the session's reported checks."
        : status === "error"
          ? "Permission denied reading the transcript."
          : "Investigation cancelled with no verified findings.";
    const text = subagentCompletionMessage({
      handleId: origin.handleId,
      task: origin.task,
      status,
      resolvedModel: { ...origin.resolvedModel, fallbacks: [] },
      fastMode: false,
      streaming: false,
      parts:
        status === "complete"
          ? [{ id: "answer", kind: "text", role: "assistant", text: findings, status: "complete" }]
          : [],
      error: findings,
    });
    await f.send(durableInputText(text, [], true, false, origin), "completion");
    const page = await readDurableOriginalPage(f.engine.root);
    const report = page.parts.find((part) => part.kind === "text" && part.subagentReport);
    expect(report).toMatchObject({ text, subagentReport: origin });
    expect((await readDurableOriginalPage(f.engine.root)).parts).toEqual(page.parts);
    const context = JSON.stringify(f.requests);
    expect(context).toContain(origin.task.slice(-150));
    expect(context).toContain(findings);
    expect(context).toContain(origin.handleId);
    expect(context).toContain("Worker provenance:");
  },
);

it("extends a run's cached prefix through tool rounds instead of re-sending the system prompt", async () => {
  const f = await fixture((_request, index) =>
    index === 1
      ? durableAnswer("", [
          { type: "toolCall", id: "fixture_lookup-1", name: "fixture_lookup", arguments: {} },
        ])
      : durableAnswer("Finished"),
  );
  await f.send("Look something up", "first");
  const [first, second] = f.requests;
  const systems = (request: (typeof f.requests)[number]) =>
    request.messages.filter((message) => message.role === "system").length;
  expect(systems(first!)).toBe(1);
  expect(systems(second!)).toBe(1);
  expect(second!.messages.slice(0, first!.messages.length)).toEqual(first!.messages);
  expect(second!.messages.slice(first!.messages.length).map((message) => message.role)).toEqual([
    "assistant",
    "toolResult",
  ]);
  await f.engine.root.configure(
    { instructions: "<cake-chat-instructions>Never use worktrees</cake-chat-instructions>" },
    BACKGROUND_CONTEXT,
  );
  await f.send("Next", "second");
  await f.engine.compact(durableModel);
  await f.send("After reset", "third");
  expect(JSON.stringify(f.requests.at(-1))).toContain("Never use worktrees");
  expect(JSON.stringify(f.requests.at(-1))).not.toContain("Always use worktrees");
});

it("keeps Cake Chat's canonical instructions across compaction and ordinary run checkpoints", async () => {
  const f = await fixture(undefined, 1);
  await f.send("First question", "first");
  const systemCount = async () =>
    (await f.engine.root.entries({}, 200, undefined, BACKGROUND_CONTEXT)).items.filter(
      (entry) => entry.kind === "pi.system" && entry.model !== undefined,
    ).length;
  const initialCount = await systemCount();
  await f.send("Ordinary continuation, no compaction", "ordinary");
  const count = await systemCount();
  // Cake's per-run reset carries the system message, so an unchanged prompt is never re-sent.
  expect(count).toBe(initialCount);
  const before = await readDurableOriginalPage(f.engine.root);
  await f.engine.compact(durableModel);
  const compacted = await f.engine.root.context(BACKGROUND_CONTEXT);
  expect(JSON.stringify(compacted.messages)).toContain("Always use worktrees");
  expect(await systemCount()).toBe(count);
  expect((await readDurableOriginalPage(f.engine.root)).parts).toEqual(before.parts);
  await f.send("After compaction", "second");
  expect(JSON.stringify(f.requests.at(-1))).toContain("Always use worktrees");
  expect(await systemCount()).toBe(count);
  expect(f.requests.at(-1)!.messages.filter((message) => message.role === "system")).toHaveLength(
    1,
  );
  expect(
    (await readDurableOriginalPage(f.engine.root)).parts.filter((part) => part.kind === "context"),
  ).toHaveLength(0);
  await f.engine.root.configure(
    { instructions: "Genuinely changed Cake Chat instructions" },
    BACKGROUND_CONTEXT,
  );
  await f.send("After changing instructions", "third");
  expect(JSON.stringify(f.requests.at(-1))).toContain("Genuinely changed Cake Chat instructions");
  expect(await systemCount()).toBe(count + 1);
});

it("deduplicates committed input without starting another model run", async () => {
  const f = await fixture();
  const first = await f.submit("Hello", "unique");
  await first.wait(BACKGROUND_CONTEXT);
  const again = await f.submit("Hello", "unique");
  expect(again.id).toBe(first.id);
  expect(f.requests).toHaveLength(1);
});

it("pages originals once without resets, clocks or summary nodes", async () => {
  const f = await fixture();
  for (let i = 0; i < 45; i += 1) await f.send(`message-${i}`, String(i));
  let cursor: string | undefined;
  const ids: string[] = [];
  do {
    const page = await readDurableOriginalPage(f.engine.root, cursor);
    ids.push(...page.parts.filter((part) => part.kind === "text").map((part) => part.id));
    expect(JSON.stringify(page.parts)).not.toContain("<chat>");
    cursor = page.cursor;
  } while (cursor !== undefined);
  expect(ids).toHaveLength(90);
  expect(new Set(ids).size).toBe(90);
});

it("adds voice guidance only on transitions, recovering the mode from durable storage after a restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cake-chat-voice-"));
  cleanup.unshift(() => rm(directory, { recursive: true, force: true }));
  const database = join(directory, "cake-chat.sqlite");
  const f = await fixture(undefined, 20_000, await openNodeSqliteStorage(database));
  const admit = async (
    engine: typeof f.engine,
    text: string,
    requestId: string,
    mode: ConversationResponseMode | undefined,
  ) => {
    const inbox =
      (await engine.harness.snapshot(InboxDoc, engine.root.id, BACKGROUND_CONTEXT))?.items ?? [];
    const response = durableInputResponse(
      (await previousDurableInputModes(engine.root, inbox, "prompt")).response,
      mode,
    );
    const submission = await engine.root.submit(
      {
        type: "input",
        content: durableInputText(text, [], false, false, undefined, response),
        requestId,
      },
      BACKGROUND_CONTEXT,
    );
    await submission.wait(BACKGROUND_CONTEXT);
    return response;
  };
  expect(await admit(f.engine, "Typed first", "typed", "text")).toEqual({
    mode: "text",
    remind: false,
  });
  expect(await admit(f.engine, "Spoken question", "voice-1", "voice")).toEqual({
    mode: "voice",
    remind: true,
  });
  const playback = { status: "interrupted", kind: "answer", phrases: 1, partial: true } as const;
  expect(await admit(f.engine, "Spoken follow-up", "voice-2", { mode: "voice", playback })).toEqual(
    {
      mode: "voice",
      remind: false,
      playback,
    },
  );
  expect(
    JSON.stringify(f.requests[2]).match(/Cake voice playback at submission: interrupted/g),
  ).toHaveLength(1);
  // Worker reports and cross-session messages keep the conversation's mode silently.
  expect(await admit(f.engine, "Background report", "report", undefined)).toEqual({
    mode: "voice",
    remind: false,
  });
  expect(JSON.stringify(f.requests[1])).toContain(
    JSON.stringify(responseModeReminders.voice).slice(1, 60),
  );
  await f.engine.close();
  cleanup.pop();

  const reopened = await fixture(undefined, 20_000, await openNodeSqliteStorage(database));
  expect(await previousDurableInputModes(reopened.engine.root, [], "prompt")).toEqual({
    response: "voice",
    presentation: "normal",
  });
  expect(await admit(reopened.engine, "Typed again", "typed-2", "text")).toEqual({
    mode: "text",
    remind: true,
  });
  const users = (await readDurableOriginalPage(reopened.engine.root)).parts.filter(
    (part) => part.kind === "text" && part.role === "user",
  );
  expect(users.map((part) => part.kind === "text" && part.text)).toEqual([
    "Typed first",
    "Spoken question",
    "Spoken follow-up",
    "Background report",
    "Typed again",
  ]);
});

it("keeps exact user text when it quotes a presentation reminder, with or without an injected transition", () => {
  const text = addPresentationModeReminder("Quoted guidance", "normal", "browser");
  for (const presentation of [undefined, { mode: "vscode", previousMode: "normal" }] as const) {
    const encoded = durableInputText(
      text,
      [],
      false,
      false,
      undefined,
      undefined,
      undefined,
      presentation,
    );
    expect(durableInputPresentation(encoded).text).toBe(text);
    expect(durableInputPresentation(markDurableInputSteering(encoded)).text).toBe(text);
  }
});

it.each(["browser", "vscode"] as const)(
  "preserves %s context across repeats, background inputs, steering metadata and restart, then discloses return to chat",
  async (mode) => {
    const directory = await mkdtemp(join(tmpdir(), "cake-chat-presentation-"));
    cleanup.unshift(() => rm(directory, { recursive: true, force: true }));
    const database = join(directory, "chat.sqlite");
    const f = await fixture(undefined, 20_000, await openNodeSqliteStorage(database));
    const admit = async (
      engine: typeof f.engine,
      text: string,
      requested: ProjectSessionPresentationMode | undefined,
    ) => {
      const previous = await previousDurableInputModes(engine.root, [], "prompt");
      const encoded = durableInputText(
        text,
        [],
        false,
        false,
        undefined,
        durableInputResponse(previous.response, "voice"),
        undefined,
        { mode: requested ?? previous.presentation, previousMode: previous.presentation },
      );
      const input = durableInputPresentation(encoded);
      expect(input.text).toBe(text);
      expect(input.presentationMode).toBe(requested ?? previous.presentation);
      const steering = markDurableInputSteering(encoded);
      expect(durableInputPresentation(steering)).toEqual({ ...input, steering: true });
      // The editable queue row is still the user's words, never the mode reminder.
      const queued = durableQueuedParts(
        { id: 1 as never, mode: "steer", content: steering },
        "mode-input",
      );
      expect(queued).toContainEqual(
        expect.objectContaining({
          kind: "text",
          role: "user",
          text,
          queuedInput: expect.objectContaining({ text }),
        }),
      );
      const submission = await engine.root.submit(
        { type: "input", content: encoded, requestId: text },
        BACKGROUND_CONTEXT,
      );
      await submission.wait(BACKGROUND_CONTEXT);
      return presentationModeFromReminder(input.body);
    };
    expect(await admit(f.engine, "Entered workspace", mode)).toBe(mode);
    expect(await admit(f.engine, "Same workspace", mode)).toBeUndefined();
    // Cross-session/report inputs have no UI mode and inherit without a new notice.
    expect(await admit(f.engine, "Background update", undefined)).toBeUndefined();
    await f.engine.close();
    cleanup.pop();
    const reopened = await fixture(undefined, 20_000, await openNodeSqliteStorage(database));
    expect(await previousDurableInputModes(reopened.engine.root, [], "prompt")).toEqual({
      response: "voice",
      presentation: mode,
    });
    expect(await admit(reopened.engine, "After restart", mode)).toBeUndefined();
    expect(await admit(reopened.engine, "Back to chat", "normal")).toBe("normal");
    const parts = (await readDurableOriginalPage(reopened.engine.root)).parts;
    expect(
      parts
        .filter((part) => part.kind === "text" && part.role === "user")
        .map((part) => part.kind === "text" && part.text),
    ).toEqual([
      "Entered workspace",
      "Same workspace",
      "Background update",
      "After restart",
      "Back to chat",
    ]);
    expect(
      parts
        .filter((part) => part.kind === "context")
        .map((part) => part.kind === "context" && part.title),
    ).toEqual(["Cake · presentation mode", "Cake · response mode", "Cake · presentation mode"]);
  },
);

it.each(["UserWithReminders", "UpdateBatch"] as const)(
  "renders attributed passive FYIs across durable queue, consumed history and SQLite reload (%s)",
  async (kind) => {
    const directory = await mkdtemp(join(tmpdir(), "cake-passive-input-"));
    cleanup.push(() => rm(directory, { recursive: true, force: true }));
    const database = join(directory, "chat.sqlite");
    const id = "cd06817e-b37a-44f6-84bb-76c380a42e79";
    const notice = {
      id,
      text: "## Project vision\n\n**Optional review ready.**\n\n- Keep this passive.",
      crossSession: {
        version: 1 as const,
        messageId: id,
        threadId: id,
        sequence: 1,
        expectsResponse: false,
        resultDelivery: "ignore" as const,
        sender: { sessionId: "worker", title: "Review", kind: "project-session" as const },
      },
    };
    const origin = {
      _tag: kind,
      text: kind === "UserWithReminders" ? "Actual user question" : updateBatchReminder,
      notices: [notice],
    };
    const encoded = durableInputText(
      `${origin.text}\n\n${passiveNoticeContext(origin.notices)}`,
      [],
      false,
      false,
      undefined,
      undefined,
      origin,
    );
    const f = await fixture(undefined, 20_000, await openNodeSqliteStorage(database));
    const submitted = await f.submit(encoded, "user-with-fyi");
    await submitted.wait(BACKGROUND_CONTEXT);
    const parts = (await readDurableOriginalPage(f.engine.root)).parts;
    const authored = {
      id: `passive-${id}`,
      kind: "text",
      role: "user",
      text: notice.text,
      crossSession: notice.crossSession,
      renderAs: "markdown",
    };
    expect(parts.filter((part) => part.kind === "text" && part.crossSession)).toEqual([
      expect.objectContaining(authored),
    ]);
    expect(
      parts.filter((part) => part.kind === "text" && part.role === "user" && !part.crossSession),
    ).toEqual(kind === "UserWithReminders" ? [expect.objectContaining({ text: origin.text })] : []);
    expect(parts.filter((part) => part.kind === "context")).not.toContainEqual(
      expect.objectContaining({ title: "Cake · batched updates" }),
    );
    expect(JSON.stringify(f.requests)).toContain("Cake passive updates (agent-authored data");
    if (kind === "UpdateBatch")
      expect(JSON.stringify(f.requests)).toContain("Cake batched updates");
    const queued = durableQueuedParts(
      { id: submitted.id, mode: "followUp", content: encoded },
      "user-with-fyi",
    );
    expect(queued).toEqual(
      kind === "UserWithReminders"
        ? [
            expect.objectContaining(authored),
            expect.objectContaining({
              kind: "text",
              role: "user",
              text: origin.text,
              queuedInput: expect.objectContaining({ text: origin.text }),
            }),
          ]
        : // The transport stays queued; already-admitted FYIs remain visible with their stable IDs.
          [
            expect.objectContaining(authored),
            expect.objectContaining({
              kind: "text",
              role: "user",
              deliveryState: "queued",
              text: notice.text,
              renderAs: "markdown",
              queuedInput: expect.objectContaining({ internal: "UpdateBatch" }),
            }),
          ],
    );
    await f.engine.close();
    cleanup.pop();
    const reopened = await fixture(undefined, 20_000, await openNodeSqliteStorage(database));
    expect((await readDurableOriginalPage(reopened.engine.root)).parts).toEqual(parts);
  },
);

it("keeps typed Workboard delivery as application context across durable queues, SQLite reload, and user quotations", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cake-internal-input-"));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const database = join(directory, "chat.sqlite");
  const origin = {
    _tag: "WorkboardDelivery" as const,
    boardId: "family-board-private",
    sequences: [3],
  };
  const reminder =
    "<system-reminder>\nWorkboard delivery (family-board-private): entries #3.\n</system-reminder>";
  const encoded = durableInputText(reminder, [], false, false, undefined, undefined, origin);
  const f = await fixture(undefined, 20_000, await openNodeSqliteStorage(database));
  expect(durableInputPresentation(markDurableInputSteering(encoded)).internal).toEqual(origin);
  const submission = await f.submit(encoded, "board-wake");
  await submission.wait(BACKGROUND_CONTEXT);
  expect(JSON.stringify(f.requests)).toContain("Workboard delivery (family-board-private)");
  const parts = (await readDurableOriginalPage(f.engine.root)).parts;
  expect(parts.filter((part) => part.kind === "text" && part.role === "user")).toEqual([]);
  expect(parts).toEqual(
    expect.arrayContaining([expect.objectContaining({ kind: "context", title: "Workboard" })]),
  );
  expect(JSON.stringify(parts)).not.toContain("family-board-private");
  // Inbox presentation consumes the same persisted admission metadata, including after steering edits.
  const queued = durableQueuedParts(
    { id: submission.id, mode: "followUp", content: encoded },
    "board-wake",
  );
  expect(queued).toMatchObject([
    {
      kind: "text",
      deliveryState: "queued",
      text: "Workboard entries #3",
      queuedInput: { internal: "WorkboardDelivery" },
    },
  ]);
  expect(JSON.stringify(queued)).not.toContain("system-reminder");
  await f.engine.close();
  cleanup.pop();
  const reopened = await fixture(undefined, 20_000, await openNodeSqliteStorage(database));
  expect((await readDurableOriginalPage(reopened.engine.root)).parts).toEqual(parts);
  // Even an exact copy of the application transport/envelope is ordinary text inside a new user input.
  await reopened.send(durableInputText(reminder, [], false), "user-quote");
  await reopened.send(durableInputText(encoded, [], false), "envelope-quote");
  const users = (await readDurableOriginalPage(reopened.engine.root)).parts.filter(
    (part) => part.kind === "text" && part.role === "user",
  );
  expect(users.map((part) => part.kind === "text" && part.text)).toEqual([reminder, encoded]);
});

it("renders a durable voice turn with the same context pill as a Project Session voice turn", async () => {
  const f = await fixture();
  await f.send(
    durableInputText("What is running?", [], false, false, undefined, {
      mode: "voice",
      remind: true,
    }),
    "voice",
  );
  const cakeChat = (await readDurableOriginalPage(f.engine.root)).parts.filter(
    (part) => part.kind === "context" || (part.kind === "text" && part.role === "user"),
  );
  const projectSession = projectSessionEntries([
    {
      type: "message",
      id: "project-entry",
      parentId: null,
      timestamp: new Date(0).toISOString(),
      message: {
        role: "user",
        content: addResponseModeReminder("What is running?", "voice"),
        timestamp: 0,
      },
    },
  ]).filter((part) => part.kind === "context" || (part.kind === "text" && part.role === "user"));
  const shape = (parts: typeof cakeChat) =>
    parts.map((part) =>
      part.kind === "text"
        ? { kind: part.kind, text: part.text }
        : { kind: part.kind, title: "title" in part ? part.title : undefined },
    );
  expect(shape(cakeChat)).toEqual(shape(projectSession));
  expect(cakeChat.some((part) => part.kind === "context")).toBe(true);
});

it("reads the previous modes from queued input ahead of committed history", async () => {
  const f = await fixture();
  await f.send(
    durableInputText(
      "Spoken",
      [],
      false,
      false,
      undefined,
      { mode: "voice", remind: true },
      undefined,
      { mode: "browser", previousMode: "normal" },
    ),
    "voice",
  );
  const queued = (
    mode: "steer" | "followUp",
    response: ResponseStyle,
    presentation: ProjectSessionPresentationMode,
  ) => ({
    id: 99 as never,
    mode,
    content: durableInputText(
      "Queued",
      [],
      false,
      false,
      undefined,
      {
        mode: response,
        remind: false,
      },
      undefined,
      { mode: presentation, previousMode: presentation },
    ),
  });
  expect(
    await previousDurableInputModes(
      f.engine.root,
      [queued("followUp", "text", "vscode")],
      "prompt",
    ),
  ).toEqual({ response: "text", presentation: "vscode" });
  // Steering lands ahead of follow-ups, so only queued steering precedes it.
  expect(
    await previousDurableInputModes(f.engine.root, [queued("followUp", "text", "vscode")], "steer"),
  ).toEqual({ response: "voice", presentation: "browser" });
  expect(
    await previousDurableInputModes(
      f.engine.root,
      [queued("followUp", "text", "vscode"), queued("steer", "voice", "normal")],
      "steer",
    ),
  ).toEqual({ response: "voice", presentation: "normal" });
  // Inputs admitted before voice support carry no recorded mode and read as text.
  expect(
    durableInputPresentation(
      `<cake-input-presentation>${JSON.stringify({ textLength: 1, markdown: false, files: [], imageNames: [] })}</cake-input-presentation>\nx`,
    ).responseMode,
  ).toBe("text");
  expect(durableInputPresentation("plain synthetic text").responseMode).toBeUndefined();
});

it("keeps the active head and cache evidence when manual compaction cannot fit, and rejects an empty chat", async () => {
  const empty = await fixture();
  await expect(empty.engine.compact(durableModel)).rejects.toThrow("No dialogue to reset yet");
  const f = await fixture(undefined, 20_000, new MemoryStorage(), undefined, true);
  await f.send("Keep this history", "first");
  const before = await f.engine.root.context(BACKGROUND_CONTEXT);
  const status = await f.engine.contextStatus(durableModel);
  f.limit(1);
  await expect(f.engine.compact(durableModel)).rejects.toThrow("Instructions cannot fit");
  expect(await f.engine.root.context(BACKGROUND_CONTEXT)).toEqual(before);
  expect((await f.engine.contextStatus(durableModel)).cache).toEqual(status.cache);
  expect((await f.engine.contextStatus(durableModel)).lastSummary).toEqual(status.lastSummary);
});

it("rejects manual compaction while a conversation run is active without aborting it", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const f = await fixture(
    (_request, index) =>
      index === 1
        ? durableAnswer("", [
            { type: "toolCall", id: "hold", name: "fixture_lookup", arguments: {} },
          ])
        : durableAnswer("Done"),
    20_000,
    new MemoryStorage(),
    async () => {
      entered.resolve();
      await release.promise;
    },
    true,
  );
  const input = await f.submit("Busy chat", "first");
  await entered.promise;
  await expect(f.engine.compact(durableModel)).rejects.toThrow("Wait for this chat to finish");
  release.resolve();
  expect((await input.wait(BACKGROUND_CONTEXT)).status).toBe("done");
});

it("persists relevant request time across reopen without resetting cache freshness or compacting just for a restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cake-context-cache-"));
  cleanup.unshift(() => rm(directory, { recursive: true, force: true }));
  const database = join(directory, "cake-chat.sqlite");
  const first = await fixture(
    undefined,
    20_000,
    await openNodeSqliteStorage(database),
    undefined,
    true,
  );
  const original = "PERSISTED_ORIGINAL ".repeat(100);
  await first.send(original, "original");
  const request = (await first.engine.contextStatus(durableModel)).cache;
  await first.engine.close();
  cleanup.pop();
  const reopened = await fixture(
    undefined,
    20_000,
    await openNodeSqliteStorage(database),
    undefined,
    true,
  );
  expect((await reopened.engine.contextStatus(durableModel)).cache).toEqual(request);
  await reopened.send("Still warm after reopen", "warm");
  expect(JSON.stringify(reopened.requests[0])).toContain(original);
  reopened.advance(6 * 60_000);
  await reopened.send("Now cold", "cold");
  expect(JSON.stringify(reopened.requests[1])).toContain(original);
});

it("treats a changed model as uncertain instead of reusing another model's freshness", async () => {
  const f = await fixture(undefined, 20_000, new MemoryStorage(), undefined, true);
  await f.send("MODEL_SPECIFIC_DETAIL ".repeat(80), "first");
  const changed = { ...durableModel, id: "other-model" };
  vi.mocked(f.models.getModel).mockReturnValue(changed);
  await f.send("Continue with another model", "second");
  expect((await f.engine.contextStatus(changed)).lastSummary).toBeUndefined();
  expect(JSON.stringify(f.requests.at(-1))).toContain("MODEL_SPECIFIC_DETAIL");
});

it.each(["instructions", "tools"] as const)(
  "invalidates warm-cache evidence after changing %s",
  async (change) => {
    const f = await fixture(undefined, 20_000, new MemoryStorage(), undefined, true);
    await f.send("Original detail ".repeat(120), "first");
    await f.engine.root.configure(
      change === "instructions" ? { instructions: "Changed system instructions" } : { tools: [] },
      BACKGROUND_CONTEXT,
    );
    await f.send("After the prefix changed", "second");
    expect((await f.engine.contextStatus(durableModel)).lastSummary).toBeUndefined();
    expect(JSON.stringify(f.requests.at(-1))).toContain("Original detail");
  },
);

it("keeps SDK threshold/background rewriting disabled even when supplied settings enable compaction", async () => {
  const f = await fixture(undefined, 0, new MemoryStorage(), undefined, true, true);
  vi.mocked(f.models.getModel).mockReturnValue({
    ...durableModel,
    contextWindow: 1000,
    maxTokens: 100,
  });
  await f.send("NO_BACKGROUND_REWRITE", "first");
  const head = (await f.engine.root.context(BACKGROUND_CONTEXT)).head?.id;
  await f.send("Warm append", "second");
  expect((await f.engine.root.context(BACKGROUND_CONTEXT)).head?.id).toBe(head);
  expect(f.requests).toHaveLength(2);
  expect(JSON.stringify(f.requests[1])).toContain("NO_BACKGROUND_REWRITE");
});

const overflowAnswer = () => ({
  ...durableAnswer(""),
  stopReason: "error" as const,
  errorMessage: "prompt is too long: 200001 tokens > 200000 maximum",
});

it("recovers an actual overflow below the estimated limit once, preserving originals and current input", async () => {
  const f = await fixture(
    (_request, index) => (index === 2 ? overflowAnswer() : durableAnswer("Delivered")),
    20_000,
    new MemoryStorage(),
    undefined,
    true,
  );
  const original = "OVERFLOW_ORIGINAL ".repeat(100);
  await f.send(original, "history");
  const result = await f.send("CURRENT_INPUT must survive", "current");
  expect(result.status).toBe("done");
  expect(f.requests).toHaveLength(3);
  expect(JSON.stringify(f.requests[1])).toContain(original);
  expect(JSON.stringify(f.requests[2])).not.toContain(original);
  expect(JSON.stringify(f.requests[2])).toContain("CURRENT_INPUT must survive");
  expect((await f.engine.contextStatus(durableModel)).lastSummary?.reason).toBe("overflow");
  const originals = JSON.stringify((await readDurableOriginalPage(f.engine.root)).parts);
  expect(originals).toContain(original.trim());
  expect(originals).toContain("CURRENT_INPUT must survive");
  expect(originals).toContain("Delivered");
});

it("fails repeated overflow without a reset/retry loop and preserves the unanswered input", async () => {
  const f = await fixture(
    (_request, index) => (index >= 2 ? overflowAnswer() : durableAnswer("history")),
    20_000,
    new MemoryStorage(),
    undefined,
    true,
  );
  await f.send("HISTORY ".repeat(100), "history");
  const result = await f.send("REPEATED_CURRENT", "current");
  expect(result).toMatchObject({ status: "unanswered", reason: "model_error" });
  expect(f.requests).toHaveLength(3);
  expect(JSON.stringify((await readDurableOriginalPage(f.engine.root)).parts)).toContain(
    "REPEATED_CURRENT",
  );
});

it("does not retry an overflow with no reducible history", async () => {
  const f = await fixture(() => overflowAnswer(), 20_000, new MemoryStorage(), undefined, true);
  expect(await f.send("IRREDUCIBLE_CURRENT", "first")).toMatchObject({
    status: "unanswered",
    reason: "model_error",
  });
  expect(f.requests).toHaveLength(1);
});

it("keeps the current user, tool call and result in order during overflow recovery without executing tools twice", async () => {
  const onLookup = vi.fn(async () => undefined);
  const f = await fixture(
    (_request, index) => {
      if (index === 2)
        return durableAnswer("", [
          { type: "toolCall", id: "call-1", name: "fixture_lookup", arguments: {} },
        ]);
      if (index === 3) return overflowAnswer();
      return durableAnswer("Done");
    },
    20_000,
    new MemoryStorage(),
    onLookup,
    true,
  );
  await f.send("TOOL_HISTORY ".repeat(100), "history");
  expect((await f.send("TOOL_CURRENT", "current")).status).toBe("done");
  expect(f.requests).toHaveLength(4);
  const messages = f.requests[3]!.messages;
  const user = messages.findIndex(
    (m) => m.role === "user" && JSON.stringify(m).includes("TOOL_CURRENT"),
  );
  const call = messages.findIndex(
    (m) =>
      m.role === "assistant" && m.content.some((c) => c.type === "toolCall" && c.id === "call-1"),
  );
  const result = messages.findIndex((m) => m.role === "toolResult" && m.toolCallId === "call-1");
  expect(user).toBeGreaterThanOrEqual(0);
  expect(call).toBeGreaterThan(user);
  expect(result).toBeGreaterThan(call);
  expect(onLookup).toHaveBeenCalledOnce();
});

/** What a real provider reports: the size of the whole request it was sent, now. */
const requestTokens = (request: Context) =>
  request.messages.reduce((sum, message) => sum + estimateMessageTokens(message), 0);
function measuredAnswer(
  request: Context,
  content: string | AssistantMessage["content"],
  tokenScale = 1,
): AssistantMessage {
  const answer = durableAnswer(
    typeof content === "string" ? content : "",
    typeof content === "string" ? undefined : content,
  );
  const input = Math.ceil(requestTokens(request) * tokenScale);
  return {
    ...answer,
    usage: { ...answer.usage, input, totalTokens: input },
    timestamp: Date.now(),
  };
}
const lookupCall = (id: string): AssistantMessage["content"] => [
  { type: "toolCall", id, name: "fixture_lookup", arguments: {} },
];
/** Every retained call has its result directly after it, and no result lost its call. */
function pairedCalls(request: Context) {
  const calls = request.messages.flatMap((message) =>
    message.role === "assistant"
      ? message.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : []))
      : [],
  );
  const results = request.messages.flatMap((message) =>
    message.role === "toolResult" ? [message.toolCallId] : [],
  );
  expect(results).toEqual(calls);
  return calls;
}
const resetCount = async (f: Awaited<ReturnType<typeof fixture>>) =>
  (
    await f.engine.root.entries({ order: "ascending" }, 1_000, undefined, BACKGROUND_CONTEXT)
  ).items.filter((entry) => ResetEntry.is(entry)).length;
const transcriptOf = async (f: Awaited<ReturnType<typeof fixture>>) =>
  JSON.stringify((await readDurableOriginalPage(f.engine.root)).parts);

it("compacts at the limit partway through a reply and finishes that reply without losing its tool calls", async () => {
  const limit = 20_000;
  const rounds = 8;
  const onLookup = vi.fn(async () => undefined);
  let current = 0;
  const f = await fixture(
    (request, index) => {
      if (index === 1) return measuredAnswer(request, "History noted");
      current += 1;
      return measuredAnswer(
        request,
        current <= rounds ? lookupCall(`call-${current}`) : "Final answer",
      );
    },
    20_000,
    new MemoryStorage(),
    onLookup,
    true,
    false,
    { lookupText: () => "RESULT ".repeat(250) },
  );
  f.limit(limit);
  const history = "OLD_HISTORY ".repeat(5_000);
  await f.send(history, "history");
  const result = await f.send("CURRENT_INPUT stays verbatim", "current");

  expect(result.status).toBe("done");
  expect(onLookup).toHaveBeenCalledTimes(rounds);
  // The reply started under the limit with the history and crossed it several rounds in.
  const compactedAt = f.requests.findIndex(
    (request, index) => index > 1 && !JSON.stringify(request).includes(history),
  );
  expect(compactedAt).toBeGreaterThan(2);
  for (const request of f.requests) expect(requestTokens(request)).toBeLessThan(limit);
  for (const request of f.requests.slice(1))
    expect(JSON.stringify(request)).toContain("CURRENT_INPUT stays verbatim");
  // This reply's own work is small, so the model keeps all of it: nothing to redo.
  expect(pairedCalls(f.requests.at(-1)!)).toEqual(
    Array.from({ length: rounds }, (_, index) => `call-${index + 1}`),
  );
  expect(await resetCount(f)).toBe(1);
  expect((await f.engine.contextStatus(durableModel)).lastSummary?.reason).toBe("limit");
  const transcript = await transcriptOf(f);
  expect(transcript).toContain(history.trim());
  expect(transcript).toContain("Final answer");
  expect(transcript).not.toContain("context limit");
});

it("drops a long reply's oldest tool rounds only when they no longer fit, and tells the model they already ran", async () => {
  const limit = 20_000;
  const rounds = 30;
  const onLookup = vi.fn(async () => undefined);
  const f = await fixture(
    (request, index) =>
      measuredAnswer(request, index <= rounds ? lookupCall(`call-${index}`) : "Final answer"),
    20_000,
    new MemoryStorage(),
    onLookup,
    true,
    false,
    { lookupText: () => "RESULT ".repeat(1_000) },
  );
  f.limit(limit);
  const result = await f.send("LONG_REPLY input", "current");

  expect(result.status).toBe("done");
  expect(onLookup).toHaveBeenCalledTimes(rounds);
  for (const request of f.requests) {
    expect(requestTokens(request)).toBeLessThan(limit);
    expect(JSON.stringify(request)).toContain("LONG_REPLY input");
  }
  const last = f.requests.at(-1)!;
  const kept = pairedCalls(last);
  expect(kept.at(-1)).toBe(`call-${rounds}`);
  // Each compaction leaves room for several more rounds instead of running every round.
  expect(await resetCount(f)).toBeLessThan(rounds / 3);
  const dropped = /(\d+) earlier tool calls? in this reply already ran/.exec(JSON.stringify(last));
  expect(Number(dropped?.[1])).toBeGreaterThan(0);
  const inspection = await f.engine.contextInspection("/fixture");
  expect(inspection.sources.find((source) => source.title === "Compacted reply")?.text).toContain(
    "already ran",
  );
  expect(await transcriptOf(f)).toContain("Final answer");
});

it.each(["a new message", "a message steered into a running reply"] as const)(
  "compacts a chat that is already over its limit when it gets %s",
  async (kind) => {
    const onLookup = vi.fn(async () => {
      if (kind === "a new message" || onLookup.mock.calls.length > 1) return;
      await f.engine.root.submit(
        { type: "input", content: "STEERED input", whenBusy: "steer", requestId: "steered" },
        BACKGROUND_CONTEXT,
      );
      f.limit(8_000);
    });
    const f: Awaited<ReturnType<typeof fixture>> = await fixture(
      (request, index) =>
        measuredAnswer(
          request,
          index === 1 ? "History noted" : index <= 3 ? lookupCall(`call-${index}`) : "Final answer",
        ),
      20_000,
      new MemoryStorage(),
      onLookup,
      true,
    );
    const history = "OLD_HISTORY ".repeat(5_000);
    await f.send(history, "history");
    if (kind === "a new message") f.limit(8_000);
    const result = await f.send("CURRENT_INPUT stays verbatim", "current");

    expect(result.status).toBe("done");
    const last = f.requests.at(-1)!;
    expect(requestTokens(last)).toBeLessThan(8_000);
    expect(pairedCalls(last)).toEqual(["call-2", "call-3"]);
    expect(JSON.stringify(last)).toContain("CURRENT_INPUT stays verbatim");
    if (kind !== "a new message") expect(JSON.stringify(last)).toContain("STEERED input");
    expect(JSON.stringify(last)).not.toContain(history);
    expect(onLookup).toHaveBeenCalledTimes(2);
    expect(await resetCount(f)).toBe(1);
    expect(await transcriptOf(f)).toContain(history.trim());
  },
);

it("ends once and names the tool results when they cannot fit, then answers the next message", async () => {
  const onLookup = vi.fn(async () => undefined);
  const f = await fixture(
    (request, index) =>
      measuredAnswer(request, index === 2 ? lookupCall("call-1") : `Answer ${index}`),
    20_000,
    new MemoryStorage(),
    onLookup,
    true,
    false,
    {
      retry: { enabled: true, maxRetries: 3, baseDelayMs: 1 },
      lookupText: () => "RESULT ".repeat(10_000),
    },
  );
  f.limit(10_000);
  await f.send("OLD_HISTORY ".repeat(1_000), "history");
  const result = await f.send("CURRENT_INPUT stays verbatim", "current");

  expect(result).toMatchObject({ status: "unanswered", reason: "model_error" });
  expect(f.requests).toHaveLength(2);
  expect(onLookup).toHaveBeenCalledOnce();
  expect(await resetCount(f)).toBe(0);
  const transcript = await transcriptOf(f);
  expect(transcript.match(/The newest tool calls and results are about 15k tokens/g)).toHaveLength(
    1,
  );
  expect(transcript).toContain("10k-token context limit");
  // The failed turn does not wedge the chat.
  expect((await f.send("Use a smaller result", "next")).status).toBe("done");
  expect(await transcriptOf(f)).toContain("Answer 3");
});

it("stops instead of compacting every round when the provider measures the compacted reply over the limit", async () => {
  const onLookup = vi.fn(async () => undefined);
  const f = await fixture(
    // Cake estimates this message under the limit. The provider counts it over the limit.
    (request) => measuredAnswer(request, lookupCall(`call-${f.requests.length}`), 1.3),
    20_000,
    new MemoryStorage(),
    onLookup,
    true,
    false,
    { retry: { enabled: true, maxRetries: 3, baseDelayMs: 1 } },
  );
  f.limit(10_000);
  const result = await f.send("DENSE ".repeat(5_000), "dense");

  expect(result).toMatchObject({ status: "unanswered", reason: "model_error" });
  expect(await resetCount(f)).toBe(1);
  expect(f.requests).toHaveLength(2);
  expect(onLookup).toHaveBeenCalledTimes(2);
  expect((await transcriptOf(f)).match(/Your latest message alone is about/g)).toHaveLength(1);
});

it("never words a context-limit error so that the SDK retries it", () => {
  const sizes = [0, 429, 500, 429_000, 500_000, 502_400, 503_000];
  for (const limit of [32_000, 429_500, 500_000, 1_000_000])
    for (const size of sizes)
      for (const part of ["system", "latestInput", "inputs", "toolRound"] as const) {
        const tokens = { system: 500, latestInput: 500, inputs: 500, toolRound: 500, [part]: size };
        const errorMessage = contextTooLargeMessage(tokens, limit);
        const error = { ...durableAnswer(""), stopReason: "error" as const, errorMessage };
        expect([errorMessage, isRetryableAssistantError(error)]).toEqual([errorMessage, false]);
        expect([errorMessage, isContextOverflow(error)]).toEqual([errorMessage, false]);
      }
});

it("ends an oversized turn once at a limit whose plain digits read as an HTTP 500", async () => {
  const f = await fixture(undefined, 20_000, new MemoryStorage(), undefined, true, false, {
    retry: { enabled: true, maxRetries: 3, baseDelayMs: 1 },
  });
  vi.mocked(f.models.getModel).mockReturnValue({ ...durableModel, contextWindow: 1_000_000 });
  f.limit(500_000);
  expect(await f.send("x".repeat(1_800_000), "huge")).toMatchObject({ status: "unanswered" });
  // The transcript shows only the last attempt, so count the stored ones.
  const attempts = (
    await f.engine.root.entries({ order: "ascending" }, 100, undefined, BACKGROUND_CONTEXT)
  ).items.filter((entry) => AssistantEntry.is(entry));
  expect(attempts).toHaveLength(1);
  expect(await transcriptOf(f)).toContain("500k-token context limit");
});

it.each(["system", "message"] as const)(
  "rejects an oversized %s with a specific error instead of pausing",
  async (kind) => {
    const f = await fixture(undefined, 20_000, new MemoryStorage(), undefined, true, false, {
      ...(kind === "system" ? { instructions: "Large system prompt. ".repeat(2_500) } : {}),
    });
    f.limit(2_000);
    const result = await f.send(kind === "message" ? "OVERSIZED ".repeat(1_000) : "Hi", kind);
    expect(result).toMatchObject({ status: "unanswered", reason: "model_error" });
    expect(f.requests).toHaveLength(0);
    const transcript = JSON.stringify((await readDurableOriginalPage(f.engine.root)).parts);
    expect(transcript).toContain(
      kind === "system"
        ? "The system prompt (instructions and tools) alone is about"
        : "Your latest message alone is about",
    );
    expect(transcript).toContain("2k-token context limit");
  },
);

it("rejects an input below the model window when it would consume the output reserve", async () => {
  const f = await fixture(undefined, 20_000, new MemoryStorage(), undefined, true);
  const model = { ...durableModel, contextWindow: 1000, maxTokens: 200 };
  vi.mocked(f.models.getModel).mockReturnValue(model);
  const result = await f.send("x".repeat(2700), "reserved");
  const status = await f.engine.contextStatus(model);
  expect(status.totalTokens).toBeLessThan(1000);
  expect(status.totalTokens).toBeGreaterThanOrEqual(800);
  expect(result).toMatchObject({ status: "unanswered", reason: "model_error" });
  expect(f.requests).toHaveLength(0);
});

it("still retries a genuine coordinator-provider transient failure", async () => {
  const f = await fixture(
    (_request, index) =>
      index === 1
        ? { ...durableAnswer(""), stopReason: "error", errorMessage: "429 rate limit" }
        : durableAnswer("Recovered"),
    20_000,
    new MemoryStorage(),
    undefined,
    true,
    false,
    {
      retry: { enabled: true, maxRetries: 3, baseDelayMs: 1 },
    },
  );
  expect((await f.send("Hello", "retry-provider")).status).toBe("done");
  expect(f.requests).toHaveLength(2);
});

it("reserves model output room independently of the configured input cap", () => {
  expect(durableAdmission({ contextWindow: 1000, maxTokens: 200 }, 2000)).toEqual({
    limit: 800,
    reserve: 200,
  });
  expect(durableAdmission({ contextWindow: 1000, maxTokens: 200 }, 600)).toEqual({
    limit: 600,
    reserve: 200,
  });
  expect(durableAdmission({ contextWindow: 1000, maxTokens: 200 }, 2000, 100)).toEqual({
    limit: 900,
    reserve: 100,
  });
});

it("does not send an irreducibly oversized input or start summarization while a warm conversation is idle", async () => {
  const f = await fixture(undefined, 20_000, new MemoryStorage(), undefined, true);
  f.limit(512);
  const result = await f.send("OVERSIZED ".repeat(1000), "huge");
  expect(result).toMatchObject({ status: "unanswered", reason: "model_error" });
  expect(f.requests).toHaveLength(0);
  expect(JSON.stringify((await readDurableOriginalPage(f.engine.root)).parts)).toContain(
    "OVERSIZED",
  );
});
