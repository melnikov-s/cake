import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  AssistantEntry,
  CompactionEntry,
  MemoryStorage,
  ToolResultEntry,
  UserEntry,
  createRegistry,
  defineExtension,
  type Conversation,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import type { ToolCall } from "@earendil-works/pi-durable-ai";
import { afterEach, expect, it, vi } from "vitest";
import { encodeTutorCheckpointTurn } from "../../../../src/contracts/tutor/tutor-checkpoint";
import {
  TUTOR_RECORD_DIAGNOSTIC,
  tutorDiagnosticPrompts,
} from "../../../../src/contracts/tutor/tutor-state";
import { openDurableChatEngine } from "../../../../src/services/pi-durable/durable-chat-engine";
import { readDurableOriginalPage } from "../../../../src/services/pi-durable/durable-chat-history";
import { durableInputText } from "../../../../src/services/pi-durable/durable-input-presentation";
import {
  markTutorContext,
  tutorRequestMessages,
  tutorTools,
} from "../../../../src/services/pi-durable/durable-tutor";
import { openTopicStorage } from "../../../../src/services/tutor/topic-storage";
import { durableAnswer, durableModel, durableModels } from "../../../fixtures/durable-chat";

const context = BACKGROUND_CONTEXT;
const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture(
  models = durableModels().models,
  extensions: ReturnType<typeof defineExtension>[] = [],
  options: Partial<Parameters<typeof openDurableChatEngine>[0]> = {},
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
    ...options,
  });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await engine.close();
  };
  cleanups.push(close);
  return { ...engine, close };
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

it.each([{ prior: [] }, { prior: ["How does division work?", "Can we discuss zero?"] }])(
  "requires three real answers after the latest diagnostic Start ($prior)",
  async ({ prior }) => {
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
      const answerIndex = index - prior.length;
      if (answerIndex !== 2 && answerIndex !== 4 && answerIndex !== 6)
        return durableAnswer("Next diagnostic question?");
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
    for (const question of prior) await send(question);
    await send(tutorDiagnosticPrompts.book);
    await send("Two integers add to another integer.");
    expect(storage.getContext()?.diagnosticComplete).toBe(false);
    await send("A quotient can be a fraction.");
    expect(storage.getContext()?.diagnosticComplete).toBe(false);
    expect(JSON.stringify((await root.entries({}, 30, undefined, context)).items)).toContain(
      "at least three diagnostic questions",
    );
    await send("Doubling an integer never produces a fraction.");
    expect(storage.getContext()?.diagnosticComplete).toBe(true);
  },
);

async function sendTutorInput(root: Conversation, text: string) {
  const submission = await root.submit(
    { type: "input", content: durableInputText(text, [], false) },
    context,
  );
  await submission.wait(context);
}

