import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { Schema } from "effect";
import {
  QuizQuestionKey,
  TutorOralExam,
  TutorQuiz,
  checkpointGrade,
  oralRubricGrade,
  type OralCriterion,
  type QuizAnswer,
  type QuizFeedback,
  type TutorCheckpoint,
  type TutorCheckpointKind,
  type TutorCheckpointTarget,
} from "../../contracts/tutor/tutor-checkpoint";
import { TutorPage, type TutorCitation } from "../../contracts/tutor/tutor-citation";
import type { CheckpointSource, ResolveCheckpointSource } from "./checkpoint-source";

const StoredQuestion = Schema.Struct({
  ...QuizQuestionKey.fields,
  citedPhysicalPage: Schema.optionalKey(TutorPage),
});

const StoredCheckpoint = Schema.Union([
  Schema.Struct({
    ...TutorQuiz.fields,
    questions: Schema.Array(StoredQuestion),
  }),
  Schema.Struct({
    ...TutorOralExam.fields,
    recallCriteria: Schema.Array(Schema.String),
    lastDefenseEntryId: Schema.NullOr(Schema.String),
  }),
]);
type StoredCheckpoint = typeof StoredCheckpoint.Type;
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(StoredCheckpoint));
const MAX_RECENT_RESULTS = 4;
const brief = (text: string) =>
  text.length > 320 ? `${text.slice(0, 319).replace(/[\uD800-\uDBFF]$/, "")}…` : text;

function recentResult(checkpoint: StoredCheckpoint) {
  const { result } = checkpoint;
  if (!result) return undefined;
  const grade = {
    kind: checkpoint.kind,
    title: brief(checkpoint.title),
    scorePct: result.scorePct,
    letterGrade: result.letterGrade,
    passed: result.passed,
  };
  if (checkpoint.kind === "oral") {
    return (
      checkpoint.result && {
        ...grade,
        weakAreas: checkpoint.result.weakestAreas.slice(0, 3).map(brief),
      }
    );
  }
  return (
    checkpoint.result && {
      ...grade,
      summary: brief(checkpoint.result.summaryNotes),
      weakAreas: checkpoint.result.feedback
        .filter(({ points }) => points < 2)
        .slice(0, 3)
        .map(({ questionId, feedback }) => ({
          question: brief(checkpoint.questions.find(({ id }) => id === questionId)?.prompt ?? ""),
          feedback: brief(feedback),
        })),
    }
  );
}

interface CheckpointCredit {
  readonly skillId: string;
  readonly evidenceId: string;
  readonly recall: boolean;
}

export interface CheckpointStorageOptions {
  readonly resolveSource: ResolveCheckpointSource;
  readonly resolveCitation: (bookId: string, physicalPage: number) => TutorCitation | undefined;
  /** Invoked inside the same SQLite transaction, using the same connection. Do not change focus. */
  readonly applyCredits: (
    target: TutorCheckpointTarget,
    credits: readonly CheckpointCredit[],
  ) => void;
  /** Publish a fresh aggregate Tutor snapshot after commit, including any mastery updates. */
  readonly onChange: () => void;
}

interface StartInput {
  readonly target: TutorCheckpointTarget;
  readonly title: string;
  readonly passThresholdPct: number;
}

const assertText = (value: string) => {
  if (!value.trim()) throw new Error("Checkpoint text cannot be blank");
};

const uniqueIndex = <T>(values: readonly T[], key: (value: T) => string) => {
  const indexed = new Map<string, T>();
  for (const value of values) {
    const id = key(value);
    assertText(id);
    if (indexed.has(id)) throw new Error(`Duplicate checkpoint ID: ${id}`);
    indexed.set(id, value);
  }
  return indexed;
};

const checkSkill = (source: CheckpointSource, skillId: string | undefined) => {
  if (skillId !== undefined && !source.skills.some((skill) => skill.id === skillId))
    throw new Error("Skill does not belong to the checkpoint target");
};

