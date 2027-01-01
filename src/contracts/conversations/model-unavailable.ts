import { Predicate, Schema } from "effect";

/** Set on an error when a session cannot start because Cake does not have its model. */
export const modelUnavailableField = {
  modelUnavailable: Schema.optionalKey(Schema.Literal(true)),
};

export const isModelUnavailable = (error: unknown) =>
  Predicate.hasProperty(error, "modelUnavailable") && error.modelUnavailable === true;

/** Carries the reason from one error to the next. */
export const keepModelUnavailable = (error: unknown) =>
  isModelUnavailable(error) ? { modelUnavailable: true as const } : null;
