import { Schema } from "effect";
import { TutorCitation } from "./tutor-citation";

/** PDF viewer position at learner submit. Null means no PDF page was visible. */
export const TutorPdfView = Schema.NullOr(
  Schema.Struct({
    bookId: TutorCitation.fields.bookId,
    physicalPage: TutorCitation.fields.physicalPage,
  }),
);
export type TutorPdfView = typeof TutorPdfView.Type;
