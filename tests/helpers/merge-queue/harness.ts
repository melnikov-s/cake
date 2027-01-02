import {
  type Cause,
  Clock,
  type Context,
  Deferred,
  Effect,
  FileSystem,
  Latch,
  Layer,
  Path,
  Stream,
  SubscriptionRef,
} from "effect";
import { onTestFinished } from "vitest";
import type { SessionFamilyStorageError } from "../../../src/contracts/storage/session-family-storage-errors";
import type { ManagedWorktreeError } from "../../../src/contracts/worktrees/managed-worktrees-errors";
import type { WorktreeLandingError } from "../../../src/contracts/worktrees/worktree-landing-data";
import {
  defaultApplicationState,
  defaultProjectSettings,
  type MergeBatchStart,
  type ProjectSettings,
} from "../../../src/contracts/application/application-data";
import { emptyProjectTodos } from "../../../src/contracts/projects/project-todos";
import type { AutoMergeRequest, MergeQueue } from "../../../src/contracts/worktrees/auto-merge";
import type {
  InspectMergeQueueInput,
  MergeNowInput,
  ReviewedSession,
  StartMergeBatchInput,
} from "../../../src/contracts/worktrees/merge-manager";
import type {
  MergeBatchRecord,
  MergeCheckRun,
} from "../../../src/contracts/worktrees/merge-queue-history";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { setProjectSettings } from "../../../src/domain/projects/projects";
import * as autoMerge from "../../../src/domain/worktrees/autoMerge";
import { initialize } from "../../../src/domain/worktrees/autoMergeReadiness";
import * as fastTrack from "../../../src/domain/worktrees/fastTrack";
import * as mergeBatchHistory from "../../../src/domain/worktrees/mergeBatchHistory";
import * as mergeManager from "../../../src/domain/worktrees/mergeManager";
import * as mergeQueue from "../../../src/domain/worktrees/mergeQueue";
import * as mergeQueueEntry from "../../../src/domain/worktrees/mergeQueueEntry";
import * as decisions from "../../../src/domain/worktrees/mergeQueueDecisions";
import { sessionLandings } from "../../../src/domain/worktrees/sessionLandings";
import { createCheckout } from "../../../src/domain/worktrees/worktreeCreation";
import * as worktreeLandings from "../../../src/domain/worktrees/worktreeLandings";
import * as worktreeMerges from "../../../src/domain/worktrees/worktreeMerges";
import { ProjectSessionConfiguration } from "../../../src/services/project-sessions/ProjectSessionConfiguration";
import {
  makeMergeQueueStorageLive,
  MergeQueueStorage,
} from "../../../src/services/storage/MergeQueueStorage";
import { SessionBindingStorage } from "../../../src/services/storage/SessionBindingStorage";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import { ManagedWorktrees } from "../../../src/services/worktrees/ManagedWorktrees";
import {
  WorktreeLandingAgent,
  WorktreeLandingAgentError,
  type TurnOutcome,
} from "../../../src/services/worktrees/WorktreeLandingAgent";
import { WorktreeLandingCompletion } from "../../../src/services/worktrees/WorktreeLandingCompletion";
import {
  WorktreeLandingCoordinator,
  WorktreeLandingCoordinatorLive,
} from "../../../src/services/worktrees/WorktreeLandingCoordinator";
import { familyStorageHarness } from "../../app/helpers/familyStorageHarness";
import { fakeApplicationState } from "../fakes/applicationState";
import { fakeCakeSessionRuntimes } from "../fakes/cakeSessionRuntimes";
import { fakeClientEvents } from "../fakes/clientEvents";
import { fakeProjectAccess } from "../fakes/projectAccess";
import { fakeRendererRequestCoordinator } from "../fakes/rendererRequestCoordinator";
import { fakeSessionArchiveStorage } from "../fakes/sessionArchiveStorage";

