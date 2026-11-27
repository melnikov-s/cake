import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { MemoryStorage, UserEntry, createRegistry } from "@earendil-works/pi-durable";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";
import { encodeTutorCheckpointTurn } from "../../../../src/contracts/tutor/tutor-checkpoint";
import { openDurableChatEngine } from "../../../../src/services/pi-durable/durable-chat-engine";
import { durableInputText } from "../../../../src/services/pi-durable/durable-input-presentation";
import { tutorCheckpointTools } from "../../../../src/services/pi-durable/durable-tutor-checkpoints";
import { openCheckpointStorage } from "../../../../src/services/tutor/checkpoint-storage";
import { durableModels } from "../../../fixtures/durable-chat";

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const dispose of cleanups.splice(0).reverse()) await dispose();
});

it("uses the latest durable user action, never model arguments or older checkpoint turns, for authority", async () => {
  const db = new DatabaseSync(":memory:");
  cleanups.push(() => db.close());
  const checkpoints = openCheckpointStorage(db, {
    resolveSource: () => ({ label: "A topic", skills: [] }),
    resolveCitation: () => undefined,
    applyCredits: vi.fn(),
    onChange: vi.fn(),
  });
  const engine = await openDurableChatEngine({
    storage: new MemoryStorage(),
    models: durableModels().models,
    registry: createRegistry(),
    agent: { model: { provider: "fixture", modelId: "fixture" } },
    memory: { budget: () => 4_000, summarize: async () => "Fixture summary" },
    settings: { contextRetentionMs: 0 },
    onChanged: vi.fn(),
    onReport: vi.fn(),
  });
  cleanups.push(() => engine.close());
  const [, startQuiz, readTurn, gradeQuiz] = tutorCheckpointTools(checkpoints, () => engine.root);
  // SAFETY: Each checkpoint tool ignores the ToolApi; the conversation is supplied separately.
  const api = { conversationId: engine.root.id } as Parameters<typeof startQuiz.execute>[1];
  const append = (text: string) =>
    engine.root.commit(
      (tx) =>
        tx.appendEntry(UserEntry, engine.root.id, {
          model: [{ role: "user", content: durableInputText(text, [], false), timestamp: 1 }],
        }),
      BACKGROUND_CONTEXT,
    );
  const target = { itemId: "requested" };
  const quizParams = {
    ...target,
    passThresholdPct: 75,
    title: "Check the invariant",
    questions: [
      {
        id: "1",
        kind: "mcq" as const,
        prompt: "Choose the invariant",
        rubricHint: "Correct is A",
        correctOptionId: "a",
        options: [
          { id: "a", text: "A" },
          { id: "b", text: "B" },
        ],
      },
      {
        id: "2",
        kind: "short" as const,
        prompt: "Explain the boundary case",
        rubricHint: "Recognizes the boundary case",
      },
    ],
  };
  const grades = [
    { questionId: "1", points: 2 as const, feedback: "Quiz feedback" },
    { questionId: "2", points: 2 as const, feedback: "Why does the boundary matter?" },
  ];
  await append(encodeTutorCheckpointTurn({ _tag: "Start", target, kind: "quiz" }));
  await expect(
    startQuiz.execute({ ...quizParams, itemId: "wrong" }, api, BACKGROUND_CONTEXT),
  ).rejects.toThrow("did not request");
  await startQuiz.execute(quizParams, api, BACKGROUND_CONTEXT);
  const quiz = checkpoints.read()[0];
  if (!quiz) throw new Error("Expected a quiz");
  await expect(readTurn.execute({}, api, BACKGROUND_CONTEXT)).rejects.toThrow(
    "not a checkpoint answer",
  );
  const args = { checkpointId: quiz.id, grades, summaryNotes: "Revisit the invariant." };
  await expect(gradeQuiz.execute(args, api, BACKGROUND_CONTEXT)).rejects.toThrow(
    "did not submit answers",
  );
  const answers = encodeTutorCheckpointTurn({
    _tag: "QuizAnswers",
    checkpointId: quiz.id,
    answers: [
      { questionId: "1", answer: "b" },
      { questionId: "2", answer: "An original answer" },
    ],
  });
  await append(answers);
  expect(JSON.stringify(await readTurn.execute({}, api, BACKGROUND_CONTEXT))).toContain(
    "An original answer",
  );
  await append("Another Tutor chat turn");
  await expect(gradeQuiz.execute(args, api, BACKGROUND_CONTEXT)).rejects.toThrow(
    "No matching Tutor checkpoint action",
  );
  await append(answers);
  await gradeQuiz.execute(args, api, BACKGROUND_CONTEXT);
  expect(checkpoints.read()[0]?.result).toMatchObject({ scorePct: 50, passed: false });
  await expect(gradeQuiz.execute(args, api, BACKGROUND_CONTEXT)).rejects.toThrow(
    "not awaiting grading",
  );
});
