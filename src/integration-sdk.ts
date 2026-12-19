/** Public, standalone TypeScript contract. A trusted integration module default-exports a CakeIntegration. */
export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [key: string]: Json };
export type Options = Readonly<Record<string, Json>>;

export interface IntegrationDescriptor {
  readonly id: string;
  readonly name: string;
  /** Static declarations only. Reading descriptors must not connect or load a catalog. */
  readonly capabilities?: IntegrationCapabilities;
}
export interface IntegrationCapabilities {
  readonly tools?: boolean;
  readonly steer?: boolean;
  readonly queue?: boolean;
  /** Live actions are also checked against the methods actually returned by open(). */
  readonly queueEdit?: boolean;
  readonly queuePause?: boolean;
  readonly queueMove?: boolean;
  readonly queueSendNow?: boolean;
  readonly queueSteer?: boolean;
  readonly fork?: boolean;
  readonly attachments?: boolean;
  readonly configure?: boolean;
  readonly receipts?: boolean;
  readonly recover?: boolean;
}
export interface SessionBinding {
  readonly sessionId: string;
  readonly integrationId: string;
  /** Opaque; never parsed, used as a path, or assumed globally unique by Cake. */
  readonly nativeRef: string;
}
export interface ModelSelection {
  readonly provider?: string;
  readonly modelId?: string;
  readonly options?: Options;
}
export interface IntegrationOption {
  readonly id: string;
  readonly label: string;
  readonly type: "string" | "number" | "boolean" | "select";
  readonly choices?: readonly string[];
  readonly default?: Json;
}
export interface AuthenticationInteraction {
  readonly request: (input: {
    readonly kind: "confirm" | "text" | "secret" | "select" | "manual_code";
    readonly message: string;
    readonly placeholder?: string;
    readonly options?: ReadonlyArray<{ readonly id: string; readonly label: string }>;
    readonly signal?: AbortSignal;
  }) => Promise<string | undefined>;
  readonly notify: (
    event:
      | { readonly type: "info"; readonly message: string }
      | { readonly type: "progress"; readonly message: string }
      | { readonly type: "auth_url"; readonly url: string; readonly instructions?: string }
      | {
          readonly type: "device_code";
          readonly verificationUri: string;
          readonly userCode: string;
        },
  ) => void;
}

export interface IntegrationProvider {
  readonly id: string;
  readonly name: string;
  readonly authenticated?: boolean;
  readonly authTypes?: readonly ("api_key" | "oauth")[];
  readonly authLabel?: string;
  readonly authSource?: string;
}
export interface IntegrationModel {
  readonly provider: string;
  readonly id: string;
  readonly name: string;
  readonly options?: readonly IntegrationOption[];
  readonly contextWindow?: number;
  readonly available?: boolean;
  readonly reasoning?: boolean;
  readonly input?: readonly ("text" | "image")[];
}
export interface IntegrationCatalog {
  readonly providers: readonly IntegrationProvider[];
  readonly models: readonly IntegrationModel[];
  readonly defaults?: ModelSelection;
  readonly options?: readonly IntegrationOption[];
}
export interface IntegrationModels {
  catalog(request?: {
    readonly refresh?: boolean;
    readonly signal?: AbortSignal;
  }): Promise<IntegrationCatalog>;
  validate?(
    selection: ModelSelection,
    signal?: AbortSignal,
    catalog?: IntegrationCatalog,
  ): Promise<void>;
  authenticate?(request: {
    readonly provider: string;
    readonly action: "login" | "logout";
    readonly authType?: "api_key" | "oauth";
    readonly interaction?: AuthenticationInteraction;
    readonly signal?: AbortSignal;
  }): Promise<void>;
  inherit?(parent: ModelSelection): Promise<ModelSelection | undefined>;
}
export interface IntegrationTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: Options;
  execute(input: Options, signal?: AbortSignal): Promise<Json>;
}
export interface IntegrationResources {
  readonly instructions: string;
  readonly skills?: readonly {
    readonly name: string;
    readonly description: string;
    readonly path: string;
  }[];
}
export interface IntegrationHost {
  /** Read before each turn to pick up the current instructions and skill index. */
  resources(): Promise<IntegrationResources>;
  readonly tools?: readonly IntegrationTool[];
  readonly workspace?: IntegrationWorkspace;
}
export interface IntegrationWorkspace {
  readonly workingDirectory: string;
  status?(): Promise<Json>;
  diff?(): Promise<string>;
}
export interface OpenSessionRequest extends SessionBinding {
  readonly workingDirectory: string;
  readonly host: IntegrationHost;
  readonly model?: ModelSelection;
  /** Emit in causal order, including settlement even on failure/stop. */
  readonly emit: (event: IntegrationEvent) => void;
}
export interface IntegrationInput {
  /** Stable idempotency key, including across reconnects. */
  readonly turnId: string;
  readonly text: string;
  readonly delivery: "prompt" | "steer" | "follow-up";
  readonly attachments?: readonly Options[];
  readonly metadata?: Options;
}
export type InputReceipt = "pending" | "consumed" | "canceled";
export interface IntegrationMessage {
  readonly id: string;
  readonly role: "user" | "assistant" | "system" | "tool";
  readonly text: string;
  readonly turnId?: string;
  readonly timestamp?: number;
}
export interface IntegrationSnapshot {
  readonly messages: readonly IntegrationMessage[];
  /** Optional rich Cake rendering (parts, extension UI, usage). Cake validates before projection. */
  readonly presentation?: Options;
  readonly streaming: boolean;
  readonly title?: string;
  readonly model?: ModelSelection;
  readonly cursor?: string;
  readonly activeTurnIds?: readonly string[];
  /** Include the live pause state when queue.pause is supported. */
  readonly queuePaused?: boolean;
}
export type IntegrationEvent =
  | { readonly type: "presentation"; readonly event: Options }
  | { readonly type: "snapshot"; readonly snapshot: IntegrationSnapshot }
  | {
      readonly type: "settled";
      readonly turnId: string;
      readonly outcome: "complete" | "failed" | "aborted";
      readonly message?: string;
      readonly result?: string;
    }
  | { readonly type: "disconnected"; readonly message: string };