export const minute = 60_000;
/** How long a test waits between two looks at the queue. */
const LOOK_MS = 50;
export type QueueServices = Effect.Services<
  ReturnType<
    | typeof autoMerge.runPass
    | typeof mergeQueue.runPass
    | typeof setProjectSettings
    | typeof worktreeMerges.merge
  >
>;
type QueueError =
  | ManagedWorktreeError
  | SessionFamilyStorageError
  | WorktreeLandingError
  | Effect.Error<ReturnType<typeof setProjectSettings>>;
/** Something that happens at one moment of the queue's work. */
export type Act = Effect.Effect<unknown, QueueError, QueueServices>;

/** Where the queue of a test works: a repository of plain data, or a real one. */
export interface MergeQueueSite {
  readonly root: string;
  readonly projects: ReadonlyArray<string>;
  readonly checkCommand: string;
  /** A path of Cake's own files. */
  readonly at: (name: string) => string;
  /** Starts Cake on what an earlier start left behind. */
  readonly run: <A, E>(
    effect: Effect.Effect<A, E, ManagedWorktrees>,
    /** What the test wants to happen at a moment, with the services of the queue. */
    acting: (act: Act) => Effect.Effect<void, QueueError>,
  ) => Promise<A>;
  readonly files: Layer.Layer<FileSystem.FileSystem | Path.Path>;
  readonly commit: (
    message: string,
    changes: Readonly<Record<string, string>>,
    checkout: string,
  ) => string;
  readonly head: (checkout: string) => string;
  /** The work of the queue goes on until it waits for something, and this much time passes. */
  readonly wait: (millis: number) => Effect.Effect<void>;
}

