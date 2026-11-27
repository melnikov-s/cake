import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { MemoryStorage, createRegistry, defineExtension } from "@earendil-works/pi-durable";
import { getCurrentSystemMessage } from "@earendil-works/pi-durable-ai/utils/transcript";
import { afterEach, expect, it, vi } from "vitest";
import {
  encodeTutorCheckpointTurn,
  type TutorCheckpointTarget,
} from "../../../../src/contracts/tutor/tutor-checkpoint";
import {
  TUTOR_GENERATE_MIND_MAP,
  tutorMindMapDrillPrompt,
} from "../../../../src/contracts/tutor/tutor-mind-map";
import { openDurableChatEngine } from "../../../../src/services/pi-durable/durable-chat-engine";
import { durableInputText } from "../../../../src/services/pi-durable/durable-input-presentation";
import {
  markTutorContext,
  tutorRequestMessages,
  tutorTools,
} from "../../../../src/services/pi-durable/durable-tutor";
import { planTutorSections } from "../../../../src/services/tutor/book-sections";
import { openTopicStorage, type TopicStorage } from "../../../../src/services/tutor/topic-storage";
import { durableAnswer, durableModel, durableModels } from "../../../fixtures/durable-chat";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanups.splice(0).reverse()) await dispose();
});

const activeText = "Learner section: addition is closed over integers.";
const targetText = "Assessment section: a prime has exactly two positive divisors.";
function seedBook(learning: TopicStorage, targetPages = [targetText]) {
  const bookId = randomUUID();
  const pages = ["", activeText, ...targetPages];
  const chapters = [
    { title: "Cover", startPage: 1, endPage: 1 },
    { title: "Integer addition", startPage: 2, endPage: 2 },
    { title: "Divisibility", startPage: 3, endPage: pages.length },
  ];
  learning.insertBook(bookId, "fixture", pages, null, {
    title: "Arithmetic",
    outlineSource: "bookmarks",
    pageOneOffset: 2,
    pageOneSource: "unconfirmed",
    pageQualities: pages.map((text) => (text ? "readable" : "empty")),
    chapters: chapters.map((chapter) => ({
      ...chapter,
      sections: planTutorSections(pages, chapter),
    })),
  });
  const book = learning.getContext();
  if (book?.kind !== "book") throw new Error("Expected active book");
  const chapterA = book.chapters[1];
  const chapterB = book.chapters[2];
  if (!chapterA || !chapterB) throw new Error("Missing fixture chapters");
  return { book, chapterA, chapterB };
}

