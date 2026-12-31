import { createHash } from "node:crypto";
import { Clock, Effect, Option, Queue, Stream, Struct, SubscriptionRef } from "effect";
import type { ApplicationState as ApplicationStateValue } from "../../contracts/application/application-data";
import {
  CAKE_CHAT_SESSION_ID,
  isCakeChatSessionId,
  isPermanentChatId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import { messageReference } from "../../contracts/conversations/message-reference";
import { UPDATE_BATCH_WINDOW_MS } from "../../contracts/conversations/update-batch";
import { currentSessionOutcome } from "../../contracts/project-sessions/session-reporting";
import { shortId } from "../../contracts/project-sessions/session-reference";
import {
  CAKE_CHAT_TODO_SCOPE,
  projectTodoSessionIds,
  type ProjectTodo,
} from "../../contracts/projects/project-todos";
import type { ScheduledMessage } from "../../contracts/scheduled-messages/scheduled-message-data";
import {
  familyMemberIds,
  landingHoldReason,
  NOTICE_DELIVERY_MAX_FAILURES,
  STALL_PREFIX,
  type FamilyTurn,
  type SessionFamilyDocument,
  type SpawnedSession,
} from "../../contracts/session-families/session-family-document";
import { ProjectSessionConfiguration } from "../../services/project-sessions/ProjectSessionConfiguration";
import {
  CakeSessionRuntimes,
  type LiveSession,
} from "../../services/integrations/CakeSessionRuntimes";
import { PlanLimits } from "../../services/plan-limits/PlanLimits";
import { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";
import { ScheduledMessages } from "../../services/scheduled-messages/ScheduledMessages";
import { ApplicationState } from "../../services/storage/ApplicationState";
import {
  RuntimeRecoveryStorage,
  savedTurnOutcome,
} from "../../services/storage/RuntimeRecoveryStorage";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { SubagentCoordinator } from "../../services/subagents/SubagentCoordinator";
import {
  WorktreeLandingCoordinator,
  type WorktreeLandingCoordinatorState,
} from "../../services/worktrees/WorktreeLandingCoordinator";
import { excerpt, hasRead, lastMessage, type LastMessage } from "../conversations/lastMessage";
import { archiveLocation, findLocation } from "../project-sessions/projectSessionMetadata";
import { resolutionNamespace } from "../project-sessions/projectSessionResolution";
import { runningWorkChanges, workerActive, workingSessions } from "../projects/projectActivity";
import * as todos from "../projects/projectTodos";
import { planNamed } from "../triggers/plans";
import { watchedSessions } from "../triggers/sessionFacts";
import { landingPending } from "../worktrees/sessionLandings";

/**
 * The backstop for delegated work that nobody acts on: a report that got lost, a crash, or an
 * owner that handled a result and left the session without a next step.
 *
 * A stall is a last message with no next step after it. Its ID comes from that message, so new
 * activity makes a new stall, and a restart finds the old one again. The result inbox keeps the
 * ID and the pending batch wakes the owner. If that changes nothing, the to-do needs attention.
 */

/** Both the session and its owner must be idle this long. Handoffs between them take moments. */
const STALL_GRACE_MS = 60_000;
/** The batch does not wake a chat that the user stopped or paused. Then the user must hear of it. */
const STALL_WAKE_LIMIT_MS = 3 * UPDATE_BATCH_WINDOW_MS;

/** Tries before Cake leaves a session that it cannot read to the user. */
const MAX_FAILURES = 3;

const stallId = (sessionId: string, lastMessage: string) =>
  STALL_PREFIX +
  createHash("sha256")
    .update(JSON.stringify([sessionId, lastMessage]))
    .digest("hex");

interface Delegation {
  readonly sessionId: string;
  readonly projectPath: string;
  /** The permanent chat that delegated it. */
  readonly chatId: string;
  readonly spawn?: SpawnedSession | undefined;
  /** Its open to-do, in whichever list. */
  readonly todo?: ProjectTodo | undefined;
}

interface Facts {
  readonly document: SessionFamilyDocument;
  readonly landing: WorktreeLandingCoordinatorState;
  readonly scheduled: readonly ScheduledMessage[];
  readonly live: ReadonlyMap<string, LiveSession>;
  /** Sessions that work, that left a command running or that wait for the user, and the sessions
   * those work for. */
  readonly busy: ReadonlySet<string>;
  readonly workers: ReadonlySet<string>;
  readonly delegations: readonly Delegation[];
  /** What the document says still moves a session on. */
  readonly pending: ReadonlyMap<string, string>;
}

const workerKey = (parentSessionId: string, handleId: string) => `${parentSessionId}/${handleId}`;

/** Every session a permanent chat delegated. A family child answers to its parent session. */
function delegationsOf(
  document: SessionFamilyDocument,
  { projects, cakeChatTodos }: ApplicationStateValue,
): readonly Delegation[] {
  const registered = new Set(projects.map(({ path }) => path));
  const children = new Set(
    document.families.flatMap((family) => family.children.map(({ sessionId }) => sessionId)),
  );
  const spawns = new Map(document.spawnedSessions.map((spawn) => [spawn.sessionId, spawn]));
  const open = new Map<string, ProjectTodo>();
  for (const list of [cakeChatTodos, ...projects.map((project) => project.todos)])
    for (const item of list?.items ?? [])
      if (item.state === "open") for (const id of projectTodoSessionIds(item)) open.set(id, item);
  return (document.sessionPurposes ?? []).flatMap((owner): Delegation[] => {
    const { sessionId, projectPath, purpose } = owner;
    const spawn = spawns.get(sessionId);
    const chatId =
      owner.delegatedBySessionId === undefined
        ? spawn?.requester.sessionId
        : owner.delegatedBySessionId;
    return purpose === "delegated" &&
      chatId &&
      isCakeChatSessionId(chatId) &&
      registered.has(projectPath) &&
      !children.has(sessionId)
      ? [{ sessionId, projectPath, chatId, spawn, todo: open.get(sessionId) }]
      : [];
  });
}

/**
 * Reads the document once for all sessions. It keeps every session ever delegated and every report
 * nobody read yet, so looking through it again for each session blocked Cake's main process.
 */
function pendingIn(document: SessionFamilyDocument, busy: ReadonlySet<string>) {
  const pending = new Map<string, string>();
  for (const { recipientSessionId, status } of document.boardDeliveries ?? [])
    if (status === "pending" || status === "admitted")
      pending.set(recipientSessionId, "board delivery");
  for (const item of document.deferredReferences ?? []) {
    if (item.admissions) continue;
    const sender = parseCrossSessionMessage(item.text)?.metadata.sender.sessionId;
    if (sender) pending.set(sender, "report undelivered");
  }
  for (const { id, sessionId, userInputOnly } of document.coordinatorDigest ?? [])
    if (!userInputOnly && !id.startsWith(STALL_PREFIX))
      pending.set(sessionId, "report undelivered");
  for (const turn of document.turns) {
    // Cake gave up on delivering one that failed too often.
    if (turn.reported || (turn.deliveryFailureCount ?? 0) >= NOTICE_DELIVERY_MAX_FAILURES) continue;
    pending.set(turn.sessionId, "reply owed");
    pending.set(turn.senderSessionId, "reply owed");
  }
  for (const family of document.families)
    if (familyMemberIds(family).some((id) => busy.has(id)))
      pending.set(family.parentSessionId, "child working");
  return pending;
}

const gather = Effect.fn("DelegatedStalls.gather")(function* () {
  const stored = yield* (yield* SessionFamilyStorage).state();
  const document = {
    ...stored,
    // One that is held for a to-do waits for the user's click, so it moves no session on.
    deferredReferences: stored.deferredReferences?.filter((item) => !item.attentionTodoId) ?? [],
  };
  const { live, conversations, sessionIds } = yield* workingSessions();
  const { handles } = yield* SubscriptionRef.get((yield* SubagentCoordinator).state);
  const waits = yield* (yield* RendererRequestCoordinator).pendingUserInputs();
  const busy = new Set(sessionIds);
  for (const { sessionId } of [...live.filter((item) => item.backgroundCommand), ...waits]) {
    let next: string | undefined = sessionId;
    while (next && !busy.has(next)) {
      busy.add(next);
      next = conversations.get(next)?.ownerSessionId;
    }
  }
  return {
    document,
    landing: yield* SubscriptionRef.get((yield* WorktreeLandingCoordinator).state),
    scheduled: (yield* ScheduledMessages).snapshot().messages,
    live: new Map(live.map((session) => [session.sessionId, session])),
    busy,
    workers: new Set(
      [...handles.values()]
        .filter(workerActive)
        .map(({ parentSessionId, handleId }) => workerKey(parentSessionId, handleId)),
    ),
    delegations: delegationsOf(document, (yield* ApplicationState).snapshot()),
    pending: pendingIn(document, busy),
  } satisfies Facts;
});

/**
 * The stop of the merge queue that keeps this session's work. The queue itself tells Project Chat,
 * once for all sessions in it, so that notice counts as the wake of each.
 */
function queueStop({ sessionId }: Delegation, { document, landing }: Facts) {
  const reason = landing.stoppedWork?.get(sessionId);
  const noticeId =
    reason === undefined
      ? undefined
      : document.autoMergeRequests?.findLast((item) => item.sessionId === sessionId)?.stopNoticeId;
  return reason === undefined || noticeId === undefined ? undefined : { reason, noticeId };
}

/** Project Chat still hears of something, and can release its hold then. It alone knows what the
 * hold waits for, so anything that brings it back counts. */
function holdContinues(
  { sessionId, chatId }: Delegation,
  { document, busy, scheduled }: Pick<Facts, "document" | "busy" | "scheduled">,
) {
  return (
    landingHoldReason(document, sessionId) !== undefined &&
    // Its own command or a subagent.
    (busy.has(chatId) ||
      document.turns.some(
        (turn) =>
          turn.senderSessionId === chatId &&
          !turn.reported &&
          (turn.deliveryFailureCount ?? 0) < NOTICE_DELIVERY_MAX_FAILURES,
      ) ||
      document.coordinatorDigest?.some(
        (item) =>
          item.coordinatorSessionId === chatId &&
          !item.userInputOnly &&
          !item.id.startsWith(STALL_PREFIX),
      ) ||
      scheduled.some(
        ({ targetSessionId, attempt, cancelRequested, deliveryError }) =>
          targetSessionId === chatId && !cancelRequested && !deliveryError && !attempt?.read,
      ))
  );
}

/** Its merge queue stopped, and a session that Project Chat named repairs the cause. The end of that
 * session wakes Project Chat. While a batch is paused instead, its work still counts as landing. */
function queueRepairContinues(
  { sessionId, projectPath }: Delegation,
  { landing, busy, pending }: Pick<Facts, "landing" | "busy" | "pending">,
) {
  return (
    landing.stoppedWork?.has(sessionId) === true &&
    landing.mergeQueueWork?.some(
      (work) =>
        work.projectPath === projectPath &&
        work.workers.some(
          (worker) =>
            (worker.role === "repair-target" || worker.role === "repair-batch") &&
            (busy.has(worker.sessionId) || pending.has(worker.sessionId)),
        ),
    ) === true
  );
}

/** What moves this session on without anyone's help, or undefined if nothing does. */
function nextStep(delegation: Delegation, facts: Facts): string | undefined {
  const { sessionId, chatId, todo } = delegation;
  const { document, busy, scheduled, workers } = facts;
  if (busy.has(sessionId)) return "working";
  if (document.pendingWithdrawals?.includes(sessionId)) return "resolving";
  if (todo?.needsAttention) return "needs attention";
  if (todo?.snoozedUntil) return "snoozed";
  const pending = facts.pending.get(sessionId);
  if (pending) return pending;
  if (landingPending(sessionId, facts)) return "landing";
  if (holdContinues(delegation, facts)) return "held";
  if (queueRepairContinues(delegation, facts)) return "queue repair";
  const reference = shortId(sessionId);
  if (
    scheduled.some(
      ({ targetSessionId, text, trigger, attempt, cancelRequested, deliveryError }) =>
        !cancelRequested &&
        !deliveryError &&
        !attempt?.read &&
        (targetSessionId === sessionId ||
          (trigger &&
            watchedSessions(trigger.condition).some(
              (watched) => watched.sessionId === sessionId,
            )) ||
          (targetSessionId === chatId && text?.includes(reference))),
    )
  )
    return "scheduled";
  // A review or a repair elsewhere wakes the owner about the same to-do when it ends.
  if (
    todo?.associations.some(
      (link) =>
        (link.kind === "session" && busy.has(link.sessionId)) ||
        (link.kind === "subagent" && workers.has(workerKey(link.parentSessionId, link.handleId))),
    )
  )
    return "related work";
  return undefined;
}

const describeLast = ({ text }: LastMessage) =>
  text === undefined ? "It has not answered yet." : `Its last message: ${excerpt(text)}`;

/**
 * Set if the plan's usage limit ended the session's last turn. The owner can read this minutes
 * later, so it gets a time and not a trigger: a trigger set after the reset waits for the next one.
 */
const planLimitStop = Effect.fn("DelegatedStalls.planLimitStop")(function* (
  sessionId: string,
  { newestAt }: LastMessage,
) {
  const limits = yield* PlanLimits;
  const refusal = limits.sessionRefusal(sessionId);
  // A later message means that the session went on, and stopped for another reason.
  if (!refusal || !newestAt || Date.parse(newestAt) > Date.parse(refusal.at)) return undefined;
  const { planId, modelId, resetsAt } = refusal;
  const now = yield* Clock.currentTimeMillis;
  const availability = limits.availability(planId, now, modelId);
  const { name } = yield* planNamed(planId);
  const reason = `the usage limit of its plan (${name}) was reached and ended its turn.`;
  if (!availability.out) {
    const reset = resetsAt && Date.parse(resetsAt) <= now ? ` since ${resetsAt}` : "";
    return `${reason} The plan is available again${reset}. Continue the session now with sessions.send.`;
  }
  const { until, refused } = availability;
  const schedule = (time: string) =>
    `sessions.schedule {sessionId: "${sessionId}", text: "Continue.", ${time}}`;
  return until === undefined || refused
    ? `${reason} The plan is still used up, and its reset time is unknown. Schedule a message to the session with ${schedule("delaySeconds: 60")}. Cake holds it until the plan is back.`
    : `${reason} The limit resets by ${until}. Schedule a message to the session for then with ${schedule(`sendAt: "${until}"`)}. If that time has passed, continue it now with sessions.send.`;
});

/** One line of the owner's next batch. The inbox entry with the same ID makes it the only one. */
const wake = Effect.fn("DelegatedStalls.wake")(function* (
  { sessionId, chatId, spawn, todo }: Delegation,
  document: SessionFamilyDocument,
  id: string,
  last: LastMessage,
) {
  const configuration = yield* ProjectSessionConfiguration;
  const recovery = yield* Effect.serviceOption(RuntimeRecoveryStorage);
  const status = spawn
    ? yield* (yield* CakeSessionRuntimes).currentStatus({
        sessionId,
        workingDirectory: spawn.workingDirectory,
        sessionDirectory: configuration.sessionDirectory,
      })
    : undefined;
  const saved = Option.isSome(recovery)
    ? yield* recovery.value.get(sessionId).pipe(Effect.orElseSucceed(() => undefined))
    : undefined;
  const issue = status?.recoveryIssue ?? saved?.issue;
  const hold = landingHoldReason(document, sessionId);
  const limit = yield* planLimitStop(sessionId, last);
  const outcome = issue
    ? "blocked"
    : (currentSessionOutcome(
        status?.latestTurnOutcome ?? (saved && savedTurnOutcome(saved)),
        spawn?.lastReport?.status,
        false,
      ) ?? "interrupted");
  // The same message may already have arrived as a result, which says more about what it is.
  const known = document.completionInbox?.findLast(
    (item) => item.sessionId === sessionId && !item.closed && item.resultMessageRef === last.ref,
  );
  const result = {
    id,
    coordinatorSessionId: chatId,
    sessionId,
    title: (todo?.title ?? spawn?.title ?? `Session ${sessionId}`).slice(0, 500),
    ...(last.ref ? { resultMessageRef: last.ref } : null),
    reportedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
  };
  yield* (yield* SessionFamilyStorage).recordCompletion(
    {
      ...result,
      summary: (last.text ?? describeLast(last)).slice(0, 500),
      kind:
        outcome !== "completed"
          ? "blocked"
          : ((last.ref ? known?.kind : undefined) ??
            (spawn?.landingHold === "agent-review" ? spawn.landingHold : "investigation")),
    },
    {
      ...result,
      status: outcome,
      summary: `${
        hold !== undefined
          ? `${limit ? `Idle: ${limit} ` : ""}You still hold its landing (${hold}), and nothing is pending that brings you back to it. If that is over, release it with sessions.set-landing-hold {sessionId, reason: null}. Otherwise schedule a message to yourself for when to look again.`
          : limit
            ? `Idle with no next step: ${limit}`
            : "Idle with no next step: no report, reply, landing or message is pending. Give it one, resolve it, or put its to-do in Needs attention."
      } ${
        issue ? `Cake could not go on with it: ${issue.slice(0, 200)}. ` : ""
      }${describeLast(last)}`,
      ...(last.text ? { report: { text: last.text } } : null),
    },
  );
  yield* Effect.logInfo("Delegated session has no next step; waking its owner").pipe(
    Effect.annotateLogs({ sessionId, stallId: id }),
  );
});

const flag = Effect.fn("DelegatedStalls.flag")(function* (
  delegation: Delegation,
  id: string,
  problem: string,
) {
  const { sessionId, projectPath, chatId, spawn } = delegation;
  const title = delegation.todo?.title ?? spawn?.title ?? `Session ${shortId(sessionId)}`;
  if (!delegation.todo)
    yield* todos.ensureSession(
      chatId === CAKE_CHAT_SESSION_ID ? CAKE_CHAT_TODO_SCOPE : projectPath,
      sessionId,
      title,
      "",
    );
  const flagged = yield* todos.surfaceStall({
    sessionId,
    id,
    reason:
      `Decide what happens with “${title.slice(0, 200)}”. Its session stopped with no next step, and ${problem}.`.slice(
        0,
        512,
      ),
  });
  yield* Effect.logInfo("Delegated session still has no next step").pipe(
    Effect.annotateLogs({ sessionId, stallId: id, flagged }),
  );
});

/** One continuous stretch without a next step. */
interface Watch {
  /** Undefined while the owner works or its wake is on the way. */
  readonly since: number | undefined;
  readonly eventAt: number | undefined;
  readonly todoId: string | undefined;
  readonly last?: LastMessage;
  readonly failures?: number;
  /** Nothing is left to do about it. */
  readonly settled?: boolean;
}

/**
 * Looks at every open delegated session once, and returns when to look again even if nothing
 * changes. Only metadata is read, until a session was idle for the whole grace period; then its
 * last message is read once.
 */
function makeReconciler() {
  const watches = new Map<string, Watch>();

  const act = Effect.fn("DelegatedStalls.act")(function* (delegation: Delegation, watch: Watch) {
    const { sessionId } = delegation;
    const settled = { ...watch, settled: true };
    // Whoever closed the to-do is done with its sessions.
    if (!delegation.todo && (yield* todos.ofSession(sessionId))?.state === "done") return settled;
    const location = yield* findLocation({ sessionId }).pipe(
      Effect.catchIf(
        (error) => error.missing === true,
        () => Effect.succeed(undefined),
      ),
    );
    if (
      !location ||
      (yield* resolutionNamespace(sessionId, archiveLocation(location))) !== "active"
    )
      return settled;
    const last = watch.last ?? (yield* lastMessage(sessionId, location));
    // Reading took time. Whatever began meanwhile wins, and starts a new stretch.
    const facts = yield* gather();
    const current = facts.delegations.find((item) => item.sessionId === sessionId);
    if (!current || nextStep(current, facts) || facts.live.get(current.chatId)?.working)
      return undefined;
    const owner = current.chatId === CAKE_CHAT_SESSION_ID ? "Cake Chat" : "Project Chat";
    const stop = queueStop(current, facts);
    if (stop) {
      yield* flag(
        current,
        stallId(sessionId, `${last.newest} ${stop.noticeId}`),
        `${owner} did not continue it after its merge queue stopped: ${stop.reason}`,
      );
      return settled;
    }
    const hold = landingHoldReason(facts.document, sessionId);
    // Its owner may have heard of the same message before it set the hold.
    const id = stallId(sessionId, hold === undefined ? last.newest : `${last.newest} ${hold}`);
    if (facts.document.completionInbox?.some((item) => item.id === id)) {
      yield* flag(
        current,
        id,
        hold === undefined
          ? `${owner} did not continue it`
          : `${owner} still holds its merge (${hold})`,
      );
      return settled;
    }
    yield* wake(current, facts.document, id, last);
    return { ...watch, since: undefined, last };
  });

  /** Without its last message Cake can't tell this stall from the next one, so it wakes nobody. */
  const actOrGiveUp = Effect.fn("DelegatedStalls.actOrGiveUp")(function* (
    delegation: Delegation,
    watch: Watch,
  ) {
    return yield* act(delegation, watch).pipe(
      Effect.timeout("10 seconds"),
      Effect.catch((error) =>
        Effect.gen(function* () {
          const { sessionId } = delegation;
          const failures = (watch.failures ?? 0) + 1;
          yield* Effect.logWarning("Could not look after an idle delegated session", error).pipe(
            Effect.annotateLogs({ sessionId, failures }),
          );
          if (failures < MAX_FAILURES) return { ...watch, since: undefined, failures };
          yield* flag(delegation, stallId(sessionId, "unreadable"), "Cake could not read it").pipe(
            Effect.catch((cause) =>
              Effect.logError("Could not put a stalled session in Needs attention", cause),
            ),
          );
          return { ...watch, settled: true };
        }),
      ),
    );
  });

  return Effect.fn("DelegatedStalls.reconcile")(function* () {
    const storage = yield* SessionFamilyStorage;
    const facts = yield* gather();
    const now = yield* Clock.currentTimeMillis;
    let next: number | undefined;
    const lookAt = (time: number) => {
      next = Math.min(next ?? Infinity, time);
    };
    const present = new Set(facts.delegations.map(({ sessionId }) => sessionId));
    for (const id of watches.keys()) if (!present.has(id)) watches.delete(id);
    const waiting = new Map(
      facts.document.coordinatorDigest?.flatMap((item) =>
        item.id.startsWith(STALL_PREFIX) ? [[item.sessionId, item] as const] : [],
      ),
    );
    // The owner is not told of a stall that is over, or of a session that is not its own any more.
    const over = [...waiting].flatMap(([sessionId, { id, coordinatorSessionId }]) => {
      const delegation = facts.delegations.find((item) => item.sessionId === sessionId);
      return !delegation ||
        delegation.chatId !== coordinatorSessionId ||
        nextStep(delegation, facts)
        ? [id]
        : [];
    });
    if (over.length) yield* storage.removeDigest(over);

    for (const delegation of facts.delegations) {
      const { sessionId, chatId, todo } = delegation;
      if (nextStep(delegation, facts)) {
        watches.delete(sessionId);
        continue;
      }
      const eventAt = facts.live.get(sessionId)?.lastEventAt;
      const before = watches.get(sessionId);
      let watch: Watch =
        before && before.eventAt === eventAt && before.todoId === todo?.id
          ? before
          : { since: now, eventAt, todoId: todo?.id };
      watches.set(sessionId, watch);
      if (watch.settled) continue;
      const stop = queueStop(delegation, facts);
      const queued = stop
        ? facts.document.coordinatorDigest?.find((item) => item.id === stop.noticeId)
        : waiting.get(sessionId);
      const overdueAt = queued && Date.parse(queued.reportedAt) + STALL_WAKE_LIMIT_MS;
      if (facts.live.get(chatId)?.working || (overdueAt !== undefined && now < overdueAt)) {
        // The owner may be about to give the session a next step. Its idle time starts after that.
        watches.set(sessionId, { ...watch, since: undefined });
        if (overdueAt !== undefined && now < overdueAt) lookAt(overdueAt);
        continue;
      }
      const since = watch.since ?? now;
      watch = { ...watch, since };
      if (now >= since + STALL_GRACE_MS)
        watch = (yield* actOrGiveUp(delegation, watch)) ?? {
          since: undefined,
          eventAt,
          todoId: todo?.id,
        };
      watches.set(sessionId, watch);
      if (!watch.settled) lookAt((watch.since ?? now) + STALL_GRACE_MS);
    }
    return next;
  });
}

/** The session's answer to a request, if the requester already has it as another request's result. */
const deliveredAnswer = Effect.fn("DelegatedStalls.deliveredAnswer")(
  function* (turn: FamilyTurn, document: SessionFamilyDocument) {
    const { sessionId, senderSessionId, requestMessageId } = turn;
    const location = yield* findLocation({ sessionId });
    const { newest, text, ref } = yield* lastMessage(sessionId, location);
    return text !== undefined &&
      ref === messageReference(sessionId, newest) &&
      document.completionInbox?.some(
        (item) =>
          item.sessionId === sessionId &&
          item.coordinatorSessionId === senderSessionId &&
          item.resultMessageRef === ref,
      ) &&
      // A request that it never read has no answer yet.
      (yield* hasRead(sessionId, location, requestMessageId))
      ? { text, resultMessageRef: ref }
      : undefined;
  },
  Effect.timeout("10 seconds"),
  // The requester must hear of the session even if it cannot be read.
  Effect.catch((error) =>
    Effect.logDebug("Could not look for a delivered answer", error).pipe(Effect.as(undefined)),
  ),
);

/**
 * A session that lost its agent, or that Cake could not resume, never settles its turns. After the
 * grace period they fail, so that whoever waits for them hears of it through normal delivery.
 */
function makeDeadTurns() {
  const since = new Map<string, number>();
  return Effect.fn("DelegatedStalls.settleDeadTurns")(function* () {
    const storage = yield* SessionFamilyStorage;
    const document = yield* storage.state();
    const open = document.turns.filter(
      (turn) =>
        !turn.outcome &&
        !turn.reported &&
        !isPermanentChatId(turn.sessionId) &&
        !document.pendingWithdrawals?.includes(turn.sessionId),
    );
    const openIds = new Set(open.map(({ turnId }) => turnId));
    for (const id of since.keys()) if (!openIds.has(id)) since.delete(id);
    if (!open.length) return undefined;
    const { live, busy } = yield* gather();
    const recovery = yield* Effect.serviceOption(RuntimeRecoveryStorage);
    const now = yield* Clock.currentTimeMillis;
    let next: number | undefined;
    for (const [sessionId, turns] of Map.groupBy(open, (turn) => turn.sessionId)) {
      const saved =
        busy.has(sessionId) || Option.isNone(recovery)
          ? undefined
          : yield* recovery.value.get(sessionId);
      // A queue that the user paused still waits for the user.
      const dead =
        !busy.has(sessionId) &&
        saved?.state !== "stopped" &&
        (saved?.state === "blocked" || !live.has(sessionId));
      if (!dead) {
        for (const { turnId } of turns) since.delete(turnId);
        continue;
      }
      const failed: string[] = [];
      const answered = new Set<string>();
      for (const turn of turns) {
        const { turnId } = turn;
        const from = since.get(turnId) ?? now;
        since.set(turnId, from);
        if (now < from + STALL_GRACE_MS) {
          next = Math.min(next ?? Infinity, from + STALL_GRACE_MS);
          continue;
        }
        const answer = yield* deliveredAnswer(turn, document);
        if (!answer) {
          failed.push(turnId);
          continue;
        }
        // Delivery drops a result that the requester already has.
        yield* storage.settleTurn(turnId, "complete", { outcome: "result", ...answer });
        answered.add(turnId);
      }
      // Its saved input would block the finished session again at every start.
      if (answered.size && saved && Option.isSome(recovery)) {
        const inputs = saved.inputs.filter(({ turnId }) => !answered.has(turnId));
        yield* recovery.value.update(
          inputs.length
            ? { ...saved, inputs }
            : { ...Struct.omit(saved, ["issue"]), state: "complete", inputs },
        );
      }
      for (const turnId of failed) {
        yield* storage.settleTurn(
          turnId,
          "failed",
          {
            outcome: "failed",
            text: saved?.issue
              ? `Cake could not go on with the session: ${saved.issue}`
              : "The session lost its agent before it finished. Send it a message to continue.",
          },
          undefined,
          undefined,
          // The session ended once, so each requester gets one report for all of its requests.
          failed.length > 1 ? failed : undefined,
        );
        yield* Effect.logWarning("A session can't finish its turn; telling its requester").pipe(
          Effect.annotateLogs({ sessionId, turnId }),
        );
      }
    }
    return next;
  });
}

/** Looks when something changed, and when a grace period ends. Never on a schedule. */
export const runWorker = Effect.gen(function* () {
  const application = yield* ApplicationState;
  const landing = yield* WorktreeLandingCoordinator;
  const changed = yield* Queue.sliding<void>(1);
  const wakeUp = () => Queue.offer(changed, undefined);
  yield* Effect.all(
    [
      Stream.runForEach(yield* runningWorkChanges(), wakeUp),
      Stream.runForEach((yield* SessionFamilyStorage).changes(), wakeUp),
      Stream.runForEach(application.changes(), wakeUp),
      Stream.runForEach((yield* ScheduledMessages).changes(), wakeUp),
      Stream.runForEach(SubscriptionRef.changes(landing.state), wakeUp),
    ],
    { concurrency: "unbounded", discard: true },
  ).pipe(Effect.forkScoped);
  const reconcile = makeReconciler();
  const settleDeadTurns = makeDeadTurns();
  while (true) {
    const next = yield* Effect.gen(function* () {
      const dead = yield* settleDeadTurns();
      const stalled = yield* reconcile();
      return dead === undefined || stalled === undefined
        ? (dead ?? stalled)
        : Math.min(dead, stalled);
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("Delegated stall pass failed", cause).pipe(
          Effect.andThen(Clock.currentTimeMillis),
          Effect.map((now) => now + STALL_GRACE_MS),
        ),
      ),
    );
    const now = yield* Clock.currentTimeMillis;
    yield* Queue.take(changed).pipe(
      next === undefined ? (take) => take : Effect.timeoutOption(Math.max(0, next - now)),
    );
    // One turn changes many of these at once.
    yield* Effect.sleep("1 second");
  }
}).pipe(Effect.scoped);
