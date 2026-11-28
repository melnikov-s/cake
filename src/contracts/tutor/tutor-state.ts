import { Schema } from "effect";
import { TutorPage } from "./tutor-citation";
import { TutorCheckpointSnapshot, TutorQuiz } from "./tutor-checkpoint";
import { TutorMindMap, TutorMindMapNodeId } from "./tutor-mind-map";

export { TutorCitation, TutorQuote } from "./tutor-citation";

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

export const TutorPdfPageQuality = Schema.Literals(["empty", "sparse", "garbled", "layout"]);
export type TutorPdfPageQuality = typeof TutorPdfPageQuality.Type;
export const TutorPageOneSource = Schema.Literals(["labels", "page-text", "manual", "unconfirmed"]);
export const TutorPdfPageLimit = Schema.Struct({
  physicalPage: TutorPage,
  quality: TutorPdfPageQuality,
});
const TutorBookItem = Schema.Struct({
  id: TutorItemId,
  kind: Schema.Literal("book"),
  title: TutorTitle,
  pageCount: TutorPage,
  pageOneOffset: TutorPage,
  pageOneSource: Schema.optionalKey(TutorPageOneSource),
  warning: Schema.NullOr(Schema.String),
  outlineSource: Schema.Literals(["bookmarks", "estimated", "local"]),
  inverted: Schema.Boolean,
});
export interface TutorBookItem extends Schema.Schema.Type<typeof TutorBookItem> {}
export const TutorSection = Schema.Struct({
  id: TutorItemId,
  title: TutorTitle,
  startPage: TutorPage,
  endPage: TutorPage,
  tokenEstimate: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3000 })),
  sourceQuality: Schema.optionalKey(Schema.Literals(["readable", "partial", "unreadable"])),
});
export interface TutorSection extends Schema.Schema.Type<typeof TutorSection> {}
const TutorChapter = Schema.Struct({
  id: TutorItemId,
  title: TutorTitle,
  startPage: TutorPage,
  endPage: TutorPage,
  sections: Schema.Array(TutorSection),
});
export const TutorBookOutline = Schema.Struct({
  ...TutorBookItem.fields,
  activeChapterId: TutorItemId,
  activeSectionId: TutorItemId,
  limitedPages: Schema.optionalKey(Schema.Array(TutorPdfPageLimit)),
  chapters: Schema.Array(TutorChapter),
});
export const TutorBook = Schema.Struct({
  ...TutorBookOutline.fields,
  diagnosticComplete: TutorTopic.fields.diagnosticComplete,
  focusSkillId: TutorTopic.fields.focusSkillId,
  skills: TutorTopic.fields.skills,
  difficulty: TutorTopic.fields.difficulty,
});
export interface TutorBook extends Schema.Schema.Type<typeof TutorBook> {}

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const TutorBookProgress = Schema.Struct({
  bookId: TutorItemId,
  chapterTitle: TutorTitle,
  sectionTitle: TutorTitle,
  chapters: Schema.Array(
    Schema.Struct({
      chapterId: TutorItemId,
      skills: count,
      independentSkills: count,
      dueSkills: count,
    }),
  ),
});
export interface TutorBookProgress extends Schema.Schema.Type<typeof TutorBookProgress> {}

export const TUTOR_CITE_PAGE = "tutor_cite_page";
export const TUTOR_LOAD_SECTION = "tutor_load_section";
export const TutorPdfChunk = Schema.Struct({ size: Schema.Int, data: Schema.String });
export interface TutorPdfChunk extends Schema.Schema.Type<typeof TutorPdfChunk> {}

export const TutorState = Schema.Struct({
  items: Schema.Array(Schema.Union([Schema.Struct(tutorItemFields), TutorBookItem])),
  bookProgress: Schema.Array(TutorBookProgress),
  active: Schema.NullOr(Schema.Union([TutorTopic, TutorBook])),
  mindMap: Schema.NullOr(TutorMindMap),
  focusedMindMapNodeId: Schema.NullOr(TutorMindMapNodeId),
  checkpoints: TutorCheckpointSnapshot,
});
export interface TutorState extends Schema.Schema.Type<typeof TutorState> {}

export const TutorSelection = Schema.Union([
  Schema.TaggedStruct("UseQuizHint", {
    checkpointId: TutorQuiz.fields.id,
    questionId: TutorQuiz.fields.id,
  }),
  Schema.TaggedStruct("CreateTopic", { title: TutorTitle }),
  Schema.TaggedStruct("SelectItem", { itemId: TutorItemId }),
  Schema.TaggedStruct("SelectBookSection", {
    bookId: TutorItemId,
    chapterId: TutorItemId,
    sectionId: TutorItemId,
  }),
  Schema.TaggedStruct("FocusMindMapNode", {
    itemId: TutorItemId,
    chapterId: Schema.optionalKey(TutorItemId),
    nodeId: TutorMindMapNodeId,
  }),
  Schema.TaggedStruct("SetBookPageOne", { bookId: TutorItemId, physicalPage: TutorPage }),
  Schema.TaggedStruct("SetBookInverted", { bookId: TutorItemId, inverted: Schema.Boolean }),
]);
export type TutorSelection = typeof TutorSelection.Type;

export const TutorLesson = Schema.Struct({
  itemId: TutorItemId,
  sectionId: Schema.optionalKey(TutorItemId),
});
export interface TutorLesson extends Schema.Schema.Type<typeof TutorLesson> {}

export const TutorDiagnosticStatus = Schema.Literals(["new", "unanswered", "started"]);
export type TutorDiagnosticStatus = typeof TutorDiagnosticStatus.Type;

export const TutorDiagnosticStart = Schema.Struct({
  ...TutorLesson.fields,
  retry: Schema.Boolean,
});
export interface TutorDiagnosticStart extends Schema.Schema.Type<typeof TutorDiagnosticStart> {}

export const TutorInlineMap = Schema.Struct({ skillMap: TutorTopic });
export const TUTOR_CONTEXT_ENTRY = "cake.tutor-context/v1";
export const TUTOR_RECORD_DIAGNOSTIC = "tutor_record_diagnostic";
export const TUTOR_UPDATE_SKILL_MAP = "tutor_update_skill_map";

export const tutorCommands = ["Show progress", "Harder", "Easier", "Just tell me"] as const;
export const tutorDiagnosticPrompts = {
  topic: "Start the diagnostic",
  book: "Start the chapter diagnostic",
} as const satisfies Record<TutorState["items"][number]["kind"], string>;
export const tutorLevelLabels = [
  "Unaware",
  "Heard of it",
  "Can follow",
  "Can do with help",
  "Independent",
  "Can teach it",
] as const;
