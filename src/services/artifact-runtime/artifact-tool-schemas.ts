import Ajv, { type ValidateFunction } from "ajv";
import { Effect, type Schema } from "effect";
import { ArtifactRuntimeError } from "../../contracts/artifacts/artifact-runtime";
import type { ArtifactRuntimeTool } from "../../contracts/artifacts/artifact-runtime-descriptor";

interface CompiledArtifactTool {
  readonly definition: ArtifactRuntimeTool;
  readonly input: ValidateFunction;
  readonly output: ValidateFunction;
}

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
  operation: string,
) {
  if (!schema(value))
    return yield* new ArtifactRuntimeError({
      operation,
      message: new Ajv().errorsText(schema.errors),
    });
});