/** The sessions, settings and records of a Cake with one merge queue. */
export function makeMergeQueueHarness(
  { root, projects, checkCommand, at, ...site }: MergeQueueSite,
  settings: Partial<ProjectSettings> = {},
) {
  let application: ReturnType<typeof defaultApplicationState> = {
    ...defaultApplicationState(),
    projects: projects.map((path) => ({
      path,
      name: path,
      addedAt: "2026-01-01T00:00:00.000Z",
      lastOpenedAt: "2026-01-01T00:00:00.000Z",
      autoMergeEnabled: true,
      settings: {
        ...defaultProjectSettings(),
        mergeCheckCommand: checkCommand,
        ...settings,
      },
    })),
  };
  const families = familyStorageHarness();
  const prompts: Array<{ readonly sessionId: string; readonly text: string }> = [];
  /** Sessions whose merge the user was told of. */
  const announced: string[] = [];
  const during: {
    /** Before Cake saves a change of the settings. */
    saving?: Act;
    /** What a session does with a prompt before its turn ends. */
    prompted?: (sessionId: string) => Act;
    /** Before a session is resolved. A text says why it cannot be. */
    closing?: (
      sessionId: string,
    ) => Effect.Effect<
      string | void,
      SessionFamilyStorageError | ManagedWorktreeError,
      QueueServices
    >;
  } = {};
  let executing: string[] = [];
  /** Worktrees in which something runs. */
  const busy = new Set<string>();
  const busyObserved = Latch.makeUnsafe();
  /** Sessions that are not open any more. */
  const closed = new Map<string, "resolved" | "missing" | "handed off">();
  const owners = new Map<string, string>();
  /** Sessions that work on something. */
  const active = new Set<string>();
  const waitingForInput = new Set<string>();
  /** The session that Cake starts for a batch whose check failed, and what it does in each turn. */
  const agent: {
    /** Without it, the agent ends each turn without a decision. */
    act?: (
      text: string,
    ) => Effect.Effect<TurnOutcome, QueueError | Cause.NoSuchElementError | void, QueueServices>;
    asked: string[];
    worktree: string;
    /** Whom Cake asked each time. The first session is "agent", the next one "agent-2". */
    asks: string[];
    /** The worktree of each session, in the order in which they started. */
    worktrees: Map<string, string>;
    stopped: string[];
    /** Before a session exists. */
    starting?: Act;
    refuses?: true;
  } = { asked: [], worktree: "", asks: [], worktrees: new Map(), stopped: [] };

  const start = <A, E>(
    use: (cake: Effect.Success<typeof operations>) => Effect.Effect<A, E, QueueServices>,
  ) => {
    let queueServices: Context.Context<QueueServices> | undefined;
    const withQueue = <A, E>(effect: Effect.Effect<A, E, QueueServices>) =>
      Effect.suspend(() =>
        queueServices ? Effect.provideContext(effect, queueServices) : Effect.die("not started"),
      );
    const inQueue = <A, E>(effect: Effect.Effect<A, E, QueueServices>) =>
      withQueue(effect).pipe(Effect.orDie);
    return site.run(
      Effect.gen(function* () {
        const worktrees = yield* ManagedWorktrees;
        const agentIn = (worktree: string) =>
          [...agent.worktrees].find(([, path]) => path === worktree)?.[0];
        const takeTurn = (sessionId: string, text: string) =>
          Effect.suspend(() => {
            agent.asked.push(text);
            agent.asks.push(sessionId);
            return agent.act ? inQueue(agent.act(text)) : Effect.succeed("complete" as const);
          });
        const services = Layer.mergeAll(
          Layer.succeed(ManagedWorktrees, worktrees),
          families.layer,
          makeMergeQueueStorageLive(at("state")).pipe(Layer.provide(site.files)),
          WorktreeLandingCoordinatorLive,
          fakeApplicationState({
            snapshot: () => application,
            transact: (change) =>
              Effect.gen(function* () {
                const next = yield* change(application);
                if (during.saving) yield* inQueue(during.saving);
                application = next;
                return application;
              }),
          }),
          fakeCakeSessionRuntimes({
            executingTurnIds: () => Effect.succeed(executing),
            activeWorkingDirectories: () =>
              Effect.sync(() => {
                if (busy.size) busyObserved.openUnsafe();
                return [...busy];
              }),
            liveSessions: () =>
              Effect.sync(() =>
                [...owners].map(([workingDirectory, sessionId]) => ({
                  sessionId,
                  workingDirectory,
                  working: active.has(sessionId),
                  lastEventAt: 0,
                })),
              ),
          }),
          fakeClientEvents({
            sendTo: (_connectionId, event) => {
              if (event.type === "auto-merge-landed") announced.push(event.sessionId);
              return true;
            },
          }),
          fakeRendererRequestCoordinator({
            connectionForSession: () => Effect.succeed(1),
            pendingUserInputs: () =>
              Effect.sync(() =>
                [...waitingForInput].map((sessionId) => ({ sessionId, reason: "Question" })),
              ),
          }),
          fakeProjectAccess({ isAllowed: () => Effect.succeed(true) }),
          Layer.succeed(ProjectSessionConfiguration, {
            agentDirectory: at("agent"),
            sessionDirectory: at("sessions"),
            resolvedSessionDirectory: at("resolved-sessions"),
          }),
          fakeSessionArchiveStorage({
            locate: (sessionId) =>
              Effect.sync(() => (closed.get(sessionId) === "resolved" ? "resolved" : "active")),
            locateAcross: (sessionId, candidates) =>
              Effect.sync(() =>
                closed.get(sessionId) === "missing" ? [] : candidates.slice(0, 1),
              ),
          }),
          Layer.mock(SessionBindingStorage, {
            list: () =>
              Effect.sync(() =>
                [...closed].flatMap(([sessionId, how]) =>
                  how === "handed off"
                    ? [
                        {
                          sessionId: `${sessionId}-next`,
                          handoffFrom: sessionId,
                          integration: "claude-code",
                          nativeRef: `${sessionId}-next`,
                          workingDirectory: root,
                          sessionDirectory: at("sessions"),
                          createdAt: 0,
                        },
                      ]
                    : [],
                ),
              ),
            withAdmission: (_sessionId, _mode, effect) => effect,
          }),
          Layer.mock(WorktreeLandingAgent, {
            promptAndWait: (prompt) =>
              Effect.suspend(() => {
                if (agent.worktrees.has(prompt.sessionId))
                  return takeTurn(prompt.sessionId, prompt.text);
                prompts.push(prompt);
                const turn = during.prompted?.(prompt.sessionId) ?? Effect.void;
                return inQueue(turn).pipe(Effect.as("complete" as const));
              }),
            promptContext: () =>
              Effect.succeed({
                estimatedTokens: 120_000,
                cacheWarm: true,
                cacheRemainingMs: 40 * 60_000,
                canToolPrune: true,
              }),
            startSession: ({ projectPath, text, beforeTurn }) =>
              Effect.gen(function* () {
                if (agent.starting) yield* inQueue(agent.starting);
                const { worktreePath } = yield* inQueue(createCheckout(projectPath));
                const count = agent.worktrees.size + 1;
                const sessionId = count === 1 ? "agent" : `agent-${count}`;
                agent.worktree = worktreePath;
                closed.delete(sessionId);
                agent.worktrees.set(sessionId, worktreePath);
                yield* beforeTurn({ sessionId, workingDirectory: worktreePath });
                if (agent.refuses)
                  return yield* new WorktreeLandingAgentError({
                    operation: "startSession",
                    message: "No model is signed in",
                  });
                return {
                  sessionId,
                  workingDirectory: worktreePath,
                  outcome: takeTurn(sessionId, text),
                };
              }),
            stopSession: (sessionId) => Effect.sync(() => void agent.stopped.push(sessionId)),
          }),
          Layer.succeed(WorktreeLandingCompletion, {
            resolveWorkingDirectory: Effect.fn("resolveWorkingDirectory")(
              function* (workingDirectory) {
                const agentId = agentIn(workingDirectory);
                const sessionId = agentId ?? owners.get(workingDirectory) ?? "";
                const message =
                  agentId || !during.closing
                    ? undefined
                    : yield* inQueue(during.closing(sessionId));
                const cleanup = worktrees.cleanupResolved(workingDirectory, { lifecycle: {} });
                if (agentId) {
                  closed.set(agentId, "resolved");
                  // It is resolved also if its folder has to stay.
                  yield* Effect.ignore(cleanup);
                } else if (!message) yield* Effect.orDie(cleanup);
                return {
                  projectPath: root,
                  workingDirectory,
                  resolvedSessionIds: message ? [] : [sessionId],
                  failures: message ? [{ sessionIds: [sessionId], message }] : [],
                  cleanupFailures: [],
                };
              },
            ),
          }),
        );
        return yield* Effect.gen(function* () {
          queueServices = yield* Effect.context<QueueServices>();
          yield* initialize();
          return yield* use(yield* operations);
        }).pipe(Effect.provide(services));
      }),
      (act) => withQueue(act).pipe(Effect.asVoid),
    );
  };
  const operations = Effect.gen(function* () {
    const storage = yield* SessionFamilyStorage;
    const coordinator = yield* WorktreeLandingCoordinator;
    const state = SubscriptionRef.get(coordinator.state);
    const { records } = yield* ManagedWorktrees;
    const queueStorage = yield* MergeQueueStorage;
    const user = { by: "user" as const, projectPath: projects[0] ?? root };
    const request = (sessionId: string) =>
      storage
        .state()
        .pipe(
          Effect.map((document) =>
            document.autoMergeRequests?.findLast((item) => item.sessionId === sessionId),
          ),
        );
    /** A session with a worktree of its own, which works on something. */
    const startWorker = Effect.fn("startWorker")(function* (
      sessionId: string,
      project = projects[0] ?? root,
    ) {
      const record = yield* createCheckout(project);
      owners.set(record.worktreePath, sessionId);
      active.add(sessionId);
      yield* storage.registerPurpose({
        sessionId,
        projectPath: project,
        purpose: "delegated",
        createdPurpose: "delegated",
      });
      yield* storage.registerSpawn({
        sessionId,
        projectPath: project,
        workingDirectory: record.worktreePath,
        title: `${sessionId} work`,
        requester: {
          sessionId: projectChatSessionId(project),
          title: "Project Chat",
          kind: "cake-chat",
        },
        reportDelivered: true,
        resultDelivery: "notification",
        handoffSettled: true,
      });
      return record;
    });
    /** One look at the queue, which then works on for as long as it can without waiting. */
    const pass = Effect.gen(function* () {
      yield* autoMerge.runPass();
      yield* mergeQueue.runPass();
      const queue = (yield* state).mergeQueues?.[0];
      yield* site.wait(0);
      return queue;
    });
    return {
      storage,
      startWorker,
      records,
      request,
      pass,
      wait: site.wait,
      startNow: mergeQueue.startNow(projects[0] ?? root),
      /** What Project Chat can do about a queue that stopped. */
      restart: Effect.suspend(() => mergeQueue.restart(projects[0] ?? root)),
      /** The notices of stopped queues that wait for the next turn of a Project Chat. */
      notices: storage
        .state()
        .pipe(
          Effect.map(({ coordinatorDigest = [] }) =>
            coordinatorDigest.filter(({ id }) => id.startsWith("merge-queue:")),
          ),
        ),
      /** Project Chat had its turn with everything that waited for it. */
      deliver: storage
        .state()
        .pipe(
          Effect.flatMap(({ coordinatorDigest = [] }) =>
            storage.removeDigest(coordinatorDigest.map(({ id }) => id)),
          ),
        ),
      /** How finished work stands, as the to-do that links its session tells. */
      landing: Effect.fn("landing")(function* (sessionId: string) {
        const todo = {
          id: "00000000-0000-4000-8000-000000000001",
          title: "Task",
          description: "",
          status: "",
          state: "open" as const,
          revision: 0,
          associations: [{ kind: "session" as const, sessionId, title: "Work" }],
        };
        application = {
          ...application,
          projects: application.projects.map((item) => ({
            ...item,
            todos: { ...emptyProjectTodos(), items: [todo] },
          })),
        };
        const [landing] = yield* sessionLandings();
        return landing?.state;
      }),
      stuck: state.pipe(Effect.map(({ stoppedWork }) => [...(stoppedWork?.keys() ?? [])])),
      /** What the user does in Project settings. */
      choose: (sessionId: string | null) => mergeManager.assign(projects[0] ?? root, sessionId),
      save: (changes: Partial<ProjectSettings>) =>
        setProjectSettings(1, {
          path: projects[0] ?? root,
          settings: {
            ...defaultProjectSettings(),
            ...application.projects[0]?.settings,
            ...changes,
          },
        }),
      /** What the user switches in the queue's settings. */
      startBatches: (mergeBatchStart: MergeBatchStart, path = projects[0] ?? root) =>
        setProjectSettings(1, {
          path,
          settings: {
            ...defaultProjectSettings(),
            ...application.projects.find((item) => item.path === path)?.settings,
            mergeBatchStart,
          },
        }),
      /** The ordinary merge of one worktree: an agent's tool, and the user's button. */
      agentMerge: (sessionId: string, workspacePath: string) =>
        worktreeMerges.merge({ sessionId, workspacePath, callerSessionId: sessionId }),
      userMerge: (sessionId: string, workspacePath: string) =>
        worktreeLandings.start({
          startedByUser: true,
          operationId: `user-${sessionId}`,
          workspacePath,
          sessionId,
          strategy: "preserve",
          allowDirtyTarget: false,
          commitBeforeLanding: true,
        }),
      phases: (workspacePath: string) =>
        SubscriptionRef.changes(coordinator.state).pipe(
          Stream.map(({ operations }) => operations.get(workspacePath)),
        ),
      operation: (workspacePath: string) =>
        state.pipe(Effect.map(({ operations }) => operations.get(workspacePath))),
      /** What the user does in the Merge queue view. */
      user: {
        start: (...sessions: ReviewedSession[]) => decisions.startBatch(user, { sessions }),
        add: (batchId: string, ...sessions: ReviewedSession[]) =>
          decisions.addToBatch(user, { batchId, sessions }),
        stop: decisions.stopBatch(user),
        mergeNow: (input: MergeNowInput) => decisions.mergeNow(user, input),
        hold: (sessionIds: string[], held: boolean, reason?: string) =>
          decisions.holdWork(user, { sessionIds, held, ...(reason ? { reason } : null) }),
        fastTrack: (sessionId: string, enabled: boolean, confirmed?: true) =>
          fastTrack.chooseAsUser({ sessionId, enabled, ...(confirmed ? { confirmed } : null) }),
        sendBack: (note: string, ...sessions: ReviewedSession[]) =>
          decisions.returnWork(user, { sessions, note }),
      },
      reviewed: (sessionId: string) =>
        request(sessionId).pipe(Effect.map((item) => ({ sessionId, commit: item?.commit ?? "" }))),
      /** Newest first. */
      batchChanges: SubscriptionRef.changes(queueStorage.state),
      batches: SubscriptionRef.get(queueStorage.state).pipe(Effect.map(({ batches }) => batches)),
      /** What merged without the queue, newest first. */
      outside: SubscriptionRef.get(queueStorage.state).pipe(Effect.map(({ outside }) => outside)),
      paused: SubscriptionRef.get(queueStorage.state).pipe(Effect.map(({ paused }) => paused)),
      /** What the view gets for one step while it is open. It ends with the step. */
      output: (run: MergeCheckRun, step = 0) =>
        mergeBatchHistory
          .observeOutput({ checkId: run.id, step })
          .pipe(Stream.provideService(MergeQueueStorage, queueStorage), Stream.provide(site.files)),
      earlierOutput: (run: MergeCheckRun, step: number, before: number) =>
        mergeBatchHistory
          .readOutput({ checkId: run.id, step }, before)
          .pipe(Effect.provide(site.files)),
      work: state.pipe(Effect.map(({ mergeQueueWork }) => mergeQueueWork?.[0])),
      /** The tools of one session, as `projectSessionRuntime` binds them. */
      as: (sessionId: string, projectPath = projects[0] ?? root) => {
        const caller = { sessionId, projectPath };
        const decide = <A, E, R>(
          act: (decider: decisions.MergeQueueDecider) => Effect.Effect<A, E, R>,
        ) => Effect.flatMap(mergeManager.deciderOf(caller), act);
        return {
          inspect: mergeManager.inspect(caller),
          inspectBatches: (input: InspectMergeQueueInput) => mergeManager.inspect(caller, input),
          add: (batchId: string, ...sessions: ReviewedSession[]) =>
            decide((decider) => decisions.addToBatch(decider, { batchId, sessions })),
          diagnose: (command: string, ...sessions: ReviewedSession[]) =>
            decide((decider) => decisions.runCommand(decider, { command, sessions })),
          repair: (target: string, patch: string, ...sessions: ReviewedSession[]) =>
            decide((decider) =>
              decisions.startBatch(decider, {
                sessions,
                repair: { target, patch, reason: "Fix the combination" },
              }),
            ),
          start: (...sessions: ReviewedSession[]) =>
            decide((decider) => decisions.startBatch(decider, { sessions })),
          /** How the agent of a batch lets it go on. */
          goOn: (input: StartMergeBatchInput) =>
            decide((decider) => decisions.startBatch(decider, input)),
          correct: (reviewed: ReviewedSession, note: string) =>
            decide((decider) => decisions.returnWork(decider, { sessions: [reviewed], note })),
          reject: (reviewed: ReviewedSession, reason: string) =>
            decide((decider) => decisions.rejectWork(decider, { ...reviewed, reason })),
          hold: (sessionIds: string[], held: boolean, reason?: string) =>
            decide((decider) =>
              decisions.holdWork(decider, { sessionIds, held, ...(reason ? { reason } : null) }),
            ),
          stop: decide((decider) => decisions.stopBatch(decider)),
          mergeNow: (input: MergeNowInput) =>
            decide((decider) => decisions.mergeNow(decider, input)),
          /** How the agent of a batch says that the target alone fails in this run. */
          pause: (targetRun: string, reason = "It fails without the batch") =>
            decide((decider) => decisions.stopBatch(decider, { reason, targetRun })),
          giveUp: (reason?: string) =>
            decide((decider) => decisions.stopBatch(decider, reason ? { reason } : {})),
          setBatchStart: (start: MergeBatchStart) =>
            decide((decider) => decisions.setBatchStart(decider, start)),
          assignRepair: (repairing: string) =>
            decide((decider) => decisions.assignRepair(decider, repairing)),
        };
      },
      /** Finished work of a session that joined the queue this many minutes ago. */
      join: Effect.fn("join")(function* (
        sessionId: string,
        files: Readonly<Record<string, string>>,
        {
          minutesAgo = 60,
          project = projects[0] ?? root,
          queued = true,
          needsQueueCheck = false,
        }: {
          minutesAgo?: number;
          project?: string;
          queued?: boolean;
          needsQueueCheck?: boolean;
        } = {},
      ) {
        const known = [...owners].find(([, owner]) => owner === sessionId)?.[0];
        const { worktreePath, checkoutPath } =
          (yield* records()).find((item) => item.worktreePath === known) ??
          (yield* startWorker(sessionId, project));
        active.delete(sessionId);
        const commit = site.commit(`Work of ${sessionId}`, files, checkoutPath ?? worktreePath);
        const { autoMergeProjects, autoMergeRunId = "" } = yield* state;
        const declaration: AutoMergeRequest = {
          id: `turn-${sessionId}`,
          sessionId,
          projectPath: project,
          workspacePath: worktreePath,
          coordinatorSessionId: projectChatSessionId(project),
          commit,
          runId: autoMergeRunId,
          epoch: autoMergeProjects?.find((item) => item.projectPath === project)?.epoch ?? "",
          state: "ready",
          readyToMerge: true,
          ...(needsQueueCheck ? { needsQueueCheck: true as const } : null),
        };
        yield* storage.recordAutoMerge(
          queued
            ? {
                ...declaration,
                queuedAt: (yield* Clock.currentTimeMillis) - minutesAgo * minute,
              }
            : declaration,
        );
        return worktreePath;
      }),
      /** One of My sessions with committed work, which its agent does not declare. */
      own: Effect.fn("own")(function* (
        sessionId: string,
        files: Readonly<Record<string, string>>,
        project = projects[0] ?? root,
      ) {
        const { worktreePath, checkoutPath } = yield* createCheckout(project);
        owners.set(worktreePath, sessionId);
        site.commit(`Work of ${sessionId}`, files, checkoutPath ?? worktreePath);
        return worktreePath;
      }),
      /** The button in the session. */
      addToQueue: (sessionId: string, workspacePath: string) =>
        mergeQueueEntry.add({ sessionId, workspacePath, title: `${sessionId} title` }),
      takeOut: (sessionId: string, workspacePath: string) =>
        mergeQueueEntry.takeOut({ sessionId, workspacePath }),
      mergeInstead: (sessionId: string, workspacePath: string) =>
        mergeQueueEntry.takeOutForDirectMerge({ sessionId, workspacePath }),
      /** Declares the current commit of a session's worktree in place of the one it joined with. */
      redeclare: Effect.fn("redeclare")(function* (sessionId: string) {
        const current = yield* request(sessionId);
        if (!current) throw new Error(`${sessionId} did not join`);
        yield* storage.updateAutoMerge(current.id, "canceled", "", undefined, undefined, false);
        yield* storage.recordAutoMerge({
          ...current,
          id: `${current.id}-again`,
          commit: site.head(current.workspacePath),
        });
      }),
      /** Runs the queue until it looks like this. */
      until: Effect.fn("until")(function* <E = never>(
        done: (queue: MergeQueue | undefined) => boolean | Effect.Effect<boolean, E>,
      ) {
        for (let attempt = 0; attempt < 400; attempt += 1) {
          const queue = yield* pass;
          const result = done(queue);
          if (typeof result === "boolean" ? result : yield* result) return queue;
          yield* site.wait(LOOK_MS);
        }
        throw new Error(
          `The queue did not get there: ${JSON.stringify([(yield* state).mergeQueues, (yield* storage.state()).autoMergeRequests], undefined, 2)}`,
        );
      }),
    };
  });
  return {
    root,
    at,
    projects,
    start,
    prompts,
    announced,
    during,
    closed,
    agent,
    active,
    owners,
    waitingForInput,
    busy,
    busyObserved: busyObserved.await,
    executing: (turnIds: string[]) => {
      executing = turnIds;
    },
    configure: (changes: Partial<ProjectSettings>) => {
      application = {
        ...application,
        projects: application.projects.map((item) => ({
          ...item,
          settings: { ...defaultProjectSettings(), ...item.settings, ...changes },
        })),
      };
    },
    /** Whom the user chose to decide what merges. */
    manage: (sessionId: string | undefined, path = projects[0]) => {
      application = {
        ...application,
        projects: application.projects.map((item) => {
          if (item.path !== path) return item;
          const { mergeManagerSessionId: _previous, ...project } = item;
          return sessionId ? { ...project, mergeManagerSessionId: sessionId } : project;
        }),
      };
    },
    autoMerge: (enabled: boolean) => {
      application = {
        ...application,
        projects: application.projects.map((item) => ({ ...item, autoMergeEnabled: enabled })),
      };
    },
  };
}

