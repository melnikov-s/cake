import { SessionManager, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Schema } from "effect";
import type { TSchema } from "typebox";
import type { RunTemporaryAgent, TemporaryAgentTool } from "../../../contracts/pi/temporary-agent";
import { jsonValueSchema } from "../../../contracts/serialization/json-contract";
import { runIsolatedSession } from "./isolated-session-runner";

const toolDefinition = (
  { name, description, parameters, execute }: TemporaryAgentTool,
  signal: AbortSignal,
): ToolDefinition => ({
  name,
  label: name,
  description,
  // SAFETY: a TypeBox schema is a JSON Schema at run time.
  parameters: parameters as TSchema,
  execute: async (_id, input, callSignal) => {
    const { text, done } = await execute(
      Schema.decodeUnknownSync(jsonValueSchema)(input),
      callSignal ?? signal,
    );
    return {
      content: [{ type: "text", text }],
      details: undefined,
      ...(done ? { terminate: true } : null),
    };
  },
});

/** Runs agents in memory, with the credentials and providers in `agentDir`. */
export const temporaryAgentRunner =
  ({ cwd, agentDir }: { readonly cwd: string; readonly agentDir: string }): RunTemporaryAgent =>
  async ({ selection, systemPrompt, prompt, tools, signal }) => {
    const { response, error, usage } = await runIsolatedSession({
      cwd,
      agentDir,
      sessionManager: SessionManager.inMemory(cwd),
      ephemeral: true,
      projectTrusted: false,
      systemPrompt,
      prompt,
      signal,
      model: { provider: selection.provider, id: selection.modelId },
      thinkingLevel: selection.thinkingLevel,
      modelPurpose: "temporary agent",
      cancellationMessage: "The temporary agent was cancelled",
      tools: tools.map(({ name }) => name),
      customTools: tools.map((tool) => toolDefinition(tool, signal)),
      capturePromptError: true,
    });
    return {
      text: response,
      ...(error ? { error } : null),
      tokens: usage?.tokens.total ?? 0,
      costUsd: usage?.cost ?? 0,
    };
  };
