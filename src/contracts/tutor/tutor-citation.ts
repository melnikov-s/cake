import { Schema } from "effect";

export const TutorPage = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5000 }));
export const TutorQuote = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(1200));

export const TutorCitation = Schema.Struct({
  bookId: Schema.String.check(Schema.isUUID(4)),
  physicalPage: TutorPage,
  printedPage: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16)),
  quote: Schema.optionalKey(TutorQuote),
});
export interface TutorCitation extends Schema.Schema.Type<typeof TutorCitation> {}
