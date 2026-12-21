import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  Harness,
  createRegistry,
  defineExtension,
  defineTool,
  AssistantEntry,
  type Conversation,
  type EntryId,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { expect, it, vi } from "vitest";
import { Type } from "typebox";
import type { UiPart } from "../../../../src/contracts/conversations/session-contract";
import { cakeChatSideChatSessionId } from "../../../../src/contracts/cake-chats/cake-chat-identity";
import { defaultCakeChatPreferences } from "../../../../src/contracts/cake-chats/cake-chat-preferences";
import type { ProjectTodo } from "../../../../src/contracts/projects/project-todos";
import { projectChatSessionId } from "../../../../src/domain/cake-chats/cakeChatLocations";
import { todoMessageMatches } from "../../../../src/renderer/lib/todo-message-matches";
import { observeDurableAnswerReceipts } from "../../../../src/services/pi-durable/durable-answer-receipts";
import {
  readDurableOriginalPage,
  readTaskRanges,
} from "../../../../src/services/pi-durable/durable-chat-history";
import { createDurableCakeChatRuntime } from "../../../../src/services/pi-durable/durable-chat-runtime";
import { TaskAttributionDoc } from "../../../../src/services/pi-durable/durable-task-attribution";
import { readSharedTodoEvidence } from "../../../../src/services/pi-durable/durable-shared-todo";
import { durableAnswer, durableModels } from "../../../fixtures/durable-chat";

const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";
const todo = (id: string): ProjectTodo => ({
  id,
  title: id === A ? "Task A" : "Task B",
  description: "",
  status: "",
  state: "open",
  revision: 0,
  associations: [],
});

