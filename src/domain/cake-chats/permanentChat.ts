import type { PiAgentResourcesError } from "../../services/pi/agent-resource-data";
import type { IntegrationUnavailable } from "../../services/integrations/IntegrationRegistry";
import {
  Cause,
  Clock,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Option,
  Predicate,
  Schema,
  Scope,
  Semaphore,
  Stream,
  Struct,
} from "effect";
import {
  cleanedInput,
  InternalInput,
  isOpenedSubject,
  openedSubjectId,
  originalInputOf,
  withoutSessionReports,
  type OpenedSubject,
} from "../../contracts/conversations/internal-input";
import { originalText } from "../../contracts/conversations/original-input";
import {
  builtinSlashCommands,
  instructSlashCommand,
  type ChatConfiguration,
  type ConversationSnapshot,
  type SessionUsage,
  type UiPart,
} from "../../contracts/conversations/session-contract";
import { CakeChatError } from "../../contracts/cake-chats/cake-chat-data";
import { SessionChatConfiguration } from "../../contracts/conversations/conversation-data";
import { chatProblemNoticeId } from "../../contracts/conversations/conversation-notice";
import { TurnStop } from "../../contracts/conversations/turn-stop";
import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import type {
  ChatSource,
  ChatMemoryError,
  ChatSourceSetup,
  ChatSubjectTarget,
} from "../../contracts/cake-chats/chat-memory";
import {
  changedGuidance,
  withChatContext,
  type ChatGuidance,
} from "../../contracts/cake-chats/chat-context";
import {
  isActiveInstruction,
  type EphemeralInstruction,
} from "../../contracts/cake-chats/ephemeral-instructions";
import { brokenCakeLinks, brokenCakeLinksNote } from "../../contracts/conversations/cake-link";
import type { ResponseStyle } from "../../contracts/conversations/response-mode-reminders";
import { isChatTopicId } from "../../contracts/cake-chats/project-chat-topic";
import { refreshDiscussions } from "../projects/projectTodoRecommendation";
import { chatSubjectNote } from "../../contracts/cake-chats/chat-memory-prompt";
import {
  cakeDefaultModelConfiguration,
  missingCakeDefaultModel,
} from "../../contracts/model-presets/cake-model-selection";
import type { PiTurnResult } from "../../contracts/pi/turn-result-data";
import type {
  IntegrationEvent,
  IntegrationInput,
  IntegrationSession,
  IntegrationSnapshot,
  LimitShell,
} from "../../integration-sdk";
import { backgroundLimitNote } from "../../services/cake-chats/limitedShell";
import {
  CakeSessionRuntimes,
  type CakeSessionHandle,
  type CakeSessionRuntimeAcquireOptions,
  type SessionRuntimeError,
  type SessionRuntimeUpdate,
} from "../../services/integrations/CakeSessionRuntimes";
import {
  isCrossSessionInput,
  readUnknownBy,
  withReadUnknown,
} from "../../services/integrations/input-context";
import { trackSendStep } from "../../services/integrations/send-step";
import { piSnapshot } from "../../services/pi/integration-projection";
import { isTopicHumanInput } from "../../services/pi/runtime/internal-input-projection";
import type { ApplicationState } from "../../services/storage/ApplicationState";
import type { ChatSourceRuntime } from "../../services/integrations/chat-source";
import type { ChatVoice } from "../../services/cake-chats/ChatVoicePresence";
import { ChatMemoryStorage } from "../../services/storage/ChatMemoryStorage";
import { RuntimeRecoveryInput } from "../../services/storage/RuntimeRecoveryStorage";
import { rememberReceived } from "./chatAgentMessages";
import type { HandledReply } from "./unseenResults";
import { describeSubjects, rememberReply, rememberUserMessage, todoTarget } from "./chatMemory";
import { reportedTodo } from "./chatMemoryFiling";
import {
  carriedWork,
  compactionNotice,
  expandedCommand,
  refusedChatCommand,
  refusedChatCommandMessage,
} from "./chatSessionPolicy";
import {
  firstTime,
  historyCursor,
  page,
  reportMessage,
  isAttachedRow,
  isGone,
  sourceRows,
  withMemory,
  withNotes,
  withQuietStart,
  withSubjects,
  noTimeline,
  timeline,
  type PermanentChat,
  type Timeline,
} from "./chatTranscript";
import { chatNotesText } from "./chatForks";
import * as ephemeral from "./ephemeralInstructionItems";
import { openedSkillFile } from "./openedSkillFile";
import { makeLookupReminder } from "./lookupReminder";
import { withWidgetPictures } from "./messagePictures";
import {
  messageVoice,
  needsVoiceInstructions,
  responseStyle,
  VOICE_SETTLE_MS,
  voiceHold,
  voiceNote,
} from "./chatVoice";
import { attachmentSummary } from "../../utils/attachment-summary";
import {
  activeContextLimit,
  modelContextLimit,
  sameModel,
  sessionEnd,
  type SessionModel,
} from "../../utils/chat-session-end";

/** Characters of tool output that a new session gets when it has to finish a reply. */
const carriedMaximum = 60_000;

/** The ordinary session the chat runs on now. */
interface Current {
  readonly source: ChatSource;
  setup: ChatSourceSetup | undefined;
  readonly handle: CakeSessionHandle;
  readonly scope: Scope.Closeable;
  /** The guidance it has, from its system prompt or a later message. */
  told: ChatGuidance;
  /** The end of the transcript before this session. */
  readonly earlier: Earlier;
  /** Agent messages that need no saving: they are saved, or older than the running reply. */
  readonly settledIds: Set<string>;
  /** Rows in which a skill was run. A row is reported again whenever it changes. */
  readonly skillRows: Set<string>;
  /** Turns it was given since it was opened. Their rows can arrive after they settled. */
  readonly givenTurns: Set<string>;
  /** How the IDs of the repeated request's live rows start, once the session has reported it. */
  requestRows?: string;
  /** Pi's stable key for the continued request when a reopened session replays it without a turn ID. */
  requestRenderKey?: string;
}
interface Earlier {
  readonly parts: readonly UiPart[];
  readonly cursor?: string;
  /** The session it shows, whose messages can still move to other subjects. */
  readonly sessionId?: string;
}
interface RunningTurn {
  readonly input: IntegrationInput;
  readonly received: RuntimeRecoveryInput;
  /** The subject that the user opened instead of writing a message. */
  readonly opened?: OpenedSubject;
  /** New work this reply may still delegate. */
  readonly creating: string[];
  /** Joined a reply that was already running. */
  readonly steers: boolean;
  /** The user did not start the reply that it joined. */
  readonly inBackground?: true;
  /** Joined it in an older session. It settles with this turn, which a new session finishes. */
  readonly with?: string;
  /** The session's rows from before this turn. */
  readonly before?: ReadonlySet<string>;
  /** What its command stands for. Only the session that received the command can expand it. */
  readonly expansion?: string;
  /** What the reply did in older sessions. */
  readonly work?: readonly UiPart[];
}
/** A reply that ended at the model's limit, until a new session has taken it over. */
interface Continuation {
  readonly turnIds: readonly string[];
  /** Turns the old session has not settled yet. */
  readonly open: Set<string>;
  readonly reason: "context-limit" | "voice-entered";
}
/** What the agent does with the reports in the reply that runs. */
const newReply = () => ({
  inputs: new Array<RuntimeRecoveryInput>(),
  shown: new Set<string>(),
  updatedTodos: new Set<string>(),
  flaggedTodos: new Set<string>(),
  withoutResult: new Set<string>(),
  complete: true,
});
type Services = CakeSessionRuntimes | ChatMemoryStorage | ApplicationState;
type Settled = Parameters<NonNullable<CakeSessionRuntimeAcquireOptions["onTurnSettled"]>>[0];

export interface PermanentChatOptions {
  readonly chat: PermanentChat;
  readonly options: CakeSessionRuntimeAcquireOptions;
  /** The complete text Cake adds to the system prompt of a session that starts now. */
  readonly compose: (
    configuration: ChatConfiguration,
    /** Turns whose messages the session is about to get, so they are not earlier ones. */
    unfinishedTurnIds: readonly string[],
    /** The user talks with it in voice mode. */
    voice: boolean,
  ) => Effect.Effect<string, Cause.UnknownError | ChatMemoryError>;
  /** The parts of that text that can change while the session lives. */
  readonly guidance: (voice: boolean) => Effect.Effect<ChatGuidance, Cause.UnknownError>;
  /** What the windows report about voice mode. Only a Project Chat has its own instructions for it. */
  readonly voice?: {
    readonly state: () => Effect.Effect<ChatVoice>;
    readonly changes: () => Stream.Stream<void>;
  };
  /** The commands of an integration's new session, which the chat offers before it has one. */
  readonly commandsBeforeSession: (
    integration: string,
  ) => Effect.Effect<
    ConversationSnapshot["commands"],
    PiAgentResourcesError | IntegrationUnavailable | SessionRuntimeError
  >;
  /** The name and text of a SKILL.md, or undefined if it cannot be read. */
  readonly readSkill: (
    path: string,
  ) => Effect.Effect<{ readonly name: string; readonly text: string } | undefined>;
  readonly emit: (event: IntegrationEvent) => void;
  /** A reply is complete, and the next one has not begun. */
  readonly onReplyEnded: (reply: HandledReply) => Effect.Effect<void, never, Services>;
  readonly limitShell: LimitShell;
}

const hasId = (part: UiPart) => part.kind === "text" && part.entryId !== undefined;
/** Names a finished message of the agent the same way in its live row and its saved one. */
const finished = (part: UiPart) =>
  part.kind === "text" && part.role === "assistant" && part.status === "complete"
    ? (part.renderKey ?? part.entryId ?? part.id)
    : undefined;
/** The agent's messages in these rows that have an ID, which they get when they are finished. */
function agentMessages(rows: readonly UiPart[]) {
  const messages = new Map<
    string,
    { texts: string[]; at: number; requestedAt?: number; turnIds: readonly string[] }
  >();
  rows.forEach((part, at) => {
    if (part.kind !== "text" || part.role !== "assistant") return;
    if (part.entryId === undefined || part.status === "streaming" || !part.text.trim()) return;
    const known = messages.get(part.entryId);
    if (known) known.texts.push(part.text);
    else
      messages.set(part.entryId, {
        texts: [part.text],
        at,
        ...(part.requestedAt === undefined ? null : { requestedAt: part.requestedAt }),
        turnIds: part.responseToTurnIds ?? [],
      });
  });
  return messages;
}

const chatError = (operation: string, message: string) => new CakeChatError({ operation, message });
const error = (cause: unknown) => (cause instanceof Error ? cause : new Error(String(cause)));
const isUser = (part: UiPart) => part.kind === "text" && part.role === "user";
const visibleText = (input: IntegrationInput) => input.displayText ?? input.text;
/** What memory keeps of a message besides the subject it is filed under. */
const spoken = ({ turnId, attachments, internal }: RuntimeRecoveryInput, text: string) => {
  const attached = attachmentSummary(attachments);
  const original = originalInputOf(internal);
  return {
    turnId,
    text,
    ...(attached ? { attached } : null),
    ...(original ? { original: originalText(original) } : null),
  };
};
/** A message's live row and its saved one share this. */
const messageKey = (part: UiPart) =>
  (part.kind === "text" || part.kind === "skill") && part.renderKey
    ? { key: `${part.kind}:${part.renderKey}`, saved: part.entryId !== undefined }
    : undefined;
