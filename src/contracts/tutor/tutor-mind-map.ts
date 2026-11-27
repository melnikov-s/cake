import { Schema } from "effect";
import { TutorPage } from "./tutor-citation";

const tutorId = Schema.String.check(Schema.isUUID(4));

export const TUTOR_SET_MIND_MAP = "tutor_set_mind_map";
export const TUTOR_GENERATE_MIND_MAP = "Generate Mind Map";
const drillPrefix = "Drill in Tutor: ";
export const tutorMindMapDrillPrompt = (node: TutorMindMapNode) =>
  drillPrefix + JSON.stringify(node.label);
export const isTutorMindMapCommand = (prompt: string) =>
  prompt.toLowerCase() === TUTOR_GENERATE_MIND_MAP.toLowerCase() ||
  prompt.toLowerCase().startsWith(drillPrefix.toLowerCase());

export const tutorMindMapLimits = { nodes: 30, edges: 90, id: 80, summary: 600, pages: 40 };
export const TutorMindMapNodeId = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(tutorMindMapLimits.id),
  Schema.isPattern(/^\S+$/),
);

const mapScopeFields = {
  itemId: tutorId,
  chapterId: Schema.optionalKey(tutorId),
};
export interface TutorMindMapScope {
  readonly itemId: string;
  readonly chapterId?: string;
}

const nodeFields = {
  id: TutorMindMapNodeId,
  label: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(160)),
  summary: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(tutorMindMapLimits.summary),
  ),
  level: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 5 })),
  skillId: Schema.optionalKey(tutorId),
};
export const TutorMindMapNode = Schema.Struct({
  ...nodeFields,
  source: Schema.optionalKey(
    Schema.Struct({
      start: TutorPage,
      startLabel: Schema.NonEmptyString,
      label: Schema.NonEmptyString,
    }),
  ),
});
export interface TutorMindMapNode extends Schema.Schema.Type<typeof TutorMindMapNode> {}

const TutorMindMapEdge = Schema.Struct({
  from: TutorMindMapNodeId,
  to: TutorMindMapNodeId,
  relation: Schema.optionalKey(Schema.Literals(["prerequisite", "related"])),
});

export const TutorMindMapInputNode = Schema.Struct({
  ...nodeFields,
  pages: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(tutorMindMapLimits.pages))),
});

export const TutorMindMapInput = Schema.Struct({
  ...mapScopeFields,
  nodes: Schema.Array(TutorMindMapInputNode).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(tutorMindMapLimits.nodes),
  ),
  edges: Schema.Array(TutorMindMapEdge).check(Schema.isMaxLength(tutorMindMapLimits.edges)),
});
export interface TutorMindMapInput extends Schema.Schema.Type<typeof TutorMindMapInput> {}

export const TutorMindMap = Schema.Struct({
  ...TutorMindMapInput.fields,
  nodes: Schema.Array(TutorMindMapNode).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(tutorMindMapLimits.nodes),
  ),
  updatedAt: Schema.Int,
});
export interface TutorMindMap extends Schema.Schema.Type<typeof TutorMindMap> {}

export function tutorMindMapPageRange(pages: string | undefined) {
  const match = pages?.trim().match(/^(?:pp?\.\s*)?([1-9]\d*)(?:\s*[-–—]\s*([1-9]\d*))?$/i);
  if (!match) return undefined;
  const start = Number(match[1]);
  const end = match[2] ? Number(match[2]) : start;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return undefined;
  return { start, end };
}
