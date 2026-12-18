import type { ProviderSession } from "./cloud-agent";

/** Agent kind describes integration/routing, never ownership or permissions.
 * Narrow on authority before calling execution or synchronization operations.
 * This is a backend type, not a wire format or a list of enabled integrations. */
export type AgentRuntime<Event, Result> = {
  readonly agentKind: "local" | "remote-cake" | "external";
} & (LocalPiRuntime<Event, Result> | ProviderSession);

/** A borrowed, single-session binding. The owner opens and closes the native
 * session. Events and recovery evidence belong to that binding only. */
export interface LocalPiRuntime<Event, Result> {
  readonly authority: "pi";
  readonly sessionId: string;
  readonly observe: (listener: (event: Event) => void) => () => void;
  /** Delivery may return after a whole run or just queue insertion. Neither
   * admission nor an idle runtime proves settlement of a particular turn. */
  readonly send: (
    input: RuntimePrompt,
    admitted?: (receipt: "started" | "queued" | "handled") => void,
    preparation?: AbortSignal,
  ) => Promise<void>;
  /** Queue edits must never start a new run, even if the current one just ended. */
  readonly enqueue: (
    input: RuntimePrompt & { delivery: "steer" | "follow-up" },
  ) => Promise<"queued" | "handled">;
  readonly abort: () => Promise<void>;
  /** Correlate the actual native input event, never a queue timestamp, with
   * Cake's existing turn key. The binding owns the receipt and its history. */
  readonly recordConsumption: (turnId: string, timestamp: number) => void;
  readonly consumedAt: (turnId: string) => number | undefined;
  readonly hasConsumedInput: (turnId: string) => boolean;
  readonly inspect: (turnId: string) => TurnEvidence<Result>;
  readonly resume: (turnId: string, instruction: string) => Promise<void>;
}

export interface RuntimePrompt {
  readonly text: string;
  readonly images: Array<{ type: "image"; data: string; mimeType: string }>;
  /** Omit for idle-only edits and send-now. */
  readonly delivery?: "steer" | "follow-up";
}

type TurnEvidence<Result> =
  | { kind: "pending" }
  | { kind: "uncertain"; reason: string }
  | { kind: "resume"; instruction: string }
  | { kind: "settled"; result: Result };