/** The start of a message's ID, which the rows of what was attached to it share. */
const messageStart = ({ id }: UiPart) =>
  /^(.+?-)(?:text|skill|(?:browser-|source-)?(?:input|attachment|annotation)-\d+)$/.exec(id)?.[1];
/**
 * Names rows in their order, so that what was attached to a message is named by that message and its
 * place in it. It has no key of its own, only the start of the message's ID.
 */
const messageKeys = () => {
  let message: { start: string; key: string; saved: boolean } | undefined;
  return (part: UiPart) => {
    const own = messageKey(part);
    if (own) {
      const start = messageStart(part);
      message = start === undefined ? undefined : { ...own, start };
      return own;
    }
    if (part.kind !== "attachment" && part.kind !== "annotation") return undefined;
    if (!message || !part.id.startsWith(message.start)) return undefined;
    return { key: `${message.key}:${part.id.slice(message.start.length)}`, saved: message.saved };
  };
};
const rowKey = (part: UiPart) => messageKey(part)?.key ?? part.id;
const isAgentRow = (part: UiPart) =>
  part.kind === "tool" ||
  part.kind === "reasoning" ||
  (part.kind === "text" && part.role === "assistant");
const isCommand = ({ text }: Pick<IntegrationInput, "text">) => /^[!/]/.test(text);
const decodeInput = Schema.decodeUnknownEffect(RuntimeRecoveryInput);
/** The chat's host turned it into plain data, with everything but these fields as metadata. */
const originalInput = ({ metadata, attachments, ...input }: IntegrationInput) =>
  decodeInput({
    ...metadata,
    ...Struct.pick(input, ["turnId", "text", "delivery"]),
    attachments: attachments ?? [],
  });
const decodeInternal = Schema.decodeUnknownOption(
  Schema.Struct({ internal: Schema.optionalKey(InternalInput) }),
);
const internalOf = ({ metadata = {} }: IntegrationInput) =>
  Option.getOrUndefined(decodeInternal(metadata))?.internal;
/** The user wrote it or opened it. Reports, other chats and schedules wait behind these. */
const isFromUser = (input: IntegrationInput) => {
  const internal = internalOf(input);
  return isOpenedSubject(internal) || isTopicHumanInput(input.text, internal);
};
const voiceOf = (input: IntegrationInput) =>
  messageVoice({
    text: input.text,
    internal: internalOf(input),
    responseMode: input.metadata?.responseMode,
  });
const skipsPause = (input: IntegrationInput) => input.metadata?.skipPausedQueue === true;
/** The reminders sent with a message repeat its old text. What the user said first stays, and so
 * does the to-do or topic they said it about. */
const withText = (input: IntegrationInput, text: string): IntegrationInput => {
  const { metadata } = input;
  const before = internalOf(input);
  const { selectedTodoId, openSubjectId } =
    before?._tag === "UserWithReminders"
      ? before
      : { selectedTodoId: undefined, openSubjectId: undefined };
  const cleaned = cleanedInput(text, originalInputOf(before));
  const internal: InternalInput | undefined =
    selectedTodoId === undefined && openSubjectId === undefined
      ? cleaned
      : {
          ...(cleaned ?? { _tag: "UserWithReminders", text, notices: [], userText: text }),
          ...(selectedTodoId === undefined ? null : { selectedTodoId }),
          ...(openSubjectId === undefined ? null : { openSubjectId }),
        };
  return {
    ...Struct.omit(input, ["displayText", "metadata"]),
    text,
    ...(metadata
      ? {
          metadata: { ...Struct.omit(metadata, ["internal"]), ...(internal ? { internal } : null) },
        }
      : null),
  };
};
const emptySnapshot = (
  chat: PermanentChat,
  commands: ConversationSnapshot["commands"] = [],
): ConversationSnapshot => ({
  workspacePath: chat.workingDirectory,
  sessionId: chat.address,
  sessionFile: "",
  parts: [],
  models: [],
  thinkingLevel: "off",
  availableThinkingLevels: [],
  streaming: false,
  diagnostics: [],
  commands,
  compatibility: { resources: [], diagnostics: [] },
  extensionUi: { statuses: [] },
  tree: [],
});

/** The user's message with what Cake adds for the model. The transcript shows only the message. */
function withContext(
  input: RuntimeRecoveryInput,
  notes: readonly string[],
  // The session itself expands these, and only if nothing comes before them.
  expands = isCommand(input),
): RuntimeRecoveryInput {
  if (!notes.length || expands) return input;
  const { internal } = input;
  if (internal !== undefined && internal._tag !== "UserWithReminders") return input;
  const origin: InternalInput = {
    ...(internal ?? { _tag: "UserWithReminders", notices: [] }),
    text: withChatContext(internal?.text ?? input.text, notes),
    userText: internal?.userText ?? input.text,
  };
  return { ...input, text: withChatContext(input.text, notes), internal: origin };
}

/**
 * Runs a permanent chat on a chain of ordinary sessions. The chat's own host treats the result
 * like any other session: it journals inputs, holds a lease for each turn and settles them. Here
 * the chat keeps one queue, so that a waiting message always goes to the session that is current
 * when its turn comes, and is saved with it.
 */
