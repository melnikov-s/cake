/** Proposed backend port, not a transport codec. An adapter must validate and
 * authorize the wire response before exposing any of these values. */
export interface CloudAgentProvider {
  readonly open: (
    request: {
      readonly providerId: string;
      readonly endpoint: `https://${string}`;
      readonly authRef: string;
      readonly accountId: string;
      readonly project: { readonly cakeProjectId: string; readonly providerProjectId: string };
      readonly target:
        | { readonly kind: "create"; readonly idempotencyKey: string }
        | { readonly kind: "attach"; readonly sessionId: string };
    },
    signal: AbortSignal,
  ) => Promise<(ProviderSession & { readonly agentKind: "external" }) | Denied>;
}

interface Denied {
  readonly kind: "access-denied";
}

/** Provider registration fixes endpoint and tenant. A new account, audience
 * or visibility policy invalidates the checkpoint, even at the same cursor. */
interface Scope {
  readonly providerId: string;
  readonly accountId: string;
  readonly providerProjectId: string;
  readonly sessionId: string;
  readonly accessRevision: string;
}

export interface ProviderCheckpoint {
  readonly scope: Scope;
  readonly cursor: string;
  /** Contiguous within this authorized feed, not a global event number. */
  readonly sequence: number;
}

interface Message {
  readonly messageId: string;
  /** Echo only the viewing submitter's correlation key, never a teammate's. */
  readonly submissionKey?: string;
  readonly author: { readonly id: string; readonly kind: "person" | "agent" | "system" };
  readonly turnId: string;
  readonly text: string;
}

interface Turn {
  readonly turnId: string;
  readonly requestedBy: string;
  readonly state: "queued" | "running" | "completed" | "failed" | "canceled";
}

interface Execution {
  readonly turns: readonly Turn[];
  readonly queue: readonly string[];
}

type Change = {
  readonly kind: "change";
  readonly eventId: string;
  readonly previousCursor: string;
  readonly checkpoint: ProviderCheckpoint;
  readonly update:
    | { readonly kind: "message"; readonly message: Message }
    | { readonly kind: "remove-message"; readonly messageId: string }
    | { readonly kind: "execution"; readonly execution: Execution };
};

export type ProviderFrame =
  | Change
  | { readonly kind: "caught-up"; readonly checkpoint: ProviderCheckpoint }
  | { readonly kind: "cursor-expired" | "access-changed" }
  | Denied;

type Submission =
  | {
      readonly kind: "accepted";
      readonly idempotencyKey: string;
      readonly messageId: string;
      readonly turnId: string;
    }
  | { readonly kind: "rejected"; readonly reason: string }
  | { readonly kind: "unknown" }
  | Denied;

/** The provider owns session lifetime, originals, execution order and settlement.
 * Aborting a request or observation never asks the provider to stop execution. */
export interface ProviderSession {
  readonly authority: "provider";
  readonly sessionId: string;
  readonly snapshot: (signal: AbortSignal) => Promise<
    | Denied
    | {
        readonly kind: "snapshot";
        readonly checkpoint: ProviderCheckpoint;
        readonly messages: readonly Message[];
        readonly execution: Execution;
        readonly permissions: readonly ("submit" | "cancel-own" | "cancel-any")[];
      }
  >;
  readonly changes: (
    after: ProviderCheckpoint,
    signal: AbortSignal,
  ) => AsyncIterable<ProviderFrame>;
  readonly submit: (
    input: { readonly idempotencyKey: string; readonly text: string },
    signal: AbortSignal,
  ) => Promise<Submission>;
  readonly lookupSubmission: (
    idempotencyKey: string,
    signal: AbortSignal,
  ) => Promise<Submission | { readonly kind: "not-admitted" }>;
  readonly cancel: (
    turnId: string,
    signal: AbortSignal,
  ) => Promise<Denied | { readonly kind: "requested" | "already-terminal" | "not-found" }>;
}
