import { Schema } from "effect";
import {
  keepModelUnavailable,
  modelUnavailableField,
} from "../../contracts/conversations/model-unavailable";

/** A call into Pi's SDK threw or rejected. Services above the adapter turn it into their own error. */
export class PiSdkError extends Schema.TaggedError<PiSdkError>()("PiSdkError", {
  operation: Schema.String,
  message: Schema.String,
  /** What Pi threw, so that diagnostics still say where. */
  cause: Schema.Defect(),
  ...modelUnavailableField,
}) {}

export const piSdkError = (operation: string) => (cause: unknown) =>
  new PiSdkError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
    cause,
    ...keepModelUnavailable(cause),
  });