/** Holds something until the test lets it go on, and tells when it got there. */
export function gate() {
  const reached = Deferred.makeUnsafe<void>();
  const opened = Latch.makeUnsafe();
  // A failed test must not leave Cake waiting.
  onTestFinished(() => void opened.openUnsafe());
  return {
    reached: Deferred.await(reached),
    open: () => void opened.openUnsafe(),
    wait: Deferred.succeed(reached, undefined).pipe(Effect.andThen(opened.await)),
  };
}
export const settled = (queue: MergeQueue | undefined) => queue === undefined;
export const isLanded = (request: AutoMergeRequest | undefined) => request?.state === "landed";
export const isStopped = (queue: MergeQueue | undefined) => queue?.stopped === "user";
/** What Project Chat shows to the user about each stop, in paragraphs. */
export const messages = <E>(cake: {
  readonly notices: Effect.Effect<
    ReadonlyArray<{ readonly autoMergeOutcome?: { readonly message: string } }>,
    E
  >;
}) =>
  cake.notices.pipe(
    Effect.map((notices) =>
      notices.map(({ autoMergeOutcome }) => autoMergeOutcome?.message.split("\n\n")),
    ),
  );
type Batches = { readonly batches: Effect.Effect<ReadonlyArray<MergeBatchRecord>> };
/** What the last batch checked last. */
export const lastCheck = Effect.fn("lastCheck")(function* (cake: Batches) {
  const check = (yield* cake.batches)[0]?.checks.at(-1);
  if (!check?.commit) throw new Error("Nothing was checked");
  return { ...check, commit: check.commit };
});
/** The batch that runs, as the view names it when the user confirms Merge now. */
export const runningBatch = Effect.fn("runningBatch")(function* (cake: Batches) {
  const batch = (yield* cake.batches).findLast((item) => item.endedAt === undefined);
  if (!batch) throw new Error("No batch runs");
  return { batchId: batch.id };
});
/** Why Cake refused. */
export const why = <A, E extends { readonly message: string }, R>(call: Effect.Effect<A, E, R>) =>
  Effect.flip(Effect.asVoid(call)).pipe(Effect.map((error) => error.message));
/** Joined just now, so the timer does not start by itself. */
export const fresh = { minutesAgo: 0 };
