import {
  closeIntegrationQuestions,
  forgetIntegrationResults,
  hasSubagents,
  connectIntegrationHost,
  interruptIntegrationCalls,
  refreshIntegrationHost,
} from "../agent/runtime/agent-resources";
import { bindProcessLog } from "../diagnostics/agent-process";
import { carryOperation, contextOfCall, runInOperationWith } from "../../utils/promise-operation";
import { safeError } from "../../utils/safe-error";
import { subagentCompletionInput } from "../../contracts/subagents/subagent-report";
import {
  Cause,
  Clock,
  Effect,
  Exit,
  PubSub,
  Queue,
  Schema,
  Scope,
  Semaphore,
  Stream,
  Struct,
} from "effect";
import { ConversationLifecycle, TurnId } from "../../contracts/conversations/conversation-data";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import { backgroundLostNoticeId } from "../../contracts/conversations/conversation-notice";
import { toolPruneCommand } from "../../contracts/project-sessions/session-compaction";
import type { TurnStop } from "../../contracts/conversations/turn-stop";
import type {
  ChatConfiguration,
  ConversationSnapshot,
  UiPart,
} from "../../contracts/conversations/session-contract";
import { artifactPointerSchema } from "../../contracts/artifacts/artifact-contract";
import { readSessionWebUrl } from "../../contracts/integrations/session-web-url";
import type {
  BackgroundJob,
  BackgroundOutputTimes,
} from "../../contracts/conversations/background-work";
import { backgroundJobCommand, backgroundJobs, plainOutput } from "./background-jobs";
import type {
  CakeIntegration,
  IntegrationEvent,
  IntegrationObservation,
  IntegrationHost,
  IntegrationInput,
  IntegrationRun,
  IntegrationContextMetadata,
  IntegrationSnapshot,
  ModelSelection,
  SessionBinding,
} from "../../integration-sdk";
import type {
  CakeSessionHandle,
  CakeSessionRuntimeAcquireOptions,
  CakeSessionRuntimeStatus,
  ResolutionReconciliation,
  SessionRuntimeUpdate,
} from "../integrations/CakeSessionRuntimes";
import { SessionRuntimeError } from "../integrations/CakeSessionRuntimes";
import {
  type RuntimeRecoveryInput,
  type RuntimeRecoveryRecord,
  type RuntimeRecoveryStorage,
  savedTurnOutcome,
} from "../storage/RuntimeRecoveryStorage";
import type { SessionBindingStorage, SessionBindingError } from "../storage/SessionBindingStorage";
import { inputCardId } from "../../contracts/conversations/session-card";
import type { SessionCardStorage } from "../storage/SessionCardStorage";
import {
  cardOriginal,
  cardPointers,
  cardsThrough,
  inputCard,
  withCards,
  withCardWarning,
  type OpenSessionCards,
} from "./cards";
import { integrationDialogue } from "./dialogue";
import { snapshotTitle } from "./attach";
import { makeInitialSessionLabeler } from "./initial-session-labels";
import { withHostQueue } from "./host-queue";
import { trackRunningTurns } from "./running-turns";
import { trackSendStep } from "./send-step";
import { trackSharedRun } from "./shared-run";
import { run, runtimeError, sessionCommands, unsupported } from "./commands";
import {
  answeredTurnIds,
  completedReply,
  integrationMessages,
  lastReply,
  projectActivity,
  projectSnapshot,
} from "./projection";
import { hasOptionalImages, withoutOptionalImages } from "../pi/runtime/user-message-transport";
import { withVoiceGuidance, withoutVoiceMarkers } from "./voice-guidance";
import {
  forgetArtifactViews,
  toldNoArtifactViews,
  unknownArtifactViews,
  withArtifactViewChanges,
} from "../../contracts/artifacts/artifact-view-changes";
import {
  forgetResponseStyle,
  responseModeFromReminder,
  stripResponseModeReminder,
  type ToldResponseStyle,
} from "../../contracts/conversations/response-mode-reminders";
import type { PlanReport } from "../../contracts/triggers/plan-limits";
import { toJsonValue } from "../../utils/to-json-value";
import {
  imageInputUnsupportedMessage,
  modelAcceptsImages,
} from "../../contracts/models/model-input";

const object = <A>(value: A) => Schema.decodeUnknownSync(Schema.JsonObject)(toJsonValue(value));
export const selection = ({
  provider,
  modelId,
  options,
  thinkingLevel,
  fastMode,
  preset,
  integration,
}: ChatConfiguration): ModelSelection => ({
  ...(provider ? { provider } : null),
  ...(modelId ? { modelId } : null),
  ...(integration && integration !== "pi"
    ? options
      ? { options }
      : null
    : { options: object({ thinkingLevel, fastMode, preset, ...options }) }),
});

type Admission = RuntimeRecoveryInput & { human?: boolean; skipPausedQueue?: boolean };
const recoveryInput = ({ human: _human, skipPausedQueue: _skip, ...input }: Admission) => input;
function sdkInput(input: Admission): IntegrationInput {
  const { turnId, delivery, text, attachments, ...metadata } = input;
  const withoutGuidance = stripResponseModeReminder(text);
  const shown =
    input.internal?._tag === "UserWithReminders"
      ? input.internal.userText
      : withoutGuidance === text
        ? undefined
        : withoutGuidance;
  return {
    turnId,
    delivery,
    text,
    ...(shown === undefined ? null : { displayText: shown }),
    metadata: object(metadata),
    ...(attachments.length ? { attachments } : null),
  };
}
/** Cake's own event: a card was saved for a row the integration may already be showing. */
interface CardRecorded {
  readonly type: "card-recorded";
  readonly callId: string;
}
/** Cake's own event: the session was resolved, so what its agent left running no longer counts. */
interface BackgroundOver {
  readonly type: "background-over";
}
type Settled = Extract<IntegrationObservation, { type: "settled" | "turn-settled" }>;
interface AcceptedTurn {
  internal?: RuntimeRecoveryInput["internal"];
  lease?: Scope.Closeable;
  sender?: string;
  /** Its message tells the agent to answer for voice mode, or for text again. */
  guidance?: ToldResponseStyle;
  /** Its message tells the agent which artifacts are open. */
  tellsViews?: true;
  /** The last stop that the integration accepted. */
  stop?: TurnStop;
  /** Resolves once the integration has answered every stop. */
  stopping?: Promise<unknown>;
  /** The integration ended it while something of it went on in the background. */
  leftWork?: true;
  /** How a later turn that continued it by itself ended, if that did not succeed. */
  brokenOff?: Pick<Settled, "outcome" | "message">;
  /** That work ended with the agent's program. */
  workLost?: true;
}
/** A finished turn that waits for the work it left in the background. */
interface HeldTurn {
  readonly event: Settled;
  /** Messages that came meanwhile and were not refused. */
  readonly followedBy: Set<string>;
}
const lostBackground =
  "The agent’s program ended while a command or agent that it left in the background was still running. That work is lost, and nothing will wake this session. Send a message to continue.";
