import type { JsonObject, JsonValue } from "../serialization/json-contract";
import type { ModelSelection } from "./model-data";

export interface TemporaryAgentTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: JsonObject;
  /** A rejection reaches the model as a failed call. `done` ends the agent's work. */
  readonly execute: (
    input: JsonValue,
    signal: AbortSignal,
  ) => Promise<{ readonly text: string; readonly done?: boolean }>;
}

/** Work for an agent that has only these tools, and of which nothing is saved. */
export interface TemporaryAgentTask {
  readonly selection: ModelSelection;
  readonly systemPrompt: string;
  readonly prompt: string;
  readonly tools: readonly TemporaryAgentTool[];
  readonly signal: AbortSignal;
}

interface TemporaryAgentResult {
  /** Its last reply. Empty if it ended with a tool. */
  readonly text: string;
  /** Why the model stopped, if it failed. */
  readonly error?: string;
  readonly tokens: number;
  readonly costUsd: number;
}

export type RunTemporaryAgent = (task: TemporaryAgentTask) => Promise<TemporaryAgentResult>;
