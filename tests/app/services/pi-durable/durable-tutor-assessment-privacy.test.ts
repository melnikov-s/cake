import { randomUUID } from "node:crypto";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  AssistantEntry,
  MemoryStorage,
  ToolResultEntry,
  UserEntry,
  createRegistry,
  defineExtension,
  type Conversation,
} from "@earendil-works/pi-durable";
import { afterEach, expect, it, vi } from "vitest";
import { encodeTutorCheckpointTurn } from "../../../../src/contracts/tutor/tutor-checkpoint";
import {
  TUTOR_RECORD_DIAGNOSTIC,
  tutorDiagnosticPrompts,
} from "../../../../src/contracts/tutor/tutor-state";
import { openDurableChatEngine } from "../../../../src/services/pi-durable/durable-chat-engine";
import { readDurableOriginalPage } from "../../../../src/services/pi-durable/durable-chat-history";
import { durableInputText } from "../../../../src/services/pi-durable/durable-input-presentation";
import { markTutorContext, tutorTools } from "../../../../src/services/pi-durable/durable-tutor";
import { openTopicStorage } from "../../../../src/services/tutor/topic-storage";
import { durableAnswer, durableModels } from "../../../fixtures/durable-chat";

const context = BACKGROUND_CONTEXT;
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture(
  models = durableModels().models,
  extensions: ReturnType<typeof defineExtension>[] = [],
) {
  const registry = createRegistry();
  for (const extension of extensions) registry.install(extension);
  const engine = await openDurableChatEngine({
    storage: new MemoryStorage(),
    models,
    registry,
    agent: { model: { provider: "fixture", modelId: "fixture" }, extensions },
    memory: { budget: () => 4_000, summarize: async () => "Fixture summary" },
    settings: { contextRetentionMs: 0 },
    onChanged: vi.fn(),
    onReport: vi.fn(),
  });
  cleanups.push(() => engine.close());
  return engine;
}

it("projects a private quiz as public activity in live, running, settled and result-only pages without changing Pi history", async () => {
  const { root } = await fixture();
  const start = encodeTutorCheckpointTurn({
    _tag: "Start",
    target: { itemId: "chapter-secret-id" },
    kind: "quiz",
  });
  const secret = "PRIVATE_QUIZ_KEY";
  const call = {
    type: "toolCall" as const,
    id: "create-quiz",
    name: "tutor_start_quiz",
    arguments: { questions: [{ correctOptionId: secret, rubricHint: secret }] },
  };
  const reply = durableAnswer("", [
    { type: "thinking", thinking: secret },
    { type: "text", text: secret },
    call,
  ]);
  const appendUser = (text: string) =>
    root.commit(
      (tx) =>
        tx.appendEntry(UserEntry, root.id, {
          model: [{ role: "user", content: durableInputText(text, [], false), timestamp: 1 }],
        }),
      context,
    );
  await appendUser(start);
  const input = { tutor: true, entries: root.entries.bind(root) };
  const visible = (page: Awaited<ReturnType<typeof readDurableOriginalPage>>, status: string) => {
    expect(page.parts).toContainEqual({
      id: "tool-create-quiz",
      kind: "context",
      title: `Prepared written quiz${status}`,
      text: "",
    });
    expect(JSON.stringify(page.parts)).not.toMatch(
      /PRIVATE_QUIZ_KEY|correctOptionId|rubricHint|\[Tutor checkpoint\]|chapter-secret-id/,
    );
    expect(page.parts.some((part) => part.kind === "reasoning" || part.kind === "tool")).toBe(
      false,
    );
  };
  visible(
    await readDurableOriginalPage(
      input,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { id: "preview", message: reply },
    ),
    " · in progress",
  );
  await root.commit((tx) => tx.appendEntry(AssistantEntry, root.id, { model: [reply] }), context);
  visible(
    await readDurableOriginalPage(input, undefined, new Map([["tool-create-quiz", null]])),
    " · in progress",
  );
  await root.commit(
    (tx) =>
      tx.appendEntry(ToolResultEntry, root.id, {
        data: { diagnostics: [] },
        model: [
          {
            role: "toolResult",
            toolCallId: call.id,
            toolName: call.name,
            timestamp: 2,
            content: [{ type: "text", text: secret }],
            isError: false,
          },
        ],
      }),
    context,
  );
  const settled = await readDurableOriginalPage(input);
  visible(settled, "");
  expect(settled.parts).toContainEqual(
    expect.objectContaining({ kind: "context", title: "Started written quiz" }),
  );
  const originals = await root.entries({}, 20, undefined, context);
  const resultOnly = { tutor: true, entries: async () => ({ items: originals.items.slice(0, 1) }) };
  visible(await readDurableOriginalPage(resultOnly), "");
  expect(JSON.stringify(originals.items)).toContain(secret);
  const normal = await readDurableOriginalPage(root);
  expect(normal.parts).toContainEqual(expect.objectContaining({ kind: "tool", output: secret }));
  await appendUser("A regular teaching question");
  await root.commit(
    (tx) => tx.appendEntry(AssistantEntry, root.id, { model: [durableAnswer("A regular reply")] }),
    context,
  );
  expect((await readDurableOriginalPage(input)).parts).toContainEqual(
    expect.objectContaining({ text: "A regular reply" }),
  );
});

it("requires a third real answer when a chapter diagnostic was started from the button", async () => {
  const storage = openTopicStorage(":memory:");
  cleanups.push(() => storage.close());
  const text = "A chapter covering closed operations on the integers.";
  const outline = {
    title: "Numbers",
    outlineSource: "bookmarks",
    pageOneOffset: 1,
    pageOneSource: "labels",
    pageQualities: ["readable"],
    chapters: [
      {
        title: "Closure",
        startPage: 1,
        endPage: 1,
        sections: [{ title: "Closure", startPage: 1, endPage: 1, text, tokenEstimate: 12 }],
      },
    ],
  } as const;
  storage.insertBook(randomUUID(), "starter-book", [text], null, outline);
  const book = storage.getContext();
  if (book?.kind !== "book") throw new Error("Expected the fixture book");
  let root: Conversation;
  const tutor = defineExtension({ name: "tutor", tools: tutorTools(storage, () => root) });
  const models = durableModels((_request, index) => {
    if (index !== 3 && index !== 5) return durableAnswer("Next diagnostic question?");
    return durableAnswer("", [
      {
        type: "toolCall",
        id: `place-${index}`,
        name: TUTOR_RECORD_DIAGNOSTIC,
        arguments: {
          itemId: book.id,
          chapterId: book.activeChapterId,
          focusIndex: 0,
          placements: [{ title: "Closure", level: 2, rationale: "Explained using integers" }],
        },
      },
    ]);
  });
  ({ root } = await fixture(models.models, [tutor]));
  await markTutorContext(root, book);
  const send = async (text: string) => {
    const submission = await root.submit(
      { type: "input", content: durableInputText(text, [], false) },
      context,
    );
    await submission.wait(context);
  };
  await send(tutorDiagnosticPrompts.book);
  await send("Two integers add to another integer.");
  await send("A quotient can be a fraction.");
  expect(storage.getContext()?.diagnosticComplete).toBe(false);
  expect(JSON.stringify((await root.entries({}, 30, undefined, context)).items)).toContain(
    "at least three diagnostic questions",
  );
  await send("Doubling an integer never produces a fraction.");
  expect(storage.getContext()?.diagnosticComplete).toBe(true);
});
