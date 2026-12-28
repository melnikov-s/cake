import { Schema } from "effect";

/** A check for inputs in which one of several fields says what the call is about. */
export const exactlyOne = (...keys: readonly string[]) =>
  Schema.makeFilter<object>(
    (input) =>
      keys.filter((key) => key in input).length === 1 || `Pass exactly one of ${keys.join(", ")}`,
  );