it("commits non-active checkpoint credit by chapter and restores graph, focus, and public results", () => {
  const temp = mkdtempSync(join(tmpdir(), "cake-tutor-integration-"));
  cleanups.push(() => rmSync(temp, { recursive: true, force: true }));
  const path = join(temp, "learning.sqlite");
  let learning = openTopicStorage(path);
  cleanups.push(() => learning.close());
  const { book, chapterA, chapterB } = seedBook(learning);
  const chapterScope = (chapterId: string) => ({ itemId: book.id, chapterId });
  const select = ({ id, sections }: typeof chapterA) => {
    const section = sections[0];
    if (!section) throw new Error("Missing section");
    learning.select({
      _tag: "SelectBookSection",
      bookId: book.id,
      chapterId: id,
      sectionId: section.id,
    });
  };
  select(chapterB);
  const result = learning.recordChapterDiagnostic(
    book.id,
    chapterB.id,
    [
      { title: "Divisibility", level: 1, rationale: "Some factors recognized" },
      { title: "Primes", level: 2, rationale: "Can list some primes" },
    ],
    0,
  );
  const skillId = result.skills[1]?.id;
  if (!skillId) throw new Error("Missing placed skill");
  const node = {
    id: "primes",
    label: "Primes",
    summary: "Exactly two divisors",
    level: 5,
    pages: "2",
    skillId,
  };
  learning.setMindMap({ ...chapterScope(chapterB.id), nodes: [node], edges: [] });
  expect(learning.read().mindMap?.nodes[0]?.level).toBe(2);
  learning.select({ _tag: "FocusMindMapNode", ...chapterScope(chapterB.id), nodeId: node.id });
  expect(learning.read().active?.focusSkillId).toBe(skillId);
  expect(() =>
    learning.select({ _tag: "FocusMindMapNode", ...chapterScope(chapterB.id), nodeId: "missing" }),
  ).toThrow("not in the active");
  select(chapterA);
  expect(learning.read()).toMatchObject({ mindMap: null, focusedMindMapNodeId: null });
  expect(() =>
    learning.select({ _tag: "FocusMindMapNode", ...chapterScope(chapterB.id), nodeId: node.id }),
  ).toThrow("active Tutor Mind Map");
  expect(() =>
    learning.updateChapterSkills(book.id, chapterB.id, { focusSkillId: skillId }),
  ).toThrow("not active");
  expect(() => learning.checkpoints.resolveSource({ itemId: book.id })).toThrow(
    "explicit book chapter",
  );
  const cover = book.chapters[0];
  if (!cover) throw new Error("Missing cover");
  expect(() => learning.checkpoints.resolveSource(chapterScope(cover.id))).toThrow(
    "No extracted text is available",
  );
  const before = learning.getContext();
  const observed = vi.fn();
  learning.subscribe(observed);
  const quiz = learning.checkpoints.startQuiz(
    {
      target: chapterScope(chapterB.id),
      title: "Primes quiz",
      passThresholdPct: 75,
      questions: [
        {
          id: "choice",
          kind: "mcq",
          prompt: "Which is prime?",
          rubricHint: "Private key",
          skillId,
          options: [
            { id: "a", text: "7" },
            { id: "b", text: "8" },
          ],
          correctOptionId: "a",
          citedPage: 2,
        },
        {
          id: "recall",
          kind: "short",
          prompt: "Why is it prime?",
          rubricHint: "Two divisors",
          skillId,
        },
      ],
    },
    "start-entry",
  );
  const graded = learning.checkpoints.recordQuizResult(
    quiz.id,
    [
      { questionId: "choice", answer: "a" },
      { questionId: "recall", answer: "Only 1 and 7 divide it" },
    ],
    [
      { questionId: "choice", points: 0, feedback: "7 has no additional divisors." },
      { questionId: "recall", points: 2, feedback: "Which composite can you contrast this with?" },
    ],
    "Compare a composite next.",
  );
  expect(graded.result).toMatchObject({ scorePct: 100, passed: true });
  expect(observed).toHaveBeenLastCalledWith(
    expect.objectContaining({ active: before, checkpoints: [graded] }),
  );
  expect(JSON.stringify(learning.read().checkpoints)).not.toMatch(
    /correctOptionId|rubricHint|Only 1 and 7/,
  );
  learning.close();
  learning = openTopicStorage(path);
  expect(learning.getContext()).toEqual(before);
  expect(learning.read().checkpoints).toEqual([graded]);
  select(chapterB);
  expect(learning.read()).toMatchObject({
    active: { focusSkillId: skillId, skills: [{ level: 1 }, { id: skillId, level: 3 }] },
    focusedMindMapNodeId: node.id,
    mindMap: { nodes: [{ id: node.id, level: 3 }] },
  });
  learning.setMindMap({
    ...chapterScope(chapterB.id),
    nodes: [{ id: "new", label: "New", summary: "A concept", level: 5 }],
    edges: [],
  });
  expect(learning.read()).toMatchObject({
    focusedMindMapNodeId: null,
    mindMap: { nodes: [{ level: 0 }] },
  });
});

