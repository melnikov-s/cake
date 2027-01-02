/** Public, standalone TypeScript contract. A trusted integration module default-exports a CakeIntegration, a CakeVoiceIntegration or a CakeImageIntegration. */
export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [key: string]: Json };
export type Options = Readonly<Record<string, Json>>;

/** Icons Cake draws itself. */
export type IntegrationIconName =
  | "lake"
  | "river"
  | "waves"
  | "water"
  | "cloud"
  | "spark"
  | "robot"
  | "terminal"
  | "bolt"
  | "leaf"
  | "flask"
  | "globe";
/** A Cake icon by name, or a small image. SVG, HTML and URLs are not accepted. */
export type IntegrationIcon =
  | IntegrationIconName
  | {
      readonly mimeType: "image/png" | "image/jpeg" | "image/gif" | "image/webp";
      /** Base64 without a data URL prefix. At most 750 KB before encoding; 64 × 64 is plenty. */
      readonly data: string;
    };

export interface IntegrationDescriptor {
  readonly id: string;
  readonly name: string;
  /**
   * Marks your sessions in lists, the left rail and above the composer. The user can choose
   * another in Settings, and that choice wins. Cake ignores an icon it can't use.
   */
  readonly icon?: IntegrationIcon;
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
  /**
   * A copy of a session can go on by itself, with everything the original had up to a message.
   * `IntegrationSession.fork()` copies a session that is open. `IntegrationHistory.fork()` copies
   * the saved conversation, also while the original runs and into another working directory.
   */
  readonly fork?: boolean;
  /** Obeys `OpenSessionRequest.readOnly`. Otherwise Cake never forks for read-only work. */
  readonly readOnly?: boolean;
  /**
   * Obeys `OpenSessionRequest.onlyHostTools`. Otherwise Cake never gives the agent work that must
   * stay away from the user's files, such as building a widget for another chat.
   */
  readonly onlyHostTools?: boolean;
  readonly attachments?: boolean;
  readonly configure?: boolean;
  readonly receipts?: boolean;
  /** Cake journals Project Session inputs and calls recover() with unsettled ones after a restart. */
  readonly recover?: boolean;
  /**
   * The agent works in a cloud or remote workspace, not a local checkout. Cake creates no
   * local worktree and hides local git, changes, Terminal and VS Code controls for its
   * sessions. Defaults to true when the integration implements `workspace()`.
   */
  readonly remoteWorkspace?: boolean;
  /**
   * Sessions implement `pruneTools()`: tool activity can leave the agent's context while the
   * dialogue stays. Cake offers Tool Prune only where this is declared.
   */
  readonly toolPrune?: boolean;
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
  /**
   * The value is a credential. Cake never shows it in a picker, writes it into a message or
   * gives it to an agent. Users can still save one in a model preset.
   */
  readonly secret?: boolean;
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
    /** A message is waiting: answer with the last list you know, even if you would now renew it. */
    readonly cached?: boolean;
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
export interface IntegrationToolCall {
  /**
   * The `id` of the `tool` part, or nested call, that shows this call in your transcript. Cake
   * puts the question, HTML visual or widget it publishes on that row, live and after reload.
   * Never reuse an ID for a different call in the session or its forks. Calling again with the
   * same ID, for example after a reconnect, runs the call again. At most 256 characters.
   */
  readonly callId: string;
  readonly signal?: AbortSignal;
}
export interface IntegrationToolResult {
  /** What the model should read, in order. Images are included, such as a rendered widget. */
  readonly content: readonly IntegrationOutputContent[];
  /** The same result as data. */
  readonly value: Json;
}
export interface IntegrationTool {
  readonly name: string;
  readonly description: string;
  readonly parameters: Options;
  /**
   * Runs a call your agent made. Required for cards on the tool row, images in results and
   * building widgets. `interview.open` waits as long as the user needs, so do not add your own
   * timeout; abort `signal` when the turn stops. It rejects once the turns that were running when
   * it was called have all settled, because nobody is left to read the answer.
   */
  call(input: Options, call: IntegrationToolCall): Promise<IntegrationToolResult>;
  /** Data only: no card on a tool row and no images. */
  execute(input: Options, signal?: AbortSignal): Promise<Json>;
}
/** A skill folder. `path` is its SKILL.md. */
export interface IntegrationSkill {
  readonly name: string;
  readonly description: string;
  readonly path: string;
}
export interface IntegrationResources {
  readonly instructions: string;
  readonly skills?: readonly IntegrationSkill[];
}
export interface FramedIntegrationInput {
  /** Combined Cake reminders, extra notes and non-image attachment text (empty when none). */
  readonly context: string;
  /** The exact text the user typed (without Cake reminders). */
  readonly userText: string;
  /** Context wrapped in `<cake_context>…</cake_context>`, or empty string when there is none. */
  readonly contextBlock: string;
  /** Ready-to-send prompt text (`contextBlock` followed by `userText`). */
  readonly text: string;
  /** Inline image attachments decoded from `input.attachments`. */
  readonly images: readonly { readonly data: string; readonly mimeType: string }[];
}
export interface UnwrappedIntegrationInput {
  readonly context: readonly string[];
  readonly userText: string;
}
export interface IntegrationHostInput {
  /**
   * Separates Cake's injected reminders and non-image attachments into a `<cake_context>` block
   * ahead of the user's words, so reloaded transcripts can strip Cake context and display what
   * the user actually typed.
   */
  frame(
    input: IntegrationInput,
    options?: { readonly notes?: readonly string[] },
  ): FramedIntegrationInput;
  /** Wraps a standalone system note (such as a restart continuation) in `<cake_context>`. */
  wrapContext(text: string): string;
  /** Strips `<cake_context>` blocks from stored prompt text, returning extracted notes and user text. */
  unwrap(rawText: string): UnwrappedIntegrationInput;
  /** Whether another Cake session sent this input (nobody there can see or resume a paused queue). */
  isCrossSession(input: Pick<IntegrationInput, "text">): boolean;
}
export interface IntegrationHost {
  /** Read before each turn to pick up the current instructions and skill index. */
  resources(): Promise<IntegrationResources>;
  /**
   * The skills that the user can run by name in Cake: their own, the project's and Cake's. Offer
   * those that your agent doesn't find by itself as `/skill:name`, or under Cake's own name for a
   * `cake:` one. They are for the user, so don't tell the model about them. Absent when the agent
   * may not have them or can't read this computer's files.
   */
  commandSkills?(): Promise<readonly IntegrationSkill[]>;
  readonly tools?: readonly IntegrationTool[];
  readonly workspace?: IntegrationWorkspace;
  /** Helpers for framing Cake context/attachments and reading stored `<cake_context>` blocks. */
  readonly input?: IntegrationHostInput;
}
export interface IntegrationWorkspace {
  readonly workingDirectory: string;
  status?(): Promise<Json>;
  diff?(): Promise<string>;
}
export interface OpenSessionRequest extends SessionBinding {
  readonly workingDirectory: string;
  readonly host: IntegrationHost;
  /** Same private directory passed to `initialize`. Present for installed integrations. */
  readonly dataDir?: string;
  readonly model?: ModelSelection;
  /** Emit in causal order, including settlement even on failure/stop. */
  readonly emit: (event: IntegrationEvent) => void;
  /**
   * Moves this Cake session to another native session, for example a pruned copy. Resolves once
   * Cake has saved it in one step, and only then may you use the new one. If it rejects, stay
   * with the old one: Cake will open that again. Absent when the session isn't bound.
   */
  readonly replaceNativeRef?: (nativeRef: string) => Promise<void>;
  /**
   * Present on every open of a session that was forked to go on with its parent's context. A
   * provider reuses the parent's prompt cache only if everything before the new message is the
   * same. So keep the system prompt and the tool list that the conversation began with, even if
   * `host.resources()` or the working directory differ by now.
   */
  readonly fork?: boolean;
  /**
   * Refuse to change files when a tool runs: a Project Chat, or a fork for read-only work. In a
   * fork, keep offering the tool, because its absence would change the prompt.
   */
  readonly readOnly?: boolean;
  /**
   * A read-only subagent that was given one task. `host.resources()` has all it needs to know, so
   * leave out what your agent would add by itself: instruction files such as AGENTS.md, skills and
   * editing tools. Load tools that few tasks need only on demand. Keep every safeguard.
   */
  readonly minimalContext?: boolean;
  /**
   * `host.resources()` begins with who the agent is and has every rule it needs, for example in
   * voice mode. Put it first in the system prompt and leave out your own rules. The rest of a normal
   * session stays. An agent that cannot change its system prompt ignores this.
   */
  readonly ownRules?: boolean;
  /**
   * `host.tools` is everything the agent may use, and `host.resources()` all it may be told. Offer
   * no tool of your own, no MCP server, skill, hook, plugin or instruction file, and no web access.
   * A refusal when a tool runs is not enough. If you can't be sure, reject `open` or the first turn
   * and say why. Present only if you declare `onlyHostTools`.
   */
  readonly onlyHostTools?: boolean;
  /**
   * Ask before each tool call that could change something, including shell commands. If it answers
   * with a reason, refuse the call with that text. Cake refuses its own `cake` tool by itself.
   */
  readonly refusal?: () => Promise<string | undefined>;
  /**
   * Present for a permanent chat, where Cake alone decides when the context starts over. Turn off
   * the agent's own compaction. Ask after each step of a reply that has more to do, with what the
   * context holds by then, and with `exceeded` when the model refused a request as too long. If it
   * answers true, keep the finished steps, make no further request and settle the turn as
   * complete. Cake finishes the reply in a new session.
   */
  readonly continueElsewhere?: (context: ReplyContext | "exceeded") => boolean;
  /**
   * Present for a permanent chat. Tell it what each tool gave the model, your own tools included,
   * but not what a subagent's tools gave the subagent. If it answers with text, put that after the
   * result, where the model reads it before its next step.
   */
  readonly afterTool?: (output: IntegrationToolOutput) => string | undefined;
  /**
   * Present for a permanent chat, where no shell command may run long. Name the shell that runs
   * your agent's commands, and have the agent use the program you get instead, also for commands in
   * the background. Don't use it for anything else, such as MCP servers.
   */
  readonly limitShell?: LimitShell;
  /**
   * Present for a permanent chat, which keeps every skill active that is run in it. Tell it when a
   * skill reaches the model in a way that your parts don't show. You don't need it for a `skill`
   * part, or when the agent opens the skill's file with `read` or `bash`.
   */
  readonly skillLoaded?: (skill: LoadedSkillFile) => void;
}
export interface LoadedSkillFile {
  /** Who ran it. */
  readonly by: "user" | "agent";
  /** Its SKILL.md. Cake reads the name and text there, so that what was asked with it stays out. */
  readonly path?: string;
  /** Goes before the name in the file. */
  readonly name?: string;
  /** What the model got, for a skill without a file. */
  readonly text?: string;
}
/**
 * Answers with the path of a program that has the shell's name and takes the same arguments. At
 * Cake's limit it stops the command with everything it started, says so in its output and exits
 * with 124.
 */
export type LimitShell = (
  /** Its path. */
  shell: string,
  options?: {
    /** Limit only what writes to a terminal, if other programs can find this one by its name. */
    readonly terminalOnly?: boolean;
  },
) => Promise<string>;
/** What the model got from one tool call. */
export interface IntegrationToolOutput {
  /** Without images. */
  readonly text: string;
  /** The arguments of the call, if it was to the `cake` tool. */
  readonly cakeCall?: Options;
  /** It started a shell command that goes on in the background. */
  readonly background?: boolean;
}
/** How full the context is during a reply. */
export interface ReplyContext {
  readonly tokens: number;
  readonly contextWindow: number;
}
/** `busy` and `unchanged` changed nothing. */
export type ToolPruneOutcome = "compacted" | "unchanged" | "busy";
export interface IntegrationInput {
  /** Stable idempotency key, including across reconnects. */
  readonly turnId: string;
  /** Model input including any attached Cake reminders. */
  readonly text: string;
  /** Exact visible user input when Cake provided separate context. Display and store displayText ?? text for user and queue rows. */
  readonly displayText?: string;
  readonly delivery: "prompt" | "steer" | "follow-up";
  readonly attachments?: readonly IntegrationAttachment[];
  readonly metadata?: Options;
}
export type InputReceipt = "pending" | "consumed" | "canceled";
/**
 * One of the people using a session. Leave it out unless several people can use the session.
 * Cake shows `name` and `id` as plain text and shortens long ones; never put markup in them.
 */
export interface IntegrationSender {
  /** Whether this is the person using Cake. Cake never works this out from `name` or `id`. */
  readonly isCurrentUser: boolean;
  readonly name?: string;
  /**
   * Stable identity, such as an email address. Cake shows it when there is no name, and when
   * the name alone would mislead, for example because two people share it.
   */
  readonly id?: string;
}
export interface IntegrationMessage {
  readonly id: string;
  readonly role: "user" | "assistant" | "system" | "tool";
  /** Who wrote a user message. Without it, the message is shown as the user's own. */
  readonly sender?: IntegrationSender;
  readonly text: string;
  readonly turnId?: string;
  readonly timestamp?: number;
}
export interface IntegrationSourcePosition {
  readonly line: number;
  readonly column?: number;
}
export interface IntegrationSourceRange {
  readonly start: IntegrationSourcePosition;
  readonly end?: IntegrationSourcePosition;
}
export interface IntegrationSourceLocation {
  readonly path: string;
  readonly view?: "changes";
  readonly side?: "before" | "after";
  readonly base?: string;
  readonly revision?: string;
  readonly range?: IntegrationSourceRange;
  readonly ranges?: readonly IntegrationSourceRange[];
}
export interface IntegrationAnnotation {
  readonly id: string;
  readonly messageId: string;
  readonly artifactId?: string;
  readonly entryId?: string;
  readonly selectedText: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly contextBefore: string;
  readonly contextAfter: string;
  readonly comment?: string;
}
export interface IntegrationInputReference {
  readonly kind: "input";
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly byteLength: number;
}
interface IntegrationWidgetItem {
  readonly itemId: string;
  readonly data?: Json;
  readonly widget: {
    readonly lineageId: string;
    readonly revision: number;
    readonly title?: string;
  };
}
/** Input data comes from the host. Paths are backend-local; do not send to a remote service without permission. */
export type IntegrationAttachment =
  | IntegrationInputReference
  | { readonly kind: "forwarded-input"; readonly name: string; readonly reference: string }
  | ({ readonly inputReference?: IntegrationInputReference } & (
      | { readonly kind: "text"; readonly name: string; readonly text: string }
      | { readonly kind: "file"; readonly name: string; readonly path: string }
      | {
          readonly kind: "image";
          readonly name: string;
          readonly mimeType: string;
          readonly data: string;
          readonly originalPath?: string;
        }
      | {
          readonly kind: "source";
          readonly name: string;
          readonly location: IntegrationSourceLocation;
          readonly selectedText?: string;
          readonly comment?: string;
          readonly document?: {
            readonly uri: string;
            readonly side: "before" | "after";
            readonly range: IntegrationSourceRange;
          };
        }
      | {
          readonly kind: "browser";
          readonly name: string;
          readonly url: string;
          readonly tagName: string;
          readonly selector: string;
          readonly outerHTML: string;
          readonly text: string;
        }
      | { readonly kind: "annotation"; readonly annotations: readonly IntegrationAnnotation[] }
      | ({ readonly kind: "widget-item"; readonly name: string } & IntegrationWidgetItem)
    ));
export type IntegrationOutputContent =
  | { readonly type: "text"; readonly text: string }
  | {
      readonly type: "image";
      readonly mimeType: string;
      /** Base64 without a data URL prefix. */ readonly data: string;
    };
export interface IntegrationToolActivity {
  readonly name: string;
  readonly command?: string;
  /** Display arguments, usually JSON.stringify(args), or a growing string while inputStreaming. */
  readonly input: string;
  readonly output?: string;
  readonly outputContent?: readonly IntegrationOutputContent[];
  readonly filePath?: string;
  /** Unified diff. */
  readonly diff?: string;
  readonly state: "approval" | "running" | "success" | "error" | "denied" | "interrupted";
  readonly durationMs?: number;
}
export interface IntegrationNestedTool extends IntegrationToolActivity {
  readonly id: string;
  readonly outputAvailability: "live" | "unavailable";
  readonly inputUnavailable?: boolean;
  readonly argumentsBytes?: number;
  readonly errorSummary?: string;
}
export interface IntegrationResponse {
  readonly provider: string;
  readonly modelId: string;
  readonly retention: "short" | "long";
  readonly requestedAt: number;
  readonly inputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}
interface IntegrationWorkLog {
  readonly origin?: "compacted";
}
/** Stable, ordered display units. Reuse the same id when updating a part or restoring history. */
export type IntegrationPart = { readonly id: string; readonly originalHistory?: boolean } & (
  | {
      readonly kind: "text";
      readonly role: "user" | "assistant";
      /** Who wrote a user message. Without it, the message is shown as the user's own. */
      readonly sender?: IntegrationSender;
      /** Original user input identity, separate from the native message and display IDs. On a
       * user message, Cake uses it to replace its own row for the message it just sent. */
      readonly turnId?: string;
      readonly text: string;
      readonly status: "streaming" | "complete" | "error";
      readonly entryId?: string;
      readonly renderKey?: string;
      readonly renderAs?: "markdown";
      readonly requestedAt?: number;
      /** On a final reply, every input it answers. A session that sent several of them then gets
       * the reply once; otherwise it gets it again for each. Settle each of these inputs. */
      readonly responseToTurnIds?: readonly string[];
      readonly response?: IntegrationResponse;
    }
  | { readonly kind: "context"; readonly title: string; readonly text: string }
  | {
      readonly kind: "skill";
      readonly name: string;
      readonly content: string;
      readonly entryId?: string;
      readonly renderKey?: string;
    }
  | (IntegrationWorkLog & {
      /** Only summaries the provider makes visible to users. */ readonly kind: "reasoning";
      readonly text: string;
      readonly status: "streaming" | "complete";
      readonly response?: IntegrationResponse;
    })
  | (IntegrationWorkLog & {
      readonly kind: "command";
      readonly command: string;
      readonly output: string;
      readonly excludeFromContext: boolean;
      readonly state: "running" | "success" | "error";
    })
  | (IntegrationWorkLog &
      IntegrationToolActivity & {
        readonly kind: "tool";
        readonly inputStreaming?: boolean;
        readonly startedAt?: number | null;
        readonly nestedCalls?: {
          readonly calls: readonly IntegrationNestedTool[];
          readonly complete?: boolean;
        };
        readonly response?: IntegrationResponse;
      })
  | {
      readonly kind: "attachment";
      readonly name: string;
      readonly mediaType: string;
      readonly attachmentKind: "file" | "image" | "source" | "browser" | "widget-item";
      readonly data?: string;
      readonly location?: IntegrationSourceLocation;
      readonly selectedText?: string;
      readonly comment?: string;
      readonly url?: string;
      readonly tagName?: string;
      readonly selector?: string;
      readonly outerHTML?: string;
      readonly browserText?: string;
      readonly widgetItem?: IntegrationWidgetItem;
      readonly inputReference?: IntegrationInputReference;
    }
  | { readonly kind: "annotation"; readonly annotations: readonly IntegrationAnnotation[] }
  | {
      readonly kind: "notice";
      readonly tone: "info" | "warning" | "error";
      readonly title: string;
      readonly detail?: string;
      readonly retryAt?: number;
      readonly stopSource?: { readonly title: string; readonly href: string };
    }
  | {
      readonly kind: "review-run";
      readonly operationId: string;
      readonly threadIds: readonly string[];
      readonly commentCount: number;
      readonly status: "running" | "complete" | "error";
    }
  | {
      readonly kind: "compaction";
      readonly summary: string;
      readonly tokensBefore: number;
      readonly firstKeptEntryId?: string;
    }
);
export interface IntegrationContextMetadata {
  readonly estimatedTokens: number;
  readonly lastModelActivityAt?: string;
  readonly cacheObservation?: {
    readonly provider: string;
    readonly observedAt: string;
    readonly readTokens: number;
    readonly writeTokens: number;
    readonly write1hTokens?: number;
  };
}
export interface IntegrationUsage {
  readonly tokens: {
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
    readonly total: number;
  };
  /** Cumulative session cost in USD. */
  readonly cost: number;
  readonly context?: {
    readonly tokens: number | null;
    readonly contextWindow: number;
    readonly percent: number | null;
  };
  /**
   * The provider's prompt cache for this conversation, as of the latest model request. Cake
   * counts down to `expiresAt` beside the context gauge. Report it again after each request, and
   * leave it out when you don't know, or when the next request can't reuse the cache, such as
   * after a compaction or a change of model.
   */
  readonly cache?: {
    /** Milliseconds since the epoch. */
    readonly expiresAt: number;
    /** How long the cache lasts after each use, in milliseconds. */
    readonly lifetimeMs: number;
  };
}
export interface IntegrationExtensionUi {
  readonly title?: string;
  readonly statuses: readonly { readonly key: string; readonly text: string }[];
}
export type IntegrationExtensionEvent =
  | { readonly kind: "status"; readonly key: string; readonly text?: string }
  | { readonly kind: "title"; readonly title: string }
  | {
      readonly kind: "diagnostic";
      readonly diagnostic: {
        readonly id: string;
        readonly severity: "info" | "warning" | "error";
        readonly source: "extension" | "skill" | "prompt" | "package" | "compatibility" | "runtime";
        readonly message: string;
        readonly path?: string;
        readonly method?: string;
      };
    };
export type IntegrationActivityEvent =
  | {
      readonly type: "part-updated";
      readonly part: IntegrationPart;
    }
  | { readonly type: "part-removed"; readonly partId: string }
  | { readonly type: "streaming"; readonly streaming: boolean }
  | {
      readonly type: "usage-updated";
      readonly usage: IntegrationUsage;
      readonly diagnostics?: readonly string[];
    }
  | { readonly type: "extension-ui"; readonly event: IntegrationExtensionEvent }
  | {
      readonly type: "snapshot-updated";
      readonly snapshot: IntegrationSnapshot;
    };
export type IntegrationLifecycle =
  | {
      readonly _tag: "Runtime";
      readonly sessionId: string;
      readonly ready: boolean;
      readonly streaming: boolean;
      readonly activeTurnIds: readonly string[];
    }
  | { readonly _tag: "StreamingChanged"; readonly sessionId: string; readonly streaming: boolean }
  | {
      readonly _tag: "TurnAccepted";
      readonly sessionId: string;
      readonly turnId: string;
      readonly delivery: string;
    }
  | {
      readonly _tag: "TurnSettled";
      readonly sessionId: string;
      readonly turnId: string;
      readonly outcome: "complete" | "failed" | "aborted";
      readonly message?: string;
      readonly stopped?: boolean;
    };
/** A slash command your agent understands. Cake suggests it and submits `/name args` as input. */
export interface IntegrationCommand {
  /** Without the leading slash, and without spaces. */
  readonly name: string;
  readonly description?: string;
  /** Shown after the name, for example `<path>`. */
  readonly argumentHint?: string;
  /** Enter runs a command (default). A skill is completed in the composer to add a request. */
  readonly kind?: "command" | "skill";
}
/**
 * The run that Stop would end now. Report it when several people use the session. Cake asks
 * before it ends a run that anyone other than the current user started or wrote in.
 */
export interface IntegrationRun {
  /** Names this run only: the next run needs another ID, even if the same person starts it. */
  readonly id: string;
  /** Who started it. If you cannot name someone else, `{ isCurrentUser: false }` is enough. */
  readonly startedBy?: IntegrationSender;
  /** Everyone whose messages are part of it so far. */
  readonly participants?: readonly IntegrationSender[];
}
/** One command or agent that runs outside a turn. Leave out what you don't know. */
export interface IntegrationBackgroundJob {
  /** Names this job only, for as long as the session is open. */
  readonly id: string;
  /** What your agent said that it does. Never a guess from the command: without this, Cake names
   * the job after the start of `command` or `task`. */
  readonly description?: string;
  /**
   * The full command that it runs, with its line breaks. Cake shows it as plain text when the user
   * opens the job, at most the first 16,000 characters.
   */
  readonly command?: string;
  /** For an agent instead of a command: what it was asked to do. Shown in the same place. */
  readonly task?: string;
  /** `queued` only if you know that it waits for its turn. A quiet job is still running. */
  readonly state?: "running" | "queued";
  /** When it began to run or to wait, in milliseconds. */
  readonly since?: number;
  /** `backgroundJobOutput` can read what it wrote. */
  readonly hasOutput?: boolean;
}
export interface IntegrationBackgroundJobOutput {
  /** The end of what it wrote. Cake shows the last 200 lines, as plain text. */
  readonly text: string;
}
export interface IntegrationSnapshot {
  readonly messages: readonly IntegrationMessage[];
  /** When present these replace messages for display. Keep recoverable originals in messages or use text parts with entryId and responseToTurnIds. */
  readonly parts?: readonly IntegrationPart[];
  readonly usage?: IntegrationUsage;
  readonly contextMetadata?: IntegrationContextMetadata;
  readonly diagnostics?: readonly string[];
  readonly extensionUi?: IntegrationExtensionUi;
  readonly streaming: boolean;
  /** The complete list for this session. Emit a new snapshot when it changes. */
  readonly commands?: readonly IntegrationCommand[];
  readonly title?: string;
  /**
   * This session's own web page, for example `https://agents.example.com/sessions/42?team=a`.
   * For a `remoteWorkspace` session, Cake turns the cloud marker above the composer into a link
   * to it and offers to copy it. Set it as soon as the remote session exists, on this and later
   * snapshots. Cake saves it: leaving it out keeps the last one, and `null` removes it.
   * Only `https:` URLs of at most 2,048 characters, without spaces; Cake ignores anything else.
   * Users share it, so never include a token or other credential.
   */
  readonly webUrl?: string | null;
  readonly model?: ModelSelection & {
    readonly name?: string;
    /**
     * Options really in force, if your agent reports them: after its own defaults and limits,
     * whether or not the user chose one. `null` is an option whose value your agent does not
     * tell; never fill in a guess. Cake shows the option for reasoning effort on the model
     * button. Without this field it reads your model catalog to learn whether there is one.
     */
    readonly effectiveOptions?: Options;
  };
  readonly cursor?: string;
  /** From an anchored history read: continuation toward newer originals. */
  readonly newerCursor?: string;
  /** Executing work only, including startup or cleanup not reflected by streaming. Exclude queued inputs. */
  readonly activeTurnIds?: readonly string[];
  /**
   * Your agent still does work outside a turn, such as a subagent in the background. The session
   * can be idle and accept a message meanwhile. Cake keeps the session open until it ends. A
   * delegated task whose turn is over is finished only then, with what your agent said last. If
   * your agent then takes a turn about it, keep this or `backgroundCommand` until that turn ends:
   * Cake takes a snapshot without them as your word that nothing follows. Leave out commands that
   * simply keep running, such as a development server. Emit a new snapshot when it changes.
   */
  readonly backgroundWork?: boolean;
  /**
   * A command that your agent started is still running outside a turn, such as a test run or a
   * development server. Cake keeps the session open until it ends, and the computer awake for up to
   * an hour after the session's last event. A delegated task is finished only once it has ended, as
   * with `backgroundWork`. In every other way the session is idle. Emit a new snapshot when it
   * changes.
   */
  readonly backgroundCommand?: boolean;
  /**
   * What `backgroundWork` and `backgroundCommand` stand for: the complete list of what runs outside
   * a turn now. Cake shows it in the chat and the session list. Emit a new snapshot when a job
   * starts, ends or changes its state, never for its output. Without this field Cake only says that
   * something runs in the background; an empty list means that nothing does.
   */
  readonly backgroundJobs?: readonly IntegrationBackgroundJob[];
  /**
   * Who the running work belongs to. Emit a new snapshot as soon as it changes, for example
   * when someone joins. Cake forgets it when a snapshot leaves it out or nothing is running.
   */
  readonly run?: IntegrationRun;
  /** Include the live pause state when queue.pause is supported. */
  readonly queuePaused?: boolean;
  /**
   * Whether the user asked to stop after this step. Include it, also as `false`, while something
   * runs that `stopAfterStep` can end. Cake offers that only then.
   */
  readonly stopsAfterStep?: boolean;
}
export type IntegrationEvent =
  | IntegrationActivityEvent
  | { readonly type: "snapshot"; readonly snapshot: IntegrationSnapshot }
  | {
      readonly type: "settled";
      readonly turnId: string;
      readonly outcome: "complete" | "failed" | "aborted";
      readonly message?: string;
      readonly result?: string;
      /**
       * This input got no answer because a limit of the plan is used up, which `plan-limit` has
       * just reported. Cake sends a scheduled message again after the reset, and only then.
       */
      readonly refusedByPlan?: true;
      /**
       * Whether the agent read the input before its turn ended. Report it for steering, which can
       * arrive too late. Used when Cake holds the queue, so without `session.queue`.
       *
       * - `false`: Cake submits the input again with the same `turnId`, so forget it: leave it out
       *   of your snapshots, and answer `undefined` from `receipt`. After `complete`, steering goes
       *   out right away as the next turn, ahead of the queue. After `aborted` or `failed`, it
       *   waits and goes out ahead of what the user sends next.
       * - `true`: it stays in the conversation and is never sent again.
       * - Left out: after `complete`, the input counts as read. After `aborted` or `failed`, Cake
       *   can't tell about steering, so it keeps the message waiting like an unread one, and tells
       *   the user that the agent may have read it. It goes out again with a new `turnId`. Any
       *   other input counts as read.
       */
      readonly read?: boolean;
      /**
       * `stopAfterStep` was asked for when this turn ended. With `aborted`, that ended it, and Cake
       * shows it as stopped by the user. With `complete`, it finished by itself first.
       */
      readonly stoppedAfterStep?: true;
    }
  /**
   * The agent did something that changes nothing else you report, such as a step of a subagent in
   * the background. An hour without any event makes work count as stuck, and Cake then lets the
   * computer sleep. Never emit this on a timer.
   */
  | { readonly type: "progress" }
  /**
   * A job in `backgroundJobs` wrote something, at `at` in milliseconds. Emit it at most about once a
   * second for each job, when you learn of it. Never read the output on a timer to find out.
   */
  | { readonly type: "background-output"; readonly jobId: string; readonly at: number }
  /**
   * Your agent's program ended while `backgroundWork`, `backgroundCommand` or a turn that it took
   * by itself went on, and no input of Cake's was running. Emit the snapshot without them just
   * before, with nothing awaited in between, or a delegated task counts as finished in good order.
   * Cake says so in the conversation and to the chat that started the session. Don't emit it from
   * `close`: Cake notices that by itself.
   */
  | { readonly type: "background-lost" }
  /**
   * A turn that your agent took by itself failed or was interrupted, or its program ended in a
   * turn. Or background work ended, and you can't tell whether such a turn follows. Inputs of
   * Cake's still get their own `settled`. Emit it before the snapshot that shows
   * the end. A delegated task that went on in that turn ends like it, so nothing of it lands.
   */
  | {
      readonly type: "own-turn-ended";
      readonly outcome: "failed" | "aborted";
      readonly message?: string;
      /** As on `settled`: a used-up limit of the plan ended the turn. */
      readonly refusedByPlan?: true;
    }
  /**
   * The provider said whether a limit of the user's plan is used up, in its answer to one of the
   * user's own requests. Report every refusal, even a repeated one. Never ask only to find out.
   * Requires `reportsPlanLimits`.
   */
  | {
      readonly type: "plan-limit";
      readonly reached: true;
      /** Tells the plan's limits apart, such as "five_hour". */
      readonly limitId: string;
      /** The only models it covers, such as "opus". */
      readonly scope?: string;
      /** ISO 8601. Leave it out if the provider names no reset. */
      readonly resetsAt?: string;
    }
  | { readonly type: "plan-limit"; readonly reached: false }
  | { readonly type: "disconnected"; readonly message: string };
/** Observers may also report runtime facts on a host-managed lifecycle feed.
 * These are not submissions or commands; emit ordinary session events via request.emit. */
export type IntegrationObservation =
  | IntegrationEvent
  /** Only an already-registered host companion can receive state. Never registers code. */
  | {
      readonly type: "extension-ui";
      readonly event:
        | IntegrationExtensionEvent
        | { readonly kind: "companion-state"; readonly id: string; readonly state: Json };
    }
  /** Independently observed lifecycle facts. Use settled for work submitted through the host. */
  | { readonly type: "lifecycle"; readonly event: IntegrationLifecycle }
  | {
      readonly type: "turn-accepted";
      readonly turnId: string;
      readonly delivery: IntegrationInput["delivery"];
    }
  | {
      readonly type: "turn-settled";
      readonly turnId: string;
      readonly outcome: "complete" | "failed" | "aborted";
      readonly stopped?: boolean;
      readonly message?: string;
    };
/** One owner. Return only inputs that have not been consumed, with the same IDs as submit.
 * Emit a snapshot when the queue changes independently, and settled/aborted for withdrawn inputs. */
export interface IntegrationQueue {
  list(): Promise<readonly IntegrationInput[]>;
  /** Withdraw only unconsumed input. Never stop a turn that already started. */
  remove(turnId: string): Promise<void>;
  pause?(paused: boolean): Promise<void>;
  edit?(turnId: string, text: string): Promise<void>;
  move?(turnId: string, beforeTurnId?: string): Promise<void>;
  /** Promote an already queued turn. This is distinct from submitting a new steer. */
  steer?(turnId: string): Promise<void>;
  /**
   * End the current run and send this input. `run` is present if you report runs, and names the
   * one the user chose to end. If another run is current by then, reject and stop nothing.
   */
  sendNow?(turnId: string, run?: Pick<IntegrationRun, "id">): Promise<void>;
}
/** Something in the agent's context: its instructions, a tool, a skill, a message. */
export interface IntegrationContextSource {
  readonly id: string;
  readonly title: string;
  /** The exact text the agent gets. Omit it if you don't know it. */
  readonly text?: string;
  /** Where it comes from, such as a file's path. */
  readonly source?: string;
  /** `original` marks a message, which Cake shows in full. */
  readonly kind?: "original";
  /** Its size with everything in `children`. Cake estimates it from the text if you omit it. */
  readonly tokens?: number;
  /** `false` for what the agent could load but does not have. It is in no total. */
  readonly loaded?: false;
  readonly children?: readonly IntegrationContextSource[];
}
export interface IntegrationContextOutline {
  readonly sources: readonly IntegrationContextSource[];
  /** The size of everything that is loaded. */
  readonly tokens?: number;
  /** For the user: how the sizes were found, or what is missing. */
  readonly notice?: string;
  /** For the user: why there are no sources, such as a session without a message. */
  readonly unavailable?: string;
}
export interface IntegrationSession {
  /** Resolved native identity when the host did not request a specific session. */
  readonly nativeRef?: string;
  /** Lazy feeds are an alternative to host.emit. Subscribe before yielding the initial state. */
  observe?(
    channel: "updates" | "lifecycle",
    signal: AbortSignal,
  ): AsyncIterable<IntegrationObservation>;
  /** Optional integration-specific extensions, distinct from standard session capabilities. */
  readonly extensions?: readonly string[];
  invoke?(
    operation: string,
    args: readonly Json[],
    signal?: AbortSignal,
  ): Promise<Json | undefined>;
  snapshot(): Promise<IntegrationSnapshot>;
  /**
   * Resolve on durable acceptance, not completion. Reject unsupported delivery modes. Once `signal`
   * aborts, the user is told that the input was not sent: reject, and never send it later.
   */
  submit(input: IntegrationInput, signal?: AbortSignal): Promise<void | string>;
  /**
   * End the current run. `run` is present if you report runs, and names the one the user chose
   * to stop. If another run is current by then, reject and stop nothing.
   */
  stop(reason?: Options, run?: Pick<IntegrationRun, "id">): Promise<void>;
  /**
   * End the current run between two steps: the response that the model is giving now and every tool
   * call in it finish and are saved, and the model is not asked again. Then settle the turn with
   * `stoppedAfterStep`, and hold what waits in the queue. `false` takes the request back. It ends
   * with the run, however that ends. Resolve once it is noted, and reject if no step runs.
   * `run` is as in `stop`. Leave this out if your agent can't do it. Never end a tool for it.
   */
  stopAfterStep?(stop: boolean, run?: Pick<IntegrationRun, "id">): Promise<void>;
  close(): Promise<void>;
  /**
   * When the agent's program began to start, in milliseconds, for as long as it does. A message
   * may wait longer for that than for a running agent, so give up on a start by yourself.
   */
  readonly startingSince?: number | undefined;
  readonly queue?: IntegrationQueue;
  receipt?(turnId: string): Promise<InputReceipt | undefined>;
  /** After a restart: reconcile against native receipts, admit unknown IDs once, keep paused inputs queued. */
  recover?(inputs: readonly IntegrationInput[], paused: boolean): Promise<void>;
  configure?(model: ModelSelection): Promise<void>;
  /**
   * Take tool calls, tool results and reasoning out of the agent's context, and keep every user
   * and assistant message in its role and order. Never call a model, summarize, or send the kept
   * messages again as new input. The original must stay recoverable. Prune in place, or prepare
   * another native session and switch with `request.replaceNativeRef`. Reject on failure, with
   * the session as it was. An input whose text is exactly `/toolprune` asks for the same at its
   * place in the queue: settle it like any other, and go on with the queue even if it fails.
   */
  pruneTools?(): Promise<ToolPruneOutcome>;
  /**
   * What the agent has in its context now, for the Context dialog. The user asked for it, so it
   * may take a few seconds. Never start a turn, call a model or change the session.
   */
  contextOutline?(signal: AbortSignal): Promise<IntegrationContextOutline>;
  history?(cursor: string): Promise<IntegrationSnapshot>;
  /**
   * The latest output of a job in `backgroundJobs` with `hasOutput`. Read only its end: it can be
   * huge. Cake asks when the user opens the job, and again after `background-output`.
   */
  backgroundJobOutput?(jobId: string): Promise<IntegrationBackgroundJobOutput>;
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
  /** Read a page of archived history without opening a live session. */
  page?(
    binding: SessionBinding,
    workingDirectory: string,
    cursor: string,
  ): Promise<IntegrationSnapshot>;
  listMessages?(binding: SessionBinding, workingDirectory: string, query: Options): Promise<Json>;
  readMessage?(binding: SessionBinding, workingDirectory: string, query: Options): Promise<Json>;
  /** Copies the saved conversation up to and including a message. It may be running meanwhile. */
  fork?(
    binding: SessionBinding,
    workingDirectory: string,
    request: { messageId: string; title: string; destinationWorkingDirectory: string },
  ): Promise<{ nativeRef: string; artifactPointers?: readonly Options[] }>;
  inspect(
    binding: SessionBinding,
    workingDirectory: string,
  ): Promise<IntegrationSnapshot | undefined>;
  /**
   * The size of a session's context, which `sessions.list` asks for each row it returns. Read only
   * a small local record: never start your agent, call a service or load the conversation. It may be
   * running. Return `undefined` if the size is unknown. Without this method, Cake knows only the
   * `usage.context` that an open session reported.
   */
  contextMetadata?(
    binding: SessionBinding,
    workingDirectory: string,
  ): Promise<IntegrationContextMetadata | undefined>;
  /**
   * What `inspect` and `page` never return, because your agent does not save it. Cake tells agents
   * that read a session, so that they don't take it for something that never happened. Without
   * `parts`, Cake assumes both.
   */
  readonly omits?: ReadonlyArray<"tools" | "reasoning">;
  /**
   * The absolute path of the local file your agent writes this conversation to now, if there is
   * one. Agents search it themselves. Leave it out for conversations kept elsewhere.
   */
  transcriptFile?(binding: SessionBinding, workingDirectory: string): Promise<string | undefined>;
  /** Metadata only. Identity lookups need neither titles nor conversation bodies. */
  discover?(
    workingDirectory: string,
    options?: { readonly identitiesOnly?: boolean; readonly exclude?: readonly string[] },
  ): AsyncIterable<{
    readonly nativeRef: string;
    readonly title?: string;
    readonly createdAt?: string;
    readonly modifiedAt?: string;
    readonly messageCount?: number;
    readonly parentSessionId?: string;
    readonly resolved?: boolean;
    readonly draft?: boolean;
    readonly contextMetadata?: IntegrationContextMetadata;
  }>;
  receipt?(
    binding: SessionBinding,
    workingDirectory: string,
    turnId: string,
  ): Promise<InputReceipt | undefined>;
}
/** One limit of the user's subscription plan. */
export interface PlanLimit {
  /** The period it covers, such as "5 hours" or "Week". */
  readonly name: string;
  /** What it covers, when that is not everything, such as a model. */
  readonly scope?: string;
  /** How much is used, from 0 to 100. */
  readonly usedPercent: number;
  /** ISO 8601. Leave it out while the provider names no reset. */
  readonly resetsAt?: string;
}
/** How many tokens the model processed. The four never overlap. */
export interface TokenCounts {
  /** New input: neither read from nor written to the prompt cache. */
  readonly input: number;
  readonly cacheWrite: number;
  readonly cacheRead: number;
  readonly output: number;
}
export interface TokenUsageRequest {
  /** Milliseconds since the epoch: from `since`, up to but not including `until`. */
  readonly since: number;
  readonly until: number;
  /** Every session that Cake has for your integration. Report only on these. */
  readonly sessions: readonly SessionBinding[];
  /** The folders of the user's projects, for an agent that keeps its sessions there. */
  readonly workingDirectories: readonly string[];
  readonly signal: AbortSignal;
}
/**
 * What one message cost: everything from one prompt until the next, so usually several steps. A
 * step is one response of the model. Messages that were queued during a reply don't start one.
 */
export interface MessageUsage {
  /** Everything the model read in the first step: new input, cache writes and cache reads. */
  readonly context: number;
  readonly steps: number;
  readonly costUsd: number;
  /** What each kind of token cost, in USD. */
  readonly costs: TokenCounts;
  /**
   * `first` starts a session. `expired-cache` had to save most of its context again after a break.
   * Cake keeps both apart from the others.
   */
  readonly exception?: "first" | "expired-cache";
}
/** What one session used of one model in the period. Several rows may have the same session. */
export interface TokenUsageRow {
  /** Cake's ID, from the request. */
  readonly sessionId: string;
  /** Unix milliseconds of a response. Group within one hour, or omit for period-only totals. */
  readonly at?: number;
  readonly model: string;
  readonly tokens: TokenCounts;
  /**
   * What the tokens cost at public API prices, in USD. Leave it out if you don't know the price,
   * and report such tokens in a row of their own. Never use 0 for an unknown price.
   */
  readonly costUsd?: number;
  /** Where the session ran, in case Cake no longer knows. */
  readonly workingDirectory?: string;
  /** For work inside a session that Cake didn't start itself, such as your agent's own subagents. */
  readonly kind?: "subagent" | "side-chat" | "other";
  /**
   * The messages whose first step is in this row. Leave out those with an unknown price. Without
   * this field in any row, Cake says that your messages are not included.
   */
  readonly messages?: readonly MessageUsage[];
}
/** A voice that Cake can speak replies with. The user chooses it in Settings → Speech output. */
export interface IntegrationVoice {
  /** Permanent: the user's choice refers to it. */
  readonly id: string;
  readonly name: string;
  /** What it speaks, in words for the user, such as "English". */
  readonly language?: string;
  /** Why it can't speak now, in a short sentence for the user. */
  readonly unavailable?: string;
  /** For a voice that the user downloads first. Implement `download` and `remove` with it. */
  readonly download?: { readonly bytes: number; readonly installed: boolean };
}
export interface IntegrationSpeechAudio {
  /** Mono. Floats are from -1 to 1. */
  readonly samples: Float32Array | Int16Array;
  /** From 8000 to 96000, and the same for a whole request. */
  readonly sampleRate: number;
}
export interface IntegrationVoices {
  /** Cake asks at start and after a download or removal. Must not load a model. */
  list(): Promise<readonly IntegrationVoice[]>;
  /**
   * Speaks one phrase, at most 2,000 characters of plain text. Yield audio as soon as there is
   * some: Cake plays it at once and applies the user's speaking speed itself. `signal` aborts when
   * the user interrupts; stop the actual work then. Throw a short, plain reason on failure, which
   * Cake shows. Load a model on the first request, and release it after some time without any.
   */
  speak(request: {
    readonly voice: string;
    readonly text: string;
    readonly signal: AbortSignal;
  }): AsyncIterable<IntegrationSpeechAudio>;
  /** Only starts when the user asks for it. Leave nothing behind when `signal` aborts. */
  download?(request: {
    readonly voice: string;
    readonly signal: AbortSignal;
    readonly progress: (downloadedBytes: number) => void;
  }): Promise<void>;
  remove?(request: { readonly voice: string }): Promise<void>;
}
/**
 * A model that makes images. Any session can use it, whichever integration runs that session. The
 * user chooses a default in Settings → Images.
 */
export interface IntegrationImageModel {
  /** Permanent, like `id`: the user's choice refers to both. */
  readonly provider: string;
  readonly id: string;
  readonly name: string;
  /** Where a prompt goes and what an image costs, in one sentence for the user and for agents. */
  readonly terms?: string;
  /** Why it can't make images now, in a short sentence for the user. */
  readonly unavailable?: string;
}
export interface IntegrationImage {
  /** PNG, JPEG, WebP or GIF, such as "image/png". */
  readonly mimeType: string;
  /** Base64 without a data URL prefix. */
  readonly data: string;
  /** What the image was really made from, if that isn't the prompt. */
  readonly revisedPrompt?: string;
}
export interface IntegrationImages {
  /** Cake asks before each image and when Settings or an agent lists models. Makes nothing. */
  list(request?: { readonly signal?: AbortSignal }): Promise<readonly IntegrationImageModel[]>;
  /**
   * Makes one image. Never try again by yourself, because each try can cost the user something.
   * `signal` aborts when the user stops it or after 4.5 minutes; stop the actual work then. Throw
   * a short, plain reason on failure, which Cake shows. Cake saves the image.
   */
  generate(request: {
    readonly provider: string;
    readonly model: string;
    readonly prompt: string;
    readonly signal: AbortSignal;
  }): Promise<IntegrationImage>;
}
/** Default-export this instead of a CakeIntegration to add image models without an agent. */
export interface CakeImageIntegration extends IntegrationDescriptor {
  readonly images: IntegrationImages;
  readonly voices?: IntegrationVoices;
  /** See `CakeIntegration.initialize`. */
  initialize?(host: { readonly dataDir: string }): void | Promise<void>;
  dispose?(): Promise<void>;
}
/** Default-export this instead of a CakeIntegration to add voices without an agent. */
export interface CakeVoiceIntegration extends IntegrationDescriptor {
  readonly voices: IntegrationVoices;
  /** See `CakeIntegration.initialize`. */
  initialize?(host: { readonly dataDir: string }): void | Promise<void>;
  dispose?(): Promise<void>;
}
export interface CakeIntegration extends IntegrationDescriptor {
  /** Creation is explicit; omitted means the integration accepts Cake's new ID as nativeRef. */
  create?(request: {
    readonly sessionId: string;
    readonly workingDirectory: string;
    readonly model?: ModelSelection;
    /** Same private directory passed to `initialize`. Present for installed integrations. */
    readonly dataDir?: string;
  }): Promise<string>;
  /**
   * Called once per loaded instance, after import and before Cake registers it: on install,
   * on each start, and on in-place update (before the previous instance is replaced).
   * `dataDir` is a private (0700) writable directory, e.g. for token caches. It survives
   * updates and removal. Throwing aborts the install or update; keep imports side-effect free.
   */
  initialize?(host: { readonly dataDir: string }): void | Promise<void>;
  open(request: OpenSessionRequest): Promise<IntegrationSession>;
  /**
   * The slash commands that a new session in this folder would have, so that Cake can suggest them
   * before the first message. `skills` is what `host.commandSkills()` would answer there. Start no
   * session and send nothing to a model.
   */
  commands?(request: {
    readonly workingDirectory: string;
    readonly skills: readonly IntegrationSkill[];
    readonly model?: ModelSelection;
  }): Promise<readonly IntegrationCommand[]>;
  readonly models?: IntegrationModels;
  readonly history?: IntegrationHistory;
  /** Voices that Cake can speak with, in any session and not only this integration's. */
  readonly voices?: IntegrationVoices;
  /** Models that make images for any session, not only this integration's. */
  readonly images?: IntegrationImages;
  /** An alternate (remote) workspace service. Implies `capabilities.remoteWorkspace`. */
  workspace?(workingDirectory: string): Promise<IntegrationWorkspace>;
  /**
   * How much of the user's plan is used, from the provider's official interface only. Cake asks
   * when the user looks or an agent asks, never in the background. Answer `undefined` when no plan
   * applies, such as with an API key. Throw a short, plain reason when it can't be read; never guess.
   */
  planUsage?(request?: {
    readonly signal?: AbortSignal;
  }): Promise<readonly PlanLimit[] | undefined>;
  /**
   * The tokens that sessions used, from what your agent has saved. Cake asks when the user or an
   * agent wants to know, never in the background. Count each response once: a fork or a resumed
   * session can hold a copy of another session's history. Return numbers and names only, never
   * text from a conversation. Reading can take a while, so keep it out of Cake's own thread, and
   * stop when `signal` aborts. Without this method, Cake says that your sessions are missing.
   */
  tokenUsage?(request: TokenUsageRequest): Promise<readonly TokenUsageRow[]>;
  /** Its sessions emit `plan-limit`, so messages can wait for the plan's limits. */
  readonly reportsPlanLimits?: boolean;
  dispose?(): Promise<void>;
}