/** One owner. Return only inputs that have not been consumed, with the same IDs as submit.
 * Emit a snapshot when the queue changes independently, and settled/aborted for withdrawn inputs. */
export interface IntegrationQueue {
  list(): Promise<readonly IntegrationInput[]>;
  remove(turnId: string): Promise<void>;
  pause?(paused: boolean): Promise<void>;
  edit?(turnId: string, text: string): Promise<void>;
  move?(turnId: string, beforeTurnId?: string): Promise<void>;
  /** Promote an already queued turn. This is distinct from submitting a new steer. */
  steer?(turnId: string): Promise<void>;
  sendNow?(turnId: string): Promise<void>;
}
export interface IntegrationSession {
  /** Resolved native identity when the host did not request a specific session. */
  readonly nativeRef?: string;
  /** Lazy feeds are an alternative to host.emit. Subscribe before yielding the initial state. */
  observe?(channel: "updates" | "lifecycle", signal: AbortSignal): AsyncIterable<IntegrationEvent>;
  /** Optional integration-specific extensions, distinct from standard session capabilities. */
  readonly extensions?: readonly string[];
  invoke?(
    operation: string,
    args: readonly Json[],
    signal?: AbortSignal,
  ): Promise<Json | undefined>;
  snapshot(): Promise<IntegrationSnapshot>;
  /** Resolve on durable acceptance, not completion. Reject unsupported delivery modes. */
  submit(input: IntegrationInput, signal?: AbortSignal): Promise<void | string>;
  stop(reason?: Options): Promise<void>;
  close(): Promise<void>;
  readonly queue?: IntegrationQueue;
  receipt?(turnId: string): Promise<InputReceipt | undefined>;
  recover?(inputs: readonly IntegrationInput[], paused: boolean): Promise<void>;
  configure?(model: ModelSelection): Promise<void>;
  history?(cursor: string): Promise<IntegrationSnapshot>;
  fork?(
    messageId: string,
    title: string,
  ): Promise<{
    readonly nativeRef: string;
    readonly location?: string;
    readonly artifactPointers?: readonly Options[];
  }>;
}
export interface IntegrationHistory {
  listMessages?(binding: SessionBinding, workingDirectory: string, query: Options): Promise<Json>;
  readMessage?(binding: SessionBinding, workingDirectory: string, query: Options): Promise<Json>;
  fork?(
    binding: SessionBinding,
    workingDirectory: string,
    request: { messageId: string; title: string; destinationWorkingDirectory: string },
  ): Promise<{ nativeRef: string; artifactPointers?: readonly Options[] }>;
  inspect(
    binding: SessionBinding,
    workingDirectory: string,
  ): Promise<IntegrationSnapshot | undefined>;
  /** Metadata only. Identity lookups need neither titles nor conversation bodies. */
  discover?(
    workingDirectory: string,
    options?: { readonly identitiesOnly?: boolean; readonly exclude?: readonly string[] },
  ): AsyncIterable<{
    readonly nativeRef: string;
    readonly title?: string;
    readonly createdAt?: string;
    readonly modifiedAt?: string;
    readonly presentation?: Options;
  }>;
  receipt?(
    binding: SessionBinding,
    workingDirectory: string,
    turnId: string,
  ): Promise<InputReceipt | undefined>;
}
export interface CakeIntegration extends IntegrationDescriptor {
  /** Creation is explicit; omitted means the integration accepts Cake's new ID as nativeRef. */
  create?(request: {
    readonly sessionId: string;
    readonly workingDirectory: string;
    readonly model?: ModelSelection;
  }): Promise<string>;
  open(request: OpenSessionRequest): Promise<IntegrationSession>;
  readonly models?: IntegrationModels;
  readonly history?: IntegrationHistory;
  workspace?(workingDirectory: string): Promise<IntegrationWorkspace>;
  dispose?(): Promise<void>;
}
