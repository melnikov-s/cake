import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import {
  Harness,
  createRegistry,
  type Conversation,
  type EntryId,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { expect, it } from "vitest";
import {
  CAKE_CHAT_SESSION_ID,
  cakeChatSideChatSessionId,
} from "../../../../src/contracts/cake-chats/cake-chat-identity";
import { messageReference } from "../../../../src/contracts/conversations/message-reference";
import type { ProjectTodo } from "../../../../src/contracts/projects/project-todos";
import { readDurableRoot } from "../../../../src/services/pi-durable/durable-chat-catalog";
import { durableChatDatabase } from "../../../../src/services/pi-durable/durable-chat-location";
import {
  readSharedTodoEvidence,
  readSharedTodoRanges,
} from "../../../../src/services/pi-durable/durable-shared-todo";
import { TaskAttributionDoc } from "../../../../src/services/pi-durable/durable-task-attribution";
import { durableAnswer, durableModels } from "../../../fixtures/durable-chat";

it("reads exact legacy and attributed originals after reset and cold reopen, respecting corrections and Side Chats", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cake-shared-todo-"));
  const signal = new AbortController().signal;
  const sessionId = CAKE_CHAT_SESSION_ID;
  const id = "00000000-0000-4000-8000-000000000001";
  const todo: ProjectTodo = {
    id,
    title: "Shared maintenance",
    description: "",
    status: "",
    state: "open",
    revision: 0,
    associations: [],
  };
  const { models } = durableModels((request) => {
    const content = request.messages.findLast((message) => message.role === "user")?.content;
    return durableAnswer(`Answer: ${String(content)}`);
  });
  try {
    const storage = await openNodeSqliteStorage(durableChatDatabase(directory));
    const harness = await Harness.open(
      storage,
      { models, registry: createRegistry(), settings: { compaction: { enabled: false } } },
      context,
    );
    let linked: ProjectTodo;
    try {
      const root = await harness.root(context, {
        agent: { model: { provider: "fixture", modelId: "fixture" } },
      });
      const send = async (text: string, conversation: Conversation = root) => {
        const result = await (
          await conversation.submit({ type: "input", content: text }, context)
        ).wait(context);
        if (result.status !== "done" || result.type !== "input")
          throw new Error("Fixture did not settle");
        return result;
      };
      const setOwner = (
        conversation: Conversation,
        entry: EntryId,
        todoId: string | null,
        corrected?: boolean,
      ) =>
        conversation.commit(async (tx) => {
          const doc = await tx.doc(TaskAttributionDoc, conversation.id);
          doc.inputs[String(entry)] = { todoId, pending: false, ...(corrected && { corrected }) };
        }, context);
      const old = await send("legacy original cobalt");
      await send("private global unrelated");
      const removed = await send("no longer attributed");
      await setOwner(root, removed.entry, id);
      const accepted = await send("current owned original slate");
      await setOwner(root, accepted.entry, id);
      const side = await root.fork(accepted.answer, { ownership: { kind: "ownerless" } }, context);
      const sideOnly = await send("private side original", side);
      await setOwner(side, sideOnly.entry, id);
      linked = {
        ...todo,
        associations: [
          {
            kind: "source",
            ref: messageReference(sessionId, String(old.entry)),
            title: "explicit legacy input",
          },
          {
            kind: "source",
            ref: messageReference(sessionId, String(removed.answer)),
            title: "stale generated link",
          },
          {
            kind: "source",
            ref: messageReference(
              cakeChatSideChatSessionId(side.id, sessionId),
              String(sideOnly.entry),
            ),
            title: "side link",
          },
        ],
      };
      expect(
        (await readSharedTodoEvidence(harness, storage, sessionId, linked, signal)).items.map(
          (item) => item.text,
        ),
      ).toEqual([
        "legacy original cobalt",
        "Answer: legacy original cobalt",
        "no longer attributed",
        "Answer: no longer attributed",
        "current owned original slate",
        "Answer: current owned original slate",
      ]);
      await setOwner(root, removed.entry, null, true);
      await root.reset(undefined, context);
      const page = await readSharedTodoRanges(
        harness,
        storage,
        sessionId,
        linked,
        signal,
        undefined,
        1,
      );
      expect(page.items.map(({ position }) => position.entryId)).toEqual([accepted.entry]);
      const previous = await readSharedTodoRanges(
        harness,
        storage,
        sessionId,
        linked,
        signal,
        page.items[0]?.position,
        1,
      );
      expect(previous.items.map(({ position }) => position.entryId)).toEqual([old.entry]);
    } finally {
      await harness.close(context);
    }
    const evidence = await readDurableRoot(directory, (session, storage) =>
      readSharedTodoEvidence(session, storage, sessionId, linked, signal),
    );
    expect(evidence?.items.map((item) => item.text)).toEqual([
      "legacy original cobalt",
      "Answer: legacy original cobalt",
      "current owned original slate",
      "Answer: current owned original slate",
    ]);
    expect(
      evidence?.items.every((item) => item.ref.startsWith(`cake://session/${sessionId}?message=`)),
    ).toBe(true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
