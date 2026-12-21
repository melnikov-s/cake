import type { InterviewResult } from "../interviews/interview";
import type { JsonValue } from "../serialization/json-contract";

/** Cake-owned scalar projection of a tool caller; no SDK objects escape the adapter. */
export interface CakeOperationRuntime {
  readonly sessionId?: string;
  readonly sessionFile?: string;
  readonly entryId?: string;
  readonly assistantEntryId?: string;
  readonly model?: { readonly provider: string; readonly id: string };
}

/** The transcript row a published card or question belongs to. */
export interface CakeCardOrigin {
  readonly assistantEntryId: string;
  readonly toolCallId: string;
}

/** Session-bound transcript capabilities implemented by the engine adapter. */
export interface CakeOperationHost {
  appendEntry(type: string, data: JsonValue): void | Promise<void>;
  /** Adapters whose tool row is itself the anchor supply it here instead of a transcript entry. */
  origin?(toolCallId: string): CakeCardOrigin;
  /** Adapters that do not own the tool result keep the validated answer beside the question. */
  settleInterview?(result: InterviewResult): Promise<void>;
  on?(
    event: "before_agent_start",
    handler: (event: {
      readonly systemPrompt: string;
    }) =>
      | void
      | { readonly systemPrompt: string }
      | Promise<void | { readonly systemPrompt: string }>,
  ): void;
}
