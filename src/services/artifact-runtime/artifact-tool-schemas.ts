import { runInNewContext } from "node:vm";
import Ajv, { type ValidateFunction } from "ajv";
import { Effect, type Schema } from "effect";
import { ArtifactRuntimeError } from "../../contracts/artifacts/artifact-runtime";
import type { ArtifactRuntimeTool } from "../../contracts/artifacts/artifact-runtime-descriptor";

interface CompiledArtifactTool {
  readonly definition: ArtifactRuntimeTool;
  readonly input: ValidateFunction;
  readonly output: ValidateFunction;
}

/**
 * Schema and value both come from a widget. A pattern that backtracks, or references that multiply,
 * could otherwise keep the main process busy for hours.
 */
const VALIDATION_TIMEOUT_MS = 1_000;
const withinTimeLimit = (check: () => boolean): boolean =>
  runInNewContext("check()", { check }, { timeout: VALIDATION_TIMEOUT_MS });

export const compileArtifactTools = Effect.fn("ArtifactTools.compile")(
  (tools: readonly ArtifactRuntimeTool[]) =>
    Effect.try({
      try: () => {
        const ajv = new Ajv({ strict: false, allErrors: true, validateSchema: true });
        const compile = (schema: ArtifactRuntimeTool["inputSchema"]) => {
          // Its result would be a promise, which counts as valid whatever the value is.
          if (schema !== true && schema !== false && schema.$async)
            throw new Error("Asynchronous JSON schemas are not supported");
          return ajv.compile(schema);
        };
        return tools.map((definition): CompiledArtifactTool => ({
          definition,
          input: compile(definition.inputSchema),
          output: compile(definition.outputSchema),
        }));
      },
      catch: (cause) =>
        new ArtifactRuntimeError({
          operation: "definitions",
          message: cause instanceof Error ? cause.message : String(cause),
        }),
    }),
);

export const validateArtifactToolValue = Effect.fn("ArtifactTools.validate")(function* (
  schema: ValidateFunction,
  value: Schema.Json,
  operation: "input" | "output",
) {
  const message = yield* Effect.try({
    // Ajv stores errors on the validator until the next call. Read them in the same step.
    try: () =>
      withinTimeLimit(() => schema(value)) ? undefined : new Ajv().errorsText(schema.errors),
    catch: (cause) =>
      new ArtifactRuntimeError({
        operation,
        message: `The ${operation} could not be checked against its JSON schema. ${String(cause)}`,
      }),
  });
  if (message !== undefined) return yield* new ArtifactRuntimeError({ operation, message });
});
