import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { SettingsManager } from "@earendil-works/pi-coding-agent";
import {
  Harness,
  MemoryStorage,
  createRegistry,
  type Conversation,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { Schema } from "effect";
import { ConversationHistoryPage } from "../../../../src/contracts/conversations/conversation-data";
import { cakeChatSideChatSessionId } from "../../../../src/contracts/cake-chats/cake-chat-identity";
import { createDurableSideChats } from "../../../../src/services/pi-durable/durable-side-chats";
import { readDurableOriginalPage } from "../../../../src/services/pi-durable/durable-chat-history";
import { durableAnswer, durableModels } from "../../../fixtures/durable-chat";

const context = BACKGROUND_CONTEXT;

it.each(["memory", "sqlite"] as const)(
  "pages %s fork originals across local and parent boundaries, at the exact cutoff",
  async (kind) => {
    const directory = await mkdtemp(join(tmpdir(), "side-chat-pages-"));
    const storage =
      kind === "memory"
        ? new MemoryStorage()
        : await openNodeSqliteStorage(join(directory, "chat.sqlite"));
    const { models } = durableModels();
    const harness = await Harness.open(storage, { models, registry: createRegistry() }, context);
    try {
      const root = await harness.root(context);
      const empty = await readDurableOriginalPage(root);
      expect(empty).toEqual({ parts: [] });
      expect(() => Schema.encodeSync(ConversationHistoryPage)(empty)).not.toThrow();
      const append = (chat: Conversation, prefix: string, count: number) =>
        chat.commit(async (tx) => {
          const entries = [];
          for (let index = 0; index < count; index++)
            entries.push(
              await tx.appendEntry(chat.id, {
                kind: "pi.user",
                model: [{ role: "user", content: `${prefix} ${index}`, timestamp: index + 1 }],
              }),
            );
          return entries;
        }, context);
      const inherited = await append(root, "parent", 650);
      const cutoff = inherited.at(-1);
      if (!cutoff) throw new Error("Missing cutoff");
      const chats = createDurableSideChats({
        harness,
        root,
        storage,
        sessionFile: "/chat.sqlite",
        catalog: { getModel: () => undefined },
        settings: SettingsManager.inMemory(),
        models: () => [],
        fastMode: () => false,
      });
      const side = await root.fork(cutoff.id, { ownership: { kind: "ownerless" } }, context);
      const sessionId = cakeChatSideChatSessionId(side.id);
      await append(root, "LATER PARENT MUST NOT LEAK", 3);
      // Open through the production side-chat adapter; not a duplicate fork reader.
      const runtime = await chats.open({
        sessionId,
        cwd: directory,
        agentDir: directory,
        sessionDir: directory,
        requestUi: async () => undefined,
        onEvent: () => undefined,
      });
      try {
        const initial = await runtime.snapshot();
        expect(initial.parts).toHaveLength(200);
        expect(initial.parts.every((p) => p.originalHistory)).toBe(true);
        expect(initial.historyCursor).toBeDefined();
        await append(side, "side", 230);
        const latest = await runtime.snapshot();
        expect(latest.parts).toHaveLength(200);
        expect(latest.parts.every((p) => !p.originalHistory)).toBe(true);
        if (!runtime.history) throw new Error("Missing history capability");
        let cursor = latest.historyCursor;
        let parts = latest.parts;
        const pages = [];
        while (cursor !== undefined) {
          const page = await runtime.history(cursor);
          expect(() => Schema.encodeSync(ConversationHistoryPage)(page)).not.toThrow();
          expect(page.cursor).not.toBe(cursor);
          pages.push(page);
          parts = [...page.parts, ...parts];
          cursor = page.cursor;
        }
        expect(pages).toHaveLength(4);
        expect(parts.map((p) => (p.kind === "text" ? p.text : p.kind))).toEqual([
          ...Array.from({ length: 650 }, (_, i) => `parent ${i}`),
          ...Array.from({ length: 230 }, (_, i) => `side ${i}`),
        ]);
        expect(new Set(parts.map((p) => p.id)).size).toBe(880);
        expect(parts.filter((p) => p.originalHistory)).toHaveLength(650);
        expect(parts.slice(650).every((p) => !p.originalHistory)).toBe(true);
      } finally {
        await runtime.dispose();
      }
    } finally {
      await harness.close(context);
      await rm(directory, { recursive: true, force: true });
    }
  },
);

it("keeps all 13 completed calls across mixed, hidden and original page boundaries", async () => {
  const { models } = durableModels();
  const harness = await Harness.open(
    new MemoryStorage(),
    { models, registry: createRegistry() },
    context,
  );
  try {
    const root = await harness.root(context);
    const appendDerived = (count: number) =>
      root.commit(async (tx) => {
        for (let i = 0; i < count; i++)
          await tx.appendEntry(root.id, {
            kind: "cake.chat-memory-node/v1",
            data: { text: "DERIVED summary" },
          });
      }, context);
    const entries = vi.fn<Conversation["entries"]>((...args) => root.entries(...args));
    const snapshot = () => readDurableOriginalPage({ entries });
    const tools = Array.from({ length: 13 }, (_, i) => ({
      type: "toolCall" as const,
      id: `call-${i}`,
      name: "fixture",
      arguments: { i },
    }));
    const appendUsers = (count: number, prefix: string) =>
      root.commit(async (tx) => {
        for (let i = 0; i < count; i++)
          await tx.appendEntry(root.id, {
            kind: "pi.user",
            model: [{ role: "user", content: `${prefix} ${i}`, timestamp: i + 1 }],
          });
      }, context);
    await appendUsers(401, "older");
    await appendUsers(1, "run these tools");
    await root.commit(async (tx) => {
      await tx.appendEntry(root.id, { kind: "pi.assistant", model: [durableAnswer("", tools)] });
      for (const call of tools)
        await tx.appendEntry(root.id, {
          kind: "pi.tool-result",
          model: [
            {
              role: "toolResult",
              toolCallId: call.id,
              toolName: call.name,
              content: [{ type: "text", text: `Result ${call.id}` }],
              isError: false,
              timestamp: 2,
            },
          ],
        });
    }, context);
    const beforeSummaries = await snapshot();
    expect(beforeSummaries.parts.filter((part) => part.kind === "tool")).toHaveLength(13);
    expect(beforeSummaries.parts).toContainEqual(
      expect.objectContaining({ text: "run these tools 0" }),
    );
    await appendDerived(398); // one fully hidden raw chunk, then one mixed with originals
    expect(await snapshot()).toEqual(beforeSummaries);
    await root.commit(
      (tx) =>
        tx.appendEntry(root.id, {
          kind: "pi.assistant",
          model: [durableAnswer("Final answer")],
        }),
      context,
    );
    const complete = await snapshot();
    await appendDerived(198); // first raw chunk contains the answer but none of the tool batch
    expect(await snapshot()).toEqual(complete);
    await appendUsers(197, "newer"); // the 200-original edge lands within the result batch
    const latest = await snapshot();
    expect(latest.parts.filter((part) => part.kind === "tool")).toEqual(
      tools.map((call) =>
        expect.objectContaining({
          id: `tool-${call.id}`,
          input: expect.stringContaining(`"i": ${call.arguments.i}`),
          output: `Result ${call.id}`,
          state: "success",
        }),
      ),
    );
    let cursor = latest.cursor;
    let all = latest.parts;
    while (cursor !== undefined) {
      const earlier = await readDurableOriginalPage({ entries }, cursor);
      expect(earlier.cursor).not.toBe(cursor);
      all = [...earlier.parts, ...all];
      cursor = earlier.cursor;
    }
    expect(entries.mock.calls.every(([, limit]) => limit <= 200)).toBe(true);
    expect(new Set(all.map((part) => part.id)).size).toBe(all.length);
    expect(all.flatMap((p) => (p.kind === "text" ? [p.text] : []))).toEqual([
      ...Array.from({ length: 401 }, (_, i) => `older ${i}`),
      "run these tools 0",
      "Final answer",
      ...Array.from({ length: 197 }, (_, i) => `newer ${i}`),
    ]);
    expect(all.filter((part) => part.kind === "tool")).toHaveLength(13);
  } finally {
    await harness.close(context);
  }
});

it("rejects repeated storage cursors instead of hanging in invisible history", async () => {
  const { models } = durableModels();
  const harness = await Harness.open(
    new MemoryStorage(),
    { models, registry: createRegistry() },
    context,
  );
  try {
    const root = await harness.root(context);
    await root.commit(async (tx) => {
      for (let i = 0; i < 201; i++)
        await tx.appendEntry(root.id, {
          kind: "pi.user",
          model: [{ role: "user", content: `input ${i}`, timestamp: i }],
        });
    }, context);
    const page = await root.entries({}, 200, undefined, context);
    expect(page.next).toBeDefined();
    const first = page.items[0];
    if (!first) throw new Error("Missing original");
    const entries = vi.fn<Conversation["entries"]>().mockResolvedValue({
      items: [{ ...first, kind: "invisible.metadata" }],
      next: page.next,
    });
    await expect(readDurableOriginalPage({ entries })).rejects.toThrow(
      "Earlier history did not advance",
    );
    expect(entries).toHaveBeenCalledTimes(2);
  } finally {
    await harness.close(context);
  }
});