function publicCheckpoint(
  checkpoint: StoredCheckpoint,
  resolveCitation: CheckpointStorageOptions["resolveCitation"],
): TutorCheckpoint {
  if (checkpoint.kind === "quiz") {
    return {
      ...checkpoint,
      questions: checkpoint.questions.map(
        ({
          correctOptionId: _,
          rubricHint: __,
          citedPage: ___,
          citedPhysicalPage,
          ...question
        }) => {
          // Legacy printed-only data has no known creation offset. Never rebase it by guessing.
          const citation =
            citedPhysicalPage === undefined
              ? undefined
              : resolveCitation(checkpoint.target.itemId, citedPhysicalPage);
          return citation ? { ...question, citation } : question;
        },
      ),
    };
  }
  const { recallCriteria: _, lastDefenseEntryId: __, ...exam } = checkpoint;
  return exam;
}

/** Borrows the Tutor learning connection; Pi owns the original learner turns. */
export function openCheckpointStorage(db: DatabaseSync, options: CheckpointStorageOptions) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS tutor_checkpoints (
      id TEXT PRIMARY KEY, item_id TEXT NOT NULL, chapter_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('quiz', 'oral')), start_entry_id TEXT NOT NULL UNIQUE,
      data TEXT NOT NULL, completion_order INTEGER
    );
    CREATE INDEX IF NOT EXISTS tutor_checkpoints_target ON tutor_checkpoints(item_id, chapter_id, kind);
  `);
  // Old completed rows have no recoverable grading order. Keep them as a fallback,
  // with known completions ahead of them and the former rowid order among them.
  if (
    !db
      .prepare("PRAGMA table_info(tutor_checkpoints)")
      .all()
      .some(({ name }) => name === "completion_order")
  )
    db.exec("ALTER TABLE tutor_checkpoints ADD COLUMN completion_order INTEGER");
  db.exec(`CREATE INDEX IF NOT EXISTS tutor_checkpoints_recent
    ON tutor_checkpoints(item_id, chapter_id, completion_order)
    WHERE json_type(data, '$.result') = 'object'`);
  const byId = db.prepare("SELECT data FROM tutor_checkpoints WHERE id = ?");
  const byEntry = db.prepare("SELECT data FROM tutor_checkpoints WHERE start_entry_id = ?");
  const latest = db.prepare(`SELECT data FROM tutor_checkpoints
    WHERE item_id = ? AND chapter_id = ? AND kind = ? ORDER BY rowid DESC LIMIT 1`);
  const current = db.prepare(`SELECT c.data FROM tutor_checkpoints AS c
    WHERE c.rowid = (SELECT max(p.rowid) FROM tutor_checkpoints AS p
      WHERE p.item_id = c.item_id AND p.chapter_id = c.chapter_id AND p.kind = c.kind)
    ORDER BY c.rowid DESC`);
  const recentCompleted = db.prepare(`SELECT data FROM tutor_checkpoints
    WHERE item_id = ? AND chapter_id = ? AND json_type(data, '$.result') = 'object'
    ORDER BY completion_order DESC, rowid DESC LIMIT ?`);
  const insert = db.prepare(`INSERT INTO tutor_checkpoints
    (id, item_id, chapter_id, kind, start_entry_id, data) VALUES (?, ?, ?, ?, ?, ?)`);
  const update = db.prepare("UPDATE tutor_checkpoints SET data = ? WHERE id = ?");
  const complete = db.prepare(`UPDATE tutor_checkpoints AS attempt SET data = ?,
    completion_order = 1 + COALESCE((
      SELECT max(previous.completion_order) FROM tutor_checkpoints AS previous
      WHERE previous.item_id = attempt.item_id AND previous.chapter_id = attempt.chapter_id
        AND json_type(previous.data, '$.result') = 'object'
    ), 0) WHERE id = ?`);
  const project = (checkpoint: StoredCheckpoint) =>
    publicCheckpoint(checkpoint, options.resolveCitation);
  const get = (id: string) => {
    const row = byId.get(id);
    if (!row) throw new Error("Tutor checkpoint not found");
    return decode(row.data);
  };
  const store = (checkpoint: StoredCheckpoint) => {
    const encoded = JSON.stringify(checkpoint);
    decode(encoded); // Validate before writes, not just on the next read.
    (checkpoint.result ? complete : update).run(encoded, checkpoint.id);
    return project(checkpoint);
  };
  const transaction = <T>(fn: () => T) => {
    db.exec("BEGIN IMMEDIATE");
    let value: T;
    try {
      value = fn();
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    options.onChange();
    return value;
  };
  const start = (
    input: StartInput,
    kind: TutorCheckpointKind,
    entryId: string,
    create: (
      source: CheckpointSource,
      base: StartInput & { id: string; sourceLabel: string },
    ) => StoredCheckpoint,
  ) => {
    const priorTurn = byEntry.get(entryId);
    if (priorTurn) return project(decode(priorTurn.data));
    const row = latest.get(input.target.itemId, input.target.chapterId ?? "", kind);
    if (row && !decode(row.data).result) throw new Error("This checkpoint is already in progress");
    const source = options.resolveSource(input.target);
    assertText(input.title);
    if (
      !Number.isInteger(input.passThresholdPct) ||
      input.passThresholdPct < 1 ||
      input.passThresholdPct > 100
    )
      throw new Error("The checkpoint pass threshold must be between 1 and 100");
    const checkpoint = create(source, {
      target: input.target,
      title: input.title,
      passThresholdPct: input.passThresholdPct,
      id: randomUUID(),
      sourceLabel: source.label,
    });
    const encoded = JSON.stringify(checkpoint);
    decode(encoded);
    return transaction(() => {
      insert.run(
        checkpoint.id,
        input.target.itemId,
        input.target.chapterId ?? "",
        kind,
        entryId,
        encoded,
      );
      return project(checkpoint);
    });
  };

  const readQuizForGrading = (id: string, answers: readonly QuizAnswer[]) => {
    const quiz = get(id);
    if (quiz.kind !== "quiz" || quiz.result) throw new Error("This quiz is not awaiting grading");
    const indexed = uniqueIndex(answers, (answer) => answer.questionId);
    if (indexed.size !== quiz.questions.length)
      throw new Error("Answer each quiz question exactly once");
    const responses = quiz.questions.map((question) => {
      const response = indexed.get(question.id);
      if (!response) throw new Error(`Missing answer for quiz question ${question.id}`);
      assertText(response.answer);
      if (
        question.kind === "mcq" &&
        !question.options?.some((option) => option.id === response.answer)
      )
        throw new Error(`Select a valid option for quiz question ${question.id}`);
      const choicePoints: 0 | 2 | undefined =
        question.kind === "mcq"
          ? question.correctOptionId === response.answer
            ? 2
            : 0
          : undefined;
      const usedHint = response.usedHint || quiz.hintedQuestionIds?.includes(question.id);
      return {
        question,
        response: usedHint ? { ...response, usedHint: true } : response,
        choicePoints,
      };
    });
    return { quiz, responses };
  };

  return {
    read: () => current.all().map((row) => project(decode(row.data))),
    readRecentResults: ({ itemId, chapterId }: TutorCheckpointTarget) =>
      recentCompleted
        .all(itemId, chapterId ?? "", MAX_RECENT_RESULTS)
        .map((row) => recentResult(decode(row.data)))
        .filter((result) => result != null),
    resolveSource: options.resolveSource,
    startQuiz(input: StartInput & { questions: readonly QuizQuestionKey[] }, entryId: string) {
      return start(input, "quiz", entryId, (source, base) => {
        if (
          input.questions.length < 2 ||
          input.questions.length > 12 ||
          !input.questions.some((question) => question.kind === "mcq") ||
          !input.questions.some((question) => question.kind === "short")
        )
          throw new Error("Provide 2–12 questions including both multiple-choice and short-answer");
        uniqueIndex(input.questions, (question) => question.id);
        uniqueIndex(input.questions, (question) => question.prompt.trim().toLowerCase());
        const questions = input.questions.map(({ citedPage, ...question }) => {
          assertText(question.prompt);
          assertText(question.rubricHint);
          checkSkill(source, question.skillId);
          const passage =
            citedPage === undefined
              ? undefined
              : source.chapter?.passages.find(({ printedPage }) => printedPage === citedPage);
          if (citedPage !== undefined && !passage)
            throw new Error("Quiz citation is outside the sampled checkpoint source");
          if (question.kind === "mcq") {
            const choices = uniqueIndex(question.options ?? [], (option) => option.id);
            if (
              choices.size < 2 ||
              choices.size > 6 ||
              !question.correctOptionId ||
              !choices.has(question.correctOptionId)
            )
              throw new Error(
                "A multiple-choice question needs 2–6 options and a valid correct option",
              );
            for (const option of choices.values()) assertText(option.text);
            if (
              new Set([...choices.values()].map((option) => option.text.trim().toLowerCase()))
                .size !== choices.size
            )
              throw new Error("Multiple-choice options must have distinct text");
          } else if (question.options !== undefined || question.correctOptionId !== undefined) {
            throw new Error("A short-answer question cannot include multiple-choice options");
          }
          return passage ? { ...question, citedPhysicalPage: passage.physicalPage } : question;
        });
        return { ...base, kind: "quiz", questions, result: null };
      });
    },
    readQuizForGrading,
    useQuizHint(checkpointId: string, questionId: string) {
      const quiz = get(checkpointId);
      if (quiz.kind !== "quiz" || quiz.result) throw new Error("This quiz is not in progress");
      const page = quiz.questions.find((question) => question.id === questionId)?.citedPhysicalPage;
      if (page === undefined || !options.resolveCitation(quiz.target.itemId, page))
        throw new Error("No page hint available for this quiz question");
      const hinted = quiz.hintedQuestionIds ?? [];
      if (!hinted.includes(questionId))
        transaction(() => store({ ...quiz, hintedQuestionIds: [...hinted, questionId] }));
    },
    recordQuizResult(
      id: string,
      answers: readonly QuizAnswer[],
      grades: readonly QuizFeedback[],
      summaryNotes: string,
    ) {
      const { quiz, responses } = readQuizForGrading(id, answers);
      assertText(summaryNotes);
      const byQuestion = uniqueIndex(grades, (grade) => grade.questionId);
      if (byQuestion.size !== responses.length)
        throw new Error("Grade each quiz question exactly once");
      const credits: CheckpointCredit[] = [];
      const feedback = responses.map(({ question, response, choicePoints }) => {
        const grade = byQuestion.get(question.id);
        if (!grade) throw new Error(`Missing grade for quiz question ${question.id}`);
        assertText(grade.feedback);
        const points = choicePoints ?? grade.points;
        if (points === 2 && question.skillId && !response.usedHint)
          credits.push({
            skillId: question.skillId,
            evidenceId: `${id}:${question.id}`,
            recall: question.kind === "short",
          });
        return { ...grade, points };
      });
      const score = Math.round(
        (feedback.reduce((sum, grade) => sum + grade.points, 0) / (2 * feedback.length)) * 100,
      );
      const result = { ...checkpointGrade(score, quiz.passThresholdPct), summaryNotes, feedback };
      return transaction(() => {
        const value = store({ ...quiz, result });
        if (result.passed && credits.length) options.applyCredits(quiz.target, credits);
        return value;
      });
    },
    startOralExam(
      input: StartInput & { rubric: readonly OralCriterion[]; openingPrompt: string },
      entryId: string,
    ) {
      return start(input, "oral", entryId, (source, base) => {
        if (input.rubric.length < 3 || input.rubric.length > 5)
          throw new Error("Provide 3–5 oral exam criteria");
        uniqueIndex(input.rubric, (criterion) => criterion.id);
        uniqueIndex(input.rubric, (criterion) => criterion.criterion.trim().toLowerCase());
        for (const criterion of input.rubric) {
          assertText(criterion.criterion);
          checkSkill(source, criterion.targetSkillId);
        }
        assertText(input.openingPrompt);
        return {
          ...base,
          kind: "oral",
          result: null,
          recallCriteria: [],
          lastDefenseEntryId: null,
          rubric: input.rubric.map((criterion) => ({ ...criterion, status: "queued" })),
          prompt: { text: input.openingPrompt, revision: 1 },
        };
      });
    },
    readOralExam(id: string) {
      const exam = get(id);
      if (exam.kind !== "oral" || exam.result) throw new Error("This oral exam is not in progress");
      return exam;
    },
    updateOralRubric(
      id: string,
      defense: { revision: number; entryId: string },
      input: {
        criterionId: string;
        status: "probing" | "passed" | "needs_work";
        evidenceNote: string;
        nextPrompt?: string | undefined;
        independentRecall?: boolean | undefined;
      },
    ) {
      const exam = get(id);
      if (
        exam.kind !== "oral" ||
        exam.result ||
        exam.prompt?.revision !== defense.revision ||
        exam.lastDefenseEntryId === defense.entryId
      )
        throw new Error("Wait for a fresh defense to the current oral exam prompt");
      const next = exam.rubric.find(
        (item) => item.status === "queued" || item.status === "probing",
      );
      if (!next || next.id !== input.criterionId)
        throw new Error("Assess the current rubric criterion in order");
      assertText(input.evidenceNote);
      const rubric = exam.rubric.map((item) =>
        item.id === input.criterionId
          ? { ...item, status: input.status, evidenceNote: input.evidenceNote }
          : item,
      );
      const unfinished = rubric.some(
        (item) => item.status === "queued" || item.status === "probing",
      );
      if (unfinished !== Boolean(input.nextPrompt?.trim()))
        throw new Error(
          unfinished
            ? "Provide the next oral exam prompt"
            : "Finalize the exam; all criteria have been assessed",
        );
      const recallCriteria =
        next.status === "queued" && input.status === "passed" && input.independentRecall
          ? [...exam.recallCriteria, next.id]
          : exam.recallCriteria;
      return transaction(() =>
        store({
          ...exam,
          rubric,
          recallCriteria,
          lastDefenseEntryId: defense.entryId,
          prompt: input.nextPrompt?.trim()
            ? { text: input.nextPrompt, revision: defense.revision + 1 }
            : null,
        }),
      );
    },
    finalizeOralExam(id: string, weakestAreas: readonly string[]) {
      const exam = get(id);
      if (exam.kind !== "oral" || exam.result)
        throw new Error("This oral exam is not awaiting a final grade");
      const grade = oralRubricGrade(exam);
      if (
        !grade ||
        exam.rubric.some((item) => item.status === "queued" || item.status === "probing")
      )
        throw new Error("Assess every oral rubric criterion before finalizing");
      if (exam.rubric.some((item) => item.status === "needs_work") && !weakestAreas.length)
        throw new Error("List weak areas for any unmet rubric criteria");
      weakestAreas.forEach(assertText);
      const credits = exam.rubric.flatMap((item) =>
        item.status === "passed" && item.targetSkillId
          ? [
              {
                skillId: item.targetSkillId,
                evidenceId: `${id}:${item.id}`,
                recall: exam.recallCriteria.includes(item.id),
              },
            ]
          : [],
      );
      const result = { ...grade, weakestAreas };
      return transaction(() => {
        const value = store({ ...exam, result });
        if (result.passed && credits.length) options.applyCredits(exam.target, credits);
        return value;
      });
    },
  };
}

export type CheckpointStorage = ReturnType<typeof openCheckpointStorage>;
