import { Option, Schema } from "effect";

const id = Schema.NonEmptyString.check(Schema.isMaxLength(160));
const text = Schema.NonEmptyString.check(Schema.isMaxLength(2_000));
const answer = Schema.NonEmptyString.check(Schema.isMaxLength(4_000));
const pct = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }));
const positiveInt = Schema.Int.check(Schema.isGreaterThan(0));

export const TutorCheckpointKind = Schema.Literals(["quiz", "oral"]);
export type TutorCheckpointKind = typeof TutorCheckpointKind.Type;

export const TutorCheckpointTarget = Schema.Struct({
  itemId: id,
  chapterId: Schema.optionalKey(id),
});
export interface TutorCheckpointTarget extends Schema.Schema.Type<typeof TutorCheckpointTarget> {}

export function sameCheckpointTarget(a: TutorCheckpointTarget, b: TutorCheckpointTarget) {
  return a.itemId === b.itemId && a.chapterId === b.chapterId;
}

export const QuizOption = Schema.Struct({ id, text });
export const QuizQuestion = Schema.Struct({
  id,
  kind: Schema.Literals(["mcq", "short"]),
  prompt: text,
  options: Schema.optionalKey(Schema.Array(QuizOption)),
  skillId: Schema.optionalKey(id),
  citedPage: Schema.optionalKey(Schema.Int),
});
export interface QuizQuestion extends Schema.Schema.Type<typeof QuizQuestion> {}

export const QuizQuestionKey = Schema.Struct({
  ...QuizQuestion.fields,
  correctOptionId: Schema.optionalKey(id),
  rubricHint: text,
});
export interface QuizQuestionKey extends Schema.Schema.Type<typeof QuizQuestionKey> {}

export const QuizAnswer = Schema.Struct({
  questionId: id,
  answer,
  usedHint: Schema.optionalKey(Schema.Boolean),
});
export interface QuizAnswer extends Schema.Schema.Type<typeof QuizAnswer> {}

export const QuizFeedback = Schema.Struct({
  questionId: id,
  points: Schema.Literals([0, 1, 2]),
  feedback: text,
});
export interface QuizFeedback extends Schema.Schema.Type<typeof QuizFeedback> {}

export const OralCriterion = Schema.Struct({
  id,
  criterion: text,
  targetSkillId: Schema.optionalKey(id),
});
export interface OralCriterion extends Schema.Schema.Type<typeof OralCriterion> {}

export const OralRubricStatus = Schema.Literals(["queued", "probing", "passed", "needs_work"]);
export type OralRubricStatus = typeof OralRubricStatus.Type;

export const OralRubricItem = Schema.Struct({
  ...OralCriterion.fields,
  status: OralRubricStatus,
  evidenceNote: Schema.optionalKey(text),
});
export interface OralRubricItem extends Schema.Schema.Type<typeof OralRubricItem> {}

const gradeFields = { scorePct: pct, letterGrade: id, passed: Schema.Boolean };
const baseFields = {
  id,
  target: TutorCheckpointTarget,
  title: text,
  sourceLabel: text,
  passThresholdPct: pct,
};

const QuizResult = Schema.Struct({
  ...gradeFields,
  summaryNotes: text,
  feedback: Schema.Array(QuizFeedback),
});
const OralResult = Schema.Struct({ ...gradeFields, weakestAreas: Schema.Array(text) });
export const TutorQuiz = Schema.Struct({
  ...baseFields,
  kind: Schema.Literal("quiz"),
  questions: Schema.Array(QuizQuestion),
  result: Schema.NullOr(QuizResult),
});
export interface TutorQuiz extends Schema.Schema.Type<typeof TutorQuiz> {}

export const TutorOralExam = Schema.Struct({
  ...baseFields,
  kind: Schema.Literal("oral"),
  rubric: Schema.Array(OralRubricItem),
  prompt: Schema.NullOr(Schema.Struct({ text, revision: positiveInt })),
  result: Schema.NullOr(OralResult),
});
export interface TutorOralExam extends Schema.Schema.Type<typeof TutorOralExam> {}

export const TutorCheckpoint = Schema.Union([TutorQuiz, TutorOralExam]);
export type TutorCheckpoint = typeof TutorCheckpoint.Type;
export const TutorCheckpointSnapshot = Schema.Array(TutorCheckpoint);
export type TutorCheckpointSnapshot = typeof TutorCheckpointSnapshot.Type;

export const TutorCheckpointTurn = Schema.TaggedUnion({
  Start: { target: TutorCheckpointTarget, kind: TutorCheckpointKind },
  QuizAnswers: {
    checkpointId: id,
    answers: Schema.Array(QuizAnswer).check(Schema.isMinLength(1), Schema.isMaxLength(12)),
  },
  OralDefense: { checkpointId: id, revision: positiveInt, answer },
  FinishOral: { checkpointId: id },
  ReturnToChat: { target: TutorCheckpointTarget, checkpointId: Schema.optionalKey(id) },
});
export type TutorCheckpointTurn = typeof TutorCheckpointTurn.Type;

// One original Pi user turn, not a second transcript. Untrusted learner text stays inside JSON.
const PREFIX = "[Tutor checkpoint] ";
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(TutorCheckpointTurn));
export const isTutorCheckpointTurn = (value: string) => value.trimStart().startsWith(PREFIX);
export const encodeTutorCheckpointTurn = (turn: TutorCheckpointTurn) =>
  `${PREFIX}${JSON.stringify(turn).replaceAll("<", "\\u003c")}`;
export const decodeTutorCheckpointTurn = (value: string) => {
  if (!isTutorCheckpointTurn(value)) return undefined;
  return Option.getOrUndefined(decode(value.trimStart().slice(PREFIX.length)));
};

export function checkpointGrade(scorePct: number, passThresholdPct: number) {
  const letterGrade =
    scorePct >= 97
      ? "A+"
      : scorePct >= 93
        ? "A"
        : scorePct >= 90
          ? "A−"
          : scorePct >= 87
            ? "B+"
            : scorePct >= 83
              ? "B"
              : scorePct >= 80
                ? "B−"
                : scorePct >= 77
                  ? "C+"
                  : scorePct >= 73
                    ? "C"
                    : scorePct >= 70
                      ? "C−"
                      : scorePct >= 67
                        ? "D+"
                        : scorePct >= 63
                          ? "D"
                          : scorePct >= 60
                            ? "D−"
                            : "F";
  return { scorePct, letterGrade, passed: scorePct >= passThresholdPct };
}

export function oralRubricGrade(exam: Pick<TutorOralExam, "rubric" | "passThresholdPct">) {
  const assessed = exam.rubric.filter(
    (item) => item.status === "passed" || item.status === "needs_work",
  );
  if (!assessed.length) return null;
  const passed = assessed.filter((item) => item.status === "passed").length;
  return checkpointGrade(Math.round((passed / assessed.length) * 100), exam.passThresholdPct);
}
