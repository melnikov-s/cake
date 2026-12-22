import { Schema } from "effect";
import { AutomationTarget } from "./automation-control";

const offset = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const cursor = Schema.Int.check(Schema.isGreaterThan(0));
const sourceId = Schema.String.check(Schema.isUUID(4));
export const AutomationNotesPageInput = Schema.Struct({
  before: Schema.optionalKey(cursor),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 12 }))),
});
export const AutomationNoteReadInput = Schema.Struct({
  sourceId,
  offset: Schema.optionalKey(offset),
});
export const AutomationNoteWriteInput = Schema.Struct({
  text: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100_000)),
});
export const AutomationNotesTarget = Schema.Struct({
  ...AutomationTarget.fields,
  ...AutomationNotesPageInput.fields,
});
export const AutomationNoteTarget = Schema.Struct({
  ...AutomationTarget.fields,
  ...AutomationNoteReadInput.fields,
});
export const AutomationNote = Schema.Struct({
  sourceId,
  sourceSessionId: Schema.String,
  text: Schema.String,
});
export const AutomationNotePage = Schema.Struct({
  ...AutomationNote.fields,
  offset,
  totalChars: offset,
  nextOffset: Schema.NullOr(offset),
});
export const AutomationNotesPage = Schema.Struct({
  notes: Schema.Array(AutomationNotePage),
  nextBefore: Schema.NullOr(cursor),
});
export interface AutomationNotesPage extends Schema.Schema.Type<typeof AutomationNotesPage> {}
export interface AutomationNotePage extends Schema.Schema.Type<typeof AutomationNotePage> {}
export interface AutomationNoteReadInput extends Schema.Schema.Type<
  typeof AutomationNoteReadInput
> {}
export interface AutomationNotesPageInput extends Schema.Schema.Type<
  typeof AutomationNotesPageInput
> {}
