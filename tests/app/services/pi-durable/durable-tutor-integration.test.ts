import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { MemoryStorage, createRegistry, defineExtension } from "@earendil-works/pi-durable";
import { getCurrentSystemMessage } from "@earendil-works/pi-durable-ai/utils/transcript";
import { afterEach, expect, it, vi } from "vitest";
import { encodeTutorCheckpointTurn } from "../../../../src/contracts/tutor/tutor-checkpoint";
import {
  TUTOR_GENERATE_MIND_MAP,
  tutorMindMapDrillPrompt,
} from "../../../../src/contracts/tutor/tutor-mind-map";
import { openDurableChatEngine } from "../../../../src/services/pi-durable/durable-chat-engine";
import { durableInputText } from "../../../../src/services/pi-durable/durable-input-presentation";
import {
  markTutorContext,
  tutorContextSection,
  tutorTools,
} from "../../../../src/services/pi-durable/durable-tutor";
import { tutorCheckpointRequestMessages } from "../../../../src/services/pi-durable/durable-tutor-checkpoints";
import { openTopicStorage, type TopicStorage } from "../../../../src/services/tutor/topic-storage";
import { durableAnswer, durableModels } from "../../../fixtures/durable-chat";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanups.splice(0).reverse()) await dispose();
});

const activeText = "Learner section: addition is closed over integers.";
const targetText = "Assessment section: a prime has exactly two positive divisors.";
function seedBook(learning: TopicStorage) {
  const bookId = randomUUID();
  learning.insertBook(bookId, "fixture", ["", activeText, targetText], null, {
    title: "Arithmetic",
    outlineSource: "bookmarks",
    pageOneOffset: 2,
    chapters: [
      { title: "Cover", startPage: 1, endPage: 1 },
      { title: "Integer addition", startPage: 2, endPage: 2 },
      { title: "Divisibility", startPage: 3, endPage: 3 },
    ],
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
  const { book, chapterA, chapterB } = seedBook(learning);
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
    sections: [tutorContextSection(learning)],
    tools: tutorTools(learning, () => engine.root),
  });
  registry.install(tutor);
  const engine = await openDurableChatEngine({
    projectRequestMessages: tutorCheckpointRequestMessages(learning.checkpoints),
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
  expect(section).toContain(activeText);
  expect(section).not.toContain(targetText);
  expect(section).toContain('"focusedConcept":{"id":"closure"');
  const source = messages.find((message) => message.role === "toolResult");
  expect(source).toMatchObject({ content: [{ text: expect.stringContaining(targetText) }] });
  expect(JSON.stringify(source)).toContain('\\"printedPages\\":[2]');
  const history = await engine.root.entries({}, 100, undefined, context);
  expect(JSON.stringify(history.items)).not.toContain(targetText);
  await send(encodeTutorCheckpointTurn({ _tag: "ReturnToChat", target }));
  await send(TUTOR_GENERATE_MIND_MAP);
  await send(tutorMindMapDrillPrompt(node));
  await send("Adding two integers produces another integer.");
  expect(JSON.stringify(fixture.requests[2])).not.toContain(targetText);
  expect(learning.getContext()?.skills[0]?.level).toBe(2);
  await send("Since positive and negative terms are integers, their sum is also an integer.");
  expect(learning.getContext()?.skills[0]?.level).toBe(3);
});