it("keeps an open quiz's private originals out of Return to Chat, teaching and compaction, but serves them to grading", async () => {
  const learning = openTopicStorage(":memory:");
  cleanups.push(() => learning.close());
  const active = learning.select({ _tag: "CreateTopic", title: "Integer arithmetic" });
  if (!active) throw new Error("Expected active topic");
  const target = { itemId: active.id };
  const secret = "ASSESSMENT_ONLY_RUBRIC";
  const correctOption = "ASSESSMENT_ONLY_OPTION_KEY";
  const privateReply = "ASSESSMENT_ONLY_PROSE";
  const privateReasoning = "ASSESSMENT_ONLY_REASONING";
  const start = encodeTutorCheckpointTurn({ _tag: "Start", kind: "quiz", target });
  const tool = (name: string, args: ToolCall["arguments"] = {}): ToolCall => ({
    type: "toolCall",
    id: name,
    name,
    arguments: args,
  });
  let quizId: string;
  const { models, requests } = durableModels((_request, index) => {
    if (index === 2)
      return durableAnswer("", [
        { type: "thinking", thinking: privateReasoning },
        tool("tutor_start_quiz", {
          ...target,
          title: "Quiz",
          passThresholdPct: 75,
          questions: [
            {
              id: "q1",
              kind: "mcq",
              prompt: "Pick a prime",
              options: [
                { id: correctOption, text: "7" },
                { id: "b", text: "8" },
              ],
              correctOptionId: correctOption,
              rubricHint: secret,
            },
            { id: "q2", kind: "short", prompt: "Why is it prime?", rubricHint: secret },
          ],
        }),
      ]);
    if (index === 3 || index === 9)
      return durableAnswer(privateReply + " explanation ".repeat(100));
    if (index === 7) return durableAnswer("", [tool("tutor_get_checkpoint_turn")]);
    if (index === 8)
      return durableAnswer("", [
        tool("tutor_record_quiz_result", {
          checkpointId: quizId,
          grades: [
            { questionId: "q1", points: 2, feedback: "Correct" },
            { questionId: "q2", points: 2, feedback: "Good explanation" },
          ],
          summaryNotes: "Understands primes",
        }),
      ]);
    return durableAnswer("Normal lesson response");
  });
  const summarize = vi.fn(async () => "SAFE_TEACHING_SUMMARY");
  let root: Conversation;
  const tutor = defineExtension({ name: "tutor", tools: tutorTools(learning, () => root) });
  const engine = await fixture(models, [tutor], {
    tutor: true,
    projectRequestMessages: tutorRequestMessages(learning),
    memory: { budget: () => 4_000, summarize },
  });
  ({ root } = engine);
  await markTutorContext(root, active);
  await sendTutorInput(root, "BEFORE_QUIZ " + "Discuss prime numbers. ".repeat(60));
  await sendTutorInput(root, start);
  const quiz = learning.checkpoints.read()[0];
  if (quiz?.kind !== "quiz") throw new Error("Expected an open quiz");
  quizId = quiz.id;
  expect(quiz.result).toBeNull();
  const startFollowup = JSON.stringify(requests[2]);
  expect(startFollowup).toContain(secret);
  expect(startFollowup).toContain(`"correctOptionId":"${correctOption}"`);
  await sendTutorInput(root, encodeTutorCheckpointTurn({ _tag: "ReturnToChat", target }));
  await sendTutorInput(root, "What is the grader looking for?");
  expect(JSON.stringify(requests[4])).toContain("What is the grader looking for?");
  await engine.compact(durableModel);
  const handoff = JSON.stringify((await root.context(context)).head?.model);
  expect(handoff).toContain("SAFE_TEACHING_SUMMARY");
  expect(handoff).not.toContain("ASSESSMENT_ONLY_");
  await sendTutorInput(root, "Teach me more about primes");
  expect(JSON.stringify(requests[5])).toContain("SAFE_TEACHING_SUMMARY");

  await sendTutorInput(
    root,
    encodeTutorCheckpointTurn({
      _tag: "QuizAnswers",
      checkpointId: quizId,
      answers: [
        { questionId: "q1", answer: correctOption },
        { questionId: "q2", answer: "Only two divisors" },
      ],
    }),
  );
  expect(JSON.stringify(requests[6])).toContain(correctOption); // submitted assessment answer
  expect(JSON.stringify(requests[6])).not.toContain(secret);
  expect(JSON.stringify(requests[7])).toContain(secret); // private grading tool result
  expect(learning.checkpoints.read()[0]?.result).toMatchObject({ scorePct: 100 });
  await sendTutorInput(root, "Keep teaching");
  for (const request of [...requests.slice(3, 6), requests[9]])
    expect(JSON.stringify(request)).not.toContain("ASSESSMENT_ONLY_");
  expect(JSON.stringify(requests[9])).toContain("Understands primes");
  await engine.compact(durableModel);
  await sendTutorInput(root, "Continue after grading and compaction");
  expect(JSON.stringify(requests[10])).not.toContain("ASSESSMENT_ONLY_");
  expect(JSON.stringify(requests[10])).toContain("Understands primes");
  expect(summarize).toHaveBeenCalled();
  for (const call of summarize.mock.calls)
    expect(JSON.stringify(call)).not.toContain("ASSESSMENT_ONLY_");
  const originals = JSON.stringify((await root.entries({}, 100, undefined, context)).items);
  for (const marker of [secret, correctOption, privateReply, privateReasoning])
    expect(originals).toContain(marker);
});

