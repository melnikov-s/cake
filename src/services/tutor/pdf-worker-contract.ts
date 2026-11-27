import { Schema } from "effect";

const pdfPath = Schema.String;
const pdfPage = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5000 }));
const chapter = Schema.Struct({ startPage: pdfPage, endPage: pdfPage });
export const TutorPdfWorkerRequest = Schema.Union([
  Schema.TaggedStruct("Extract", { path: pdfPath }),
  Schema.TaggedStruct("Render", { path: pdfPath, physicalPage: pdfPage }),
  Schema.TaggedStruct("Plan", {
    pages: Schema.Array(Schema.String),
    chapters: Schema.Array(chapter),
  }),
]);
export type TutorPdfWorkerRequest = typeof TutorPdfWorkerRequest.Type;

export const MAX_TUTOR_PAGE_IMAGE_DIMENSION = 1440;
export const MAX_TUTOR_PAGE_IMAGE_BYTES = 512 * 1024;
const imageDimension = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: MAX_TUTOR_PAGE_IMAGE_DIMENSION }),
);
export const TutorPdfRenderedPage = Schema.Struct({
  data: Schema.String.check(Schema.isMaxLength(Math.ceil(MAX_TUTOR_PAGE_IMAGE_BYTES / 3) * 4)),
  mimeType: Schema.Literals(["image/png", "image/jpeg"]),
  width: imageDimension,
  height: imageDimension,
});
export interface TutorPdfRenderedPage extends Schema.Schema.Type<typeof TutorPdfRenderedPage> {}