export const open = Effect.fn("PermanentChat.open")(function* ({
  chat,
  options,
  compose,
  guidance,
  voice,
  commandsBeforeSession,
  readSkill,
  emit,
  onReplyEnded,
  limitShell,
}: PermanentChatOptions) {
  const { scope: memoryScope, address } = chat;
  const { chatId } = memoryScope;
  const { runtime } = options;
  const sessions = yield* CakeSessionRuntimes;
  const memory = yield* ChatMemoryStorage;
  const lifetime = yield* Scope.Scope;
  const context = yield* Effect.context<Services>();
  const promise = <A, E>(effect: Effect.Effect<A, E, Services>, signal?: AbortSignal) =>
    Effect.runPromiseWith(context)(effect.pipe(Effect.mapError(error)), { signal });
  const spawn = yield* FiberSet.makeRuntime<Services>();
  /** One change of session or start of a turn at a time. */
  const gate = yield* Semaphore.make(1);
  /** One look for unsaved messages at a time. The others then find nothing left to do. */
  const saving = yield* Semaphore.make(1);

  const opening = trackSendStep();
  let current: Current | undefined;
  /** One with the delivery `steer` was given to the agent, which stopped before it read it. */
  let queue: IntegrationInput[] = [];
  let paused = false;
  /** Messages at the front that go out although the queue is paused. */
  let released: ReadonlySet<string> = new Set();
  let closed = false;
  /** Why the next message could not start. The queue stays paused until the user acts. */
  let problem: string | undefined;
  const running = new Map<string, RunningTurn>();
  /** On its way to a session, which may still have to start. */
  let starting:
    | {
        readonly input: IntegrationInput;
        readonly waited: boolean;
        /** Stops it, unless the agent got it first. Only for one that left the queue. */
        readonly cancel?: Effect.Effect<boolean>;
        /** The agent has it. An interrupt right after that ends the work, but not the turn. */
        given?: boolean;
      }
    | undefined;
  const whileStarting = Effect.fn("PermanentChat.whileStarting")(
    function* <A, E, R>(input: IntegrationInput, waited: boolean, effect: Effect.Effect<A, E, R>) {
      if (!waited) {
        starting = { input, waited };
        return yield* effect;
      }
      const fiber = yield* Effect.forkChild(effect);
      let canceling = false;
      const canceled = (exit: Exit.Exit<A, E>) => canceling && !Exit.isSuccess(exit) && !own.given;
      const own: NonNullable<typeof starting> = {
        input,
        waited,
        cancel: Effect.suspend(() => {
          canceling = true;
          return Fiber.interrupt(fiber);
        }).pipe(Effect.andThen(Fiber.await(fiber)), Effect.map(canceled)),
      };
      starting = own;
      const exit = yield* Fiber.await(fiber).pipe(Effect.onInterrupt(() => Fiber.interrupt(fiber)));
      if (!canceling || Exit.isSuccess(exit)) return yield* exit;
      // Whatever waited behind it goes out instead.
      if (canceled(exit)) spawn(next);
      yield* publish;
    },
    Effect.ensuring(Effect.sync(() => (starting = undefined))),
  );
  /** To-dos opened here or still being arranged by the current reply. */
  const openedTodoIds = () => {
    const waiting = [...queue, ...(starting ? [starting.input] : [])].map(internalOf);
    const answering = [...running.values()].map(({ opened }) => opened);
    const ids = [...waiting, ...answering].flatMap((internal) =>
      isOpenedSubject(internal) ? [openedSubjectId(internal)] : [],
    );
    for (const turn of running.values()) ids.push(...turn.creating);
    return [...new Set(ids)].sort();
  };
  /** The reply that runs was started by a report, another agent or a schedule. */
  const worksInBackground = () => {
    const turns = [...running.values()];
    const asked = turns.find(({ steers }) => !steers) ?? turns[0];
    return asked !== undefined && !isFromUser(asked.input);
  };
  const lookups = makeLookupReminder();
  let handled = newReply();
  const withdrawn = new Set<string>();
  /** Steering messages taken back from a session. It reports them as aborted, which they are not. */
  const takenBack = new Set<string>();
  let stopping = false;
  /** The user had asked to stop after the step that ends now. Nothing that waits may follow. */
  let stoppedAfterStep = false;
  let continuing: Continuation | undefined;
  /** Turns that were stopped on their way to a new session. The old one reports them as complete. */
  let abandoned: ReadonlySet<string> = new Set();
  let contextWindow: number | undefined;
  const results = new Map<string, PiTurnResult>();
  /** Links in replies that opened nothing for the user. The agent hears with the next message. */
  const brokenLinks = new Set<string>();
  /** Sessions opened for this chat, including one that is still closing. */
  const sourceIds = new Set<string>();
  let wanted = yield* memory.chosenConfiguration(memoryScope);
  /** A side chat's agent and transcript have none. They tell the main chat about side chats. */
  const main = memoryScope.sideChatId === undefined;
  let times: Timeline = noTimeline;
  /** The current session's `earlier` rows, under the subjects they have now. */
  let earlierRows: readonly UiPart[] = [];
  /** Names the message that the agent finished last, until it is saved. A session gives it an ID a
   * little later, so each part the session reports is another chance. */
  let unsaved: string | undefined;
  /** Messages the last snapshot had from the session's file, and what was attached to them. */
  let savedMessages: ReadonlySet<string> = new Set();
  /** The chat's skills and temporary instructions when it was last shown. */
  let instructions: readonly EphemeralInstruction[] = [];
  const liveKey = messageKeys();

  /** Voice mode as it was last read, for what cannot wait for an Effect. */
  let talk: ChatVoice = {};
  const readVoice = Effect.suspend(() => (voice ? voice.state() : Effect.succeed(talk))).pipe(
    Effect.tap((state) => Effect.sync(() => (talk = state))),
  );
  const hasVoice = () => current?.setup?.voice === true;
  /** The running reply moves to a session with the voice instructions after its current step. */
  let entersVoice = false;
  /** When the voice mode began for which no session could be started ahead of the first message. */
  let notPrepared: number | undefined;

  const configuredLimit = () => runtime.cakeChatPreferences?.().contextLimitTokens;
  const now = Clock.currentTimeMillis;
  const clock = Effect.map(now, (at) => ({
    now: at,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  }));

  /** What the next message will run on. */
  const configurationNow = () =>
    wanted ??
    runtime.initialConfiguration ??
    cakeDefaultModelConfiguration(runtime.modelPresets?.());

  /** Turns whose message has no saved ID until they settle, by the row that shows it. */
  const waitingRows = (rows: readonly UiPart[]) => {
    const waiting = new Map<string, string>();
    for (const [turnId, { input }] of running) {
      const row = rows.findLast(
        (part) =>
          part.kind === "text" &&
          part.role === "user" &&
          part.text === visibleText(input) &&
          !waiting.has(part.id) &&
          !(part.entryId && times.subjects.byMessage.has(part.entryId)),
      );
      if (row) waiting.set(row.id, turnId);
    }
    return waiting;
  };
  /** Rows as the chat shows them. A turn that began just now is not in `times` yet. */
  const chatRows = (rows: readonly UiPart[]) => {
    const waiting = waitingRows(rows);
    const opened = new Map(times.opened);
    for (const [turnId, turn] of running) if (turn.opened) opened.set(turnId, turn.opened);
    return withMemory(rows, { ...times, opened }, waiting);
  };
  const present = (inner: ConversationSnapshot | undefined): IntegrationSnapshot => {
    const base = inner ?? emptySnapshot(chat, idleCommands);
    contextWindow = base.usage?.context?.contextWindow ?? contextWindow;
    const whole = base.historyCursor === undefined;
    const continued = whole && current?.setup?.continues !== undefined;
    const received = sourceRows(base.parts, continued);
    if (continued && current && !current.requestRenderKey) {
      // Only the first request is repeated. A report or an attachment-only request must
      // not make the next user's message look like the continued one.
      const request = base.parts.find(
        (part) =>
          isAttachedRow(part) ||
          (isUser(reportMessage(part)) && !(part.kind === "text" && part.queuedInput)),
      );
      if (request?.kind === "text" && request.renderKey)
        current.requestRenderKey = request.renderKey;
    }
    const rows = withQuietStart(chatRows(received), times);
    const known = new Set(rows.map(({ id }) => id));
    savedMessages = new Set(
      received.map(messageKeys()).flatMap((message) => (message?.saved ? [message.key] : [])),
    );
    const from = whole
      ? current && current.earlier.parts.length + (current.earlier.cursor?.length ?? 0) > 0
        ? current.source.startedAt
        : 0
      : (firstTime(rows, times) ?? Infinity);
    // A session with older pages of its own shows those first.
    const earlier =
      base.historyCursor === undefined
        ? current
          ? { ...current.earlier, parts: earlierRows }
          : idle
        : {
            parts: [],
            cursor: historyCursor({
              source: current?.source.sessionId ?? "",
              native: base.historyCursor,
              ...(Number.isFinite(from) ? { until: from } : null),
            }),
          };
    const notice =
      current && base.historyCursor === undefined ? compactionNotice(current.source) : undefined;
    const failed: UiPart[] = problem
      ? [
          {
            kind: "notice",
            id: chatProblemNoticeId,
            tone: "error",
            title: "The next message could not start",
            detail: `${problem} The queue is paused.`,
          },
        ]
      : [];
    const snapshot = piSnapshot({
      ...Struct.omit(shown(base), ["historyCursor"]),
      usage: withLimit(base.usage),
      ...(earlier.cursor === undefined ? null : { historyCursor: earlier.cursor }),
      commands: [
        ...(base.commands.some(({ name }) => name === instructSlashCommand.name)
          ? []
          : [instructSlashCommand]),
        ...base.commands.filter(({ name }) => !refusedChatCommand(`/${name}`)),
      ],
      streaming: base.streaming || running.size > 0,
      parts: [
        ...earlier.parts.filter(({ id }) => !known.has(id)),
        ...(notice ? [notice] : []),
        ...(current ? withNotes(rows, times, from) : rows),
        ...failed,
      ],
    });
    return { ...snapshot, queuePaused: paused, activeTurnIds: [...running.keys()] };
  };
  const withLimit = (usage: SessionUsage | undefined): SessionUsage => {
    const next = configurationNow();
    return {
      ...(usage ?? {
        tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        cost: 0,
      }),
      chatContext: {
        limitTokens: activeContextLimit(configuredLimit(), contextWindow),
        ...(current
          ? {
              current: {
                changesModel: next !== undefined && changesModel(next),
                ...(ephemeral.needsFreshContext(instructions, current.source.sessionId)
                  ? { closedInstructions: true as const }
                  : null),
                ...(voice && hasVoice() !== (talk.since !== undefined)
                  ? { voice: { current: hasVoice(), wanted: talk.since !== undefined } }
                  : null),
              },
            }
          : null),
      },
    };
  };
  /** The model chosen for the next message, even while the current session has another. */
  const shown = (inner: ConversationSnapshot): ConversationSnapshot => {
    const next = configurationNow();
    if (!next || (current && !changesModel(next))) return inner;
    const { provider, modelId, integration, thinkingLevel, fastMode, preset, options } = next;
    const sameIntegration = (inner.integration ?? "pi") === (integration ?? "pi");
    const models = sameIntegration ? inner.models : [];
    const name = models.find((item) => item.provider === provider && item.id === modelId);
    return {
      ...Struct.omit(inner, [
        "integration",
        "preset",
        "options",
        "effectiveOptions",
        ...(sameIntegration ? [] : (["integrationCapabilities"] as const)),
      ]),
      models,
      model: { provider, id: modelId, name: name?.name ?? modelId },
      thinkingLevel,
      fastMode,
      ...(preset ? { preset } : null),
      ...(integration && integration !== "pi" ? { integration } : null),
      ...(options ? { options } : null),
    };
  };
  const changesModel = (next: SessionModel) => {
    const started = current?.setup?.configuration;
    return started !== undefined && !sameModel(started, next);
  };
  let idle: Earlier = yield* page(chat);
  let idleCommands: ConversationSnapshot["commands"] = [];
  let agentCommands:
    | { integration: string; commands: ConversationSnapshot["commands"] }
    | undefined;
  let askedAgent: string | undefined;
  /** Another agent has to start before it can answer, which must not hold up the chat. */
  const askAgent = Effect.fn("PermanentChat.askAgentCommands")(
    function* (integration: string) {
      const commands = yield* commandsBeforeSession(integration);
      agentCommands = { integration, commands };
      if (!closed && !current) yield* publish;
    },
    (effect, integration) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Could not read an agent's commands", { integration, cause }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            if (askedAgent === integration) askedAgent = undefined;
          }),
        ),
      ),
  );
  const readIdleCommands = Effect.suspend(() => {
    const integration = configurationNow()?.integration ?? "pi";
    if (integration === "pi") return commandsBeforeSession(integration);
    if (agentCommands?.integration === integration) return Effect.succeed(agentCommands.commands);
    if (askedAgent !== integration) {
      askedAgent = integration;
      spawn(askAgent(integration));
    }
    return Effect.succeed([]);
  }).pipe(
    Effect.map((commands) => [
      ...builtinSlashCommands.filter(({ name }) => runtime.slashCommands?.includes(name) ?? true),
      ...commands,
    ]),
    Effect.catch((cause) =>
      Effect.logWarning("Could not read a permanent chat's commands", cause).pipe(
        Effect.as(idleCommands),
      ),
    ),
  );
  /** What memory knows about a session's rows and the ones before it. */
  const labels = Effect.fn("PermanentChat.labels")(function* ({ source, earlier }: Current) {
    const own = yield* timeline(chat, source.sessionId);
    const { sessionId, parts } = earlier;
    return {
      times: own,
      earlierRows:
        sessionId === undefined ? [] : withSubjects(parts, yield* timeline(chat, sessionId)),
    };
  });
  const snapshot = Effect.fn("PermanentChat.snapshot")(function* () {
    instructions = yield* memory.ephemeralInstructions(memoryScope);
    if (current) {
      const owner = current;
      const known = yield* labels(owner);
      if (current === owner) ({ times, earlierRows } = known);
    } else {
      idle = yield* page(chat);
      idleCommands = yield* readIdleCommands;
    }
    return present(current ? yield* current.handle.snapshot() : undefined);
  });
  /** Counts the rows that the current session reported. */
  let reportedRows = 0;
  const publish = Effect.gen(function* () {
    // A row reported during the read can be missing in the snapshot, which would hide it again.
    // The limit keeps a reply that never pauses from holding up the turn that publishes.
    for (let reads = 1; ; reads++) {
      const before = reportedRows;
      const value = yield* snapshot();
      if (reportedRows === before || reads === 5)
        return emit({ type: "snapshot", snapshot: value });
    }
  }).pipe(Effect.catch((cause) => Effect.logError("Could not show a permanent chat", cause)));

  /** A row of the running reply, which the session reports by itself. */
  const labelled = (part: UiPart): readonly UiPart[] => {
    if (part.kind !== "text") return [part];
    const rows = chatRows([part]);
    if (rows[0] !== part || part.role === "user") return rows;
    const label = [...running.keys()].map((id) => times.subjects.byTurn.get(id)).findLast(Boolean);
    return [label ? { ...part, ...label } : part];
  };

  /** Saves what the agent said since the reply began, except the message that ends it. */
  const saveMessages = Effect.fn("PermanentChat.saveMessages")(function* (
    { source, settledIds }: Current,
    parts: readonly UiPart[],
    final?: string,
  ) {
    const waiting = waitingRows(parts);
    const asker = [...running].find(([, { steers }]) => !steers)?.[0];
    for (const [messageId, { texts, at, requestedAt, turnIds }] of agentMessages(parts)) {
      if (settledIds.has(messageId) || messageId === final) continue;
      const asked = parts.slice(0, at).findLast((part) => part.kind === "text" && isUser(part));
      const question =
        asked?.kind === "text" && asked.entryId
          ? yield* memory.message(chatId, asked.entryId)
          : undefined;
      const turnId =
        turnIds.find((id) => running.has(id)) ??
        // Not every input has a row, so the last one can belong to an older turn.
        (question?.turnId !== undefined && running.has(question.turnId)
          ? question.turnId
          : undefined) ??
        (asked && waiting.get(asked.id)) ??
        asker;
      if (turnId === undefined) continue;
      yield* rememberReply(memoryScope, {
        turnId,
        sourceSessionId: source.sessionId,
        messageId,
        text: texts.join("\n\n"),
        createdAt: requestedAt ?? (yield* now),
        interim: true,
      });
      settledIds.add(messageId);
    }
  });
  const saveSteps = Effect.fn("PermanentChat.saveSteps")(
    function* (owner: Current) {
      const waiting = unsaved;
      if (waiting === undefined || current !== owner || running.size === 0) return;
      const { parts } = yield* owner.handle.snapshot();
      yield* saveMessages(owner, parts);
      if (unsaved === waiting && parts.some((part) => finished(part) === waiting && hasId(part)))
        unsaved = undefined;
    },
    saving.withPermit,
    Effect.catch((cause) => Effect.logError("Could not save what a permanent chat said", cause)),
  );

  /** A skill that is run becomes active, whoever runs it. */
  const activate = Effect.fn("PermanentChat.activateSkill")(
    function* (owner: Current, skill: Parameters<ChatSourceRuntime["skillLoaded"]>[0]) {
      const file = skill.path === undefined ? undefined : yield* readSkill(skill.path);
      const name = skill.name ?? file?.name;
      const text = file?.text ?? skill.text;
      if (!name || !text?.trim()) return;
      const at = yield* now;
      yield* memory.changeEphemeralInstructions(memoryScope, (items) =>
        ephemeral.withSkill(items, { name, text, by: skill.by }, owner.source.sessionId, at),
      );
    },
    Effect.catch((cause) => Effect.logError("Could not keep a skill active", cause)),
  );
  const noteSkill = (owner: Current, part: UiPart) => {
    // Without a turn it can only report skills that ran before it was opened.
    if (owner.givenTurns.size === 0 || owner.skillRows.has(part.id)) return;
    if (part.kind === "skill") {
      owner.skillRows.add(part.id);
      spawn(activate(owner, { name: part.name, text: part.content, by: "user" }));
      return;
    }
    const path = openedSkillFile(part, chat.workingDirectory);
    if (path === undefined) return;
    owner.skillRows.add(part.id);
    spawn(activate(owner, { path, by: "agent" }));
  };

  /** The transcript shows a request once, although the session that finishes its reply got it too. */
  const repeatsRequest = (owner: Current, part: UiPart) => {
    const turnId = owner.setup?.continues;
    if (turnId === undefined) return false;
    if (owner.requestRows !== undefined) return part.id.startsWith(owner.requestRows);
    if (!isUser(reportMessage(part)) && !isAttachedRow(part)) return false;
    // A late text identifies the request by its turn or, after reopening, its saved render key.
    // An unnamed report or attachment can only be inferred if we gave this session the turn.
    if (part.kind !== "text") {
      if (!owner.givenTurns.has(turnId)) return false;
    } else if (part.turnId !== undefined) {
      if (part.turnId !== turnId) return false;
    } else if (!part.renderKey || part.renderKey !== owner.requestRenderKey) return false;
    owner.requestRows = messageStart(part) ?? part.id;
    return true;
  };

  /** Forwards what the session shows. The chat reports turns, queue and streaming by itself. */
  const forward = (owner: Current, update: SessionRuntimeUpdate) => {
    if (closed || current !== owner) return;
    if (update._tag === "Snapshot") {
      emit({ type: "snapshot", snapshot: present(update.snapshot) });
      return;
    }
    const { event } = update;
    switch (event.type) {
      case "snapshot-updated":
        emit({ type: "snapshot", snapshot: present(event.snapshot) });
        if (running.size && event.snapshot.queuePaused && !event.snapshot.streaming)
          spawn(gate.withPermit(takeBackAfterCrash()));
        return;
      case "streaming":
        // The reply may go on in a new session.
        if (event.streaming || running.size === 0) emit(event);
        return;
      case "part-updated": {
        reportedRows++;
        noteSkill(owner, event.part);
        if (event.part.kind === "text" && event.part.queuedInput) return;
        if (repeatsRequest(owner, event.part)) return;
        unsaved = finished(event.part) ?? unsaved;
        if (unsaved !== undefined) spawn(saveSteps(owner));
        // A snapshot overtakes the session's events, so a live row can come after its saved one.
        const message = liveKey(event.part);
        if (message && !message.saved && savedMessages.has(message.key)) return;
        for (const part of labelled(reportMessage(event.part))) emit({ ...event, part });
        return;
      }
      case "usage-updated":
        contextWindow = event.usage.context?.contextWindow ?? contextWindow;
        emit({ ...event, usage: withLimit(event.usage) });
        return;
      case "part-removed":
      case "background-output":
        emit(event);
        return;
      case "extension-ui": {
        const change = event.event;
        // A companion's state is in the snapshot.
        if (change.kind === "companion-state") spawn(publish);
        else emit({ type: "extension-ui", event: change });
        return;
      }
      case "turn-accepted":
      case "turn-settled":
        return;
    }
  };

  const continueElsewhere: ChatSourceRuntime["continueElsewhere"] = (used) => {
    if (running.size === 0) return false;
    const reason = entersVoice && !hasVoice() ? "voice-entered" : "context-limit";
    if (used !== "exceeded" && reason === "context-limit") {
      // The first reply of a session has reported no window yet.
      contextWindow = used.contextWindow || contextWindow;
      // The configured limit waits for the next turn, so that it never cuts a reply in two.
      if (used.tokens < modelContextLimit(contextWindow)) return false;
    }
    // A steering message that was not read in time can still get a turn of its own there.
    if (continuing?.open.size) return true;
    const turnIds = [...running.keys()];
    continuing = { turnIds, open: new Set(turnIds), reason };
    return true;
  };

  const sourceOptions = (
    sessionId: string,
    newSession: boolean,
    setup: ChatSourceSetup | undefined,
  ): CakeSessionRuntimeAcquireOptions => ({
    profile: { _tag: "ChatSourceSession" },
    ownerSessionId: address,
    ...(options.checkExecution ? { checkExecution: options.checkExecution } : null),
    onTurnSettled: (event) => settled(event).pipe(Effect.provide(context)),
    runtime: {
      ...runtime,
      sessionId,
      newSession,
      cwd: chat.workingDirectory,
      sessionDir: chat.sessionDirectory,
      initialConfiguration: newSession ? setup?.configuration : undefined,
      chatSource: {
        address,
        ...(setup ? { instructions: setup.instructions } : null),
        ...(setup?.voice ? { voice: true as const } : null),
        editsFiles: chatId === CAKE_CHAT_SESSION_ID,
        refusal: () => promise(refusal),
        continueElsewhere,
        afterTool: (output) =>
          [output.background ? backgroundLimitNote : undefined, lookups.count(output)]
            .filter((note) => note !== undefined)
            .join("\n\n") || undefined,
        limitShell,
        skillLoaded: (skill) => {
          if (current?.source.sessionId === sessionId) spawn(activate(current, skill));
        },
        setModel: (model) => promise(configure(model)),
      },
    },
  });

  const attach = Effect.fn("PermanentChat.attach")(function* (next: Current) {
    // Together with the session: what it reports while it starts must not blank the transcript.
    const known = yield* labels(next);
    current = next;
    ({ times, earlierRows } = known);
    sourceIds.add(next.source.sessionId);
    yield* next.handle.updates.pipe(
      Stream.runForEach((update) => Effect.sync(() => forward(next, update))),
      Effect.catch((cause) => Effect.logError("A chat's session stopped reporting", cause)),
      Effect.forkIn(next.scope),
    );
  });
  const release = (old: Current | undefined) =>
    old ? Scope.close(old.scope, Exit.void).pipe(Effect.forkIn(lifetime)) : Effect.void;

  /**
   * An agent that the old model left working would go on beside the new one, in the same files.
   * One that never finishes closing must not block the chat for good.
   */
  const end = ({ handle, scope }: Current) =>
    (handle.end ?? Effect.void).pipe(
      Effect.andThen(Scope.close(scope, Exit.void)),
      Effect.forkIn(lifetime),
      Effect.flatMap(Fiber.await),
      Effect.timeoutOption("20 seconds"),
      Effect.tap((ended) =>
        Option.isNone(ended)
          ? Effect.logError("A chat's old session did not close in time")
          : Effect.void,
      ),
      Effect.asVoid,
    );

  const acquire = Effect.fn("PermanentChat.acquire")(function* (
    sessionId: string,
    newSession: boolean,
    setup: ChatSourceSetup | undefined,
  ) {
    const scope = yield* Scope.make();
    const handle = yield* Effect.interruptible(
      sessions.acquire(sourceOptions(sessionId, newSession, setup)),
    ).pipe(
      Effect.provideService(Scope.Scope, scope),
      Effect.onError(() => Scope.close(scope, Exit.void)),
    );
    return { scope, handle };
  });

  /** Compaction, and also the first session: a fresh baseline and nothing of the old context. */
  const start = Effect.fn("PermanentChat.start")(function* (
    reason: ChatSource["reason"],
    forVoice: boolean,
    next?: string,
  ) {
    const configuration = configurationNow();
    if (!configuration) return yield* chatError("start", missingCakeDefaultModel);
    const told = yield* guidance(forVoice);
    const { carried, dropped } = ephemeral.forFreshContext(
      yield* memory.ephemeralInstructions(memoryScope),
    );
    const composed = yield* compose(
      configuration,
      [
        ...running.keys(),
        ...queue.map(({ turnId }) => turnId),
        ...(next === undefined ? [] : [next]),
      ],
      forVoice,
    );
    const setup = {
      instructions: [composed, ephemeral.ephemeralInstructionsPrompt(carried, dropped)]
        .filter(Boolean)
        .join("\n\n"),
      guidance: told,
      configuration: yield* Schema.decodeUnknownEffect(SessionChatConfiguration)(configuration),
      ...(forVoice ? { voice: true as const } : null),
    };
    // A canceled message can stop the opening. A session that did open is kept for the next one.
    yield* Effect.uninterruptible(
      openSource(reason, configuration.integration ?? "pi", setup, { carried, dropped }),
    );
    entersVoice = false;
    // The new session never heard of voice mode.
    if (voice && !forVoice) answering = undefined;
  });
  const openSource = Effect.fn("PermanentChat.openSource")(function* (
    reason: ChatSource["reason"],
    integration: string,
    setup: ChatSourceSetup & { readonly guidance: ChatGuidance },
    given: Parameters<typeof ephemeral.inNewSource>[1],
  ) {
    const sessionId = crypto.randomUUID();
    const opened = yield* opening.during(
      { name: "a new session to open", startsAgent: integration !== "pi" },
      acquire(sessionId, true, setup),
    );
    const source: ChatSource = {
      ...memoryScope,
      sessionId,
      integration,
      startedAt: yield* now,
      reason,
    };
    // Read before the new source is saved, so that it is the end of what came before it.
    const earlier = yield* page(
      chat,
      undefined,
      current && { sessionId: current.source.sessionId, handle: current.handle },
    );
    const previous = (yield* memory.sources(memoryScope)).at(-1);
    yield* memory.startSource(source, setup);
    if (given.carried.length || given.dropped.length)
      yield* memory.changeEphemeralInstructions(memoryScope, (items) =>
        ephemeral.inNewSource(items, given, sessionId),
      );
    const old = current;
    yield* attach({
      source,
      setup,
      told: setup.guidance,
      settledIds: new Set(),
      skillRows: new Set(),
      givenTurns: new Set(),
      earlier: { ...earlier, ...(previous ? { sessionId: previous.sessionId } : null) },
      ...opened,
    });
    idle = { parts: [] };
    // Named as part of the start, so that a slow close doesn't use up the time of the send.
    yield* old && reason === "model-changed"
      ? opening.during({ name: "the old session to close", startsAgent: true }, end(old))
      : release(old);
    yield* Effect.logInfo("A permanent chat started a new session", { address, ...source });
  });

  const resume = Effect.fn("PermanentChat.resume")(function* () {
    const sources = yield* memory.sources(memoryScope);
    const source = sources.at(-1);
    if (!source || source.integration === "pi-durable") return;
    const setup = yield* memory.sourceSetup(source.sessionId);
    const opened = yield* acquire(source.sessionId, false, setup);
    wanted ??= setup?.configuration;
    const { parts, historyCursor: more } = yield* opened.handle.snapshot();
    if (
      isGone(parts, more) &&
      (yield* memory.sourceMessages(source.sessionId)).some(({ role }) => role === "assistant")
    ) {
      yield* Scope.close(opened.scope, Exit.void);
      return yield* chatError("resume", "The integration no longer has this session");
    }
    const older = sources.at(-2);
    // A fork has its parent's prompt, and only learns what changes from now on.
    const told = setup?.guidance ?? (yield* guidance(setup?.voice === true));
    if (setup && !setup.guidance) yield* memory.saveGuidance(source.sessionId, told);
    yield* attach({
      source,
      setup,
      told,
      settledIds: new Set(),
      skillRows: new Set(),
      givenTurns: new Set(),
      earlier: older
        ? {
            ...(yield* page(chat, historyCursor({ source: older.sessionId }))),
            sessionId: older.sessionId,
          }
        : { parts: [] },
      ...opened,
    });
  });

  /** Makes sure the session that gets the next message is the right one for it. */
  const prepare = Effect.fn("PermanentChat.prepare")(function* (
    input: IntegrationInput,
    /** It waited for other work. That work finishes with what was active when it was queued. */
    waited: boolean,
  ) {
    const forVoice =
      voice !== undefined &&
      needsVoiceInstructions({
        voice: yield* readVoice,
        message: voiceOf(input),
        current: hasVoice(),
        now: yield* now,
      });
    if (!current) return yield* start("first", forVoice, input.turnId);
    const before = yield* current.handle.snapshot();
    const started = current.setup?.configuration;
    const reason = sessionEnd({
      snapshot: before,
      started,
      wanted,
      configuredLimit: configuredLimit(),
      hasClosedInstructions:
        !waited &&
        queue.length === 0 &&
        ephemeral.needsFreshContext(
          yield* memory.ephemeralInstructions(memoryScope),
          current.source.sessionId,
        ),
      ...(voice ? { voice: { current: hasVoice(), wanted: forVoice } } : null),
      now: yield* now,
    });
    if (reason) yield* start(reason, forVoice, input.turnId);
  });

  const notes = Effect.fn("PermanentChat.notes")(function* (
    previousId?: string,
    /** The subject that was open when the user sent the message. */
    openId?: string,
    turnId?: string,
  ) {
    const subject = yield* memory.currentSubject(memoryScope);
    const [view] = subject ? yield* describeSubjects([subject]) : [];
    const pending = main ? yield* memory.pendingNotes(chatId) : [];
    const added = (yield* memory.ephemeralInstructions(memoryScope)).filter(
      (item) => isActiveInstruction(item) && item.sourceSessionId !== current?.source.sessionId,
    );
    const open = openId !== undefined && openId === view?.id;
    const wasOpen = yield* memory.toldOpen(memoryScope);
    const latest = yield* guidance(hasVoice());
    const changed = current && changedGuidance(current.told, latest);
    // The agent can do without it, so it never keeps a message from being sent.
    const recommended = yield* Effect.tryPromise(
      async (signal) => main && (await runtime.recommendedTodo?.(signal)),
    ).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not read what the composer recommends", cause).pipe(
          Effect.as(undefined),
        ),
      ),
    );
    return {
      told: changed ? latest : current?.told,
      texts: [
        ...(changed ? [changed] : []),
        ...(added.length ? [ephemeral.addedInstructionsNote(added)] : []),
        chatSubjectNote(
          view,
          yield* clock,
          recommended ? { ...recommended, title: recommended.item.title } : undefined,
          previousId,
          open ? "open" : wasOpen ? "left" : undefined,
          hasVoice(),
        ),
        ...(hasVoice() && turnId !== undefined
          ? [
              voiceNote({
                address,
                turnId,
                held: yield* Effect.forEach(
                  queue.filter((item) => !isFromUser(item)),
                  originalInput,
                ),
              }),
            ]
          : []),
        ...(pending.length ? [chatNotesText(pending)] : []),
        ...(brokenLinks.size ? [brokenCakeLinksNote([...brokenLinks])] : []),
      ],
      keys: pending.map(({ key }) => key),
      instructions: added,
      ...(open === wasOpen ? null : { open }),
    };
  });
  const noNotes = { told: undefined, texts: [], keys: [], instructions: [], open: undefined };
  const toldPlace = ({ open }: { readonly open?: boolean | undefined }) =>
    open === undefined ? Effect.void : memory.saveToldOpen(memoryScope, open);

  const openSubjectOf = ({ internal }: RuntimeRecoveryInput) =>
    internal?._tag === "UserWithReminders" ? internal.openSubjectId : undefined;

  /** The subject the user wrote from, or opened in the chat. */
  const pickedSubject = ({
    internal,
  }: RuntimeRecoveryInput): Effect.Effect<
    Exclude<ChatSubjectTarget, { _tag: "NewTopic" }> | undefined,
    ChatMemoryError,
    ApplicationState
  > => {
    const id =
      internal?._tag === "UserWithReminders"
        ? (internal.openSubjectId ?? internal.selectedTodoId)
        : isOpenedSubject(internal)
          ? openedSubjectId(internal)
          : undefined;
    if (!id) return Effect.succeed(undefined);
    if (!isChatTopicId(id)) return todoTarget(chatId, id);
    // While the message waited, the topic can have become a to-do, or have lost its last message.
    return Effect.gen(function* () {
      const todoId = yield* memory.convertedTopic(chatId, id);
      if (todoId) return yield* todoTarget(chatId, todoId);
      const [topic] = yield* memory.subjects([id], memoryScope.sideChatId);
      return topic?.chatId === chatId ? ({ _tag: "Topic", id } as const) : undefined;
    });
  };

  const remember = Effect.fn("PermanentChat.remember")(function* (
    input: RuntimeRecoveryInput,
    shownText: string,
    sourceSessionId: string,
    subject: ChatSubjectTarget | undefined,
  ) {
    yield* rememberUserMessage(memoryScope, {
      ...spoken(input, shownText),
      sourceSessionId,
      createdAt: yield* now,
      ...(subject ? { subject } : null),
    });
  });
  /** How the user last asked to be answered. A new session has to hear it from its first message. */
  let answering: ResponseStyle | undefined;
  /**
   * Reports and other sessions' messages name no mode, and must not end voice mode. What the user
   * types or had typed while it is on, for example on another device, doesn't end it either.
   */
  const inCurrentMode = (input: RuntimeRecoveryInput): RuntimeRecoveryInput => {
    const { responseMode } = input;
    if (responseMode === undefined)
      return answering === "voice" ? { ...input, responseMode: answering } : input;
    if (!hasVoice() || talk.since === undefined || responseStyle(responseMode) === "voice")
      return input;
    return {
      ...input,
      responseMode: Predicate.isString(responseMode) ? "voice" : { ...responseMode, mode: "voice" },
    };
  };
  const isDialogue = (input: RuntimeRecoveryInput) => isTopicHumanInput(input.text, input.internal);

  /** What the session knows of an input. One that was taken back can be given again. */
  const hasReceived = (turnId: string) =>
    (current?.handle.inputReceipt?.(turnId) ?? Effect.succeed(undefined)).pipe(
      Effect.map((receipt) => receipt !== undefined && receipt !== "canceled"),
    );

  /** The user opened a recommended to-do to talk about it. Only what they say next can ask for work. */
  const refusal = Effect.gen(function* () {
    for (const [turnId, { input, steers }] of [...running].toReversed()) {
      const given = yield* originalInput(input);
      if (given.internal?._tag === "ResumeDiscussion")
        return "Resuming a discussion starts no work. Read the discussion and ask the user before taking action.";
      if (given.internal?._tag === "RecommendedTodo")
        return "Opening a suggested to-do starts no work. You can read, and close what is finished with sessions.resolve or todos.update. Ask the user before anything else.";
      // The agent has not read a steering message that still waits.
      const read =
        steers && current?.handle.inputReceipt
          ? (yield* current.handle.inputReceipt(turnId)) === "consumed"
          : true;
      if (isDialogue(given) && read) return undefined;
    }
    return undefined;
  });

  /** Files a turn without a user message under the subject that it is about. */
  const placeAutomatic = Effect.fn("PermanentChat.placeAutomatic")(function* (
    turnId: string,
    input: RuntimeRecoveryInput,
  ) {
    const opened = yield* pickedSubject(input);
    const subject = opened ?? (yield* reportedTodo(memoryScope, input));
    if (subject)
      yield* memory.placeTurn(
        memoryScope,
        {
          id: turnId,
          at: yield* now,
          ...(opened && isOpenedSubject(input.internal) ? { opened: input.internal } : null),
        },
        subject,
      );
  });

  /** Gives one input to the current session. The message is saved before the agent can file it. */
  const give = Effect.fn("PermanentChat.give")(function* (item: IntegrationInput, steers: boolean) {
    if (!current) return yield* chatError("give", "The chat has no session");
    const session = current;
    const { handle, source } = session;
    const original = yield* originalInput(item);
    const human = isDialogue(original);
    if (human) answering = responseStyle(inCurrentMode(original).responseMode) ?? answering;
    const input = inCurrentMode(original);
    // After a restart the session may already have it. Then it only has to go on.
    const received = !steers && (yield* hasReceived(item.turnId));
    const plain: RuntimeRecoveryInput = {
      ...(yield* withWidgetPictures(input, runtime)),
      delivery: steers ? "steer" : "prompt",
      ...(input.internal ? { internal: withoutSessionReports(input.internal) } : null),
    };
    const picked = human ? yield* pickedSubject(input) : undefined;
    // A user-selected to-do replaces the previous subject before the agent sees the note.
    const previous =
      picked && main && runtime.recommendedTodo && !received
        ? (yield* memory.discussionSubjects(chatId, [])).current
        : undefined;
    const openId = openSubjectOf(input) && picked?.id;
    const read =
      human && !received ? notes(previous, openId, item.turnId) : Effect.succeed(noNotes);
    const earlier = picked ? undefined : yield* read;
    let before: ReadonlySet<string> | undefined;
    if (!steers) {
      const { parts } = yield* handle.snapshot();
      // After a restart the reply may have begun, so what follows its request can still be new.
      const end = received ? parts.findLastIndex(isUser) : parts.length;
      const old = parts.slice(0, Math.max(0, end));
      before = new Set(old.map(rowKey));
      for (const id of agentMessages(old).keys()) session.settledIds.add(id);
    }
    // A session that has it already may have filed it elsewhere.
    if (!human && !received)
      yield* placeAutomatic(item.turnId, input).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("An automatic message was not filed under its to-do", cause),
        ),
      );
    // The reply left this session just now. The message waits for the one that finishes it.
    if (steers && continuing) {
      queue = [{ ...item, delivery: "follow-up" }, ...queue];
      if (paused) released = new Set([...released, item.turnId]);
      return yield* publish;
    }
    if (running.size === 0) {
      lookups.startTurn();
      handled = newReply();
    }
    session.givenTurns.add(item.turnId);
    running.set(item.turnId, {
      input: item,
      received: input,
      creating: [],
      steers,
      ...(steers && worksInBackground() ? { inBackground: true } : null),
      ...(isOpenedSubject(input.internal) ? { opened: input.internal } : null),
      ...(before ? { before } : null),
    });
    const handOver = Effect.fnUntraced(function* (
      restore: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>,
    ) {
      if (human) yield* remember(input, visibleText(item), source.sessionId, picked);
      // The message moved the chat to the to-do that the user picked, so the note names that one.
      const added = earlier ?? (yield* restore(read));
      const given = withContext(plain, added.texts);
      // The reply can be there as soon as the session has the input, and comes after it.
      const arrivedAt = yield* now;
      yield* restore(received ? handle.recover([given]) : handle.submit({ ...given, human })).pipe(
        // A send that was canceled too late did happen, and is recorded like any other.
        Effect.catchCauseIf(Cause.hasInterrupts, (cause) =>
          hasReceived(item.turnId).pipe(
            Effect.orElseSucceed(() => false),
            Effect.flatMap((sent) => (sent ? Effect.void : Effect.failCause(cause))),
          ),
        ),
      );
      return { added, given, arrivedAt };
    });
    const record = Effect.fnUntraced(function* ({
      added,
      given,
      arrivedAt,
    }: Effect.Success<ReturnType<typeof handOver>>) {
      yield* rememberReceived(memoryScope, source.sessionId, input, arrivedAt);
      if (given !== plain) {
        if (added.told && added.told !== session.told) {
          session.told = added.told;
          yield* memory.saveGuidance(source.sessionId, added.told);
        }
        if (added.keys.length) yield* memory.notesCarried(chatId, added.keys, item.turnId);
        yield* ephemeral.given(memoryScope, added.instructions, source.sessionId);
        yield* toldPlace(added);
        if (added.texts.length) brokenLinks.clear();
      }
      yield* Effect.tryPromise({
        try: async (signal) => runtime.onCakeChatInputConsumed?.(input.text, signal),
        catch: (cause) =>
          chatError("inputConsumed", cause instanceof Error ? cause.message : String(cause)),
      });
    });
    yield* Effect.uninterruptibleMask((restore) =>
      handOver(restore).pipe(
        Effect.onError(() =>
          Effect.gen(function* () {
            running.delete(item.turnId);
            if (human && !received) yield* memory.forget(chatId, [item.turnId]).pipe(Effect.ignore);
          }),
        ),
        Effect.tap(() =>
          Effect.sync(() => {
            if (starting?.input.turnId === item.turnId) starting.given = true;
          }),
        ),
        Effect.flatMap((sent) =>
          record(sent).pipe(
            // The agent has the message. Reporting a failure would have it sent again.
            Effect.catch((cause) => Effect.logError("Could not record a sent message", cause)),
          ),
        ),
      ),
    );
    problem = undefined;
    yield* publish;
  });
  const begin = Effect.fn("PermanentChat.begin")(function* (
    item: IntegrationInput,
    waited: boolean,
  ) {
    yield* whileStarting(
      item,
      waited,
      Effect.gen(function* () {
        if (!(yield* hasReceived(item.turnId))) yield* prepare(item, waited);
        yield* give(item, false);
      }),
    );
  });

  /** An accepted turn settles just before its session stops streaming. */
  const untilIdle = Effect.suspend(() =>
    current
      ? current.handle.lifecycle.pipe(
          Stream.takeUntil(
            (event) =>
              (event._tag === "Runtime" || event._tag === "StreamingChanged") && !event.streaming,
          ),
          Stream.runDrain,
          Effect.timeoutOption("10 seconds"),
          Effect.ignore,
        )
      : Effect.void,
  );
  /** In voice mode nobody sees a paused queue, and what others sent waits for silence anyway. */
  const holdsAfterStop = () =>
    queue.length > 0 && (talk.since === undefined || queue.some(isFromUser));
  /** A pause ends with the last message that it holds: an empty queue has nothing to resume. */
  const endEmptyPause = () => {
    if (!queue.length) paused = false;
  };
  let wakeUps = 0;
  /** Looks again after this time, unless something else did before. */
  const nextAfter = (milliseconds: number) => {
    const own = ++wakeUps;
    spawn(
      Effect.sleep(milliseconds).pipe(
        Effect.andThen(Effect.suspend(() => (own === wakeUps ? next : Effect.void))),
      ),
    );
  };
  /** Whether voice mode is on for long enough to change the session for it. */
  const entering = Effect.gen(function* () {
    const { since } = talk;
    if (since === undefined || hasVoice() || notPrepared === since) return false;
    const left = since + VOICE_SETTLE_MS - (yield* now);
    if (left > 0) nextAfter(left);
    return left <= 0;
  });
  /** Starts the session with the voice instructions while the user says their first words. */
  const enterVoice = Effect.gen(function* () {
    if (!(yield* entering)) return;
    yield* start(current ? "voice-entered" : "first", true).pipe(
      Effect.andThen(publish),
      Effect.catch((cause) =>
        Effect.gen(function* () {
          // The first message tries again, and shows what is wrong.
          notPrepared = talk.since;
          yield* Effect.logWarning("Could not prepare a permanent chat for voice mode", cause);
        }),
      ),
    );
  });
  /** What the user said while the reply was on its way to another session, and it can read now. */
  const steerSpoken = Effect.gen(function* () {
    if (talk.since === undefined) return;
    for (const item of queue.filter((input) => voiceOf(input) === "spoken")) {
      if (!current || continuing || !running.size) return;
      queue = queue.filter((other) => other !== item);
      yield* give({ ...item, delivery: "steer" }, true).pipe(
        Effect.catch((cause) =>
          Effect.gen(function* () {
            // It goes out next.
            if (!(yield* hasReceived(item.turnId))) queue.unshift(item);
            yield* Effect.logWarning("A spoken message could not join the running reply", cause);
          }).pipe(Effect.ignore),
        ),
      );
    }
    endEmptyPause();
  });
  /** The place in the queue of what goes out now. The user comes before everyone else. */
  const nextUp = Effect.gen(function* () {
    const talking = talk.since !== undefined;
    const at = talking ? Math.max(0, queue.findIndex(isFromUser)) : 0;
    const item = queue[at];
    if (!item || (paused && !released.has(item.turnId))) return undefined;
    const hold = isFromUser(item) ? 0 : voiceHold(talk, yield* now);
    if (hold > 0) nextAfter(hold);
    return hold > 0 ? undefined : at;
  });
  const next: Effect.Effect<void, never, Services> = gate.withPermit(
    Effect.gen(function* () {
      if (closed) return;
      yield* readVoice;
      // The end of the turn that runs asks again. Waiting for it here would hold up a steer.
      if (running.size > 0) {
        entersVoice = yield* entering;
        return yield* steerSpoken;
      }
      // Each change in voice mode asks, and waiting here would hold up what the user says.
      if ((yield* nextUp) === undefined && !(yield* entering)) return;
      yield* untilIdle;
      if (closed) return;
      const at = yield* nextUp;
      const [item] = at === undefined ? [] : queue.splice(at, 1);
      if (!item) return yield* enterVoice;
      endEmptyPause();
      yield* begin(item, true).pipe(
        Effect.catch((cause) =>
          Effect.gen(function* () {
            // Nothing is lost: it waits at the front until the user fixes the cause and resumes.
            queue.unshift(item);
            paused = true;
            released = new Set();
            problem = error(cause).message;
            yield* Effect.logError("A permanent chat could not start its next message", cause);
            yield* publish;
          }),
        ),
      );
    }),
  );

  /** Finishes a reply in a new session, under the same turn. */
  const finishElsewhere = Effect.gen(function* () {
    const reply = continuing;
    const turnId = reply?.turnIds.find((id) => running.get(id)?.steers === false);
    const turn = turnId === undefined ? undefined : running.get(turnId);
    if (!reply || !current || !turn || turnId === undefined) return;
    yield* untilIdle;
    const { parts } = yield* current.handle.snapshot();
    const own = parts.slice(parts.findLastIndex((part) => turn.before?.has(rowKey(part))) + 1);
    const begun = own.findIndex(isAgentRow);
    const answer = begun < 0 ? own.findIndex(isUser) + 1 : begun;
    const limit = activeContextLimit(configuredLimit(), contextWindow);
    const work = [...(turn.work ?? []), ...own.slice(answer)];
    const expansion = isCommand(turn.input)
      ? (turn.expansion ?? expandedCommand(own.slice(0, answer), visibleText(turn.input)))
      : undefined;
    running.set(turnId, { ...turn, work, ...(expansion ? { expansion } : null) });
    yield* start(
      reply.reason,
      reply.reason === "voice-entered" || (hasVoice() && (yield* readVoice).since !== undefined),
    );
    const input = yield* withWidgetPictures(
      inCurrentMode(yield* originalInput(turn.input)),
      runtime,
    );
    const openId = openSubjectOf(input) && (yield* pickedSubject(input))?.id;
    const added = isDialogue(input) ? yield* notes(undefined, openId, turnId) : noNotes;
    // Stopped meanwhile.
    if (continuing !== reply || !current) return;
    for (const id of reply.turnIds) {
      const joined = running.get(id);
      if (joined?.steers) running.set(id, { ...joined, with: turnId });
    }
    const { internal, ...request_ } = input;
    const owner = current;
    // The transcript hides the repeated request, and nothing else if the session never gets it.
    const continues = Effect.fnUntraced(function* (id: string | undefined) {
      if (!owner.setup) return;
      owner.setup = {
        ...Struct.omit(owner.setup, ["continues"]),
        ...(id === undefined ? null : { continues: id }),
      };
      yield* memory.saveContinues(owner.source.sessionId, id);
    });
    yield* continues(turnId);
    owner.givenTurns.add(turnId);
    yield* owner.handle
      .submit({
        ...withContext(
          internal?._tag === "UserWithReminders" ? { ...request_, internal } : request_,
          [
            ...added.texts,
            ...(expansion ? [expansion] : []),
            carriedWork(work, Math.min(carriedMaximum, limit)),
          ],
          false,
        ),
        delivery: "prompt",
        human: true,
      })
      .pipe(Effect.tapError(() => continues(undefined)));
    // Until here a stop ends the reply itself, because the new session may still be starting.
    if (continuing === reply) continuing = undefined;
    // What the user said meanwhile joins the reply.
    spawn(next);
    if (added.keys.length) yield* memory.notesCarried(chatId, added.keys, turnId);
    yield* ephemeral.given(memoryScope, added.instructions, owner.source.sessionId);
    yield* toldPlace(added);
    if (added.texts.length) brokenLinks.clear();
    yield* publish;
  }).pipe(
    Effect.catch((cause) =>
      Effect.gen(function* () {
        yield* Effect.logError("A permanent chat could not go on after its context limit", cause);
        // Stopped, or already running again.
        if (continuing === undefined) return;
        continuing = undefined;
        for (const turnId of running.keys()) finish(turnId, "failed", error(cause).message);
        yield* publish;
      }),
    ),
    gate.withPermit,
  );

  const finish = (
    turnId: string,
    outcome: "complete" | "failed" | "aborted",
    message?: string,
    result?: string,
  ) => {
    if (!running.delete(turnId)) return;
    // The host does not announce that a settled turn was the last one.
    if (running.size === 0) emit({ type: "streaming", streaming: false });
    emit({
      type: "settled",
      turnId,
      outcome,
      ...(message === undefined ? null : { message }),
      ...(result === undefined ? null : { result }),
      ...(stoppedAfterStep ? { stoppedAfterStep } : null),
    });
  };
  /** The native ID of a message and of the reply, which links to them use. */
  const saveOutcome = Effect.fn("PermanentChat.saveOutcome")(function* (
    owner: Current,
    turnId: string,
    { input: item, steers }: RunningTurn,
    complete: PiTurnResult | undefined,
    outcome: string,
  ) {
    const input = yield* originalInput(item);
    const { parts } = yield* owner.handle.snapshot();
    const { sessionId } = owner.source;
    const reply = parts.findLast(
      (part) =>
        part.kind === "text" &&
        part.role === "assistant" &&
        part.status === "complete" &&
        (complete?.entryId
          ? part.entryId === complete.entryId
          : part.responseToTurnIds?.includes(turnId) === true),
    );
    const at = reply ? parts.indexOf(reply) : parts.length;
    const others = new Set(
      (yield* memory.sourceMessages(sessionId)).flatMap((message) =>
        message.messageId && message.turnId !== turnId ? [message.messageId] : [],
      ),
    );
    const requests = parts
      .slice(0, at)
      .filter(
        (part) =>
          part.kind === "text" &&
          part.role === "user" &&
          !part.deliveryState &&
          part.entryId !== undefined &&
          !others.has(part.entryId) &&
          part.text === visibleText(item),
      );
    // Two messages with only comments have the same empty text. Claude names a row after its turn;
    // on Pi the rows are in the order in which the messages were sent.
    const turnIds = [...running.keys()];
    const later = turnIds.slice(turnIds.indexOf(turnId) + 1).filter((id) => {
      const turn = running.get(id);
      return turn && visibleText(turn.input) === visibleText(item);
    }).length;
    const request =
      requests.find((part) => part.kind === "text" && part.entryId === turnId) ??
      requests.at(-1 - later) ??
      requests.at(-1);
    if (isDialogue(input)) {
      if (request?.kind === "text" && request.entryId)
        yield* rememberUserMessage(memoryScope, {
          ...spoken(input, visibleText(item)),
          sourceSessionId: sessionId,
          messageId: request.entryId,
          createdAt: yield* now,
        });
      // Withdrawn before the agent read it.
      else if (
        outcome === "aborted" &&
        (yield* owner.handle.inputReceipt?.(turnId) ?? Effect.succeed("consumed" as const)) !==
          "consumed"
      )
        yield* memory.forget(chatId, [turnId]);
    }
    const final = complete?.entryId ?? (reply?.kind === "text" ? reply.entryId : undefined);
    yield* saveMessages(owner, parts, outcome === "complete" ? final : undefined);
    // The agent had answered before it read this message. That reply ends no turn of its own.
    const earlier = parts.slice(0, request ? parts.indexOf(request) : 0);
    const answered = earlier.findLast(({ kind }) => kind === "text" || kind === "tool");
    if (
      steers &&
      answered?.kind === "text" &&
      answered.role === "assistant" &&
      answered.status === "complete" &&
      answered.entryId &&
      answered.text
    ) {
      const asked = earlier.findLast((part) => part.kind === "text" && part.role === "user");
      const question =
        asked?.kind === "text" && asked.entryId
          ? yield* memory.message(chatId, asked.entryId)
          : undefined;
      yield* rememberReply(memoryScope, {
        turnId: question?.turnId ?? turnId,
        sourceSessionId: sessionId,
        messageId: answered.entryId,
        text: answered.text,
        createdAt: answered.requestedAt ?? (yield* now),
      });
    }
    if (outcome !== "complete" || reply?.kind !== "text") return complete;
    const entryId = complete?.entryId ?? reply.entryId;
    const text = complete?.text || reply.text;
    if (entryId && text)
      yield* rememberReply(memoryScope, {
        turnId,
        sourceSessionId: sessionId,
        messageId: entryId,
        text,
        createdAt: yield* now,
      });
    return {
      stopReason: "stop",
      ...complete,
      text,
      ...(entryId ? { entryId } : null),
    } satisfies PiTurnResult;
  });

  const settled = Effect.fn("PermanentChat.settled")(function* (event: Settled) {
    const { turnId, message } = event;
    // The reply was about to go on in a new session, so it had not finished.
    const cut = event.stoppedAfterStep && continuing?.open.has(turnId);
    const outcome = abandoned.has(turnId) || cut ? "aborted" : event.outcome;
    if (takenBack.delete(turnId)) return;
    const owner = current;
    const turn = running.get(turnId);
    if (!owner || !turn || owner.source.sessionId !== event.sessionId) return;
    // Not before: until the agent has read it, the message can go back to the queue and be removed.
    const { opened } = turn;
    if (
      (opened?._tag === "RecommendedTodo" || opened?._tag === "ResumeDiscussion") &&
      !withdrawn.has(turnId)
    )
      yield* Effect.tryPromise(async () =>
        runtime.onRecommendedTodoOpened?.(openedSubjectId(opened)),
      ).pipe(
        Effect.catch((cause) =>
          Effect.logError("Could not save that a recommended to-do was opened", cause),
        ),
      );
    const moves = outcome === "complete" && continuing?.open.has(turnId) === true;
    const saved = yield* saveOutcome(
      owner,
      turnId,
      turn,
      event.result,
      moves ? "moves" : outcome,
    ).pipe(
      Effect.catch((cause) =>
        Effect.logError("Could not save a permanent chat's message", cause).pipe(
          Effect.as(event.result),
        ),
      ),
    );
    if (moves && continuing) {
      continuing.open.delete(turnId);
      if (continuing.open.size === 0) spawn(finishElsewhere);
      return;
    }
    continuing = undefined;
    // Text of an aborted reply counts only if the session handed it over on purpose.
    const result = outcome === "aborted" && !event.handedOver ? undefined : saved;
    const broken = brokenCakeLinks(result?.text ?? "");
    if (broken.length) {
      for (const link of broken) brokenLinks.add(link);
      yield* Effect.logWarning("A reply had Cake links that open nothing", {
        address,
        links: broken,
      });
    }
    if (event.stoppedAfterStep) {
      stoppedAfterStep = true;
      yield* takeBackSteers(true).pipe(
        Effect.catch((cause) =>
          Effect.logError("Could not take back what the agent had not read", cause),
        ),
      );
      paused = holdsAfterStop();
      released = new Set();
    }
    const joined = [...running].flatMap(([id, item]) => (item.with === turnId ? [id] : []));
    const answered = [...(result?.answeredTurnIds ?? [turnId]), ...joined];
    // A message that the agent never read is aborted, but the reply it joined goes on.
    if (outcome !== "complete") handled.complete &&= turn.steers;
    for (const id of [turnId, ...joined]) {
      const received = running.get(id)?.received;
      if (outcome === "complete" && received) handled.inputs.push(received);
      if (result)
        results.set(id, answered.length > 1 ? { ...result, answeredTurnIds: answered } : result);
      finish(id, outcome, message, result?.text || undefined);
    }
    yield* publish;
    if (running.size > 0) return;
    if (handled.complete && !stoppedAfterStep) spawn(onReplyEnded(handled));
    stoppedAfterStep = false;
    spawn(next);
  });

  const configure = Effect.fn("PermanentChat.configure")(function* (value: ChatConfiguration) {
    const configuration = yield* Schema.decodeUnknownEffect(SessionChatConfiguration)(value);
    yield* memory.chooseConfiguration(memoryScope, configuration);
    wanted = configuration;
    // Another model waits for the next message. The rest applies to the session as it is.
    if (current && !changesModel(configuration))
      yield* current.handle.applyConfiguration(configuration);
    yield* publish;
  });

  /**
   * Messages the session was given and has not read yet, with the rows it shows for them. Pi can
   * only hold steering ones. Another agent can also end before it reads the first message.
   */
  const waitingSteers = Effect.fn("PermanentChat.waitingSteers")(function* () {
    if (!current) return [];
    const onPi = current.source.integration === "pi";
    const sent = [...running].filter(([, turn]) => turn.steers || !onPi);
    if (!sent.length) return [];
    const items = [...(yield* current.handle.pendingMessages(true)).items];
    return sent.flatMap(([turnId, { input }]) => {
      // A consumed steer can leave an identical one behind. Use the admission
      // identity, never the text or its current occurrence.
      const at = items.findIndex((item) => (item.inputId ?? item.turnId) === turnId);
      const [item] = at < 0 ? [] : items.splice(at, 1);
      return item
        ? [
            {
              edit: item.partId ?? item.itemId,
              removal: onPi ? item.itemId : turnId,
              input: {
                ...withReadUnknown(input, item.readUnknownBy),
                delivery: "steer" as const,
              },
            },
          ]
        : [];
    });
  });
  const pendingRow = (turnId: string) =>
    waitingSteers().pipe(
      Effect.map((steers) => steers.find(({ input }) => input.turnId === turnId)),
    );
  const takeBackSteers = Effect.fn("PermanentChat.takeBackSteers")(function* (
    fromOthersToo = false,
  ) {
    if (!current) return;
    const { handle, source } = current;
    for (const { removal, input: item } of (yield* waitingSteers()).toReversed()) {
      // Pi would go on with one after the stop. Other integrations tell its sender that it failed.
      if (!fromOthersToo && source.integration !== "pi" && isCrossSessionInput(item)) continue;
      takenBack.add(item.turnId);
      const removed = yield* handle.removeQueuedMessage(removal).pipe(
        Effect.as(true),
        // The agent read it just now, so it belongs to the reply.
        Effect.catch(() => Effect.succeed(false)),
      );
      if (!removed) {
        takenBack.delete(item.turnId);
        continue;
      }
      running.delete(item.turnId);
      queue.unshift(item);
      yield* memory.forget(chatId, [item.turnId]);
      if (running.size === 0) emit({ type: "streaming", streaming: false });
    }
  });

  /** After a crash the session holds what its agent had not read, for what the user says next. */
  const takeBackAfterCrash = Effect.fn("PermanentChat.takeBackAfterCrash")(function* () {
    if (!current || !running.size || stopping || current.source.integration === "pi") return;
    const { streaming, queuePaused } = yield* current.handle.snapshot();
    if (streaming || !queuePaused || stopping || stoppedAfterStep) return;
    const before = new Map(running);
    yield* takeBackSteers();
    const returned = [...before].filter(([id]) => queue.some(({ turnId }) => turnId === id));
    if (!returned.length) return;
    const unsure = queue.some((item) => before.has(item.turnId) && readUnknownBy(item));
    // Only a crash of the user's own reply is theirs to look at first, and a message that the
    // agent may have read already.
    if (!unsure && returned.every(([, { inBackground }]) => inBackground)) spawn(next);
    else paused = true;
    yield* publish;
  });

  const submit = Effect.fn("PermanentChat.submit")(function* (input: IntegrationInput) {
    const command = refusedChatCommand(visibleText(input));
    if (command) return yield* chatError("submit", refusedChatCommandMessage(command));
    yield* takeBackAfterCrash();
    const talking = (yield* readVoice).since !== undefined;
    // In voice mode only the user can join a reply or start one. The others wait until it is quiet.
    if (talking && !isFromUser(input)) {
      queue.push({ ...input, delivery: "follow-up" });
      if (running.size === 0) spawn(next);
      return yield* publish;
    }
    if (input.delivery === "steer" && running.size > 0 && current && !continuing)
      return yield* give(input, true);
    const direct =
      (paused && skipsPause(input)) ||
      (voice !== undefined && voiceOf(input) === "spoken" && input.delivery !== "follow-up");
    if (direct && running.size > 0 && current && !continuing) {
      const steered = yield* give({ ...input, delivery: "steer" }, true).pipe(Effect.result);
      if (steered._tag === "Success") return;
      // It can't be steering, or the turn has just ended. Then it goes out next.
      if (yield* hasReceived(input.turnId)) return yield* steered.failure;
      yield* Effect.logInfo("A message could not join the running reply and goes out next", {
        address,
        turnId: input.turnId,
      });
    }
    // The agent stopped before it read these. They are older than what the user says now.
    const unread = queue.filter(({ delivery }) => delivery === "steer");
    if (
      unread.length &&
      running.size === 0 &&
      input.delivery !== "follow-up" &&
      isDialogue(yield* originalInput(input))
    ) {
      const rest = queue.filter(({ delivery }) => delivery !== "steer");
      const together = [...unread, { ...input, delivery: "follow-up" as const }];
      queue = [...together, ...rest];
      released = new Set(together.map(({ turnId }) => turnId));
      // Without anything else that waits, there is no queue left to hold.
      if (!rest.length) paused = false;
      spawn(next);
      return yield* publish;
    }
    // Between two turns nothing overtakes what waits already.
    const waits = queue.length > 0 && !paused;
    if (running.size > 0 || waits || (input.delivery === "follow-up" && paused)) {
      const item = { ...input, delivery: "follow-up" as const };
      const behind = isFromUser(item) ? queue.findLastIndex(isFromUser) + 1 : queue.length;
      const front = queue.findIndex(({ turnId }) => !released.has(turnId));
      queue.splice(direct && front >= 0 ? front : behind, 0, item);
      if (direct) released = new Set([...released, item.turnId]);
      if (running.size === 0) spawn(next);
      return yield* publish;
    }
    yield* untilIdle;
    yield* begin(input, false);
  }, gate.withPermit);

  const interrupt = Effect.fn("PermanentChat.interrupt")(
    function* (reason: TurnStop | undefined) {
      if (queue.length) paused = true;
      released = new Set();
      stopping = true;
      yield* takeBackSteers();
      if (queue.length) paused = true;
      const waiting = continuing;
      continuing = undefined;
      if (waiting) abandoned = waiting.open;
      if (current) yield* current.handle.abort(reason);
      // A session can also find out only now that the agent had not read one.
      yield* takeBackSteers();
      if (queue.length) paused = true;
      // The reply had already ended in the old session, which therefore has nothing to stop.
      for (const turnId of waiting?.turnIds ?? []) finish(turnId, "aborted");
    },
    Effect.ensuring(Effect.sync(() => (stopping = false))),
  );
  const stop = Effect.fn("PermanentChat.stop")(function* (reason: TurnStop | undefined) {
    const wasInBackground = !paused && worksInBackground();
    yield* interrupt(reason);
    // The user stopped what kept their message waiting, not the message.
    if (wasInBackground && queue.some(isFromUser)) {
      queue = [...queue.filter(isFromUser), ...queue.filter((item) => !isFromUser(item))];
      paused = false;
      spawn(next);
    }
    if (paused && !holdsAfterStop()) {
      paused = false;
      spawn(next);
    }
    yield* publish;
  });

  const position = (turnId: string) => {
    const index = queue.findIndex((item) => item.turnId === turnId);
    if (index < 0) throw new Error("That message is no longer queued");
    return index;
  };
  const take = (turnId: string) => {
    const [item] = queue.splice(position(turnId), 1);
    if (!item) throw new Error("That message is no longer queued");
    return item;
  };
  const receipt = Effect.fn("PermanentChat.receipt")(function* (turnId: string) {
    if (withdrawn.has(turnId)) return "canceled";
    if (queue.some((item) => item.turnId === turnId)) return "pending";
    // It goes back to the queue if its session can't start.
    if (starting?.waited && starting.input.turnId === turnId) return "pending";
    return yield* current?.handle.inputReceipt?.(turnId) ?? Effect.succeed(undefined);
  });

  yield* Effect.addFinalizer(() =>
    Effect.gen(function* () {
      closed = true;
      if (current) yield* Scope.close(current.scope, Exit.void);
    }),
  );
  yield* resume().pipe(
    Effect.catch((cause) =>
      // Its file is gone or its integration is not installed. The next message starts a new one.
      Effect.logWarning("A permanent chat's last session cannot be opened", cause),
    ),
  );

  if (voice)
    yield* voice.changes().pipe(
      Stream.runForEach(() =>
        Effect.gen(function* () {
          if (closed) return;
          const { since } = yield* readVoice;
          if (since === undefined) entersVoice = false;
          spawn(next);
        }),
      ),
      Effect.forkIn(lifetime),
    );

  // Filing, moving and renaming change headings that are already on screen.
  yield* memory.changes(chatId).pipe(
    Stream.tap(() =>
      main && runtime.recommendedTodo && !closed
        ? refreshDiscussions(chat.workingDirectory).pipe(
            Effect.catch((error) => Effect.logWarning("Could not refresh discussions", error)),
          )
        : Effect.void,
    ),
    Stream.drop(1),
    Stream.runForEach(() => (closed ? Effect.void : publish)),
    Effect.forkIn(lifetime),
  );

  const session: IntegrationSession = {
    snapshot: () => promise(snapshot()),
    submit: (input, signal) => promise(submit(input), signal),
    stop: (reason) =>
      promise(stop(Option.getOrUndefined(Schema.decodeUnknownOption(TurnStop)(reason)))),
    stopAfterStep: (stop) =>
      promise(
        Effect.gen(function* () {
          const ask = current?.handle.stopAfterStep;
          if (!ask)
            return yield* chatError("stopAfterStep", "This chat’s agent can’t stop between steps.");
          yield* ask(stop).pipe(
            Effect.mapError(({ message }) => chatError("stopAfterStep", message)),
          );
        }),
      ),
    close: async () => {
      closed = true;
    },
    receipt: (turnId) => promise(receipt(turnId)),
    recover: async (inputs, pause) => {
      queue.push(
        ...inputs.map((input) => ({
          ...input,
          delivery:
            pause && input.delivery === "steer" ? ("steer" as const) : ("follow-up" as const),
        })),
      );
      paused = pause && queue.length > 0;
      if (!pause) spawn(next);
    },
    history: (cursor) =>
      promise(
        page(
          chat,
          cursor,
          current && { sessionId: current.source.sessionId, handle: current.handle },
        ).pipe(
          Effect.map(({ parts, ...cursors }): IntegrationSnapshot => ({
            ...piSnapshot({ ...emptySnapshot(chat), parts }),
            ...cursors,
          })),
        ),
      ),
    queue: {
      list: async () => [...(await promise(waitingSteers())).map(({ input }) => input), ...queue],
      remove: (turnId) =>
        promise(
          Effect.gen(function* () {
            const row = running.get(turnId)?.steers ? yield* pendingRow(turnId) : undefined;
            if (row !== undefined && current) {
              withdrawn.add(turnId);
              yield* current.handle
                .removeQueuedMessage(row.removal)
                // The agent has just read it.
                .pipe(Effect.tapError(() => Effect.sync(() => withdrawn.delete(turnId))));
              return;
            }
            const leaving = starting?.input.turnId === turnId ? starting.cancel : undefined;
            if (!leaving || !(yield* leaving)) take(turnId);
            endEmptyPause();
            withdrawn.add(turnId);
            emit({ type: "settled", turnId, outcome: "aborted" });
          }),
        ),
      pause: async (value) => {
        if (value && !paused) released = new Set();
        paused = value && queue.length > 0;
        if (!value) {
          problem = undefined;
          spawn(next);
        }
      },
      edit: (turnId, text) =>
        promise(
          Effect.gen(function* () {
            const row = running.get(turnId)?.steers ? yield* pendingRow(turnId) : undefined;
            if (row === undefined) position(turnId);
            if (row !== undefined && current) {
              yield* current.handle.updateQueuedMessage(row.edit, text);
              const turn = running.get(turnId);
              if (!turn) return;
              const input = withText(turn.input, text);
              running.set(turnId, { ...turn, input });
              if (isDialogue(yield* originalInput(turn.input)))
                yield* remember(
                  yield* originalInput(input),
                  text,
                  current.source.sessionId,
                  undefined,
                );
              return;
            }
            queue = queue.map((item) => (item.turnId === turnId ? withText(item, text) : item));
          }),
        ),
      move: async (turnId, before) => {
        const item = take(turnId);
        queue.splice(before === undefined ? queue.length : position(before), 0, item);
      },
      steer: (turnId) =>
        promise(
          gate.withPermit(
            Effect.gen(function* () {
              const item = take(turnId);
              const run =
                running.size > 0 && !continuing
                  ? whileStarting(item, true, give({ ...item, delivery: "steer" }, true))
                  : begin(item, true);
              yield* run.pipe(Effect.onError(() => Effect.sync(() => queue.unshift(item))));
              endEmptyPause();
            }),
          ),
        ),
      sendNow: (turnId) =>
        promise(
          Effect.gen(function* () {
            const all = [...queue, ...(yield* waitingSteers()).map(({ input }) => input)];
            const isUnread = ({ delivery }: IntegrationInput) => delivery === "steer";
            if (!all.some((item) => item.turnId === turnId && isUnread(item)))
              queue.unshift(take(turnId));
            yield* interrupt(undefined);
            // What the agent did not read of the user's is older than what they send now.
            const place = (item: IntegrationInput) => {
              if (isUnread(item) && isFromUser(item)) return 0;
              return item.turnId === turnId ? 1 : 2;
            };
            queue = queue.toSorted((left, right) => place(left) - place(right));
            const read = !queue.some((item) => item.turnId === turnId);
            paused = false;
            problem = undefined;
            spawn(next);
            yield* publish;
            if (read)
              return yield* chatError(
                "sendNow",
                "The agent read that message just before it stopped.",
              );
          }),
        ),
    },
  };
  const adjust = Effect.fn("PermanentChat.adjust")(function* (
    change: Partial<ChatConfiguration>,
    without: readonly ("integration" | "options" | "preset")[] = [],
  ) {
    const configuration = configurationNow();
    if (!configuration) return yield* chatError("adjust", missingCakeDefaultModel);
    return yield* configure({ ...Struct.omit(configuration, without), ...change });
  });
  return {
    session,
    configure,
    /** Changes one setting and keeps the others. */
    adjust,
    /** Chooses a Pi model by its name, also while the chat runs on another integration. */
    chooseModel: (model: Pick<ChatConfiguration, "provider" | "modelId">) =>
      adjust(model, ["integration", "options", "preset"]),
    sourceIds,
    /** The Pi model of the next message, for operations that are called from outside a turn. */
    operationModel: () => {
      const chosen = configurationNow();
      return chosen && (chosen.integration ?? "pi") === "pi"
        ? { provider: chosen.provider, id: chosen.modelId }
        : undefined;
    },
    /** What the switch to this model would stop. Nothing more if a switch is waiting already. */
    workStoppedBy: (next: SessionModel) => {
      const chosen = configurationNow();
      if (!current || !changesModel(next) || (chosen && changesModel(chosen))) return undefined;
      return current.handle.backgroundWork?.();
    },
    /** Shows what changed in chat memory, such as the note of a merged side chat. */
    refresh: publish,
    current: () => current?.handle,
    sendStep: () => opening.current() ?? current?.handle.sendStep?.(),
    executing: (): readonly string[] => [...running.keys()],
    openedTodoIds,
    onCreatingTodo: (id: string) => {
      // A steer joins the reply and can settle before the reply itself.
      const turn = [...running.values()].find(({ steers }) => !steers);
      turn?.creating.push(id);
    },
    onShown: (agents: readonly string[]) => {
      for (const agent of agents) handled.shown.add(agent);
    },
    onTodoSaved: (id: string, flagged: boolean) => {
      handled.updatedTodos.add(id);
      if (flagged) handled.flaggedTodos.add(id);
    },
    onNoResult: () => {
      for (const turnId of running.keys()) handled.withoutResult.add(turnId);
    },
    /** The user spoke the message that is running. */
    voice: () =>
      [...running.values()].some(({ input }) => {
        const { responseMode, internal } = input.metadata ?? {};
        return (
          (Schema.is(Schema.Struct({ mode: Schema.String }))(responseMode)
            ? responseMode.mode
            : responseMode) === "voice" &&
          (internal === undefined ||
            Schema.is(Schema.Struct({ _tag: Schema.Literal("UserWithReminders") }))(internal))
        );
      }),
    /** The reply with its native ID, which the chat's host does not know. */
    takeResult: (turnId: string) => {
      const result = results.get(turnId);
      results.delete(turnId);
      return result;
    },
  };
});
