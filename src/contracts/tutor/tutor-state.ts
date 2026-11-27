import { Schema } from "effect";

export const TutorItemId = Schema.String.check(Schema.isUUID(4));
export const TutorTitle = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160));
export const TutorLevel = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 }));
export const TutorSkill = Schema.Struct({
  id: TutorItemId,
  title: TutorTitle,
  level: TutorLevel,
  misconception: Schema.String,
  reviewAt: Schema.NullOr(Schema.Number),
});
export interface TutorSkill extends Schema.Schema.Type<typeof TutorSkill> {}

const tutorItemFields = {
  id: TutorItemId,
  kind: Schema.Literal("topic"),
  title: TutorTitle,
  diagnosticComplete: Schema.Boolean,
};

export const TutorTopic = Schema.Struct({
  ...tutorItemFields,
  focusSkillId: Schema.NullOr(TutorItemId),
  difficulty: Schema.Int.check(Schema.isBetween({ minimum: -2, maximum: 2 })),
  skills: Schema.Array(TutorSkill),
});
export interface TutorTopic extends Schema.Schema.Type<typeof TutorTopic> {}

export const TutorState = Schema.Struct({
  items: Schema.Array(Schema.Struct(tutorItemFields)),
  active: Schema.NullOr(TutorTopic),
});
export interface TutorState extends Schema.Schema.Type<typeof TutorState> {}

export const TutorSelection = Schema.Union([
  Schema.TaggedStruct("CreateTopic", { title: TutorTitle }),
  Schema.TaggedStruct("SelectItem", { itemId: TutorItemId }),
]);
export type TutorSelection = typeof TutorSelection.Type;

export const TutorInlineMap = Schema.Struct({ skillMap: TutorTopic });
export const TUTOR_CONTEXT_ENTRY = "cake.tutor-context/v1";
export const TUTOR_RECORD_DIAGNOSTIC = "tutor_record_diagnostic";
export const TUTOR_UPDATE_SKILL_MAP = "tutor_update_skill_map";

export const tutorCommands = ["Show progress", "Harder", "Easier", "Just tell me"] as const;
export const tutorLevelLabels = [
  "Unaware",
  "Heard of it",
  "Can follow",
  "Can do with help",
  "Independent",
  "Can teach it",
] as const;