/** An aborted turn waits this long to learn whether a stop was accepted. */
const stopAnswerTimeout = "10 seconds";
/** A canceled send waits this long to learn whether the input was already out. */
const cancelAnswerTimeout = "5 seconds";
interface OpenContext {
  readonly options: CakeSessionRuntimeAcquireOptions;
  readonly integration: CakeIntegration;
  readonly binding: SessionBinding;
  readonly host: IntegrationHost;
  readonly storage: SessionBindingStorage["Service"];
  /** Integrations which do not retain their own runtime keep a lease for each accepted turn. */
  readonly cleanupScope: Scope.Scope;
  readonly disconnect?: Effect.Effect<void>;
  /** Called when `working` changes. */
  readonly onWorkChanged?: () => void;
  readonly retain?: () => Effect.Effect<unknown, SessionRuntimeError, Scope.Scope>;
  /** Restart journal. Project Sessions of owners that implement recover save full inputs here. */
  readonly recovery?: RuntimeRecoveryStorage["Service"];
  /** Questions, visuals and widgets Cake published for this session's tool calls. */
  readonly cards?: OpenSessionCards;
  readonly cardStorage?: SessionCardStorage["Service"];
  readonly onPlanReport?: (report: PlanReport) => void;
}
export const openIntegrationSession = Effect.fn("Integrations.open")(function* ({
  options,
  integration,
  binding,
  host,
  storage,
  retain,
  cleanupScope,
  disconnect,
  onWorkChanged,
  recovery,
  cards,
  cardStorage,
  onPlanReport,
}: OpenContext) {
  const { integrationId } = binding;
  let sessionId = binding.sessionId;
  yield* Effect.annotateCurrentSpan({ sessionId, integration: integrationId });
  const identity = () => ({ sessionId, integration: integrationId });
  const openContext = yield* Effect.context<never>();
  const callback = runInOperationWith(openContext);
  const { runtime } = options;
  let capabilities = integration.capabilities;
  const updates = yield* PubSub.unbounded<SessionRuntimeUpdate>();
  const lifecycle = yield* PubSub.unbounded<ConversationLifecycle>();
  const events = yield* Queue.unbounded<IntegrationObservation | CardRecorded | BackgroundOver>();
  const turns = new Map<string, AcceptedTurn>();
  const admissions = yield* Semaphore.make(1);
  const queueEdits = yield* Semaphore.make(1);
  const withdrawing = new Set<string>();
  /** Turns the reconnect check already settled; restart recovery must not replay them. */
  const reconciled = new Set<string>();
  const stored = retain ? yield* storage.get(sessionId) : undefined;
  for (const turn of stored?.pendingTurns ?? []) turns.set(turn.turnId, { ...turn });
  // Repeated starts can still say newSession. A settled turn stamps modifiedAt even if
  // the integration kept no messages; a pending turn already had its chance to label.
  const initialLabels = makeInitialSessionLabeler(
    runtime,
    runtime.newSession === true &&
      !stored?.messageCount &&
      stored?.modifiedAt === undefined &&
      !stored?.fork &&
      turns.size === 0,
  );
  /** How the agent was last told to answer, by a message that it has read. */
  let toldMode = stored?.responseMode ?? (runtime.chatSource?.voice ? "voice" : undefined);
  /** What it was last told about open artifacts. Not saved, so a reopened session hears it again. */
  let toldViews = stored?.messageCount || stored?.fork ? unknownArtifactViews : toldNoArtifactViews;
  let queuedIds: readonly string[] = [];
  let queuePaused = false;
  /** Saved with the mode, so that reopening doesn't take an old compaction for a new one. */
  let lastCompaction = stored?.lastCompaction;
  const noteCompaction = (part: { readonly kind: string; readonly id: string } | undefined) => {
    if (part?.kind !== "compaction" || part.id === lastCompaction) return;
    lastCompaction = part.id;
    toldViews = forgetArtifactViews(toldViews);
    toldMode = toldMode && forgetResponseStyle(toldMode);
    // Queued messages come after it, with the guidance that they carry.
    for (const [id, turn] of turns)
      if (turn.guidance && !queuedIds.includes(id))
        turn.guidance = forgetResponseStyle(turn.guidance);
    forgetIntegrationResults(host);
  };
  const savePending = () =>
    storage.updateMetadata(sessionId, {
      pendingTurns: Array.from(turns, ([turnId, { sender, guidance }]) => ({
        turnId,
        ...(sender ? { sender } : null),
        ...(guidance ? { guidance } : null),
      })),
      ...(toldMode ? { responseMode: toldMode } : null),
      ...(lastCompaction ? { lastCompaction } : null),
    });
  const outcomes = new Map<string, "complete" | "failed" | "aborted">();
  const runningTurns = trackRunningTurns(turns, (ended) => closeIntegrationQuestions(host, ended));
  const currentRun = trackSharedRun();
  /** Every live report enters here, before it waits in the event queue. */
  const receive = (event: IntegrationObservation) => {
    if (closed) return;
    // A server prints for as long as it runs, so output alone must not count as progress.
    if (event.type === "background-output") return void Queue.offerUnsafe(events, event);
    lastEventAt = clock.currentTimeMillisUnsafe();
    if (event.type === "progress") return;
    if (event.type === "plan-limit") {
      const { reached, type: _, ...limit } = event;
      onPlanReport?.(
        reached
          ? { planId: integrationId, refused: true, limitId: "usage", ...limit }
          : answeredReport(),
      );
      return;
    }
    if (event.type === "settled" && event.outcome === "complete") onPlanReport?.(answeredReport());
    if (
      (event.type === "settled" || event.type === "own-turn-ended") &&
      event.outcome === "failed" &&
      event.refusedByPlan
    )
      onPlanReport?.({
        planId: integrationId,
        ...(event.type === "settled" ? { refusedTurnId: event.turnId } : null),
        refusedSession: {
          sessionId,
          ...(configuration?.modelId ? { modelId: configuration.modelId } : null),
        },
      });
    runningTurns.observe(event);
    currentRun.observe(event);
    if (event.type === "part-updated") noteCompaction(event.part);
    if (event.type === "snapshot" || event.type === "snapshot-updated")
      noteCompaction(event.snapshot.parts?.findLast(({ kind }) => kind === "compaction"));
    noteWork();
    // Noted at once, because Cake can read a newer snapshot before it handles these in turn.
    if (event.type === "snapshot" || event.type === "snapshot-updated")
      leavesWork = Boolean(event.snapshot.backgroundWork || event.snapshot.backgroundCommand);
    if (event.type === "settled" || event.type === "turn-settled") {
      const turn = turns.get(event.turnId);
      if (turn && leavesWork) turn.leftWork = true;
    }
    if (event.type === "own-turn-ended")
      for (const turn of turns.values())
        if (turn.leftWork)
          turn.brokenOff = {
            outcome: event.outcome,
            ...(event.message === undefined ? null : { message: event.message }),
          };
    if (event.type === "background-lost")
      for (const turn of turns.values()) if (turn.leftWork) turn.workLost = true;
    Queue.offerUnsafe(events, event);
  };
  const answeredReport = (): PlanReport => ({
    planId: integrationId,
    refused: false,
    ...(configuration?.modelId ? { modelId: configuration.modelId } : null),
  });
  const clock = yield* Clock.Clock;
  let lastEventAt = clock.currentTimeMillisUnsafe();
  let status: CakeSessionRuntimeStatus = { streaming: false, pending: false, persisted: true };
  let closed = false;
  let leavesWork = false;
  /**
   * Turns of a delegated session that ended while work they left in the background goes on, with
   * the event that ended them. Their task ends with that work, so they settle then, all at once.
   */
  const held = new Map<string, HeldTurn>();
  const active = () => [...turns.keys()].filter((id) => !held.has(id));
  let executingIds: readonly string[] = [];
  let backgroundWork = false;
  let backgroundCommand = false;
  let jobs: readonly BackgroundJob[] | undefined;
  /** The same jobs as the integration gave them, with their whole commands. */
  let reportedJobs: IntegrationSnapshot["backgroundJobs"];
  /** The jobs that the session list was last told about. */
  let announcedJobs = "[]";
  let outputTimes: BackgroundOutputTimes = {};
  /**
   * Keeps the session open without a window while `busy`, because closing it ends its agent's
   * program and everything that runs in it. An agent may go on just after it said that it is done,
   * so this lasts a moment longer. Cake's own turns each hold a lease.
   */
  const openWhile = (busy: () => boolean) => {
    let lease: Scope.Closeable | undefined;
    const release = Effect.suspend(() => {
      const leaving = lease;
      if (!leaving) return Effect.void;
      lease = undefined;
      noteWork();
      return markBackground.pipe(
        Effect.andThen(Scope.close(leaving, Exit.void).pipe(Effect.forkIn(cleanupScope))),
      );
    });
    const update = Effect.fn("Integrations.openWhile")(function* () {
      if (!retain || closed || resolved) return;
      if (!busy()) {
        if (lease)
          yield* Effect.sleep("2 seconds").pipe(
            Effect.andThen(Effect.suspend(() => (busy() ? Effect.void : release))),
            Effect.forkIn(cleanupScope),
          );
        return;
      }
      if (lease) return;
      const next = yield* Scope.make();
      yield* retain().pipe(
        Effect.provideService(Scope.Scope, next),
        Effect.onError(() => Scope.close(next, Exit.void)),
      );
      lease = next;
      noteWork();
      yield* markBackground;
    });
    return { held: () => lease !== undefined, update, release };
  };
  /** With background agents, or in a turn that it began by itself. */
  const workingUnasked = () => backgroundWork || (status.streaming && active().length === 0);
  const outsideTurns = openWhile(workingUnasked);
  const leftCommand = openWhile(() => backgroundCommand);
  /** A resolved session does not stay open for what its agent left running. */
  let resolved = false;
  /** Whether a turn of this session settles only once what it left in the background has ended. */
  const waitsForBackground = (options.waitsForBackground ?? Effect.succeed(false)).pipe(
    Effect.catch((error) =>
      Effect.logError("Could not read whether a task goes on in the background", error).pipe(
        Effect.as(false),
      ),
    ),
  );
  /** Whether the journal says that something runs in the background. */
  let marked = false;
  /** That ended with the agent's program, and nothing has been sent since. */
  let lost = false;
  /** Saved while it runs, so that the next Cake knows what a crash or a restart ended. */
  const markBackground: Effect.Effect<void> = Effect.suspend(() => {
    const running = outsideTurns.held() || leftCommand.held();
    if (closed || running === marked) return Effect.void;
    marked = running;
    return journalSafely(
      editJournal(
        journalStore,
        (previous) =>
          previous && {
            ...Struct.omit(previous, ["background"]),
            ...(running ? { background: "running" as const } : null),
          },
      ),
      "Could not save that work runs in the background",
    );
  });
  /** Doing something now. A turn that only waits for its report to be delivered is over. */
  const working = () =>
    status.streaming ||
    backgroundWork ||
    held.size > 0 ||
    outsideTurns.held() ||
    runningTurns.current().length > 0;
  const work = () => ({ working: working(), backgroundCommand, lastEventAt });
  let announced = { working: false, backgroundCommand: false };
  const noteWork = () => {
    const now = work();
    if (now.working === announced.working && now.backgroundCommand === announced.backgroundCommand)
      return;
    announced = now;
    onWorkChanged?.();
  };
  const releaseWork = Effect.andThen(outsideTurns.release, leftCommand.release);
  /** Nothing would wake the session any more, so it must not look finished. */
  const loseBackground = Effect.fn("Integrations.loseBackground")(function* () {
    marked = false;
    lost = true;
    status = { ...status, latestTurnOutcome: "failed" };
    if (options.onBackgroundLost)
      yield* options
        .onBackgroundLost(lostBackground)
        .pipe(
          Effect.catch((error) => Effect.logError("Could not report lost background work", error)),
        );
    yield* journalSafely(
      editJournal(
        journalStore,
        (previous) =>
          previous && {
            ...withState(previous, previous.inputs.length ? previous.state : "failed"),
            background: "lost",
          },
      ),
      "Could not save that background work was lost",
    );
    yield* activity;
    yield* refreshQueue;
    yield* releaseWork;
  }, Effect.uninterruptible);
  let configuration = runtime.initialConfiguration;
  const project = (
    value: IntegrationSnapshot,
    queue?: readonly IntegrationInput[],
  ): ConversationSnapshot =>
    projectSnapshot(
      { ...binding, sessionId },
      value.cursor && !session.history ? { ...value, cursor: undefined } : value,
      capabilities,
      runtime.cwd,
      queue,
      cards?.cards,
    );
  /** Rows still running, so a card can join its row without rereading the conversation. */
  const running = new Map<string, Extract<UiPart, { kind: "tool" }>>();
  const trackRunning = (parts: readonly UiPart[]) => {
    for (const part of parts)
      if (part.kind === "tool" && part.state === "running") running.set(part.id, part);
      else running.delete(part.id);
  };
  const publishRows = (part: UiPart) =>
    Effect.forEach(
      withCards(part, cards?.cards ?? new Map(), sessionId),
      (row) =>
        PubSub.publish(updates, {
          _tag: "Event",
          event: {
            type: "part-updated",
            sessionId,
            part: row,
          },
        }),
      { discard: true },
    );
  cards?.onRecorded((callId) => {
    if (!closed) Queue.offerUnsafe(events, { type: "card-recorded", callId });
  });
  /** Saved before the integration has the message, so its row never looks like the user's own. */
  const recordSource = Effect.fn("Integrations.recordSource")(
    function* (input: RuntimeRecoveryInput) {
      const card = inputCard(input);
      if (cards && card && !cards.cards.has(card.callId)) yield* cards.record(card);
    },
    Effect.catch((error) =>
      Effect.logWarning("Could not save who a message is from", { error: error.message }),
    ),
  );
  let contextMetadata: IntegrationContextMetadata | undefined;
  const noteContext = ({
    usage,
    contextMetadata: reported,
  }: Pick<IntegrationSnapshot, "usage" | "contextMetadata">) => {
    if (!usage && !reported) return;
    const tokens = usage?.context?.tokens;
    contextMetadata = reported ?? (tokens == null ? undefined : { estimatedTokens: tokens });
  };
  const hydrate = (value: IntegrationSnapshot) => {
    noteContext(value);
    executingIds = value.activeTurnIds ?? (value.streaming ? active() : []);
    status = { ...status, streaming: value.streaming, pending: active().length > 0 };
    backgroundWork = value.backgroundWork === true;
    backgroundCommand = value.backgroundCommand === true;
    reportedJobs = value.backgroundJobs;
    jobs = backgroundJobs(value, jobs, clock.currentTimeMillisUnsafe());
    outputTimes = Object.fromEntries(
      Object.entries(outputTimes).filter(([jobId]) => jobs?.some(({ id }) => id === jobId)),
    );
    noteWork();
    return value;
  };
  /** Also without a change of `status`: a read can have changed that before the event came, and no
   * window would hear that the work ended. */
  const tellStreaming = (streaming: boolean) =>
    PubSub.publish(lifecycle, { _tag: "StreamingChanged", sessionId, streaming });
  const changed = options.onSessionChanged ?? Effect.void;
  // Pi delivers original entries directly at append. For other adapters consume the
  // newly committed tail, revisiting the streaming end when the next snapshot arrives.
  let savedDialogue = stored?.messageCount ?? 0;
  const captureDialogue = Effect.fn("Integrations.captureDialogue")(function* (
    value: IntegrationSnapshot,
  ) {
    if (!options.dialogue || integrationId === "pi") return;
    const count = integrationMessages(value).length;
    const entries = integrationDialogue(
      value,
      yield* Clock.currentTimeMillis,
      savedDialogue,
      stored?.fork?.through,
    ).flatMap((entry) => {
      if (entry.role !== "user" || !entry.turnId) return [entry];
      const internal = turns.get(entry.turnId)?.internal;
      if (internal) return [{ ...entry, internal }];
      if (cards?.cards.get(inputCardId(entry.turnId))?.kind === "input") return [];
      const original = cardOriginal(cards?.cards, entry.turnId);
      return [original ? { ...entry, original } : entry];
    });
    if (entries.length) {
      const title = (yield* storage.get(sessionId))?.name ?? snapshotTitle(value);
      yield* options.dialogue.capture({
        integration: integrationId,
        entries,
        ...(title ? { title } : null),
      });
    }
    savedDialogue = Math.max(0, count - (value.streaming ? 1 : 0));
  });
  // Sidebar metadata mirrors the native transcript, including turns Cake did not submit.
  let savedCount = stored?.messageCount;
  let savedModifiedAt = stored?.modifiedAt;
  let fallbackTitle = stored?.fallbackTitle;
  let savedNewestId: string | undefined;
  /** Transcript state seen by this open session; reopening an idle session is not activity. */
  let observedCount: number | undefined;
  let liveActivity = false;
  const observed = (value: IntegrationSnapshot) => {
    observedCount ??= integrationMessages(value).length;
    // Later reads can be older than the last live report.
    if (!currentRun.known()) currentRun.report(value);
    return value;
  };
  const syncMetadata = Effect.fn("Integrations.syncMetadata")(function* (
    value: IntegrationSnapshot,
  ) {
    const messages = integrationMessages(value);
    const messageCount = messages.length;
    const newestId = messages.at(-1)?.id;
    const live = liveActivity || (observedCount !== undefined && messageCount > observedCount);
    observedCount = messageCount;
    liveActivity = false;
    const same =
      messageCount === savedCount && (savedNewestId === undefined || savedNewestId === newestId);
    savedNewestId = newestId;
    if (same) return;
    const stamped = newestTimestamp(value);
    const modifiedAt =
      stamped !== undefined ? stamped : live ? yield* Clock.currentTimeMillis : undefined;
    const forward =
      modifiedAt !== undefined && modifiedAt > (savedModifiedAt ?? 0) ? modifiedAt : undefined;
    yield* storage.updateMetadata(sessionId, {
      messageCount,
      ...(forward === undefined ? null : { modifiedAt: forward }),
    });
    savedCount = messageCount;
    savedModifiedAt = forward ?? savedModifiedAt;
    yield* changed;
  });
  const syncMetadataSafely = (value: IntegrationSnapshot) =>
    syncMetadata(value).pipe(
      Effect.catch((error) =>
        Effect.logError("Could not update integration session metadata", error),
      ),
    );
  let savedWebUrl = stored?.webUrl;
  let warnedWebUrl = false;
  /** A link is saved as soon as it is reported, also while a turn is running. */
  const syncWebUrl = Effect.fn("Integrations.syncWebUrl")(
    function* ({ webUrl }: IntegrationSnapshot) {
      if (!retain || webUrl === undefined) return;
      const next = webUrl === null ? undefined : readSessionWebUrl(webUrl);
      if (webUrl !== null && next === undefined) {
        if (!warnedWebUrl)
          yield* Effect.logWarning(
            `Integration ${integrationId} reported a webUrl that is not a valid https URL; ignoring it`,
          );
        warnedWebUrl = true;
        return;
      }
      if (next === savedWebUrl) return;
      yield* storage.updateMetadata(sessionId, { webUrl: next ?? null });
      savedWebUrl = next;
      yield* changed;
    },
    Effect.catch((error) => Effect.logError("Could not save the session's web link", error)),
  );
  const activity = options.onTurnActivityChanged ?? Effect.void;
  let { nativeRef } = binding;
  // The SDK retains this callback beyond open(). Keep the calling operation's trace,
  // but cancel outstanding and late saves when the owning session closes.
  const nativeRefOwner = new AbortController();
  yield* Effect.addFinalizer(() => Effect.sync(() => nativeRefOwner.abort()));
  const replaceNativeRef = async (next: string) => {
    nativeRefOwner.signal.throwIfAborted();
    await callback(storage.replaceNativeRef(sessionId, { from: nativeRef, to: next }), {
      signal: nativeRefOwner.signal,
    });
    nativeRef = next;
  };
  let dispatch: (event: IntegrationObservation) => void = receive;
  const rawEmit = (event: IntegrationEvent) => dispatch(event);
  yield* bindProcessLog(rawEmit);
  const session = yield* Effect.acquireRelease(
    run("open", async () => {
      if (runtime.privateTools && !integration.capabilities?.onlyHostTools)
        throw new Error(
          `${integration.name} can’t limit its agent to the tools that Cake gives it.`,
        );
      const opened = await integration.open({
        ...binding,
        workingDirectory: runtime.cwd,
        host,
        ...(runtime.initialConfiguration
          ? { model: selection(runtime.initialConfiguration) }
          : null),
        emit: rawEmit,
        ...(retain ? { replaceNativeRef } : null),
        ...(runtime.fork ? { fork: true } : null),
        ...(runtime.readOnly || runtime.fork?.readOnly || runtime.chatSource?.editsFiles === false
          ? { readOnly: true }
          : null),
        ...(runtime.readOnly && runtime.isolatedSystemPrompt !== undefined
          ? { minimalContext: true }
          : null),
        ...(runtime.privateTools ? { onlyHostTools: true } : null),
        ...(runtime.chatSource
          ? {
              refusal: runtime.chatSource.refusal,
              continueElsewhere: runtime.chatSource.continueElsewhere,
              afterTool: runtime.chatSource.afterTool,
              limitShell: runtime.chatSource.limitShell,
              skillLoaded: runtime.chatSource.skillLoaded,
              ...(runtime.chatSource.voice ? { ownRules: true } : null),
            }
          : null),
      });
      if (retain && capabilities?.queue && !opened.queue) {
        const hosted = withHostQueue(opened, receive, {
          steer: Boolean(capabilities.steer),
          recover: Boolean(capabilities.recover),
          name: integration.name,
        });
        dispatch = hosted.onRawEvent;
        return hosted.session;
      }
      return opened;
    }).pipe(
      Effect.tapError((error) =>
        Effect.logWarning("Session open failed", { ...identity(), error: safeError(error) }),
      ),
    ),
    (value) =>
      Effect.gen(function* () {
        closed = true;
        nativeRefOwner.abort();
        yield* Queue.shutdown(events);
        yield* PubSub.shutdown(updates);
        yield* PubSub.shutdown(lifecycle);
        yield* run("close", () => value.close()).pipe(
          Effect.tap(() =>
            retain
              ? Effect.logInfo("Session runtime closed", { ...identity(), pending: turns.size })
              : Effect.void,
          ),
          Effect.catch((error) =>
            Effect.logError("Session close failed", { ...identity(), error: safeError(error) }),
          ),
        );
        for (const { lease } of turns.values()) if (lease) yield* Scope.close(lease, Exit.void);
        turns.clear();
        yield* releaseWork;
      }),
  );
  if (!runtime.sessionId && session.nativeRef && !retain) sessionId = session.nativeRef;
  if (retain)
    yield* Effect.logInfo("Session runtime opened", { ...identity(), pending: turns.size });
  const queue = retain && capabilities?.queue ? session.queue : undefined;
  if (queue)
    capabilities = {
      ...capabilities,
      queueEdit: !!queue.edit,
      queueMove: !!queue.move,
      queuePause: !!queue.pause,
      queueSteer: !!queue.steer,
      queueSendNow: !!queue.sendNow,
    };
  // Only this owner's own Project Session or permanent chat journal is ever read or rewritten here.
  const profile = options.profile._tag;
  const journaledProfile = profile === "CakeChatSession" ? profile : "ProjectSession";
  const journalStore = profile === journaledProfile ? recovery : undefined;
  // Full input text is saved only for an explicitly opened owner that can replay it.
  const journal =
    retain && integration.capabilities?.recover && session.recover ? journalStore : undefined;
  /** Cake ended while something ran in the background, and no turn goes on that could tell. */
  let endedWithCake = () => false;
  if (journalStore) {
    const saved = yield* journalStore.get(sessionId).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Session recovery journal unavailable", {
          ...identity(),
          error: safeError(error),
        }).pipe(Effect.as(undefined)),
      ),
    );
    lost = saved?.background === "lost";
    marked = retain !== undefined && saved?.background === "running";
    endedWithCake = () =>
      marked &&
      !(saved?.state === "active" && saved.inputs.some(({ turnId }) => !reconciled.has(turnId)));
    const latestTurnOutcome =
      saved && (saved.integration ?? "pi") === integrationId ? savedTurnOutcome(saved) : undefined;
    if (latestTurnOutcome) status = { ...status, latestTurnOutcome };
    if (latestTurnOutcome && saved?.lastCompletedAt !== undefined)
      status = { ...status, lastCompletedAt: saved.lastCompletedAt };
  }
  const journalGate = yield* Semaphore.make(1);
  /** Reads, decides and saves as one step, so that no two changes overwrite each other. */
  const changeJournal = <E>(
    store: RuntimeRecoveryStorage["Service"] | undefined,
    change: (
      previous: RuntimeRecoveryRecord | undefined,
      now: number,
    ) => Effect.Effect<RuntimeRecoveryRecord | undefined, E>,
  ) =>
    store
      ? journalGate.withPermit(
          Effect.gen(function* () {
            const previous = yield* store.get(sessionId);
            if (previous && (previous.integration ?? "pi") !== integrationId) return;
            const next = yield* change(previous, yield* Clock.currentTimeMillis);
            if (next) yield* store.update(next);
          }),
        )
      : Effect.void;
  const editJournal = (
    store: RuntimeRecoveryStorage["Service"] | undefined,
    edit: (
      previous: RuntimeRecoveryRecord | undefined,
      now: number,
    ) => RuntimeRecoveryRecord | undefined,
  ) => changeJournal(store, (previous, now) => Effect.sync(() => edit(previous, now)));
  /** Only a blocked record keeps the issue that explains it. */
  const withState = (
    record: Omit<RuntimeRecoveryRecord, "state">,
    state: RuntimeRecoveryRecord["state"],
  ): RuntimeRecoveryRecord => {
    const { issue, ...rest } = record;
    return state === "blocked" && issue !== undefined
      ? { ...rest, state, issue }
      : { ...rest, state };
  };
  const withoutLost = (record: RuntimeRecoveryRecord) =>
    record.background === "lost" ? Struct.omit(record, ["background"]) : record;
  /** Whether the queue is paused now, and with messages that wait for the user to resume it. */
  const readPause = async () => {
    const { queuePaused } = await session.snapshot();
    const paused = queuePaused === true;
    return { paused, holds: paused && !!(await queue?.list())?.length };
  };
  /** Saved before native admission, so a crash before the acknowledgment can still replay it. */
  const journalInput = (input: Admission) =>
    changeJournal(journal, (previous) =>
      Effect.gen(function* () {
        // Only the user resumes a queue. A message that joins it, or that goes out past it, does not.
        const waits = yield* run("queue", readPause).pipe(
          Effect.map(({ paused, holds }) => (input.delivery === "follow-up" ? paused : holds)),
          Effect.orElseSucceed(() => previous?.state === "stopped"),
        );
        return withState(
          {
            canceledInputIds: [],
            ...(previous && withoutLost(previous)),
            sessionId,
            workingDirectory: runtime.cwd,
            sessionDirectory: runtime.sessionDir,
            profile: journaledProfile,
            integration: integrationId,
            transcriptPersisted: true,
            inputs: [
              ...(previous?.inputs ?? []).filter((item) => item.turnId !== input.turnId),
              recoveryInput(input),
            ],
          },
          // Continuing the session explicitly supersedes an earlier stop or failed recovery.
          waits ? "stopped" : "active",
        );
      }),
    );
  /** Settled, withdrawn and rejected inputs leave the journal; restart never replays them.
   * A rejected input was never admitted, so it is neither a cancellation nor a completion. */
  const journalSettled = (
    turnId: string,
    outcome: "complete" | "failed" | "aborted" | "rejected",
  ) =>
    editJournal(journalStore, (previous, now) => {
      if (!previous?.inputs.some((item) => item.turnId === turnId)) return undefined;
      const inputs = previous.inputs.filter((item) => item.turnId !== turnId);
      return withState(
        {
          ...(outcome === "aborted" ? previous : withoutLost(previous)),
          inputs,
          ...(outcome === "aborted"
            ? { canceledInputIds: [...new Set([...(previous.canceledInputIds ?? []), turnId])] }
            : outcome === "rejected"
              ? null
              : { lastCompletedAt: now }),
        },
        inputs.length || previous.state === "stopped"
          ? previous.state
          : outcome === "aborted" || outcome === "rejected"
            ? "complete"
            : outcome,
      );
    });
  const journalState = (state: "active" | "stopped") =>
    editJournal(journal, (previous) => previous && withState(previous, state));
  /** Without anything left to do, there is no queue that a restart could hold or go on with. */
  const journalPause = (paused: boolean) =>
    editJournal(journal, (previous) =>
      previous?.inputs.length ? withState(previous, paused ? "stopped" : "active") : undefined,
    );
  const journalSafely = <E>(effect: Effect.Effect<void, E>, message: string) =>
    effect.pipe(
      Effect.catch((error) => Effect.logError(message, { ...identity(), error: safeError(error) })),
    );
  /** New texts that the queue has taken, by message, until the journal holds them too. */
  const unsavedEdits = new Map<string, string>();
  /**
   * Restart replays what the user last saw: running messages, then the queue in its order, each
   * with its edited text. An edit counts even if its message has just left the queue. A message
   * that is still being accepted is in neither, and keeps its place.
   *
   * An integration can also pause the queue by itself, for example when its agent crashed. What
   * waits then must not run after a restart either. That it goes on is saved when the pause ends.
   */
  const journalQueue = Effect.fn("Integrations.journalQueue")(function* () {
    let edits: ReadonlyMap<string, string> = new Map();
    yield* changeJournal(queue && journal, (previous) =>
      run("queue", async () => {
        if (!previous || !queue) return undefined;
        const listed = await queue.list();
        // Without its own report, an integration's queued turns count as executing too.
        const running = new Set(
          executingIds.filter((id) => !listed.some(({ turnId }) => turnId === id)),
        );
        edits = new Map(unsavedEdits);
        const saved = previous.inputs.map((input) => {
          const text = edits.get(input.turnId);
          // The reminders saved with a message repeat its old text.
          return text === undefined ? input : { ...Struct.omit(input, ["internal"]), text };
        });
        const inputs = new Map(
          saved.flatMap((input) =>
            running.has(input.turnId) ? [] : [[input.turnId, input] as const],
          ),
        );
        // Whether the agent was given a message before is what decides when it goes out again.
        const waiting = listed.flatMap(({ turnId, delivery }) => {
          const input = inputs.get(turnId);
          if (!input) return [];
          const same = (input.delivery === "steer") === (delivery === "steer");
          return [same ? input : { ...input, delivery }];
        });
        const queued = new Set(waiting.map(({ turnId }) => turnId));
        const next = waiting.values();
        const ordered = [
          ...saved.filter(({ turnId }) => running.has(turnId)),
          ...[...inputs.values()].map((input) =>
            queued.has(input.turnId) ? (next.next().value ?? input) : input,
          ),
        ];
        const { holds } = await readPause();
        const state = holds ? "stopped" : previous.state;
        return state === previous.state &&
          ordered.every((input, index) => input === previous.inputs[index])
          ? undefined
          : withState({ ...previous, inputs: ordered }, state);
      }),
    );
    // After a failed save they stay, so that whatever is saved next includes them.
    for (const [turnId, text] of edits)
      if (unsavedEdits.get(turnId) === text) unsavedEdits.delete(turnId);
  });
  let queuedLanes = "";
  /** Running and queued messages, and the pause, when they were last saved. */
  let journaledOrder = "";
  let wasPaused = false;
  /** The row the warning follows: the last one shown when this session opened. */
  let warnAfter: string | undefined;
  const projectLive = async (value: IntegrationSnapshot) => {
    const queued = await queue?.list();
    queuedIds = (queued ?? []).map((item) => item.turnId);
    queuePaused = value.queuePaused === true;
    queuedLanes = (queued ?? []).map((item) => item.delivery).join(" ");
    runningTurns.queue(queuedIds);
    noteWork();
    const current = {
      ...project(value, queued),
      ...(Object.keys(outputTimes).length ? { backgroundOutput: outputTimes } : null),
    };
    const projected = lost ? withLostBackground(current) : current;
    if (cards?.issue === undefined) return projected;
    warnAfter ??= projected.parts.findLast((part) => !("queuedInput" in part))?.id;
    return withCardWarning(projected, cards.issue, warnAfter);
  };
  const snapshot = () =>
    run("snapshot", async () => {
      const value = observed(await session.snapshot());
      const projected = await projectLive(hydrate(value));
      trackRunning(projected.parts);
      return { value, projected };
    }).pipe(
      Effect.tap(({ value }) => syncWebUrl(value)),
      Effect.map(({ projected }) => projected),
    );
  const refreshQueue = queue
    ? run("queueSnapshot", () => session.snapshot()).pipe(
        Effect.flatMap((snapshot) => Queue.offer(events, { type: "snapshot" as const, snapshot })),
        Effect.asVoid,
        Effect.catch((error) => Effect.logError("Queue projection refresh failed", error)),
      )
    : Effect.void;
  const runtimeLifecycle = (state: IntegrationSnapshot): ConversationLifecycle => ({
    _tag: "Runtime",
    sessionId,
    ready: true,
    streaming: state.streaming,
    activeTurnIds: (state.activeTurnIds ?? active()).map((id) => TurnId.make(id)),
  });
  /** An accepted message that is not just waiting in the queue still has to be answered. */
  const answering = () => active().some((id) => !queuedIds.includes(id));
  /** Nothing runs any more, and by the integration's word nothing follows. */
  const quiet = () => !status.streaming && !backgroundWork && !backgroundCommand && !answering();
  /** All that is left are messages that wait until somebody resumes the queue. */
  const onlyHolds = () => queuePaused && active().length > 0 && quiet();
  /** Settles what was held, with what the agent said last. `last` is a turn that ends with it. */
  const settleHeld = Effect.fn("Integrations.settleHeld")(function* (last?: Settled) {
    if (!held.size) return;
    const waited = [...held];
    held.clear();
    const said = yield* run("snapshot", () => session.snapshot()).pipe(
      Effect.map(lastReply),
      Effect.orElseSucceed(() => undefined),
    );
    const together = [...waited.map(([id]) => id), ...(last ? [last.turnId] : [])];
    for (const [id, { event, followedBy }] of waited) {
      const { brokenOff, workLost } = turns.get(id) ?? {};
      const settling = publish(
        brokenOff
          ? { type: "settled", turnId: id, ...brokenOff }
          : said === undefined
            ? event
            : { ...event, type: "settled", result: said },
        {
          together: brokenOff ? [id] : together,
          ...(followedBy.size ? { followed: true } : null),
          ...(workLost ? { workLost } : null),
        },
      );
      // Nothing would settle the others later.
      yield* settling.pipe(
        Effect.catch((error) =>
          Effect.logError("Could not finish a task that waited for the background", error),
        ),
      );
    }
  });
  const publish = Effect.fn("Integrations.publish")(function* (
    event: IntegrationObservation | CardRecorded | BackgroundOver,
    /** Of a turn that was held, with those that settle with it. */
    released?: { readonly together: readonly string[]; readonly followed?: true } & Pick<
      AcceptedTurn,
      "workLost"
    >,
  ): Effect.fn.Return<
    void,
    | SessionRuntimeError
    | SessionBindingError
    | Effect.Error<ReturnType<NonNullable<CakeSessionRuntimeAcquireOptions["onTurnSettled"]>>>
  > {
    switch (event.type) {
      case "background-over":
      // The turns that this one continued know how it ended.
      case "own-turn-ended":
        return yield* settleHeld();
      case "card-recorded": {
        const { callId } = event;
        const row =
          running.get(callId) ??
          [...running.values()].find((part) =>
            part.nestedCalls?.calls.some((call) => call.id === callId),
          );
        // Otherwise the row has not been reported yet and will arrive with its card.
        if (row) yield* publishRows(row);
        return;
      }
      case "snapshot-updated":
      case "snapshot": {
        const snapshot = yield* run("snapshot", () => projectLive(event.snapshot));
        running.clear();
        trackRunning(snapshot.parts);
        const switched = status.streaming !== snapshot.streaming;
        yield* tellStreaming(snapshot.streaming);
        hydrate(event.snapshot);
        yield* captureDialogue(event.snapshot);
        // Work can end without a settlement, when an unread message goes back to the queue.
        const nowJobs = JSON.stringify(jobs);
        const otherJobs = nowJobs !== announcedJobs;
        announcedJobs = nowJobs;
        if (otherJobs || (switched && (!snapshot.streaming || held.size))) yield* activity;
        // A Cake-submitted turn records metadata once, when it settles.
        const external = !event.snapshot.streaming && active().length === 0;
        yield* PubSub.publish(updates, {
          _tag: "Event",
          event: {
            type: "snapshot-updated",
            snapshot,
          },
        });
        // An integration can also change the order by itself.
        const paused = event.snapshot.queuePaused === true;
        const pause = paused ? "paused" : "";
        const order = [...executingIds, pause, ...queuedIds, queuedLanes].join("\n");
        if (order !== journaledOrder) {
          journaledOrder = order;
          // The last waiting message left, or the user resumed. What runs then outlives a restart.
          if (wasPaused && !paused)
            yield* journalSafely(
              journalPause(false),
              "Could not save the end of the pause for restart",
            );
          wasPaused = paused;
          yield* journalSafely(journalQueue(), "Could not save the queue order for restart");
        }
        yield* syncWebUrl(event.snapshot);
        if (external) yield* syncMetadataSafely(event.snapshot);
        else if (event.snapshot.streaming) {
          observed(event.snapshot);
          liveActivity = true;
        }
        if (quiet()) yield* settleHeld();
        return;
      }
      case "lifecycle":
      case "turn-accepted":
        // Admission belongs to the host for independently submitted turns.
        return;
      case "streaming":
      case "part-updated":
      case "part-removed":
      case "usage-updated":
      case "extension-ui": {
        const value = yield* Effect.try({
          try: () => projectActivity(sessionId, event, integrationId === "pi"),
          catch: (error) => runtimeError("event", error),
        });
        if (value.type === "streaming" && value.streaming) liveActivity = true;
        if (value.type === "streaming" && status.streaming !== value.streaming) {
          hydrate({
            messages: [],
            streaming: value.streaming,
            backgroundWork,
            backgroundCommand,
            ...(reportedJobs ? { backgroundJobs: reportedJobs } : null),
          });
        }
        if (value.type === "streaming") yield* tellStreaming(value.streaming);
        if (value.type === "part-updated") {
          if (
            options.dialogue &&
            integrationId !== "pi" &&
            value.part.kind === "text" &&
            value.part.status === "complete"
          ) {
            // Some integrations publish deltas only. Use their original IDs and text,
            // never the projected row, which may include decoration or context.
            yield* run("snapshot", () => session.snapshot()).pipe(
              Effect.flatMap(captureDialogue),
              Effect.catch((error) =>
                Effect.logWarning("Could not read new dialogue", error.message),
              ),
            );
          }
          trackRunning([value.part]);
          yield* publishRows(value.part);
          return;
        }
        if (value.type === "part-removed") running.delete(value.partId);
        if (value.type === "usage-updated") noteContext(value);
        yield* PubSub.publish(updates, { _tag: "Event", event: value });
        return;
      }
      case "background-lost": {
        yield* Effect.logWarning("Session background work lost", identity());
        if (!answering()) yield* settleHeld();
        // A message that still goes out wakes the agent, and its turn has an outcome of its own.
        if (!turns.size || (yield* run("queue", readPause)).holds) yield* loseBackground();
        return;
      }
      case "background-output": {
        const { jobId, at } = event;
        if (!jobs?.some(({ id }) => id === jobId) || !Number.isFinite(at)) return;
        outputTimes = { ...outputTimes, [jobId]: at };
        yield* PubSub.publish(updates, {
          _tag: "Event",
          event: { type: "background-output", sessionId, jobId, at },
        });
        return;
      }
      case "disconnected": {
        yield* Effect.annotateCurrentSpan(identity());
        yield* Effect.logWarning("Session disconnected", { ...identity(), pending: turns.size });
        status = { ...status, recoveryIssue: event.message };
        closed = true;
        if (disconnect) yield* disconnect.pipe(Effect.forkIn(cleanupScope));
        yield* PubSub.shutdown(updates);
        yield* PubSub.shutdown(lifecycle);
        return;
      }
      case "turn-settled":
      case "settled": {
        const { turnId, outcome, message } = event;
        yield* Effect.annotateCurrentSpan({ ...identity(), turnId, outcome });
        const result =
          event.type === "settled" && event.result !== undefined
            ? withoutVoiceMarkers(event.result)
            : undefined;
        if (outcomes.has(turnId)) return;
        const turn = yield* admissions.withPermit(Effect.sync(() => turns.get(turnId)));
        if (!turn) {
          // A turn submitted outside Cake still changes the sidebar, but owes Cake no callbacks.
          const current = hydrate(yield* run("snapshot", () => session.snapshot()));
          yield* captureDialogue(current);
          runningTurns.report(current.streaming, current.activeTurnIds);
          yield* syncMetadataSafely(current);
          return;
        }
        if (outcome === "complete" && !released) {
          if (turn.leftWork && (yield* waitsForBackground)) {
            held.set(turnId, { event, followedBy: new Set() });
            const current = hydrate(yield* run("snapshot", () => session.snapshot()));
            // Windows hear of a turn's end only once it settles, and would show it as running.
            yield* PubSub.publish(lifecycle, runtimeLifecycle(current));
            yield* activity;
            yield* syncMetadataSafely(current);
            return;
          }
          // It has the last word for those before it.
          yield* settleHeld(event);
        }
        // The integration can end a turn before it answers the stop. Until then nobody knows
        // whether that stop ended it. Later events wait too, so that they stay in order.
        // A turn that finished or failed was not stopped.
        const { stopping, guidance, tellsViews } = turn;
        if (outcome === "aborted" && stopping)
          yield* Effect.promise(() => stopping).pipe(Effect.timeoutOption(stopAnswerTimeout));
        const stoppedAfterStep = event.type === "settled" && event.stoppedAfterStep === true;
        const stop =
          outcome !== "aborted"
            ? undefined
            : (turn.stop ?? (stoppedAfterStep ? { by: "user" as const } : undefined));
        yield* Effect.logInfo("Session turn settled", {
          ...identity(),
          turnId,
          outcome,
          source: stop?.by,
        });
        // It went on without another message, for example when a paused queue was resumed.
        if (outcome !== "aborted") lost = false;
        executingIds = executingIds.filter((id) => id !== turnId);
        const lastCompletedAt = yield* Clock.currentTimeMillis;
        status = {
          ...status,
          streaming: executingIds.length > 0,
          latestTurnOutcome: outcome,
          lastCompletedAt,
          pending: active().length > 1,
        };
        noteWork();
        const details = {
          sessionId,
          outcome,
          ...(message === undefined ? null : { message }),
          ...(stop ? { stopped: true } : null),
        };
        yield* PubSub.publish(updates, {
          _tag: "Event",
          event: { type: "turn-settled", turnId, ...details },
        });
        yield* PubSub.publish(lifecycle, {
          _tag: "TurnSettled",
          turnId: TurnId.make(turnId),
          ...details,
        });
        // Settle the restart journal before callbacks can wait on report delivery.
        yield* journalSafely(
          journalSettled(turnId, outcome),
          "Could not persist integration settlement for restart",
        );
        if (stoppedAfterStep && outcome === "aborted")
          yield* journalSafely(journalState("stopped"), "Could not persist the stop for restart");
        // Settlement is one transition even if the user closed every pane after sending.
        const finish = Effect.gen(function* () {
          yield* activity;
          // Another session is owed this reply once, however many of its messages it answers.
          const answered = released
            ? released.together
            : result !== undefined && outcome === "complete" && turn.sender
              ? yield* run("snapshot", () => session.snapshot()).pipe(
                  Effect.map((current) =>
                    answeredTurnIds(current, turnId)?.filter(
                      (id) => turns.has(id) || outcomes.has(id),
                    ),
                  ),
                  Effect.orElseSucceed(() => undefined),
                )
              : undefined;
          if (options.onTurnSettled)
            yield* options.onTurnSettled({
              turnId,
              ...details,
              ...(stop ? { stop } : null),
              ...(stoppedAfterStep ? { stoppedAfterStep } : null),
              ...(outcome === "aborted" && (message || result) ? { handedOver: true } : null),
              ...(outcome === "aborted" && withdrawing.delete(turnId)
                ? { withdrawnByResolve: true }
                : null),
              ...(released?.followed ? { followed: true } : null),
              ...(released?.workLost ? { workLost: true } : null),
              ...(result === undefined
                ? null
                : {
                    result: {
                      text: result,
                      stopReason: outcome === "complete" ? "stop" : outcome,
                      ...(turn?.sender ? { respondsToSessionId: turn.sender } : null),
                      ...(answered && answered.length > 1 ? { answeredTurnIds: answered } : null),
                    },
                  }),
            });
          const current = hydrate(yield* run("snapshot", () => session.snapshot()));
          yield* captureDialogue(current);
          const messages = integrationMessages(current);
          fallbackTitle ??= snapshotTitle(current);
          yield* storage.updateMetadata(sessionId, {
            modifiedAt: lastCompletedAt,
            messageCount: messages.length,
            ...(fallbackTitle === undefined ? null : { fallbackTitle }),
          });
          observedCount = messages.length;
          savedCount = messages.length;
          savedModifiedAt = lastCompletedAt;
          savedNewestId = messages.at(-1)?.id;
          yield* changed;
        });
        // What a withdrawn message says was never read, so the next message repeats it.
        const read =
          (guidance !== undefined || tellsViews) &&
          (outcome === "complete" ||
            (yield* run("receipt", async () => session.receipt?.(turnId)).pipe(
              Effect.orElseSucceed(() => undefined),
            )) === "consumed");
        yield* finish.pipe(
          Effect.ensuring(
            Effect.gen(function* () {
              yield* admissions.withPermit(
                Effect.gen(function* () {
                  if (read) toldMode = turn.guidance ?? toldMode;
                  if (tellsViews && !read) toldViews = unknownArtifactViews;
                  turns.delete(turnId);
                  noteWork();
                  status = { ...status, pending: active().length > 0 };
                  outcomes.set(turnId, outcome);
                  yield* savePending().pipe(
                    Effect.catch((error) =>
                      Effect.logError("Could not persist integration settlement", error),
                    ),
                  );
                }),
              );
              if (outcomes.size > 64)
                for (const id of outcomes.keys()) {
                  outcomes.delete(id);
                  break;
                }
              if (turn?.lease)
                yield* Scope.close(turn.lease, Exit.void).pipe(Effect.forkIn(cleanupScope));
            }),
          ),
        );
        if (!released && quiet()) yield* settleHeld();
      }
    }
  });
  const observe = session.observe?.bind(session);
  const feed = (channel: "updates" | "lifecycle") =>
    Stream.unwrap(
      Effect.gen(function* () {
        const controller = yield* Effect.acquireRelease(
          Effect.sync(() => new AbortController()),
          (c) => Effect.sync(() => c.abort()),
        );
        if (!observe) return Stream.empty;
        const carry = yield* carryOperation;
        return Stream.fromAsyncIterable(
          carry(() => observe(channel, controller.signal)),
          (error) => runtimeError(channel, error),
        );
      }),
    );
  if (retain) {
    // Reconcile only this explicitly opened owner. A receipt alone does not prove a final answer.
    if (turns.size) {
      const state = hydrate(observed(yield* run("reconnect", () => session.snapshot())));
      const waited = marked && (yield* waitsForBackground);
      for (const id of turns.keys()) {
        if (executingIds.includes(id)) continue;
        const result = completedReply(state, id);
        const receipt = yield* run("receipt", async () => session.receipt?.(id));
        if (receipt === "canceled") {
          reconciled.add(id);
          yield* Queue.offer(events, { type: "settled", turnId: id, outcome: "aborted" });
        } else if (receipt === "consumed" && result !== undefined && !state.streaming) {
          reconciled.add(id);
          const event = { type: "settled", turnId: id, outcome: "complete", result } as const;
          const turn = turns.get(id);
          if (waited && turn) {
            turn.leftWork = true;
            turn.workLost = true;
            held.set(id, { event, followedBy: new Set() });
          } else yield* Queue.offer(events, event);
        }
      }
    }
    yield* Stream.fromQueue(events).pipe(
      Stream.runForEach((event) =>
        publish(event).pipe(
          // Rows don't say whether there still is work. Any other event can end it.
          Effect.andThen(
            event.type === "part-updated" || event.type === "part-removed"
              ? Effect.void
              : Effect.andThen(outsideTurns.update(), leftCommand.update()),
          ),
          Effect.catch((error) =>
            Effect.logError("Integration event failed", { ...identity(), error: safeError(error) }),
          ),
        ),
      ),
      Effect.forkScoped,
    );
    // Independent subscriptions must also settle headless turns, without a renderer consumer.
    if (observe)
      yield* feed("updates").pipe(
        Stream.runForEach((event) => Effect.sync(() => dispatch(event))),
        Effect.catch((error) =>
          Queue.offer(events, { type: "disconnected", message: error.message }),
        ),
        Effect.forkScoped,
      );
    if (!endedWithCake()) yield* markBackground;
    // The turns that waited for that work come first.
    else if (held.size) yield* Queue.offer(events, { type: "background-lost" });
    else yield* loseBackground();
  }
  const updateStream: CakeSessionHandle["updates"] =
    observe && !retain
      ? feed("updates").pipe(
          Stream.mapEffect((event) =>
            Effect.try({
              try: (): SessionRuntimeUpdate => {
                if (event.type === "snapshot")
                  return { _tag: "Snapshot", snapshot: project(event.snapshot) };
                if (event.type === "snapshot-updated")
                  return { _tag: "Event", event: { ...event, snapshot: project(event.snapshot) } };
                if (event.type === "disconnected" || event.type === "settled")
                  throw new Error(event.message ?? "Unexpected event");
                if (event.type === "lifecycle")
                  throw new Error("Unexpected lifecycle event on update feed");
                return { _tag: "Event", event: projectActivity(sessionId, event, true) };
              },
              catch: (error) => runtimeError("updates", error),
            }),
          ),
        )
      : Stream.unwrap(
          Effect.gen(function* () {
            const subscription = yield* PubSub.subscribe(updates);
            const first: SessionRuntimeUpdate = { _tag: "Snapshot", snapshot: yield* snapshot() };
            return Stream.succeed(first).pipe(Stream.concat(Stream.fromSubscription(subscription)));
          }),
        );
  const lifecycleStream: CakeSessionHandle["lifecycle"] =
    observe && !retain
      ? feed("lifecycle").pipe(
          Stream.mapEffect((event) =>
            Schema.decodeUnknownEffect(ConversationLifecycle)(
              event.type === "lifecycle" ? event.event : undefined,
            ),
          ),
          Stream.mapError((error) => runtimeError("lifecycle", error)),
        )
      : Stream.unwrap(
          Effect.gen(function* () {
            const subscription = yield* PubSub.subscribe(lifecycle);
            const state = hydrate(observed(yield* run("lifecycle", () => session.snapshot())));
            return Stream.succeed(runtimeLifecycle(state)).pipe(
              Stream.concat(Stream.fromSubscription(subscription)),
            );
          }),
        );
  const sending = trackSendStep();
  /** Images also need the active model to declare image input (see modelAcceptsImages). */
  const acceptsImages = Effect.fn("Integrations.acceptsImages")(function* () {
    const models = integration.models;
    if (integrationId === "pi" || !models) return true;
    const catalog = yield* sending.during(
      { name: `${integration.name} to list its models`, startsAgent: true },
      run("catalog", (signal) => models.catalog({ cached: true, signal })),
    );
    // An unnamed default may already be resolved by the integration's own report.
    const chosen = configuration?.modelId
      ? configuration
      : (yield* run("snapshot", () => session.snapshot())).model;
    return modelAcceptsImages(catalog, chosen) ?? true;
  });
  connectIntegrationHost(host, {
    acceptsImages: acceptsImages(),
    runningTurns: runningTurns.current,
  });
  const submitInput = Effect.fn("Integrations.submit")(function* (submitted: Admission) {
    let input = submitted;
    const { delivery, turnId, text, internal } = input;
    yield* Effect.annotateCurrentSpan({ ...identity(), turnId, delivery });
    const carry = yield* carryOperation;
    if (closed) return yield* unsupported("sending to a closed session");
    if (delivery === "steer" && !capabilities?.steer) return yield* unsupported("steer");
    if (delivery === "follow-up" && !capabilities?.queue) return yield* unsupported("queue");
    if (input.attachments.length && !capabilities?.attachments)
      return yield* unsupported("attachments");
    if (
      input.attachments.some((attachment) => attachment.kind === "image") &&
      !(yield* acceptsImages())
    ) {
      if (!hasOptionalImages(input.attachments))
        return yield* Effect.fail(runtimeError("attachments", imageInputUnsupportedMessage));
      input = { ...input, attachments: withoutOptionalImages(input.attachments) };
    }
    /**
     * A canceled send still waits for the answer, because only the integration knows whether the
     * input was already out. If it was, the send counts as accepted.
     */
    const accept = (restore: <A, E, R>(effect: Effect.Effect<A, E, R>) => Effect.Effect<A, E, R>) =>
      Effect.suspend(() => {
        const cancel = new AbortController();
        // The call itself starts the agent. Wrapping only the already-started promise
        // loses the submit span for every tool callback.
        const sent = carry(async () => session.submit(sdkInput(input), cancel.signal));
        const answer = run("submit", () => sent);
        return restore(answer).pipe(
          Effect.catchCauseIf(Cause.hasInterrupts, (cause) => {
            cancel.abort(new Error("The message was not sent in time"));
            return answer.pipe(
              Effect.timeoutOrElse({
                duration: cancelAnswerTimeout,
                orElse: () => Effect.failCause(cause),
              }),
            );
          }),
        );
      });
    if (!retain) return (yield* Effect.uninterruptibleMask(accept)) ?? turnId;
    const checkReceipt = () => run("receipt", async () => session.receipt?.(turnId));
    // A permanent chat can take a message back and give it again. First that has to settle.
    const again = runtime.chatSource !== undefined && (yield* checkReceipt()) === "canceled";
    if (again) {
      yield* Effect.sleep("10 millis").pipe(
        Effect.repeat({ while: () => !closed && turns.has(turnId) }),
      );
      outcomes.delete(turnId);
    }
    if (turns.has(turnId) || outcomes.has(turnId)) return turnId;
    if (!again && !input.human && session.receipt && (yield* checkReceipt())) return turnId;
    const sender = parseCrossSessionMessage(text)?.metadata.sender.sessionId;
    const lease = yield* Scope.make();
    let accepted = false;
    let acceptanceUnknown = false;
    // Once the integration has the input, nothing may cancel what Cake records about it.
    const admit = Effect.uninterruptibleMask(
      Effect.fnUntraced(function* (restore) {
        if (turns.has(turnId) || outcomes.has(turnId)) return;
        yield* restore(
          retain().pipe(
            Effect.provideService(Scope.Scope, lease),
            Effect.mapError((e) => runtimeError("retain", e)),
          ),
        );
        // It goes ahead of the queue, and of what the messages in it tell the agent.
        const overtakes = delivery === "steer" && queuedIds.some((id) => turns.get(id)?.tellsViews);
        // Pi keeps the mode and the open artifacts in its own transcript.
        const known = overtakes ? unknownArtifactViews : toldViews;
        const views =
          integrationId !== "pi" && internal?._tag === "UserWithReminders"
            ? withArtifactViewChanges(text, known, internal)
            : { text };
        if (internal?._tag === "UserWithReminders" && views.text !== text)
          input = {
            ...input,
            text: views.text,
            internal: { ...internal, text: withArtifactViewChanges(internal.text, known).text },
          };
        const guided =
          integrationId === "pi"
            ? { input, guidance: undefined }
            : withVoiceGuidance(
                input,
                // A steering message goes ahead of the queue, and of the guidance in it.
                [...turns].findLast(
                  ([id, turn]) =>
                    turn.guidance && !(delivery === "steer" && queuedIds.includes(id)),
                )?.[1].guidance ??
                  toldMode ??
                  "text",
                hasSubagents(host),
              );
        input = guided.input;
        resolved = false;
        lost = false;
        for (const turn of held.values()) turn.followedBy.add(turnId);
        turns.set(turnId, {
          lease,
          internal: input.internal,
          ...(sender ? { sender } : null),
          ...(guided.guidance ? { guidance: guided.guidance } : null),
          ...(views.told ? { tellsViews: true } : null),
        });
        noteWork();
        yield* restore(
          journalInput(input).pipe(Effect.mapError((e) => runtimeError("journal", e))),
        );
        yield* recordSource(input);
        // A bad acknowledgement or an unavailable receipt does not prove rejection.
        acceptanceUnknown = true;
        const response = yield* accept(restore).pipe(
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              const receipt = yield* checkReceipt();
              if (receipt !== "consumed" && receipt !== "pending") {
                acceptanceUnknown = false;
                return yield* Effect.failCause(cause);
              }
              return turnId;
            }),
          ),
        );
        if (response && response !== turnId)
          return yield* runtimeError("submit", "Wrong turn ID returned by integration");
        accepted = true;
        yield* Effect.logInfo("Session turn accepted", { ...identity(), turnId, delivery });
        // Pi returns before this retained-integration path and labels at message consumption.
        // Use the request before voice/artifact guidance, never an internal delivery or a replay.
        const userText = !internal
          ? text
          : internal._tag === "UserWithReminders"
            ? internal.userText
            : undefined;
        const label = userText && initialLabels(userText);
        if (label)
          yield* run("autoLabelSession", label).pipe(
            Effect.catch((error) => Effect.logWarning("Could not label the new session", error)),
            Effect.forkIn(cleanupScope),
          );
        // The queued messages come after this one and say again what they say.
        if (views.told && !overtakes) toldViews = views.told;
        yield* savePending().pipe(
          Effect.catch((error) =>
            Effect.logError("Could not persist accepted turn metadata", error),
          ),
        );
        lastEventAt = yield* Clock.currentTimeMillis;
        status = { ...status, workingStartedAt: lastEventAt, pending: true };
        yield* PubSub.publish(updates, {
          _tag: "Event",
          event: { type: "turn-accepted", sessionId, turnId, delivery },
        });
        yield* PubSub.publish(lifecycle, {
          _tag: "TurnAccepted",
          sessionId,
          turnId: TurnId.make(turnId),
          delivery,
        });
        yield* activity;
        // A busy owner may queue even a prompt, including programmatic sessions.send input.
        if (delivery !== "prompt" || active().length > 1 || status.streaming) yield* refreshQueue;
      }),
    );
    const serialized = admissions.withPermit(admit);
    const admission = options.admitTurn
      ? options.admitTurn(
          { turnId, text, delivery, ...(internal ? { internal } : null) },
          serialized,
        )
      : serialized;
    yield* admission.pipe(
      Effect.onExit(() =>
        !accepted
          ? Effect.gen(function* () {
              if (turns.get(turnId)?.lease === lease) {
                turns.delete(turnId);
                for (const turn of held.values()) turn.followedBy.delete(turnId);
                noteWork();
                yield* journalSafely(
                  journalSettled(turnId, "rejected"),
                  "Could not remove a rejected input from the restart journal",
                );
              }
              yield* Scope.close(lease, Exit.void);
            })
          : Effect.void,
      ),
      Effect.mapError((e) => {
        const error = runtimeError("admit", e);
        return acceptanceUnknown
          ? new SessionRuntimeError({ ...error, message: error.message, acceptanceUnknown: true })
          : error;
      }),
    );
    return turnId;
  });
  const submit = (input: Admission) =>
    submitInput(input).pipe(
      Effect.tapError((error) =>
        Effect.logWarning("Session submission failed", {
          ...identity(),
          turnId: input.turnId,
          acceptanceUnknown: error.acceptanceUnknown === true,
          error: safeError(error),
        }),
      ),
    );
  const send = (
    delivery: Admission["delivery"],
    text: string,
    attachments: Admission["attachments"] = [],
    markdown = false,
    presentationMode?: Admission["presentationMode"],
    automaticTitle?: boolean,
    responseMode?: Admission["responseMode"],
  ) => {
    const id = parseCrossSessionMessage(text)?.metadata.messageId;
    return submit({
      turnId: id ?? crypto.randomUUID(),
      human: !id,
      delivery,
      text,
      attachments,
      markdown,
      ...(presentationMode ? { presentationMode } : null),
      ...(automaticTitle === undefined ? null : { automaticTitle }),
      ...(responseMode ? { responseMode } : null),
    });
  };
  const { configure, history, receipt, recover, fork, stopAfterStep } = session;
  /** Restart replay for an explicitly opened owner. Recovered inputs settle like admitted ones. */
  const recoverInputs = Effect.fn("Integrations.recover")(function* (
    inputs: ReadonlyArray<RuntimeRecoveryInput>,
    paused: boolean,
  ) {
    yield* Effect.annotateCurrentSpan(identity());
    if (!recover || !retain) return yield* unsupported("recovery");
    yield* (options.checkExecution ?? Effect.void).pipe(
      Effect.mapError((cause) => runtimeError("recover", cause)),
    );
    const canceled = new Set(
      journalStore
        ? ((yield* journalStore
            .get(sessionId)
            .pipe(Effect.mapError((cause) => runtimeError("recover", cause))))?.canceledInputIds ??
            [])
        : [],
    );
    yield* admissions.withPermit(
      Effect.gen(function* () {
        const replay: RuntimeRecoveryInput[] = [];
        for (const input of inputs) {
          const id = input.turnId;
          // Never replay a turn Cake already saw settle or withdraw.
          if (outcomes.has(id) || reconciled.has(id) || canceled.has(id)) continue;
          if ((yield* run("receipt", async () => receipt?.call(session, id))) === "canceled") {
            if (!turns.has(id))
              yield* journalSafely(
                journalSettled(id, "aborted"),
                "Could not retire a canceled input from the restart journal",
              );
            continue;
          }
          replay.push(input);
        }
        if (!replay.length) return;
        const added: string[] = [];
        const rollback = Effect.gen(function* () {
          for (const id of added) {
            const lease = turns.get(id)?.lease;
            turns.delete(id);
            if (lease) yield* Scope.close(lease, Exit.void);
          }
          noteWork();
        });
        yield* Effect.gen(function* () {
          for (const input of replay) {
            yield* recordSource(input);
            if (turns.has(input.turnId)) continue;
            const lease = yield* Scope.make();
            const sender = parseCrossSessionMessage(input.text)?.metadata.sender.sessionId;
            const guidance =
              integrationId === "pi" ? undefined : responseModeFromReminder(input.text);
            turns.set(input.turnId, {
              lease,
              internal: input.internal,
              ...(sender ? { sender } : null),
              ...(guidance ? { guidance } : null),
            });
            added.push(input.turnId);
            yield* retain().pipe(
              Effect.provideService(Scope.Scope, lease),
              Effect.mapError((e) => runtimeError("retain", e)),
            );
          }
          // The owner reconciles each input against its native receipt before running it.
          yield* run("recover", () => recover.call(session, replay.map(sdkInput), paused));
        }).pipe(Effect.onError(() => rollback));
        noteWork();
        status = { ...status, pending: true };
        yield* savePending().pipe(
          Effect.catch((error) => Effect.logError("Could not persist recovered turns", error)),
        );
        yield* journalSafely(
          journalState(paused ? "stopped" : "active"),
          "Could not persist recovered journal state",
        );
        // It can have paused what it was just given, for example because its agent can't start.
        yield* journalSafely(journalQueue(), "Could not save the recovered queue for restart");
        for (const turnId of added) {
          const delivery = replay.find((input) => input.turnId === turnId)?.delivery ?? "prompt";
          yield* PubSub.publish(updates, {
            _tag: "Event",
            event: { type: "turn-accepted", sessionId, turnId, delivery },
          });
          yield* PubSub.publish(lifecycle, {
            _tag: "TurnAccepted",
            sessionId,
            turnId: TurnId.make(turnId),
            delivery,
          });
        }
        yield* activity;
      }),
    );
  });
  /** Ends the current run only if that needs no confirmation or has the right one. The check and
   * the end are one step, so the integration cannot report another run in between. */
  const endRun = async <A>(
    confirmSharedRun: string | undefined,
    end: (run: Pick<IntegrationRun, "id"> | undefined) => A | Promise<A>,
  ) => {
    if (retain && !currentRun.known())
      await session.snapshot().then(observed, () => {
        // An integration that cannot describe its session has named nobody else. Let it stop.
      });
    return end(currentRun.admit(confirmSharedRun));
  };
  const commands = sessionCommands(
    session,
    binding,
    host,
    storage,
    active,
    changed,
    refreshQueue,
    endRun,
  );
  const prune = session.pruneTools?.bind(session);
  const pruneTools =
    prune &&
    (async () => {
      const status = await prune();
      if (status === "compacted") forgetIntegrationResults(host);
      return status;
    });
  const guarded = <A>(effect: Effect.Effect<A, SessionRuntimeError>) =>
    queueEdits.withPermit(
      (options.checkExecution ?? Effect.void).pipe(
        Effect.mapError((cause) => runtimeError("admitExecution", cause)),
        Effect.andThen(effect),
      ),
    );
  /** Saves the user's change before reporting it done, so that a restart cannot undo it. */
  const edited = <A>(
    requested: Effect.Effect<A, SessionRuntimeError>,
    edit?: { readonly turnId: string; readonly text: string },
  ) =>
    guarded(
      Effect.gen(function* () {
        const change = requested.pipe(
          Effect.tap(() => {
            const turn = edit && turns.get(edit.turnId);
            if (turn?.tellsViews) {
              delete turn.tellsViews;
              toldViews = unknownArtifactViews;
            }
            if (!turn?.guidance) return Effect.void;
            // The edit replaced the whole message, with the guidance in it.
            delete turn.guidance;
            return savePending().pipe(Effect.mapError((cause) => runtimeError("queue", cause)));
          }),
        );
        if (!queue || !journal) return yield* change;
        const list = run("queue", () => queue.list());
        const before = yield* list;
        const result = yield* change;
        if (edit) unsavedEdits.set(edit.turnId, edit.text);
        yield* Effect.gen(function* () {
          yield* journalQueue();
          const left = new Set((yield* list).map(({ turnId }) => turnId));
          for (const { turnId } of before)
            if (
              !left.has(turnId) &&
              (yield* run("receipt", async () => receipt?.call(session, turnId))) === "canceled"
            )
              yield* journalSettled(turnId, "aborted");
        }).pipe(
          Effect.mapError((cause) =>
            runtimeError(
              "queue",
              new Error(
                `The queue changed, but Cake could not save that for a restart. Check the queue before you change it again. ${runtimeError("queue", cause).message}`,
              ),
            ),
          ),
        );
        return result;
      }),
    );
  const handle: CakeSessionHandle = {
    ...commands,
    clearQueue: () => edited(commands.clearQueue()),
    cancelSteering: () => edited(commands.cancelSteering()),
    reorderPendingMessage: (input) => edited(commands.reorderPendingMessage(input)),
    updateQueuedMessage: (turnId, text) =>
      edited(commands.updateQueuedMessage(turnId, text), { turnId, text }),
    removeQueuedMessage: (id) => edited(commands.removeQueuedMessage(id)),
    setQueuePaused: (paused) =>
      guarded(
        commands.setQueuePaused(paused).pipe(
          Effect.andThen(() =>
            // An empty queue isn't paused.
            (!journal
              ? Effect.void
              : paused
                ? run("queue", readPause).pipe(
                    Effect.andThen(({ holds }) => (holds ? journalPause(true) : Effect.void)),
                  )
                : journalPause(false)
            ).pipe(
              Effect.mapError((cause) =>
                runtimeError(
                  "pause",
                  new Error(
                    `The queue ${paused ? "is paused" : "goes on"}, but Cake could not save that for a restart. ${runtimeError("pause", cause).message}`,
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    steerQueuedMessage: (id) => edited(commands.steerQueuedMessage(id)),
    sendQueuedMessageNow: (...args) => edited(commands.sendQueuedMessageNow(...args)),
    executeCommand: (...args) => guarded(commands.executeCommand(...args)),
    queueCommand: (...args) => guarded(commands.queueCommand(...args)),
    editMessage: (...args) =>
      guarded(
        commands
          .editMessage(...args)
          .pipe(Effect.tap(() => Effect.sync(() => forgetIntegrationResults(host)))),
      ),
    switchModel: (...args) => guarded(commands.switchModel(...args)),
    ...(pruneTools
      ? {
          toolPruneIfIdle: () =>
            guarded(run("toolPruneIfIdle", pruneTools).pipe(Effect.map((status) => ({ status })))),
          toolPrune: () =>
            guarded(
              run("toolPrune", async () => {
                if ((await pruneTools()) === "busy")
                  throw new Error("The session is busy. Try again when it has finished.");
                return { sessionId, sessionFile: "" };
              }),
            ),
          // Pruning takes its turn in the queue as an input, so it survives a restart like one.
          queueCommand: (command: string) =>
            guarded(
              Effect.gen(function* () {
                if (command.trim() !== toolPruneCommand)
                  return yield* unsupported(`queueing ${command}`);
                const itemId = crypto.randomUUID();
                yield* submit({
                  turnId: itemId,
                  human: true,
                  delivery: "follow-up",
                  text: toolPruneCommand,
                  attachments: [],
                  markdown: false,
                });
                return { itemId, status: "queued" as const };
              }),
            ),
        }
      : null),
    ...(!session.extensions?.includes("notifySubagentCompletion")
      ? {
          notifySubagentCompletion: (value: Schema.Json, completionId?: string) => {
            const input = subagentCompletionInput(value, completionId);
            return submit({
              turnId: completionId ?? crypto.randomUUID(),
              text: input.text,
              attachments: [],
              markdown: false,
              delivery: capabilities?.queue ? "follow-up" : "prompt",
              internal: input.internal,
            }).pipe(Effect.asVoid);
          },
        }
      : null),
    ...(disconnect ? { end: disconnect } : null),
    backgroundWork: () => {
      const agents = workingUnasked();
      return agents || backgroundCommand ? { agents, commands: backgroundCommand } : undefined;
    },
    backgroundJobOutput: Effect.fn("Integrations.backgroundJobOutput")(function* (jobId: string) {
      const { backgroundJobOutput: read } = session;
      if (!read || !jobs?.some(({ id, hasOutput }) => id === jobId && hasOutput))
        return yield* new SessionRuntimeError({
          operation: "backgroundJobOutput",
          message: "This session has no running job with output that Cake can read",
        });
      const { text } = yield* run("backgroundJobOutput", () => read.call(session, jobId));
      return { text: plainOutput(text) };
    }),
    backgroundJobCommand: (jobId: string) => backgroundJobCommand(reportedJobs, jobId),
    profile: options.profile._tag,
    reviewChat: options.profile._tag === "DiscussionSession" && runtime.reportOnly === true,
    snapshot,
    updates: updateStream,
    lifecycle: lifecycleStream,
    submit,
    sendStep: () => {
      const { startingSince: since } = session;
      return since === undefined
        ? sending.current()
        : { name: `${integration.name} to start`, since, startsAgent: true };
    },
    prompt: (...args) => send("prompt", ...args),
    followUp: (text, files, markdown, mode, response) =>
      send("follow-up", text, files, markdown, mode, undefined, response),
    steer: (text, files, markdown, mode, response) =>
      send("steer", text, files, markdown, mode, undefined, response),
    checkStop: (confirmSharedRun) => run("stop", () => endRun(confirmSharedRun, () => undefined)),
    abort: (stop, confirmSharedRun) =>
      run("stop", () =>
        endRun(confirmSharedRun, async (target) => {
          const answered = Promise.withResolvers<void>();
          const asked = stop
            ? [...turns].flatMap(([id, turn]) =>
                runningTurns.settled(id) && !turn.leftWork ? [] : [turn],
              )
            : [];
          for (const turn of asked) turn.stopping = Promise.all([turn.stopping, answered.promise]);
          try {
            const reason = stop ? object(stop) : undefined;
            Effect.runSyncWith(contextOfCall(openContext))(
              Effect.logInfo("Session stop requested", {
                ...identity(),
                source: stop?.by ?? "unknown",
              }),
            );
            const stopping = target ? session.stop(reason, target) : session.stop(reason);
            // An open question must close even if the integration never aborts its tool call.
            interruptIntegrationCalls(host);
            await stopping;
            // A refusal throws, so it leaves these turns as they were.
            if (stop) for (const turn of asked) turn.stop = stop;
            // The stop also ended the work that these waited for, or were about to.
            for (const turn of turns.values())
              if (turn.leftWork) turn.brokenOff = { outcome: "aborted" };
            for (const turnId of held.keys())
              Queue.offerUnsafe(events, { type: "settled", turnId, outcome: "aborted" });
            held.clear();
          } finally {
            answered.resolve();
          }
        }),
      ).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("Session stop failed", { ...identity(), error: safeError(error) }),
        ),
        // Like Pi, an explicit stop keeps the remaining journaled inputs paused on restart.
        Effect.tap(() =>
          journalSafely(journalState("stopped"), "Could not persist the stop for restart"),
        ),
      ),
    ...(stopAfterStep
      ? {
          stopAfterStep: (stop: boolean, confirmSharedRun?: string) =>
            run("stopAfterStep", () =>
              // Taking it back ends nobody's work.
              stop
                ? endRun(confirmSharedRun, (target) =>
                    target
                      ? stopAfterStep.call(session, true, target)
                      : stopAfterStep.call(session, true),
                  )
                : stopAfterStep.call(session, false),
            ),
        }
      : null),
    ...(receipt
      ? { inputReceipt: (id: string) => run("receipt", () => receipt.call(session, id)) }
      : null),
    recover: (inputs, paused = false) =>
      recover
        ? retain
          ? recoverInputs(inputs, paused)
          : run("recover", () => recover.call(session, inputs.map(sdkInput), paused))
        : unsupported("recovery"),
    applyConfiguration: Effect.fn("Integrations.configure")(
      function* (next) {
        if ((next.integration ?? "pi") !== integrationId)
          return yield* unsupported("changing an existing session integration");
        if (!configure) return yield* unsupported("configuration");
        yield* run("configure", () => configure.call(session, selection(next)));
        configuration = next;
        if (retain) {
          yield* storage.updateMetadata(sessionId, { configuration });
          yield* refreshIntegrationHost(host, configuration);
        }
      },
      Effect.mapError((error) => runtimeError("configure", error)),
    ),
    ...(history
      ? {
          history: (cursor: string) =>
            run("history", async () => {
              const page = await history.call(session, cursor);
              return {
                parts: [...project(page).parts],
                ...(page.cursor ? { cursor: page.cursor } : null),
                ...(page.newerCursor ? { newerCursor: page.newerCursor } : null),
              };
            }),
        }
      : null),
    fork: Effect.fn("Integrations.fork")(
      function* (id, title) {
        if (!fork) return yield* unsupported("fork");
        const inherited = cards?.cards.size
          ? yield* run("fork", async () =>
              cardsThrough(cards.cards, id, await session.snapshot(), history?.bind(session)),
            )
          : [];
        const result = yield* run("fork", () => fork.call(session, id, title));
        const childId = retain ? crypto.randomUUID() : result.nativeRef;
        if (retain)
          yield* storage.bind({
            sessionId: childId,
            integration: integrationId,
            ...(configuration ? { configuration } : null),
            nativeRef: result.nativeRef,
            createdAt: yield* Clock.currentTimeMillis,
            sessionDirectory: runtime.sessionDir,
            workingDirectory: runtime.cwd,
            name: title,
          });
        if (inherited.length && cardStorage) yield* cardStorage.put(childId, inherited);
        const artifactPointers = yield* Schema.decodeUnknownEffect(
          Schema.Array(artifactPointerSchema),
        )(result.artifactPointers ?? []);
        return {
          sessionId: childId,
          sessionFile: result.location ?? "",
          artifactPointers: [...artifactPointers, ...cardPointers(inherited)],
        };
      },
      Effect.mapError((error) => runtimeError("fork", error)),
    ),
  };
  const adopt = Effect.fn("Integrations.adopt")(function* () {
    if (!retain) return;
    for (const turn of turns.values()) {
      if (turn.lease) continue;
      const lease = yield* Scope.make();
      turn.lease = lease;
      yield* retain().pipe(Effect.provideService(Scope.Scope, lease));
    }
  }, admissions.withPermit);
  const assertIdleForResolution = Effect.fn("Integrations.assertIdleForResolution")(function* () {
    const state = yield* run("prepareResolution", () => session.snapshot());
    if (state.streaming || state.activeTurnIds?.length)
      return yield* new SessionRuntimeError({
        operation: "prepareResolution",
        reason: "resolution-blocked",
        message: `Session ${sessionId}: work is still active. Wait for it to finish before resolving.`,
      });
  });
  const withdrawForResolution = Effect.fn("Integrations.withdrawForResolution")(function* <
    E = never,
  >(reconcileCanceled?: ResolutionReconciliation<E>["canceled"]) {
    const queue = session.queue;
    yield* assertIdleForResolution();
    resolved = true;
    yield* releaseWork;
    yield* Queue.offer(events, { type: "background-over" });
    if (!queue) return;
    const items = yield* run("prepareResolution", () => queue.list());
    if (!items.length && (!receipt || !reconcileCanceled)) return;
    const previous =
      (yield* storage
        .get(sessionId)
        .pipe(Effect.mapError((cause) => runtimeError("prepareResolution", cause))))
        ?.withdrawnInputs ?? [];
    const retained = [...previous];
    for (const item of items) {
      const payload = toJsonValue(item);
      if (!retained.some((saved) => JSON.stringify(saved) === JSON.stringify(payload)))
        retained.push(payload);
    }
    if (items.length)
      yield* storage
        .updateMetadata(sessionId, { withdrawnInputs: retained })
        .pipe(Effect.mapError((cause) => runtimeError("prepareResolution", cause)));
    for (const item of items) {
      yield* assertIdleForResolution();
      withdrawing.add(item.turnId);
      // The SDK removes only unconsumed inputs, never an executing turn.
      yield* run("prepareResolution", () => queue.remove(item.turnId));
      // A disconnected owner sees no settlement. Restart must not replay the withdrawal.
      yield* journalSafely(
        journalSettled(item.turnId, "aborted"),
        "Could not retire a withdrawn input from the restart journal",
      );
    }
    yield* assertIdleForResolution();
    if (items.length) yield* refreshQueue;
    if (receipt && reconcileCanceled) {
      // A native queue may change independently. A confirmed cancellation, not
      // absence from the list, is evidence that the input was never delivered.
      const isInput = Schema.is(Schema.Struct({ turnId: Schema.String, text: Schema.String }));
      const canceled: Pick<IntegrationInput, "turnId" | "text">[] = [];
      for (const item of retained) {
        if (!isInput(item) || !parseCrossSessionMessage(item.text)) continue;
        if (
          (yield* run("prepareResolution", () => receipt.call(session, item.turnId))) === "canceled"
        )
          canceled.push(item);
      }
      if (canceled.length) yield* reconcileCanceled(sessionId, canceled);
    }
  });
  return {
    handle,
    reserveResolution: () =>
      Effect.acquireRelease(queueEdits.take(1), () => queueEdits.release(1), {
        interruptible: true,
      }),
    assertIdleForResolution,
    withdrawForResolution,
    status: (): CakeSessionRuntimeStatus => ({
      ...status,
      ...(held.size && !status.streaming ? { waitingForBackground: true } : null),
      ...(jobs?.length ? { backgroundJobs: jobs } : null),
    }),
    /** What the integration last reported, if it did. */
    contextMetadata: () => contextMetadata,
    active,
    onlyHolds,
    work,
    adopt,
    /** A turn that the agent takes by itself continues those that wait for it, the latest first. */
    executing: () =>
      executingIds.length || !status.streaming ? executingIds : [...held.keys()].reverse(),
    settlement: (id: string) =>
      turns.has(id) ? ("running" as const) : (outcomes.get(id) ?? ("unknown" as const)),
  };
});

/** Says it where the conversation stopped, ahead of messages that still wait. */
function withLostBackground(snapshot: ConversationSnapshot): ConversationSnapshot {
  const at = snapshot.parts.findLastIndex((part) => !("queuedInput" in part)) + 1;
  const notice: UiPart = {
    kind: "notice",
    id: backgroundLostNoticeId,
    tone: "error",
    title: "Background command lost",
    detail: lostBackground,
  };
  return { ...snapshot, parts: snapshot.parts.toSpliced(at, 0, notice) };
}

/** Newest native activity time, from message timestamps or text part request times. */
function newestTimestamp(value: IntegrationSnapshot) {
  let newest: number | undefined;
  const note = (time: number | undefined) => {
    if (time !== undefined && Number.isFinite(time) && time > (newest ?? 0)) newest = time;
  };
  for (const message of value.messages) note(message.timestamp);
  for (const part of value.parts ?? []) if (part.kind === "text") note(part.requestedAt);
  return newest;
}