it("omits an old SDK compaction and any orphaned assessment reply; raw SDK compaction cannot run again", async () => {
  const learning = openTopicStorage(":memory:");
  cleanups.push(() => learning.close());
  const active = learning.select({ _tag: "CreateTopic", title: "Arithmetic" });
  if (!active) throw new Error("Expected a Tutor topic");
  const legacySummary = "PRIVATE_SDK_SUMMARY_PARAPHRASE";
  const privateReply = "PRIVATE_ASSESSMENT_REPLY_AT_CUT";
  const { models, requests } = durableModels();
  const completeSimple = vi
    .spyOn(models, "completeSimple")
    .mockResolvedValue(durableAnswer("Unexpected raw summary"));
  const { root, harness, contextInspection } = await fixture(models, [], {
    tutor: true,
    projectRequestMessages: tutorRequestMessages(learning),
    settings: { compaction: { keepRecentTokens: 32 } },
  });
  await root.commit(async (tx) => {
    const user = (content: string) => ({ role: "user" as const, content, timestamp: 1 });
    await tx.appendEntry(UserEntry, root.id, {
      model: [
        user(
          encodeTutorCheckpointTurn({ _tag: "Start", kind: "quiz", target: { itemId: active.id } }),
        ),
      ],
    });
    // Pi's cut can point to an assistant entry rather than the preceding learner input.
    const firstKept = await tx.appendEntry(AssistantEntry, root.id, {
      model: [durableAnswer(privateReply)],
    });
    await tx.appendEntry(UserEntry, root.id, { model: [user("Retained learner question")] });
    await tx.appendEntry(CompactionEntry, root.id, {
      head: firstKept.id,
      data: { reason: "manual" },
      model: [user(legacySummary)],
    });
  }, context);
  const inspection = JSON.stringify(await contextInspection("/fixture"));
  expect(inspection).not.toContain(legacySummary);
  expect(inspection).not.toContain(privateReply);
  await sendTutorInput(root, "Keep teaching. ".repeat(60));
  const wire = JSON.stringify(requests.at(-1));
  expect(wire).not.toContain(legacySummary);
  expect(wire).not.toContain(privateReply);
  expect(wire).toContain("Retained learner question");
  const job = await root.compact(undefined, context);
  const settled = await harness.waitForTask(job, context);
  expect(settled.state.outcome).toMatchObject({
    status: "failed",
    error: { message: expect.stringContaining("Run /compact again") },
  });
  expect(completeSimple).not.toHaveBeenCalled();
  const originals = JSON.stringify((await root.entries({}, 100, undefined, context)).items);
  expect(originals).toContain(legacySummary);
  expect(originals).toContain(privateReply);
});

it("does not send legacy Tutor summaries and rebuilds the memory handoff without assessment originals", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cake-tutor-memory-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "history.sqlite");
  const learning = openTopicStorage(":memory:");
  cleanups.push(() => learning.close());
  const active = learning.select({ _tag: "CreateTopic", title: "Arithmetic" });
  if (!active) throw new Error("Expected active topic");
  const marker = "LEGACY_ASSESSMENT_SECRET";
  const oldModels = durableModels((_request, index) =>
    durableAnswer(index === 2 ? marker + " private prose ".repeat(75) : "Old teaching reply"),
  );
  const legacy = await fixture(oldModels.models, [], {
    storage: await openNodeSqliteStorage(path),
    memory: {
      budget: () => 4_000,
      summarize: async ({ context }) => (context.includes(marker) ? marker : "Legacy lesson"),
    },
  });
  await sendTutorInput(legacy.root, "LEGACY_TEACHING_QUESTION");
  await sendTutorInput(
    legacy.root,
    encodeTutorCheckpointTurn({
      _tag: "Start",
      kind: "quiz",
      target: { itemId: active.id },
    }),
  );
  await legacy.compact(durableModel);
  expect(JSON.stringify((await legacy.root.context(context)).head?.model)).toContain(marker);
  await legacy.close();

  const { models, requests } = durableModels();
  const summarize = vi.fn(async () => "REBUILT_LESSON_SUMMARY");
  const current = await fixture(models, [], {
    storage: await openNodeSqliteStorage(path),
    tutor: true,
    projectRequestMessages: tutorRequestMessages(learning),
    memory: { budget: () => 4_000, summarize },
  });
  expect(JSON.stringify(await current.contextInspection("/fixture"))).not.toContain(marker);
  await sendTutorInput(current.root, "Resume lesson. ".repeat(120));
  expect(JSON.stringify(requests[0])).not.toContain(marker);
  await current.compact(durableModel);
  await sendTutorInput(current.root, "What did we study?");
  const reopened = JSON.stringify(requests.at(-1));
  expect(reopened).toContain("LEGACY_TEACHING_QUESTION");
  expect(reopened).toContain("REBUILT_LESSON_SUMMARY");
  expect(reopened).not.toContain(marker);
  expect(summarize).toHaveBeenCalled();
  expect(JSON.stringify(summarize.mock.calls)).not.toContain(marker);
  expect(JSON.stringify((await current.root.entries({}, 100, undefined, context)).items)).toContain(
    marker,
  );
});