it("loads the targeted extract for only the current checkpoint request and excludes navigation/checkpoint turns from chat mastery", async () => {
  const learning = openTopicStorage(":memory:");
  cleanups.push(() => learning.close());
  const markers = Array.from({ length: 7 }, (_, index) => `TARGET_EXCERPT_${index + 1}`);
  const targetPages = markers.map((marker) => `${marker}${" passage".repeat(900)} UNCOVERED_TAIL`);
  const { book, chapterA, chapterB } = seedBook(learning, targetPages);
  expect(chapterB.sections).toHaveLength(7);
  const target = { itemId: book.id, chapterId: chapterB.id };
  const placement = learning.recordChapterDiagnostic(
    book.id,
    chapterA.id,
    [{ title: "Closure", level: 2, rationale: "Basic understanding" }],
    0,
  );
  const skill = placement.skills[0];
  if (!skill) throw new Error("Missing placed skill");
  const map = learning.setMindMap({
    itemId: book.id,
    chapterId: chapterA.id,
    nodes: [
      {
        id: "closure",
        label: "Closure",
        summary: "Addition stays inside the set",
        level: 2,
        skillId: skill.id,
      },
    ],
    edges: [],
  });
  const node = map.nodes[0];
  if (!node) throw new Error("Missing graph node");
  learning.select({
    _tag: "FocusMindMapNode",
    itemId: book.id,
    chapterId: chapterA.id,
    nodeId: node.id,
  });
  const fixture = durableModels((_request, index) => {
    if (index % 2 === 0) return durableAnswer("Next");
    return durableAnswer("", [
      {
        type: "toolCall",
        id: `tutor-${index}`,
        name: index === 1 ? "tutor_get_checkpoint_source" : "tutor_update_skill_map",
        arguments:
          index === 1
            ? {}
            : {
                itemId: book.id,
                chapterId: chapterA.id,
                updates: [{ skillId: skill.id, level: 5, check: "unprompted" }],
              },
      },
    ]);
  });
  const registry = createRegistry();
  const tutor = defineExtension({
    name: "tutor",
    tools: tutorTools(learning, () => engine.root),
    // Simulate a previous version's persisted section delta containing active source.
    sections: [{ key: "tutor_context", render: () => activeText }],
  });
  registry.install(tutor);
  const engine = await openDurableChatEngine({
    projectRequestMessages: tutorRequestMessages(learning),
    storage: new MemoryStorage(),
    models: fixture.models,
    registry,
    agent: { model: { provider: "fixture", modelId: "fixture" }, extensions: [tutor] },
    memory: { budget: () => 4_000, summarize: async () => "Fixture summary" },
    settings: { contextRetentionMs: 0 },
    onChanged: vi.fn(),
    onReport: vi.fn(),
  });
  cleanups.push(() => engine.close());
  const context = BACKGROUND_CONTEXT;
  await markTutorContext(engine.root, book);
  const send = async (text: string) => {
    const submission = await engine.root.submit(
      { type: "input", content: durableInputText(text, [], false) },
      context,
    );
    await submission.wait(context);
  };
  await send(encodeTutorCheckpointTurn({ _tag: "Start", kind: "quiz", target }));
  const messages = fixture.requests[1]?.messages ?? [];
  const section = getCurrentSystemMessage(messages)?.sections?.tutor_context;
  expect(section).toContain('"action":"Start"');
  expect(section).toContain(chapterB.id);
  expect(section).not.toContain(chapterA.id);
  expect(JSON.stringify(fixture.requests.slice(0, 2))).not.toContain(activeText);
  const source = messages.find((message) => message.role === "toolResult");
  const sourceText = source?.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("");
  expect(sourceText).toContain('"printedPage":8');
  const sampled = markers.filter((marker) => sourceText?.includes(marker));
  expect(sampled).toHaveLength(5);
  expect(sampled).toEqual(expect.arrayContaining([markers[0], markers[3], markers[6]]));
  expect(sourceText).not.toContain("UNCOVERED_TAIL");
  expect(learning.getContext()).toMatchObject({
    activeChapterId: chapterA.id,
    activeSectionId: book.activeSectionId,
  });
  const history = await engine.root.entries({}, 100, undefined, context);
  for (const marker of markers) expect(JSON.stringify(history.items)).not.toContain(marker);
  await send(
    encodeTutorCheckpointTurn({
      _tag: "QuizAnswers",
      checkpointId: "example-quiz",
      answers: [{ questionId: "q", answer: "My answer" }],
    }),
  );
  await send(
    encodeTutorCheckpointTurn({
      _tag: "OralDefense",
      checkpointId: "example-oral",
      revision: 1,
      answer: "My defense",
    }),
  );
  await send(encodeTutorCheckpointTurn({ _tag: "ReturnToChat", target }));
  for (const request of fixture.requests.slice(2)) {
    expect(JSON.stringify(request)).not.toContain(activeText);
    for (const marker of markers) expect(JSON.stringify(request)).not.toContain(marker);
  }
  const normalStart = fixture.requests.length;
  await send(TUTOR_GENERATE_MIND_MAP);
  await send(tutorMindMapDrillPrompt(node));
  await send("Adding two integers produces another integer.");
  const normalRequest = fixture.requests[normalStart]?.messages ?? [];
  const normalContext = getCurrentSystemMessage(normalRequest)?.sections?.tutor_context;
  expect(normalContext).toContain(activeText);
  expect(normalContext).toContain('"focusedConcept":{"id":"closure"');
  expect(normalContext).toContain('"reviewDue":');
  for (const marker of markers) expect(JSON.stringify(normalRequest)).not.toContain(marker);
  expect(learning.getContext()?.skills[0]?.level).toBe(2);
  await send("Since positive and negative terms are integers, their sum is also an integer.");
  expect(learning.getContext()?.skills[0]?.level).toBe(3);
});