it("recovers legacy Focus from more than 200 Pi admissions across pages and reopen without rescanning", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cake-answer-receipts-"));
  const agentDir = join(directory, "agent");
  await mkdir(agentDir);
  const sessionId = projectChatSessionId(directory);
  const focus = (parts: readonly UiPart[], id: string, owner = sessionId) =>
    parts.flatMap((part) =>
      part.kind === "text" && part.role === "assistant" && todoMessageMatches(part, owner, todo(id))
        ? [part.text]
        : [],
    );
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const barrier = defineTool({
    name: "hold",
    description: "Hold the tool boundary for an actual steer",
    parameters: Type.Object({}),
    async execute() {
      started.resolve();
      await release.promise;
      return {};
    },
  });
  const registry = createRegistry();
  registry.install(defineExtension({ name: "fixture", tools: [barrier] }));
  const { models } = durableModels((request) => {
    const input = request.messages.findLast((message) => message.role === "user")?.content;
    const text =
      typeof input === "string" ? input : input?.find((block) => block.type === "text")?.text;
    return text === "Mixed A"
      ? durableAnswer("", [{ type: "toolCall", name: "hold", id: "hold", arguments: {} }])
      : { ...durableAnswer(`Reply to ${text}`), timestamp: request.messages.length };
  });
  const owner = async (conversation: Conversation, entry: EntryId, todoId: string) => {
    await conversation.commit(async (tx) => {
      const doc = await tx.doc(TaskAttributionDoc, conversation.id);
      doc.inputs[String(entry)] = { pending: false, todoId };
    }, context);
  };
  try {
    const storage = await openNodeSqliteStorage(join(directory, "coordinator.sqlite"));
    const harness = await Harness.open(
      storage,
      { models, registry, settings: { compaction: { enabled: false }, contextRetentionMs: 0 } },
      context,
    );
    let sideId: string;
    try {
      const root = await harness.root(context, {
        agent: { model: { provider: "fixture", modelId: "fixture" }, tools: [barrier] },
      });
      const submit = (
        text: string,
        conversation = root,
        whenBusy: "followUp" | "steer" = "followUp",
      ) => conversation.submit({ type: "input", content: text, whenBusy }, context);
      const settled = async (input: Awaited<ReturnType<typeof submit>>) => {
        const result = await input.wait(context);
        if (result.status !== "done" || result.type !== "input")
          throw new Error("Input did not settle with an answer");
        return result;
      };
      const send = async (text: string, conversation = root) =>
        settled(await submit(text, conversation));
      for (let i = 1; i <= 198; i++) await send(`Unrelated before ${i}`);
      const early = await send("A1");
      await owner(root, early.entry, A);
      const mixedA = await submit("Mixed A");
      await started.promise;
      const mixedB = await submit("Mixed B", root, "steer");
      release.resolve();
      const [first, second] = await Promise.all([settled(mixedA), settled(mixedB)]);
      expect(first.answer).toBe(second.answer);
      await owner(root, first.entry, A);
      await owner(root, second.entry, B);
      for (let i = 1; i <= 103; i++) {
        await send(`Unrelated after ${i}`);
        if (i % 16 === 0) await root.reset(undefined, context);
      }
      const latest = await send("A2");
      await owner(root, latest.entry, A);
      await root.commit(async (tx) => {
        await tx.appendEntry(AssistantEntry, root.id, {
          model: [durableAnswer("Adjacent but unowned")],
        });
      }, context);
      const side = await root.fork(latest.answer, { ownership: { kind: "ownerless" } }, context);
      sideId = cakeChatSideChatSessionId(side.id, sessionId);
      const sideOnly = await send("Side A", side);
      await owner(side, sideOnly.entry, A);
      expect(
        (await harness.snapshot(TaskAttributionDoc, root.id, context))?.generations,
      ).toBeUndefined();
      const shared = await readSharedTodoEvidence(
        harness,
        storage,
        sessionId,
        todo(A),
        new AbortController().signal,
      );
      expect(shared.items.map((item) => item.text)).toEqual([
        "A1",
        "Reply to A1",
        "Mixed A",
        "A2",
        "Reply to A2",
      ]);
      const scan = vi.spyOn(storage, "scanSubmissions");
      const receipts = observeDurableAnswerReceipts(harness, root, storage);
      const page = (cursor?: string) =>
        root.commit(async (tx) => {
          const { attribution, ranges } = await readTaskRanges(
            tx,
            root.id,
            false,
            receipts.inputsFor,
          );
          return readDurableOriginalPage(
            {
              entries: (query, limit, next) =>
                tx.scanEntries({ ...query, conversationId: root.id }, limit, next),
            },
            cursor,
            undefined,
            undefined,
            undefined,
            attribution.inputs,
            undefined,
            undefined,
            true,
            undefined,
            ranges,
          );
        }, context);
      try {
        const recent = await page();
        expect(focus(recent.parts, A)).toEqual(["Reply to A2"]);
        expect(recent.cursor).toBeDefined();
        const earlier = await page(recent.cursor);
        expect(earlier.parts).toContainEqual(
          expect.objectContaining({
            text: "Reply to Mixed B",
            taskFocus: {
              entryId: String(first.answer),
              inputIds: [String(first.entry), String(second.entry)],
            },
          }),
        );
        expect(focus(earlier.parts, A)).toEqual(["Reply to A1"]);
        expect(focus(earlier.parts, B)).toEqual([]);
        expect(scan).toHaveBeenCalledTimes(2);
        // The first page ended on Mixed A; the second receipt was required to reject the claim.
        const firstPage = await scan.mock.results[0]?.value;
        const secondPage = await scan.mock.results[1]?.value;
        expect(firstPage?.items.at(-1)).toMatchObject({ id: first.id });
        expect(secondPage?.items[0]).toMatchObject({ id: second.id });
        const following = await send("A3");
        await owner(root, following.entry, A);
        expect(focus((await page()).parts, A)).toEqual(["Reply to A2", "Reply to A3"]);
        expect(scan).toHaveBeenCalledTimes(2);
      } finally {
        receipts.detach();
      }
    } finally {
      release.resolve();
      await harness.close(context);
      await storage.close(context);
    }

    // Open the actual runtime on the existing database; neither to-do has source links.
    const runtime = await createDurableCakeChatRuntime({
      sessionId,
      sessionDir: directory,
      cwd: directory,
      agentDir,
      projectChatPreferences: defaultCakeChatPreferences,
      coordinator: { operations: () => [] },
      cakeChatTodos: () => [todo(A), todo(B)],
      requestUi: async () => undefined,
      onEvent: () => undefined,
    });
    try {
      const recent = await runtime.snapshot();
      expect(focus(recent.parts, A)).toEqual(["Reply to A2", "Reply to A3"]);
      if (!runtime.history || !recent.historyCursor) throw new Error("Missing earlier history");
      const older = await runtime.history(recent.historyCursor);
      expect(focus(older.parts, A)).toEqual(["Reply to A1"]);
      expect(focus(older.parts, B)).toEqual([]);
      const fork = await runtime.sideChats.open({
        sessionId: sideId,
        sessionDir: directory,
        cwd: directory,
        agentDir,
        requestUi: async () => undefined,
        onEvent: () => undefined,
      });
      try {
        expect(focus((await fork.snapshot()).parts, A, sideId)).toEqual(["Reply to Side A"]);
      } finally {
        await fork.dispose();
      }
    } finally {
      await runtime.dispose();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 45_000);
