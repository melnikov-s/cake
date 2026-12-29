import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { Schema } from "effect";
import type { IntegrationTool } from "../../../integration-sdk";
import { jsonObjectSchema } from "../../../contracts/serialization/json-contract";

/** A tool that Cake gives one private session, for Pi's agent. It can replace one of Pi's own. */
export const privateToolDefinition = ({
  name,
  description,
  parameters,
  call,
}: IntegrationTool): ToolDefinition => ({
  name,
  label: name,
  description,
  // SAFETY: a TypeBox schema is a JSON Schema at run time.
  parameters: parameters as TSchema,
  executionMode: "sequential",
  execute: async (callId, input, signal) => ({
    content: [
      ...(
        await call(Schema.decodeUnknownSync(jsonObjectSchema)(input), {
          callId,
          signal: signal ?? new AbortController().signal,
        })
      ).content,
    ],
    details: undefined,
  }),
});