it("restores scoped SQLite grades and weak areas in the first lesson request after real compaction", async () => {
  const temp = mkdtempSync(join(tmpdir(), "cake-tutor-recall-"));
  const path = join(temp, "learning.sqlite");
  cleanups.push(() => rmSync(temp, { recursive: true, force: true }));
  const stored = openTopicStorage(path);
  const { book, chapterA, chapterB } = seedBook(stored);
  const target = { itemId: book.id, chapterId: chapterA.id };
  const foreignChapter = { itemId: book.id, chapterId: chapterB.id };
  const gradeQuiz = (scope: TutorCheckpointTarget, key: string) => {
    const quiz = stored.checkpoints.startQuiz(
      {
        target: scope,
        title: `QUIZ_GRADE_${key}`,
        passThresholdPct: 75,
        questions: [
          {
            id: "choice",
            kind: "mcq",
            prompt: "Which property applies?",
            rubricHint: "PRIVATE_RUBRIC_KEY",
            options: [
              { id: "a", text: "First" },
              { id: "b", text: "Second" },
            ],
            correctOptionId: "a",
          },
          {
            id: "short",
            kind: "short",
            prompt: "Explain the property",
            rubricHint: "PRIVATE_RUBRIC_KEY",
          },
        ],
      },
      `quiz-${key}`,
    );
    stored.checkpoints.recordQuizResult(
      quiz.id,
      [
        { questionId: "choice", answer: "a" },
        { questionId: "short", answer: "PRIVATE_LEARNER_ANSWER" },
      ],
      [
        { questionId: "choice", points: 2, feedback: "Fully correct" },
        { questionId: "short", points: 0, feedback: `QUIZ_WEAK_${key}` },
      ],
      `QUIZ_SUMMARY_${key}`,
    );
  };
  try {
    const exam = stored.checkpoints.startOralExam(
      {
        target,
        title: "ACTIVE_ORAL_GRADE",
        passThresholdPct: 75,
        rubric: ["Prove", "Transfer", "Counterexample"].map((criterion) => ({
          id: criterion,
          criterion,
        })),
        openingPrompt: "Start proof",
      },
      "oral-start",
    );
    for (let index = 0; index < 5; index++) gradeQuiz(target, `ACTIVE_${index}`);
    gradeQuiz(foreignChapter, "FOREIGN_CHAPTER");
    const foreignTopic = stored.select({ _tag: "CreateTopic", title: "Foreign topic" });
    if (!foreignTopic) throw new Error("Missing topic");
    gradeQuiz({ itemId: foreignTopic.id }, "FOREIGN_TOPIC");
    stored.select({ _tag: "SelectItem", itemId: book.id });
    for (const [index, criterionId] of ["Prove", "Transfer", "Counterexample"].entries()) {
      stored.checkpoints.updateOralRubric(
        exam.id,
        { revision: index + 1, entryId: `defense-${index}` },
        {
          criterionId,
          status: index === 0 ? "passed" : "needs_work",
          evidenceNote: "Assessment evidence",
          ...(index < 2 && { nextPrompt: "Continue" }),
        },
      );
    }
    stored.checkpoints.finalizeOralExam(exam.id, ["ACTIVE_ORAL_WEAKNESS"]);
    stored.checkpoints.startOralExam(
      {
        target,
        title: "PENDING_ORAL_NOT_A_GRADE",
        passThresholdPct: 75,
        rubric: ["Prove", "Transfer", "Counterexample"].map((criterion) => ({
          id: criterion,
          criterion,
        })),
        openingPrompt: "Start proof",
      },
      "pending-oral",
    );
  } finally {
    stored.close();
  }
  const learning = openTopicStorage(path);
  cleanups.push(() => learning.close());
  const fixture = durableModels(() => durableAnswer("Lesson response"));
  const engine = await openDurableChatEngine({
    tutor: true,
    projectRequestMessages: tutorRequestMessages(learning),
    storage: new MemoryStorage(),
    models: fixture.models,
    registry: createRegistry(),
    agent: { model: { provider: "fixture", modelId: "fixture" } },
    memory: {
      budget: () => 4_000,
      summarize: async () => "Compacted teaching summary (no grading information)",
    },
    settings: { contextRetentionMs: 0 },
    onChanged: vi.fn(),
    onReport: vi.fn(),
  });
  cleanups.push(() => engine.close());
  await markTutorContext(engine.root, book);
  const send = async (content: string) => {
    const submission = await engine.root.submit({ type: "input", content }, BACKGROUND_CONTEXT);
    await submission.wait(BACKGROUND_CONTEXT);
  };
  await send("EARLIER_DISCUSSION_NOT_IN_ACTIVE_CONTEXT " + "previous conversation ".repeat(250));
  await engine.compact(durableModel);
  await send("Continue teaching");
  const messages = fixture.requests.at(-1)?.messages ?? [];
  const tutorContext = getCurrentSystemMessage(messages)?.sections?.tutor_context ?? "";
  expect(JSON.stringify(messages)).not.toContain("EARLIER_DISCUSSION_NOT_IN_ACTIVE_CONTEXT");
  expect(tutorContext).toContain(activeText);
  expect(tutorContext).toContain('"scorePct":50,"letterGrade":"F","passed":false');
  expect(tutorContext).toContain("QUIZ_SUMMARY_ACTIVE_4");
  expect(tutorContext).toContain("QUIZ_WEAK_ACTIVE_4");
  expect(tutorContext).toContain("ACTIVE_ORAL_WEAKNESS");
  expect(tutorContext).toContain("ACTIVE_ORAL_GRADE");
  expect(tutorContext.indexOf("ACTIVE_ORAL_GRADE")).toBeLessThan(
    tutorContext.indexOf("QUIZ_GRADE_ACTIVE_4"),
  );
  expect(tutorContext).not.toMatch(
    /FOREIGN_CHAPTER|FOREIGN_TOPIC|PENDING_ORAL_NOT_A_GRADE|PRIVATE_|QUIZ_GRADE_ACTIVE_[01]/,
  );
  expect(tutorContext.match(/QUIZ_GRADE_ACTIVE_/g)).toHaveLength(3);
  await send(encodeTutorCheckpointTurn({ _tag: "ReturnToChat", target }));
  expect(JSON.stringify(fixture.requests.at(-1))).not.toMatch(
    /ACTIVE_ORAL_WEAKNESS|QUIZ_WEAK_ACTIVE/,
  );
});
