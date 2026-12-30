import { execFile, execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  Clock,
  type Context,
  Effect,
  Fiber,
  Layer,
  Logger,
  Schedule,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { expect, it, onTestFinished, vi } from "vitest";
import {
  defaultApplicationState,
  defaultProjectSettings,
  type ProjectSettings,
} from "../../src/contracts/application/application-data";
import { emptyProjectTodos } from "../../src/contracts/projects/project-todos";
import {
  withdrawnByResolution,
  type AutoMergeRequest,
  type MergeBatchStart,
  type MergeQueue,
} from "../../src/contracts/worktrees/auto-merge";
import {
  ManagedMergeQueue,
  type MergeNowInput,
  type ReviewedSession,
  type StartMergeBatchInput,
} from "../../src/contracts/worktrees/merge-manager";
import {
  logPathOf,
  MERGE_HISTORY_LIMIT,
  type MergeBatchRecord,
  type MergeCheckOutput,
  type MergeCheckRun,
} from "../../src/contracts/worktrees/merge-queue-history";
import { projectChatSessionId } from "../../src/domain/cake-chats/cakeChatLocations";
import * as autoMerge from "../../src/domain/worktrees/autoMerge";
import { initialize, report, setEnabled } from "../../src/domain/worktrees/autoMergeReadiness";
import { createCakeMergeQueueOperations } from "../../src/domain/worktrees/cake-merge-queue-operations";
import * as mergeBatchHistory from "../../src/domain/worktrees/mergeBatchHistory";
import * as mergeManager from "../../src/domain/worktrees/mergeManager";
import * as decisions from "../../src/domain/worktrees/mergeQueueDecisions";
import * as mergeQueue from "../../src/domain/worktrees/mergeQueue";
import { resolveBranchComparison } from "../../src/domain/worktrees/semanticReview";
import { sessionLandings } from "../../src/domain/worktrees/sessionLandings";
import * as worktreeCatalog from "../../src/domain/worktrees/worktreeCatalog";
import { workLayer } from "../app/helpers/workLayer";
import * as worktreeChanges from "../../src/domain/worktrees/worktreeChanges";
import * as worktreeLandings from "../../src/domain/worktrees/worktreeLandings";
import * as worktreeMerges from "../../src/domain/worktrees/worktreeMerges";
import { setProjectSettings } from "../../src/domain/projects/projects";
import { ProjectSessionConfiguration } from "../../src/services/project-sessions/ProjectSessionConfiguration";
import { SessionBindingStorage } from "../../src/services/storage/SessionBindingStorage";
import { createCheckout } from "../../src/domain/worktrees/worktreeCreation";
import { CakeOperationRegistry } from "../../src/services/agent/runtime/cake-operation-registry";
import type { GitRunner } from "../../src/services/git/Git";
import { makeGitLive } from "../../src/services/git/GitLive";
import { SessionCatalogChanges } from "../../src/services/session-catalogs/SessionCatalogChanges";
import {
  makeMergeQueueStorageLive,
  MergeQueueStorage,
  type RunningMergeBatch,
} from "../../src/services/storage/MergeQueueStorage";
import { SessionFamilyStorage } from "../../src/services/storage/SessionFamilyStorage";
import { ManagedWorktrees } from "../../src/services/worktrees/ManagedWorktrees";
import {
  WorktreeLandingAgent,
  WorktreeLandingAgentError,
  type TurnOutcome,
} from "../../src/services/worktrees/WorktreeLandingAgent";
import { WorktreeLandingCompletion } from "../../src/services/worktrees/WorktreeLandingCompletion";
import {
  WorktreeLandingCoordinator,
  WorktreeLandingCoordinatorLive,
} from "../../src/services/worktrees/WorktreeLandingCoordinator";
import { familyStorageHarness } from "../app/helpers/familyStorageHarness";
import { fakeApplicationState } from "../helpers/fakes/applicationState";
import { fakeCakeSessionRuntimes } from "../helpers/fakes/cakeSessionRuntimes";
import { fakeClientEvents } from "../helpers/fakes/clientEvents";
import { fakeProjectAccess } from "../helpers/fakes/projectAccess";
import { fakeRendererRequestCoordinator } from "../helpers/fakes/rendererRequestCoordinator";
import { fakeSessionArchiveStorage } from "../helpers/fakes/sessionArchiveStorage";
import { makeTestWorktreeService } from "../helpers/worktree-service";

/**
 * What the merge queue does with real Git, a real check command and real stored records. Only the
 * sessions are fake. `tests/full-app/merge-batches.test.ts` covers the same queue in the whole app.
 */

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    // `git status` would lock the index to refresh it, and make Git refuse a merge at that moment.
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  }).trim();
const minute = 60_000;
type GitMoment = (cwd: string, args: ReadonlyArray<string>) => void | Promise<void>;
type QueueServices = Effect.Services<
  ReturnType<
    | typeof autoMerge.runPass
    | typeof mergeQueue.runPass
    | typeof setProjectSettings
    | typeof worktreeMerges.merge
  >
>;

const isAlive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const signalGroup = (pid: number, signal: NodeJS.Signals) => {
  if (isAlive(-pid)) process.kill(-pid, signal);
};
const commandOf = (pid: number) => {
  try {
    return execFileSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" });
  } catch {
    return "";
  }
};
const queueFile = (at: (name: string) => string) => at("state/merge-queue.json");
type SavedCheck = RunningMergeBatch["checks"][number];
/** The checks that the next Cake finds in the saved batch. */
const savedChecks = (at: (name: string) => string): ReadonlyArray<SavedCheck> =>
  existsSync(queueFile(at))
    ? (JSON.parse(readFileSync(queueFile(at), "utf8")).data.running?.[0]?.checks ?? [])
    : [];
const savedCheck = (at: (name: string) => string) => savedChecks(at)[0];

/** A repository, its projects, and a Cake that can "restart" on the same files. */
function setup(settings: Partial<ProjectSettings> = {}, subprojects: string[] = []) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), "cake-merge-queue-")));
  const root = join(temp, "repo");
  const at = (name: string) => join(temp, name);
  // A check outlives the Cake that started it, so it would also outlive the test.
  onTestFinished(async () => {
    rmSync(at("hold"), { force: true });
    for (const { process: check } of savedChecks(at)) {
      if (commandOf(check.pid).includes(temp)) signalGroup(check.pid, "SIGKILL");
      await vi.waitFor(() => expect(isAlive(-check.pid)).toBe(false));
    }
    rmSync(temp, { recursive: true, force: true });
  });
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "user.name", "Cake Test");
  git(root, "config", "user.email", "cake@example.test");
  writeFileSync(join(root, "shared.txt"), "base\n");
  writeFileSync(join(root, "old.txt"), "old\n");
  writeFileSync(join(root, "unrelated.txt"), "base\n");
  for (const name of subprojects) {
    mkdirSync(join(root, name));
    writeFileSync(join(root, name, "project.txt"), "base\n");
  }
  git(root, "add", "-A");
  git(root, "commit", "-qm", "Base");
  // Fails when a file says BROKEN, or when both halves of a pair are there.
  writeFileSync(
    at("check.sh"),
    `echo "$(basename "$PWD") $(git rev-parse HEAD)" >> '${at("checks")}'
while [ -e '${at("hold")}' ]; do sleep 0.05; done
if [ -e "$(git rev-parse --show-toplevel)/left.txt" ] && [ -e "$(git rev-parse --show-toplevel)/right.txt" ]; then echo "left and right do not fit"; exit 1; fi
if git grep -l BROKEN; then echo "this is BROKEN"; exit 1; fi
`,
  );
  mkdirSync(at("catalog"));
  const storage = at("catalog/worktrees.json");
  const projects = subprojects.length ? subprojects.map((name) => join(root, name)) : [root];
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
        mergeCheckCommand: `sh '${at("check.sh")}'`,
        ...settings,
      },
    })),
  };
  const families = familyStorageHarness();
  const prompts: Array<{ readonly sessionId: string; readonly text: string }> = [];
  /** Sessions whose merge the user was told of. */
  const announced: string[] = [];
  /** Acts at an exact moment of the queue's work: just before or after one of its Git commands. */
  const during: {
    before?: GitMoment;
    after?: GitMoment;
    saving?: () => Promise<void>;
    /** What a session does with a prompt before its turn ends. */
    prompted?: (sessionId: string) => Promise<void>;
    /** Before a session is resolved. A text says why it cannot be. */
    closing?: (sessionId: string) => Promise<string | void>;
  } = {};
  const runGit: GitRunner = async (cwd, args) => {
    await during.before?.(cwd, args);
    const { stdout } = await promisify(execFile)("git", [...args], {
      cwd,
      encoding: "utf8",
      maxBuffer: 16 * 1_024 * 1_024,
    });
    await during.after?.(cwd, args);
    return stdout;
  };
  let executing: string[] = [];
  /** Worktrees in which something runs. */
  const busy = new Set<string>();
  /** Sessions that are not open any more. */
  const closed = new Map<string, "resolved" | "missing" | "handed off">();
  const owners = new Map<string, string>();
  const active = new Set<string>();
  const waitingForInput = new Set<string>();
  /** The session that Cake starts for a batch whose check failed, and what it does in each turn. */
  const agent: {
    /** Without it, the agent ends each turn without a decision. */
    act?: (text: string) => Effect.Effect<TurnOutcome, unknown, QueueServices>;
    asked: string[];
    worktree: string;
    /** Whom Cake asked each time. The first session is "agent", the next one "agent-2". */
    asks: string[];
    /** The worktree of each session, in the order in which they started. */
    worktrees: Map<string, string>;
    stopped: string[];
    /** Before a session exists. */
    starting?: () => Promise<void>;
    refuses?: true;
  } = { asked: [], worktree: "", asks: [], worktrees: new Map(), stopped: [] };

  const start = <A, E>(
    use: (cake: Effect.Success<typeof operations>) => Effect.Effect<A, E, QueueServices>,
  ) => {
    const engine = makeTestWorktreeService(storage, undefined, runGit);
    onTestFinished(() => engine.dispose());
    return engine.run(
      Effect.gen(function* () {
        const worktrees = yield* ManagedWorktrees;
        let queueServices: Context.Context<QueueServices> | undefined;
        const inQueue = <A, E>(effect: Effect.Effect<A, E, QueueServices>) =>
          Effect.suspend(() =>
            queueServices
              ? Effect.provideContext(effect, queueServices)
              : Effect.die("not started"),
          ).pipe(Effect.orDie);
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
          makeMergeQueueStorageLive(at("state")).pipe(
            Layer.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
          ),
          WorktreeLandingCoordinatorLive,
          fakeApplicationState({
            snapshot: () => application,
            transact: (change) =>
              Effect.gen(function* () {
                const next = yield* change(application);
                yield* Effect.promise(async () => during.saving?.());
                application = next;
                return application;
              }),
          }),
          fakeCakeSessionRuntimes({
            executingTurnIds: () => Effect.succeed(executing),
            activeWorkingDirectories: () => Effect.sync(() => [...busy]),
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
                return Effect.promise(async () => {
                  prompts.push(prompt);
                  await during.prompted?.(prompt.sessionId);
                  return "complete" as const;
                });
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
                yield* Effect.promise(async () => agent.starting?.());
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
                const message = agentId
                  ? undefined
                  : yield* Effect.promise(async () => during.closing?.(sessionId));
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
    const startWorker = Effect.fn("startWorker")(function* (
      sessionId: string,
      project = projects[0] ?? root,
    ) {
      const record = yield* createCheckout(project);
      const { worktreePath } = record;
      owners.set(worktreePath, sessionId);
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
        workingDirectory: worktreePath,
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
    const pass = Effect.gen(function* () {
      yield* autoMerge.runPass();
      yield* mergeQueue.runPass();
      return (yield* state).mergeQueues?.[0];
    });
    return {
      storage,
      startWorker,
      records,
      request,
      pass,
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
      operation: (workspacePath: string) =>
        state.pipe(Effect.map(({ operations }) => operations.get(workspacePath))),
      /** The tools of one session, as `projectSessionRuntime` binds them. */
      /** What the user does in the Merge queue view. */
      user: {
        start: (...sessions: ReviewedSession[]) => decisions.startBatch(user, { sessions }),
        stop: decisions.stopBatch(user),
        mergeNow: (input: MergeNowInput) => decisions.mergeNow(user, input),
        hold: (sessionIds: string[], held: boolean, reason?: string) =>
          decisions.holdWork(user, { sessionIds, held, ...(reason ? { reason } : null) }),
        sendBack: (note: string, ...sessions: ReviewedSession[]) =>
          decisions.returnWork(user, { sessions, note }),
      },
      reviewed: (sessionId: string) =>
        request(sessionId).pipe(Effect.map((item) => ({ sessionId, commit: item?.commit ?? "" }))),
      /** Newest first. */
      batches: SubscriptionRef.get(queueStorage.state).pipe(Effect.map(({ batches }) => batches)),
      /** What the view gets for one step while it is open. It ends with the step. */
      output: (run: MergeCheckRun, step = 0) =>
        mergeBatchHistory
          .observeOutput({ checkId: run.id, step })
          .pipe(
            Stream.provideService(MergeQueueStorage, queueStorage),
            Stream.provide(NodeFileSystem.layer),
          ),
      earlierOutput: (run: MergeCheckRun, step: number, before: number) =>
        mergeBatchHistory
          .readOutput({ checkId: run.id, step }, before)
          .pipe(Effect.provide(NodeFileSystem.layer)),
      work: state.pipe(Effect.map(({ mergeQueueWork }) => mergeQueueWork?.[0])),
      as: (sessionId: string, projectPath = projects[0] ?? root) => {
        const caller = { sessionId, projectPath };
        const decide = <A, E, R>(
          act: (decider: decisions.MergeQueueDecider) => Effect.Effect<A, E, R>,
        ) => Effect.flatMap(mergeManager.deciderOf(caller), act);
        return {
          inspect: mergeManager.inspect(caller),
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
        const { worktreePath, checkoutPath } = yield* startWorker(sessionId, project);
        active.delete(sessionId);
        const checkout = checkoutPath ?? worktreePath;
        for (const [name, content] of Object.entries(files))
          writeFileSync(join(checkout, name), content);
        git(checkout, "add", "-A");
        git(checkout, "commit", "-qm", `Work of ${sessionId}`);

        const { autoMergeProjects, autoMergeRunId = "" } = yield* state;
        const declaration: AutoMergeRequest = {
          id: `turn-${sessionId}`,
          sessionId,
          projectPath: project,
          workspacePath: worktreePath,
          coordinatorSessionId: projectChatSessionId(project),
          commit: git(checkout, "rev-parse", "HEAD"),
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
      /** Declares the current commit of a session's worktree in place of the one it joined with. */
      redeclare: Effect.fn("redeclare")(function* (sessionId: string) {
        const current = yield* request(sessionId);
        if (!current) throw new Error(`${sessionId} did not join`);
        yield* storage.updateAutoMerge(current.id, "canceled", "", undefined, undefined, false);
        yield* storage.recordAutoMerge({
          ...current,
          id: `${current.id}-again`,
          commit: git(current.workspacePath, "rev-parse", "HEAD"),
        });
      }),
      /** Runs the queue until it looks like this. */
      until: Effect.fn("until")(function* (
        done: (
          queue: MergeQueue | undefined,
        ) => boolean | Effect.Effect<boolean, { readonly message: string }>,
      ) {
        for (let attempt = 0; attempt < 400; attempt += 1) {
          const queue = yield* pass;
          const result = done(queue);
          if (typeof result === "boolean" ? result : yield* result) return queue;
          yield* Effect.sleep("50 millis");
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
    start,
    prompts,
    announced,
    storage,
    projects,
    during,
    closed,
    agent,
    active,
    owners,
    waitingForInput,
    busy,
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
    checks: () =>
      existsSync(at("checks"))
        ? readFileSync(at("checks"), "utf8")
            .trim()
            .split("\n")
            .map((line) => line.split(" ")[1])
        : [],
    checkedIn: () =>
      readFileSync(at("checks"), "utf8")
        .trim()
        .split("\n")
        .map((line) => line.split(" ")[0]),
    subjects: () => git(root, "log", "--format=%s", "main").split("\n"),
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
function gate() {
  const reached = Promise.withResolvers<void>();
  const opened = Promise.withResolvers<void>();
  // A failed test must not leave Cake waiting.
  onTestFinished(() => opened.resolve());
  return {
    reached: Effect.promise(() => reached.promise),
    open: () => opened.resolve(),
    wait: () => {
      reached.resolve();
      return opened.promise;
    },
  };
}
const settled = (queue: MergeQueue | undefined) => queue === undefined;
const isLanded = (request: AutoMergeRequest | undefined) => request?.state === "landed";
/** What Project Chat shows to the user about each stop, in paragraphs. */
const messages = <E>(cake: {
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
const isStopped = (queue: MergeQueue | undefined) => queue?.stopped === "user";
/** Someone acts in the middle of a Git command of the queue. */
const actDuring = Effect.gen(function* () {
  return Effect.runPromiseWith(yield* Effect.context<QueueServices>());
});

it("wakes Project Chat once when main fails its own check, and merges after its repair", async () => {
  const project = setup();
  writeFileSync(join(project.root, "shared.txt"), "BROKEN\n");
  git(project.root, "commit", "-qam", "Break main");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.summary).toBe("The agent did not decide");
      expect(queue?.problem?.detail).toContain("this is BROKEN");
      expect(yield* cake.request("alpha")).toMatchObject({ state: "ready", readyToMerge: true });
      expect(yield* cake.stuck).toEqual(["alpha"]);
      const notices = yield* cake.notices;
      expect(notices).toMatchObject([
        {
          coordinatorSessionId: projectChatSessionId(project.root),
          status: "blocked",
          autoMergeOutcome: { merged: false, message: expect.stringContaining("did not decide") },
        },
      ]);
      expect(notices[0]).not.toHaveProperty("userInputOnly");
      // The user reads the message. IDs and commands are only for Project Chat.
      expect(notices[0]?.autoMergeOutcome?.message).toContain("“alpha work” keeps its place");
      expect(notices[0]?.autoMergeOutcome?.message).not.toMatch(/\(alpha\)|worktrees\./);
      expect(notices[0]?.autoMergeOutcome?.instructions).toContain("alpha work (alpha)");
      expect(notices[0]?.autoMergeOutcome?.instructions).toContain("worktrees.restartMergeQueue");
      const before = project.checks().length;
      yield* cake.pass;
      yield* cake.pass;
      expect(project.checks()).toHaveLength(before);
      expect(yield* cake.notices).toEqual(notices);

      // It had its turn. The user tries the same main again, which fails in the same way.
      yield* cake.deliver;
      yield* cake.startNow;
      yield* cake.until((item) => project.checks().length > before && item?.problem !== undefined);
      yield* cake.pass;
      expect(yield* cake.notices).toEqual([]);
      expect(yield* cake.stuck).toEqual(["alpha"]);

      writeFileSync(join(project.root, "shared.txt"), "base\n");
      git(project.root, "commit", "-qam", "Repair main");
      expect(yield* cake.restart).toEqual({ sessionIds: ["alpha"] });
      yield* cake.until(settled);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "landed" });
      expect(yield* cake.stuck).toEqual([]);
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Repair main", "Break main", "Base"]);
}, 60_000);

it("stops without blame when the check runs out of time, and answers each restart of Project Chat", async () => {
  const project = setup({ mergeCheckTimeoutSeconds: 1 });
  writeFileSync(project.at("hold"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue).toMatchObject({
        sessions: [{ sessionId: "alpha", inBatch: false }],
        problem: { summary: "Check ran out of time" },
      });
      const told = {
        autoMergeOutcome: { message: expect.stringContaining("Check ran out of time") },
      };
      expect(yield* cake.notices).toMatchObject([told]);
      yield* cake.deliver;
      yield* cake.restart;
      yield* cake.until((item) => project.checks().length === 2 && item?.problem !== undefined);
      expect(yield* cake.notices).toMatchObject([told]);
      expect(project.subjects()).toEqual(["Base"]);
      rmSync(project.at("hold"));
      yield* cake.restart;
      yield* cake.until(settled);
      expect(yield* cake.notices).toEqual([]);
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

/** Runs something with a clock that is so many minutes ahead. */
const clockAhead =
  (minutes: () => number) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Clock.clockWith((live) => {
      const millis = () => live.currentTimeMillisUnsafe() + minutes() * minute;
      const nanosAhead = () => BigInt(minutes() * minute) * 1_000_000n;
      const wall = () => live.currentTimeNanosUnsafe() + nanosAhead();
      const monotonic = () => live.monotonicTimeNanosUnsafe() + nanosAhead();
      return effect.pipe(
        Effect.provideService(Clock.Clock, {
          currentTimeMillisUnsafe: millis,
          currentTimeMillis: Effect.sync(millis),
          currentTimeNanosUnsafe: wall,
          currentTimeNanos: Effect.sync(wall),
          monotonicTimeNanosUnsafe: monotonic,
          monotonicTimeNanos: Effect.sync(monotonic),
          sleep: (duration) => live.sleep(duration),
        }),
      );
    });

/**
 * A check whose runs with these numbers fail because the Mac sleeps during them. The clock that the
 * check is watched with jumps at that moment. Every other run only looks for BROKEN.
 */
function checkWithNaps(naps: ReadonlyArray<number>, failing = true) {
  const project = setup();
  const naptimes = project.at("naps");
  writeFileSync(
    project.at("check.sh"),
    `git rev-parse HEAD | sed 's/^/run /' >> '${project.at("checks")}'
run=$(grep -c . '${project.at("checks")}')
case " ${naps.join(" ")} " in *" $run "*)
  echo nap >> '${naptimes}'
  ${failing ? 'echo "Test timed out"; exit 1' : ":"} ;;
esac
if git grep -l BROKEN; then echo "this is BROKEN"; exit 1; fi
`,
  );
  mkdirSync(project.at("bin"));
  writeFileSync(
    project.at("bin/date"),
    `#!/bin/sh
echo $(($(/bin/date +%s) + 1200 * $(cat '${naptimes}' 2>/dev/null | grep -c .)))
`,
    { mode: 0o755 },
  );
  vi.stubEnv("PATH", `${project.at("bin")}:${process.env.PATH}`);
  onTestFinished(() => void vi.unstubAllEnvs());
  const asleep = () =>
    existsSync(naptimes) ? readFileSync(naptimes, "utf8").trim().split("\n").length * 20 : 0;
  return { ...project, withNaps: clockAhead(asleep) };
}

it("repeats a check that failed while the Mac slept, and then merges everything", async () => {
  const project = checkWithNaps([1]);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      yield* cake.until(settled);
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
  const [first, second, ...others] = project.checks();
  expect(second).toBe(first);
  expect(others).toEqual([]);
}, 60_000);

it("counts a check that passed although the Mac slept", async () => {
  const project = checkWithNaps([1], false);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(settled);
    }),
  );
  expect(project.checks()).toHaveLength(1);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it("stops without blame when the Mac sleeps during every repeat, and merges after a restart", async () => {
  const project = checkWithNaps([1, 2, 3]);
  await project.start((cake) =>
    project.withNaps(
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
        const queue = yield* cake.until((item) => item?.problem !== undefined);
        expect(queue?.problem?.summary).toBe("Mac slept during the check");
        expect(queue?.problem?.detail.replace(/sh '[^”]*…”/, "sh check.sh”")).toBe(
          "The Mac slept while the check was running. Tests and connections can time out during sleep, so this failure does not show whether the work is good.\n\nThe last check took 20 minutes, and the Mac was asleep for about 20 minutes of that. It ended in the command “sh check.sh”. Cake ran the check 3 times, and the Mac slept each time.",
        );
        expect(project.checks()).toHaveLength(3);
        expect(project.subjects()).toEqual(["Base"]);
        for (const sessionId of ["alpha", "beta"])
          expect(yield* cake.request(sessionId)).toMatchObject({
            state: "ready",
            readyToMerge: true,
          });
        expect(yield* cake.notices).toMatchObject([
          { autoMergeOutcome: { message: expect.stringContaining("Keep the Mac awake") } },
        ]);
        yield* cake.restart;
        yield* cake.until(settled);
      }),
    ),
  );
  expect(project.prompts).toEqual([]);
  expect(project.checks()).toHaveLength(4);
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
}, 60_000);

it("tells Project Chat of a stop while only the user starts batches, and lets no one else go on", async () => {
  const project = setup();
  writeFileSync(join(project.root, "shared.txt"), "BROKEN\n");
  git(project.root, "commit", "-qam", "Break main");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until((item) => item?.problem !== undefined);
      expect(yield* cake.notices).toHaveLength(1);
      yield* setEnabled(project.root, false);
      yield* cake.pass;
      expect(yield* cake.stuck).toEqual(["alpha"]);
      const refused = yield* cake.restart.pipe(Effect.flip);
      expect(refused.message).toContain("only the user starts batches");
      const before = project.checks().length;
      yield* cake.pass;
      yield* cake.pass;
      expect(project.checks()).toHaveLength(before);

      yield* setEnabled(project.root, true);
      yield* cake.pass;
      expect(yield* cake.notices).toHaveLength(1);
      expect(yield* cake.stuck).toEqual(["alpha"]);
    }),
  );
}, 60_000);

it("tells Project Chat again after a restart of Cake only of a stop that it has not heard of", async () => {
  const project = setup();
  writeFileSync(join(project.root, "shared.txt"), "BROKEN\n");
  git(project.root, "commit", "-qam", "Break main");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until((item) => item?.problem !== undefined);
      expect(yield* cake.notices).toHaveLength(1);
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.pass;
      // The new check may pass, so the old notice is out of date.
      expect(yield* cake.notices).toEqual([]);
      yield* cake.until((item) => item?.problem !== undefined);
      expect(yield* cake.notices).toHaveLength(1);
      yield* cake.deliver;
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.until((item) => item?.problem !== undefined);
      expect(yield* cake.notices).toEqual([]);
      expect(yield* cake.stuck).toEqual(["alpha"]);
    }),
  );
}, 60_000);

it("tells Project Chat of a batch that waits for uncommitted files, until they are gone", async () => {
  const project = setup();
  writeFileSync(join(project.root, "shared.txt"), "mine\n");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "shared.txt": "alpha\n" });
      yield* cake.until((item) => item?.problem?.summary === "Waiting for shared.txt");
      expect(yield* cake.stuck).toEqual(["alpha"]);
      expect(yield* messages(cake)).toEqual([
        [
          "The merge queue stopped: Waiting for shared.txt.",
          `The work passed its check, but it changes files that are not committed in ${project.root}: shared.txt. Merging would write over them.`,
          "Nothing was merged. “alpha work” keeps its place and waits.",
          "Commit this file or move it away. Then the queue goes on by itself.",
        ],
      ]);
      git(project.root, "checkout", "--", "shared.txt");
      yield* cake.until(settled);
      expect(yield* cake.notices).toEqual([]);
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it("tells Project Chat of a batch that waits for the target branch, until it is checked out", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      git(project.root, "checkout", "-q", "-b", "other");
      yield* cake.until((item) => item?.problem !== undefined);
      expect(yield* messages(cake)).toEqual([
        [
          "The merge queue stopped: Waiting for main.",
          `The work passed its check, but Cake cannot merge it into main, because ${project.root} is on other.`,
          "Nothing was merged. “alpha work” keeps its place and waits.",
          `Switch ${project.root} back to main. Then the queue goes on by itself.`,
        ],
      ]);
      git(project.root, "checkout", "-q", "main");
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it("tells Project Chat of work whose merge outside the queue is stuck", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      const workspacePath = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      const { state } = yield* WorktreeLandingCoordinator;
      yield* SubscriptionRef.update(state, (current) => ({
        ...current,
        operations: new Map(current.operations).set(workspacePath, {
          operationId: "outside",
          sessionId: "alpha",
          workspacePath,
          kind: "landing",
          phase: "stalled",
          allowDirtyTarget: false,
        }),
      }));
      yield* cake.pass;
      expect(yield* messages(cake)).toEqual([
        [
          "The merge queue stopped: Another merge of this session is unfinished.",
          "This session has a merge outside the queue, which is not finished.",
          "Nothing was merged. “alpha work” keeps its place and waits.",
          "That merge has to be finished or canceled in the session. Then the queue goes on by itself.",
        ],
      ]);
    }),
  );
  expect(project.checks()).toEqual([]);
}, 60_000);

it("tells Project Chat of work that no check command or merge manager will ever start", async () => {
  const project = setup({ mergeBatchMinutes: 60 });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { minutesAgo: 1 });
      expect((yield* cake.restart.pipe(Effect.flip)).message).toContain("not stopped");
      yield* cake.pass;
      expect(yield* cake.stuck).toEqual([]);

      project.configure({ mergeCheckCommand: "" });
      yield* cake.pass;
      expect(yield* cake.stuck).toEqual(["alpha"]);
      expect(yield* messages(cake)).toEqual([
        [
          "The merge queue stopped: The project has no check command.",
          "The queue merges only what passed a check, and this project has no check command.",
          "Nothing was merged. “alpha work” keeps its place and waits.",
          "Add a check command in Project settings. Then the queue goes on by itself.",
        ],
      ]);

      project.configure({ mergeCheckCommand: "true" });
      project.manage("manager");
      yield* cake.pass;
      // The manager decides when this merges.
      expect(yield* cake.stuck).toEqual([]);
      expect(yield* cake.notices).toEqual([]);
      expect((yield* cake.restart.pipe(Effect.flip)).message).toContain("merge manager");

      project.closed.set("manager", "resolved");
      yield* cake.pass;
      expect(yield* cake.stuck).toEqual(["alpha"]);
      expect(yield* messages(cake)).toEqual([
        [
          "The merge queue stopped: Merge manager is gone.",
          "The merge manager cannot decide any more: it is resolved. Nothing merges by itself.",
          "Nothing was merged. “alpha work” keeps its place and waits.",
          "Choose another one in Project settings. Then the merge manager decides when it starts again, or you start it yourself.",
        ],
      ]);
    }),
  );
  expect(project.checks()).toEqual([]);
}, 60_000);

it("finishes the running batch when batches wait for the user from now on, and starts no other", async () => {
  const project = setup();
  writeFileSync(project.at("hold"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      yield* setEnabled(project.root, false);
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      rmSync(project.at("hold"));
      const queue = yield* cake.until(
        (item) => item?.sessions.length === 1 && !item.activity && !item.closing,
      );
      // The user wants it this way, so the queue reports no problem and no start.
      expect(queue).toEqual({
        projectPaths: [project.root],
        sessions: [{ sessionId: "beta", inBatch: false }],
      });
      expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
      for (let round = 0; round < 5; round += 1) yield* cake.pass;
      expect(project.checks()).toHaveLength(1);
      // The time of beta is over, so its batch starts at once.
      yield* setEnabled(project.root, true);
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
}, 60_000);

it("gives back the later of two branches that conflict only together", async () => {
  const project = setup();
  const correcting = gate();
  project.during.prompted = correcting.wait;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("second", { "shared.txt": "second\n" }, { minutesAgo: 50 });
      yield* cake.join("first", { "shared.txt": "first\n" }, { minutesAgo: 60 });
      yield* cake.join("third", { "third.txt": "third\n" }, { minutesAgo: 40 });
      yield* cake.until(() =>
        cake.request("second").pipe(Effect.map((item) => item?.returned !== undefined)),
      );
      yield* cake.pass;
      expect((yield* cake.work)?.workers).toMatchObject([
        { sessionId: "second", role: "rebase", task: "Fixing a conflict in shared.txt" },
      ]);
      correcting.open();
      yield* cake.until(() =>
        cake.request("second").pipe(Effect.map((item) => item?.state === "failed")),
      );
      yield* cake.until(settled);
      expect(yield* cake.request("first")).toMatchObject({ state: "landed" });
      expect(yield* cake.request("third")).toMatchObject({ state: "landed" });
    }),
  );
  expect(project.prompts).toMatchObject([
    {
      sessionId: "second",
      text: expect.stringContaining("conflicts with main in shared.txt"),
    },
  ]);
  expect(project.agent.asked).toEqual([]);
  expect(project.subjects().sort()).toEqual(["Base", "Work of first", "Work of third"]);
}, 60_000);

it("takes in finished work while batches wait for the user, and merges only what the user starts", async () => {
  const project = setup();
  const decisions: unknown[] = [];
  const capture = Logger.layer([
    Logger.make(({ message }) => {
      if (Array.isArray(message) && message[0] === "Merge queue decision")
        decisions.push(message[1]);
    }),
  ]);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* setEnabled(project.root, false);
      const workspacePath = yield* cake.join("beta", { "beta.txt": "beta\n" }, { queued: false });
      const first = yield* cake.request("beta");
      yield* cake.storage.updateAutoMerge(first?.id ?? "", "canceled", "", undefined, undefined);
      // As its instructions say in a project with a merge queue: without a claim that it checked.
      project.executing(["turn-in-manual-mode"]);
      expect(
        yield* report(
          { sessionId: "beta", workingDirectory: workspacePath, sessionDirectory: "" },
          { readyToMerge: true, taskCompleted: true },
        ),
      ).toEqual({ eligible: true });
      yield* cake.storage.updateAutoMerge("turn-in-manual-mode", "ready");
      for (let round = 0; round < 5; round += 1) yield* cake.pass;
      expect(yield* cake.pass).toEqual({
        projectPaths: [project.root],
        sessions: [
          { sessionId: "alpha", inBatch: false },
          { sessionId: "beta", inBatch: false },
        ],
      });
      expect(project.checks()).toEqual([]);
      expect(decisions).toEqual([
        expect.objectContaining({ sessionId: "alpha", reason: "waits-for-start" }),
        expect.objectContaining({ sessionId: "beta", reason: "waits-for-start" }),
      ]);

      yield* cake.user.start(yield* cake.reviewed("beta"));
      yield* cake.until((queue) => queue?.sessions.length === 1 && queue.activity === undefined);
      expect(project.subjects()).toEqual(["Work of beta", "Base"]);
      for (let round = 0; round < 5; round += 1) yield* cake.pass;
      expect(project.checks()).toHaveLength(1);
      yield* cake.startNow;
      yield* cake.until(settled);
      expect((yield* cake.batches).map(({ startedBy }) => startedBy)).toEqual(["user", "user"]);
    }).pipe(Effect.provide(capture)),
  );
  expect(project.checks()).toHaveLength(2);
  expect(project.subjects()).toEqual(["Work of alpha", "Work of beta", "Base"]);
}, 60_000);

it("lets the batches of one project of a repository wait for the user, and not the other's", async () => {
  const project = setup({}, ["web", "api"]);
  const [web = "", api = ""] = project.projects;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { project: web });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { project: api });
      yield* setEnabled(web, false);
      const queue = yield* cake.until(
        (item) => item?.sessions.length === 1 && !item.activity && !item.closing,
      );
      expect(project.subjects()).toEqual(["Work of beta", "Base"]);
      expect(queue).toEqual({
        projectPaths: [web],
        sessions: [{ sessionId: "alpha", inBatch: false }],
      });
    }),
  );
}, 60_000);

it("applies a new time to the batch that is collecting", async () => {
  const project = setup({ mergeBatchMinutes: 30 });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { minutesAgo: 10 });
      const joined = (yield* cake.request("alpha"))?.queuedAt ?? 0;
      expect((yield* cake.pass)?.startsAt).toBe(joined + 30 * minute);
      yield* cake.save({ mergeBatchMinutes: 45 });
      expect((yield* cake.pass)?.startsAt).toBe(joined + 45 * minute);
      expect(project.checks()).toEqual([]);
      yield* cake.save({ mergeBatchMinutes: 5 });
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

/** A project whose batches collect for 20 minutes, and a clock that only the test moves on. */
function setupBatches(settings: Partial<ProjectSettings>) {
  const project = setup({ mergeBatchMinutes: 20, ...settings });
  let minutes = 0;
  type Cake = Parameters<Parameters<typeof project.start>[0]>[0];
  const joins = (cake: Cake, ...sessionIds: string[]) =>
    Effect.forEach(
      sessionIds,
      (sessionId) =>
        cake.join(sessionId, { [`${sessionId}.txt`]: `${sessionId}\n` }, { minutesAgo: 0 }),
      { discard: true },
    );
  return {
    ...project,
    joins,
    advance: (by: number) => {
      minutes += by;
    },
    /** With the clock of the test, also after a restart. */
    run: <A, E>(use: (cake: Cake) => Effect.Effect<A, E, QueueServices>) =>
      project.start((cake) => use(cake).pipe(clockAhead(() => minutes))),
    /** What each batch took, oldest first. */
    batchesOf: (cake: Cake) =>
      cake.batches.pipe(
        Effect.map((batches) =>
          batches
            .toReversed()
            .map(({ sessions }) => sessions.map(({ sessionId }) => sessionId).sort()),
        ),
      ),
    nextBatch: (cake: Cake) =>
      cake.pass.pipe(
        Effect.andThen(cake.as(projectChatSessionId(project.root)).inspect),
        Effect.map(({ nextBatch }) => nextBatch),
      ),
  };
}

it("starts a batch right away once enough sessions wait that can start", async () => {
  const project = setupBatches({ mergeBatchTriggerSessions: 3 });
  await project.run((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* project.joins(cake, "alpha", "beta");
      expect(yield* project.nextBatch(cake)).toBe(
        "Waiting for 1 working session. 2 ready. Starts at 3 ready or in 20 minutes at the latest",
      );
      project.advance(8);
      yield* project.joins(cake, "gamma");
      yield* cake.user.hold(["gamma"], true);
      // Held work does not count.
      expect(yield* cake.pass).toMatchObject({ triggerSessions: 3 });
      expect(yield* project.nextBatch(cake)).toBe(
        "Waiting for 1 working session. 2 ready. Starts at 3 ready or in 12 minutes at the latest",
      );
      expect(project.checks()).toEqual([]);
      yield* cake.user.hold(["gamma"], false);
      yield* cake.until(settled);
      expect(yield* project.batchesOf(cake)).toEqual([["alpha", "beta", "gamma"]]);

      // With fewer, the timer still starts it.
      yield* project.joins(cake, "delta");
      yield* cake.pass;
      expect(project.checks()).toHaveLength(1);
      project.advance(20);
      yield* cake.until(settled);
    }),
  );
  expect(project.checks()).toHaveLength(2);
}, 60_000);

it("starts when the last eligible worker stops without another enqueue", async () => {
  const project = setupBatches({});
  await project.run((cake) =>
    Effect.gen(function* () {
      yield* project.joins(cake, "alpha");
      for (const id of ["coding", "question", "held", "direct", "idle"])
        yield* cake.startWorker(id);
      project.active.delete("idle");
      // A declared session that is still finishing its turn isn't another prospective worker.
      yield* project.joins(cake, "declared");
      project.active.add("declared");
      project.owners.set(project.root, "research");
      project.active.add("research");
      const chat = projectChatSessionId(project.root);
      yield* cake.storage.holdLanding("held", chat, "Review");
      yield* cake.storage.setMergeDirectly("direct", chat, true);
      expect(yield* cake.pass).toMatchObject({ workingSessions: 2, readySessions: 1 });
      project.waitingForInput.add("question");
      expect(yield* cake.pass).toMatchObject({ workingSessions: 1 });
      expect(project.checks()).toEqual([]);
      project.active.delete("coding");
      yield* cake.until(() => cake.request("alpha").pipe(Effect.map(isLanded)));
      expect(yield* project.batchesOf(cake)).toEqual([["alpha"]]);
    }),
  );
  expect(project.checks()).toHaveLength(1);
}, 60_000);

it("keeps the oldest deadline through arrivals and restart even with the trigger off", async () => {
  const project = setupBatches({ mergeBatchMinutes: 15, mergeBatchTriggerSessions: 0 });
  await project.run((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* project.joins(cake, "alpha");
      const deadline = (yield* cake.pass)?.startsAt;
      expect(deadline).toBe((yield* cake.request("alpha"))!.queuedAt! + 15 * minute);
      project.advance(14);
      yield* project.joins(cake, "beta");
      expect((yield* cake.pass)?.startsAt).toBe(deadline);
    }),
  );
  await project.run((cake) =>
    Effect.gen(function* () {
      expect(yield* project.nextBatch(cake)).toBe(
        "Waiting for 1 working session. 2 ready. Starts in 1 minute at the latest",
      );
      expect(project.checks()).toEqual([]);
      project.advance(1);
      yield* cake.until(settled);
      expect(yield* project.batchesOf(cake)).toEqual([["alpha", "beta"]]);
    }),
  );
}, 60_000);

it("starts at five by default, or earlier when the trigger changes", async () => {
  const project = setupBatches({});
  await project.run((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* project.joins(cake, "alpha", "beta", "gamma", "delta");
      expect(yield* cake.pass).toMatchObject({ triggerSessions: 5, readySessions: 4 });
      yield* project.joins(cake, "epsilon");
      yield* cake.until(settled);
      yield* project.joins(cake, "zeta", "eta");
      expect(yield* cake.pass).toMatchObject({ triggerSessions: 5, readySessions: 2 });
      yield* cake.save({ mergeBatchTriggerSessions: 2 });
      yield* cake.until(settled);
      expect(yield* project.batchesOf(cake)).toEqual([
        ["alpha", "beta", "delta", "epsilon", "gamma"],
        ["eta", "zeta"],
      ]);
    }),
  );
}, 60_000);

it("collects more than the trigger during a batch, and starts all of it when that ends", async () => {
  const project = setupBatches({ mergeBatchTriggerSessions: 2 });
  writeFileSync(project.at("hold"), "");
  await project.run((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* project.joins(cake, "alpha", "beta");
      yield* cake.until(() => project.checks().length === 1);
      yield* project.joins(cake, "gamma", "delta", "epsilon");
      expect(yield* project.nextBatch(cake)).toBe("Starts after the running batch");
      expect(project.checks()).toHaveLength(1);
      rmSync(project.at("hold"));
      yield* cake.until(settled);
      expect(yield* project.batchesOf(cake)).toEqual([
        ["alpha", "beta"],
        ["delta", "epsilon", "gamma"],
      ]);
    }),
  );
}, 60_000);

it("ignores both numbers when the user starts a batch, and when a stopped queue starts again", async () => {
  const project = setupBatches({ mergeBatchTriggerSessions: 2 });
  await project.run((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* project.joins(cake, "alpha");
      yield* cake.pass;
      yield* cake.startNow;
      yield* cake.until(settled);

      writeFileSync(join(project.root, "shared.txt"), "BROKEN\n");
      git(project.root, "commit", "-qam", "Break main");
      yield* project.joins(cake, "beta");
      yield* cake.startNow;
      yield* cake.until((item) => item?.problem !== undefined);
      const before = project.checks().length;
      // Stopped work goes along but does not count toward the early trigger.
      expect(yield* cake.stuck).toEqual(["beta"]);
      yield* project.joins(cake, "gamma");
      expect(yield* cake.pass).toMatchObject({
        triggerSessions: 3,
        workingSessions: 1,
        stopped: "problem",
      });
      expect(yield* cake.stuck).toEqual([]);
      writeFileSync(join(project.root, "shared.txt"), "base\n");
      git(project.root, "commit", "-qam", "Repair main");
      yield* cake.pass;
      expect(project.checks()).toHaveLength(before);
      yield* cake.restart;
      yield* cake.until(settled);
      expect((yield* project.batchesOf(cake)).at(-1)).toEqual(["beta", "gamma"]);
    }),
  );
}, 60_000);

it("counts the sessions of all projects that share a queue", async () => {
  const project = setup({ mergeBatchTriggerSessions: 2 }, ["web", "api", "other"]);
  const other = project.projects[2]!;
  git(other, "init", "-q", "-b", "main");
  git(other, "add", ".");
  git(
    other,
    "-c",
    "user.email=test@example.com",
    "-c",
    "user.name=Cake",
    "commit",
    "-qm",
    "Other repository",
  );
  const [web = "", api = ""] = project.projects;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("other-worker", other);
      yield* cake.startWorker("api-worker", api);
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { project: web, minutesAgo: 0 });
      expect(yield* cake.pass).toMatchObject({ workingSessions: 1, triggerSessions: 2 });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { project: api, minutesAgo: 0 });
      yield* cake.until(settled);
      expect(yield* cake.batches).toHaveLength(1);
    }),
  );
}, 60_000);

it("starts the next batch right after the current one when asked during it", async () => {
  const project = setup();
  writeFileSync(project.at("hold"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 0 });
      yield* cake.startNow;
      expect(yield* cake.pass).toMatchObject({
        sessions: [
          { sessionId: "alpha", inBatch: true },
          { sessionId: "beta", inBatch: false },
        ],
      });
      rmSync(project.at("hold"));
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
  expect(project.checks()).toHaveLength(2);
}, 60_000);

it("takes in readiness that was declared before the project had a check command", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { queued: false });
      const queue = yield* cake.pass;
      expect(queue?.sessions).toEqual([{ sessionId: "alpha", inBatch: false }]);
      expect(queue?.startsAt).toBe((yield* cake.request("alpha"))?.queuedAt);
      yield* cake.until(settled);
    }),
  );
  expect(project.checks()).toHaveLength(1);
}, 60_000);

it("tells the project's check command in which process it runs, and no diagnosis", async () => {
  // This suite can itself be part of a merge check.
  vi.stubEnv("CAKE_MERGE_CHECK", undefined);
  onTestFinished(() => void vi.unstubAllEnvs());
  const mark = 'echo "mark=$CAKE_MERGE_CHECK process=$$"';
  const project = setup();
  project.configure({ mergeCheckCommand: `${mark} >> '${project.at("marks")}' && false` });
  project.manage("manager");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("work", { "work.txt": "work\n" });
      yield* cake.as("manager").start(yield* reviewed(cake, "work"));
      yield* cake.until(() => project.prompts.length === 1);
      yield* cake.as("manager").diagnose(mark);
      yield* cake.until(() => project.prompts.length === 2);
    }),
  );
  expect(readFileSync(project.at("marks"), "utf8")).toMatch(/^mark=(\d+) process=\1\n$/);
  expect(project.prompts[1]?.text).toMatch(/mark= process=\d+/);
}, 60_000);

it("checks and merges the projects of one repository in one queue", async () => {
  const project = setup({}, ["web", "api"]);
  const [web = "", api = ""] = project.projects;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { project: web });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { project: api, minutesAgo: 0 });
      const queue = yield* cake.pass;
      expect(queue?.projectPaths.toSorted()).toEqual([api, web]);
      yield* cake.until(settled);
    }),
  );
  expect(new Set(project.checks()).size).toBe(1);
  expect(project.checkedIn().sort()).toEqual(["api", "web"]);
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
}, 60_000);

it("waits for a file that Git ignores and the batch adds, and keeps it", async () => {
  const project = setup();
  writeFileSync(join(project.root, ".git/info/exclude"), "local.txt\n");
  writeFileSync(join(project.root, "local.txt"), "mine\n");
  await project.start((cake) =>
    Effect.gen(function* () {
      const worktree = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      // Tracked in the branch although Git ignores it.
      writeFileSync(join(worktree, "local.txt"), "from alpha\n");
      git(worktree, "add", "-f", "local.txt");
      git(worktree, "commit", "-qm", "Add local");
      yield* cake.redeclare("alpha");
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.summary).toBe("Waiting for local.txt");
      expect(readFileSync(join(project.root, "local.txt"), "utf8")).toBe("mine\n");
      expect(project.subjects()).toEqual(["Base"]);
      rmSync(join(project.root, "local.txt"));
      yield* cake.until(settled);
    }),
  );
  expect(readFileSync(join(project.root, "local.txt"), "utf8")).toBe("from alpha\n");
}, 60_000);

/**
 * Stops a merge where Git has written the files and the index, and has not moved main yet. A new
 * hook script could do the same, but macOS can take a minute to approve it.
 */
function refuseMerge(project: ReturnType<typeof setup>, then: () => void) {
  project.during.before = (cwd, args) => {
    if (args[0] !== "merge") return;
    git(cwd, "read-tree", "-m", "-u", "HEAD", args.at(-1) ?? "");
    then();
    throw new Error("main cannot move");
  };
}

/** Stops Cake at that moment: the saved records are put back as they were then. */
async function crashBeforeMainMoves(
  project: ReturnType<typeof setup>,
  startedBy: "timer" | "user" | "manager" = "timer",
) {
  if (startedBy === "manager") project.manage("manager");
  const saved = project.at("records-at-crash");
  const files = project.at("index-at-crash");
  refuseMerge(project, () => {
    copyFileSync(project.storage, saved);
    copyFileSync(join(project.root, ".git/index"), files);
  });
  let candidate = "";
  await project.start((cake) =>
    Effect.gen(function* () {
      const worktree = yield* cake.join(
        "alpha",
        { "alpha.txt": "alpha\n", "shared.txt": "from alpha\n" },
        { minutesAgo: startedBy === "timer" ? 60 : 0 },
      );
      git(worktree, "rm", "-q", "old.txt");
      git(worktree, "commit", "-q", "--amend", "--no-edit");
      yield* cake.redeclare("alpha");
      if (startedBy === "user") yield* cake.startNow;
      if (startedBy === "manager") yield* cake.as("manager").start(yield* reviewed(cake, "alpha"));
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.summary).toBe("Waiting for the main checkout");
      // A refused merge leaves nothing behind.
      expect(git(project.root, "status", "--porcelain")).toBe("");
      candidate = project.checks().at(-1) ?? "";
    }),
  );
  project.during.before = undefined;
  writeFileSync(project.storage, readFileSync(saved));
  // The files as Git had written them.
  writeFileSync(join(project.root, "alpha.txt"), "alpha\n");
  writeFileSync(join(project.root, "shared.txt"), "from alpha\n");
  rmSync(join(project.root, "old.txt"));
  return { candidate, index: files };
}

it.each(["after the index", "before the index"])(
  "finishes a merge that a crash interrupted %s was written, next to the user's own changes",
  async (moment) => {
    const project = setup();
    const { candidate, index } = await crashBeforeMainMoves(project);
    if (moment === "after the index")
      writeFileSync(join(project.root, ".git/index"), readFileSync(index));
    writeFileSync(join(project.root, "mine.txt"), "mine\n");
    const checks = project.checks().length;
    await project.start((cake) => cake.until(settled));
    expect(git(project.root, "rev-parse", "main")).toBe(candidate);
    expect(project.checks()).toHaveLength(checks);
    expect(git(project.root, "status", "--porcelain")).toBe("?? mine.txt");
  },
  60_000,
);

it.each(["after the index", "before the index"])(
  "takes back a merge that a crash interrupted %s was written when its session went on",
  async (moment) => {
    const project = setup();
    const { index } = await crashBeforeMainMoves(project);
    if (moment === "after the index")
      writeFileSync(join(project.root, ".git/index"), readFileSync(index));
    writeFileSync(join(project.root, "mine.txt"), "mine\n");
    await project.start((cake) =>
      Effect.gen(function* () {
        const workspace = (yield* cake.request("alpha"))?.workspacePath ?? "";
        yield* cake.storage.invalidateAutoMerge(workspace);
        yield* cake.until(settled);
        yield* cake.until(() => git(project.root, "status", "--porcelain") === "?? mine.txt");
        expect(yield* cake.request("alpha")).toMatchObject({ state: "canceled" });
      }),
    );
    expect(project.subjects()).toEqual(["Base"]);
    expect(readFileSync(join(project.root, "shared.txt"), "utf8")).toBe("base\n");
    expect(readFileSync(join(project.root, "old.txt"), "utf8")).toBe("old\n");
    expect(existsSync(join(project.root, "alpha.txt"))).toBe(false);
  },
  60_000,
);

it.each([true, false])(
  "keeps what the user wrote into the files of an interrupted merge (session still waits: %s)",
  async (waits) => {
    const project = setup();
    const { candidate, index } = await crashBeforeMainMoves(project);
    writeFileSync(join(project.root, ".git/index"), readFileSync(index));
    writeFileSync(join(project.root, "shared.txt"), "edited after the crash\n");
    await project.start((cake) =>
      Effect.gen(function* () {
        if (!waits)
          yield* cake.storage.invalidateAutoMerge(
            (yield* cake.request("alpha"))?.workspacePath ?? "",
          );
        yield* cake.until(() => git(project.root, "status", "--porcelain") === "M shared.txt");
      }),
    );
    expect(git(project.root, "rev-parse", "main") === candidate).toBe(waits);
    expect(existsSync(join(project.root, "alpha.txt"))).toBe(waits);
    expect(readFileSync(join(project.root, "shared.txt"), "utf8")).toBe("edited after the crash\n");
  },
  60_000,
);

/** What the user can have in the index and in the file when Cake starts again. */
it.each([
  { how: "edited it again", staged: "staged\n", written: "edited again\n" },
  { how: "put the file back", staged: "staged\n", written: "from alpha\n" },
])(
  "keeps what the user staged in a file of an interrupted merge and then $how",
  async ({ staged, written }) => {
    for (const moment of ["after the index", "before the index"]) {
      const project = setup();
      const shared = join(project.root, "shared.txt");
      const { index } = await crashBeforeMainMoves(project);
      if (moment === "after the index")
        writeFileSync(join(project.root, ".git/index"), readFileSync(index));
      writeFileSync(shared, staged);
      git(project.root, "add", "shared.txt");
      writeFileSync(shared, written);
      await project.start((cake) =>
        Effect.gen(function* () {
          yield* cake.storage.invalidateAutoMerge(
            (yield* cake.request("alpha"))?.workspacePath ?? "",
          );
          const queue = yield* cake.until((item) => item?.problem !== undefined);
          expect(queue?.problem?.detail).toContain("shared.txt");
          yield* cake.pass;
          expect(git(project.root, "show", ":shared.txt")).toBe(staged.trim());
          expect(readFileSync(shared, "utf8")).toBe(written);
          // Once it is no longer staged, Cake takes back only its own part.
          git(project.root, "restore", "--staged", "shared.txt");
          yield* cake.until(settled);
        }),
      );
      expect(existsSync(join(project.root, "alpha.txt"))).toBe(false);
      expect(project.subjects()).toEqual(["Base"]);
      if (written !== "from alpha\n") expect(readFileSync(shared, "utf8")).toBe(written);
    }
  },
  60_000,
);

it("touches nothing of an interrupted merge while the checkout is on another branch", async () => {
  const project = setup();
  const { index } = await crashBeforeMainMoves(project);
  writeFileSync(join(project.root, ".git/index"), readFileSync(index));
  git(project.root, "checkout", "-q", "-b", "other");
  const before = git(project.root, "status", "--porcelain");
  expect(before).toContain("alpha.txt");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.storage.invalidateAutoMerge((yield* cake.request("alpha"))?.workspacePath ?? "");
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.detail).toContain("is on other");
      yield* cake.pass;
      expect(git(project.root, "status", "--porcelain")).toBe(before);
      git(project.root, "checkout", "-q", "main");
      yield* cake.until(settled);
    }),
  );
  expect(git(project.root, "status", "--porcelain")).toBe("");
}, 60_000);

it("moves no other branch when the user switches while Cake finishes an interrupted merge", async () => {
  const project = setup();
  const base = git(project.root, "rev-parse", "main");
  await crashBeforeMainMoves(project);
  // Cake has already seen main there, and is looking at the files that Git wrote.
  project.during.after = (cwd, args) => {
    if (cwd !== project.root || args[0] !== "hash-object") return;
    project.during.after = undefined;
    git(project.root, "checkout", "-q", "-b", "other");
  };
  await project.start((cake) =>
    Effect.gen(function* () {
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.detail).toContain("is on other");
      expect(git(project.root, "rev-parse", "other")).toBe(base);
      git(project.root, "checkout", "-q", "main");
      yield* cake.until(() =>
        cake.request("alpha").pipe(Effect.map((item) => item?.state === "landed")),
      );
    }),
  );
  expect(git(project.root, "rev-parse", "other")).toBe(base);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  expect(git(project.root, "status", "--porcelain")).toBe("");
}, 60_000);

/** Acts when Cake reads the session's worktree for the last time before Git moves main. */
function duringLastSourceStatus(project: ReturnType<typeof setup>, act: () => void) {
  project.during.after = (cwd, args) => {
    if (cwd === project.root || args[0] !== "status") return;
    if (!readFileSync(project.storage, "utf8").includes('"publishing"')) return;
    project.during.after = undefined;
    act();
  };
}

it.each(["a merge", "an interrupted merge"])(
  "moves no other branch when the user switches at the last look at the sources of %s",
  async (kind) => {
    const project = setup();
    const base = git(project.root, "rev-parse", "main");
    if (kind === "an interrupted merge") await crashBeforeMainMoves(project);
    duringLastSourceStatus(project, () => git(project.root, "checkout", "-q", "-b", "other"));
    await project.start((cake) =>
      Effect.gen(function* () {
        if (kind === "a merge") yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        const queue = yield* cake.until((item) => item?.problem !== undefined);
        expect(queue?.problem?.detail).toContain("is on other");
        expect(git(project.root, "rev-parse", "other", "main")).toBe(`${base}\n${base}`);
        git(project.root, "checkout", "-q", "main");
        yield* cake.until(() =>
          cake.request("alpha").pipe(Effect.map((item) => item?.state === "landed")),
        );
      }),
    );
    expect(project.announced).toEqual(["alpha"]);
    expect(project.during.after).toBeUndefined();
    expect(git(project.root, "rev-parse", "other")).toBe(base);
    expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
    expect(git(project.root, "status", "--porcelain")).toBe("");
  },
  60_000,
);

it("does not bring back a commit that the user drops from main at the last look at the sources", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      writeFileSync(join(project.root, "dropped.txt"), "dropped\n");
      git(project.root, "add", "dropped.txt");
      git(project.root, "commit", "-qm", "Dropped");
      duringLastSourceStatus(project, () => git(project.root, "reset", "-q", "--keep", "HEAD~1"));
      yield* cake.until(settled);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "landed" });
    }),
  );
  expect(project.during.after).toBeUndefined();
  expect(project.checks()).toHaveLength(2);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it("merges work that main once had and took back", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      const worktree = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      writeFileSync(join(project.root, "other.txt"), "other\n");
      git(project.root, "add", "-A");
      git(project.root, "commit", "-qm", "Other");
      git(project.root, "cherry-pick", git(worktree, "rev-parse", "HEAD"));
      git(project.root, "revert", "--no-edit", "HEAD");
      yield* cake.until(settled);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "landed" });
    }),
  );
  expect(readFileSync(join(project.root, "alpha.txt"), "utf8")).toBe("alpha\n");
  expect(project.checks()).toHaveLength(1);
}, 60_000);

it("gives back work whose changes are only in a merge commit, and merges what a plain merge brings", async () => {
  const project = setup();
  const correcting = gate();
  project.during.prompted = correcting.wait;
  await project.start((cake) =>
    Effect.gen(function* () {
      const amended = yield* cake.join("amended", { "amended.txt": "amended\n" });
      const plain = yield* cake.join("plain", { "plain.txt": "plain\n" });
      writeFileSync(join(project.root, "other.txt"), "other\n");
      git(project.root, "add", "-A");
      git(project.root, "commit", "-qm", "Other");
      git(plain, "merge", "-q", "--no-edit", "main");
      git(amended, "merge", "-q", "--no-commit", "main");
      writeFileSync(join(amended, "only-in-merge.txt"), "kept\n");
      git(amended, "add", "-A");
      git(amended, "commit", "-qm", "Merge main and add a file");
      yield* cake.redeclare("amended");
      yield* cake.redeclare("plain");
      yield* cake.until(() =>
        cake.request("amended").pipe(Effect.map((item) => item?.returned !== undefined)),
      );
      yield* cake.pass;
      expect((yield* cake.work)?.workers).toMatchObject([{ sessionId: "amended", role: "rebase" }]);
      correcting.open();
      yield* cake.until(() =>
        cake.request("amended").pipe(Effect.map((item) => item?.state === "failed")),
      );
      yield* cake.until(settled);
      expect(yield* cake.request("plain")).toMatchObject({ state: "landed" });
    }),
  );
  expect(project.prompts).toMatchObject([
    { sessionId: "amended", text: expect.stringContaining("merge commit") },
  ]);
  expect(project.subjects()).toEqual(["Work of plain", "Other", "Base"]);
}, 60_000);

it("moves main although the repository squashes merges into it by default", async () => {
  const project = setup();
  git(project.root, "config", "branch.main.mergeOptions", "--squash");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(settled);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "landed" });
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  expect(git(project.root, "status", "--porcelain")).toBe("");
}, 60_000);

it("records no merge when Git reports success and main is not at the checked commit", async () => {
  const project = setup();
  const base = git(project.root, "rev-parse", "main");
  project.during.after = (_cwd, args) => {
    if (args[0] === "merge") git(project.root, "update-ref", "refs/heads/main", base);
  };
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.summary).toBe("Waiting for the main checkout");
      expect(yield* messages(cake)).toEqual([
        [
          "The merge queue stopped: Waiting for the main checkout.",
          `The work passed its check, but Git could not merge it into ${project.root}: it reported success, but main is not at ${project.checks()[0]?.slice(0, 12)}.`,
          "Nothing was merged. “alpha work” keeps its place and waits.",
          "Cake keeps trying. As soon as it works, the queue goes on by itself.",
        ],
      ]);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "ready", readyToMerge: true });
      expect(git(project.root, "status", "--porcelain")).toBe("");
      project.during.after = undefined;
      yield* cake.until(settled);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "landed" });
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it.each(["before", "after"])(
  "never merges unchecked work that relied on the check command, removed %s it joined",
  async (moment) => {
    const project = setup();
    await project.start((cake) =>
      Effect.gen(function* () {
        const workspacePath = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        const joined = yield* cake.request("alpha");
        yield* cake.storage.updateAutoMerge(joined?.id ?? "", "canceled", "", undefined, undefined);
        const declare = (turnId: string, validationPassed?: boolean) =>
          Effect.gen(function* () {
            project.executing([turnId]);
            const result = yield* report(
              { sessionId: "alpha", workingDirectory: workspacePath, sessionDirectory: "" },
              {
                readyToMerge: true,
                taskCompleted: true,
                ...(validationPassed ? { validationPassed } : null),
              },
            );
            yield* cake.storage.updateAutoMerge(turnId, "ready");
            return result;
          });
        expect(yield* declare("turn-unchecked")).toEqual({ eligible: true });
        if (moment === "after") yield* cake.pass;
        project.configure({ mergeCheckCommand: "" });
        for (let pass = 0; pass < 20; pass += 1) {
          yield* cake.pass;
          yield* Effect.sleep("50 millis");
        }
        expect(yield* cake.request("alpha")).toMatchObject({ state: "ready", readyToMerge: true });
        expect(project.subjects()).toEqual(["Base"]);

        // The same turn cannot replace its declaration.
        expect(
          yield* report(
            { sessionId: "alpha", workingDirectory: workspacePath, sessionDirectory: "" },
            { readyToMerge: true, taskCompleted: true, validationPassed: true },
          ),
        ).toMatchObject({ eligible: false, reason: expect.stringContaining("new turn") });
        // Its own claim is what a project without a check command asks for.
        yield* cake.storage.invalidateAutoMerge(workspacePath);
        expect(yield* declare("turn-checked", true)).toEqual({ eligible: true });
        yield* cake.until(() =>
          cake.request("alpha").pipe(Effect.map((item) => item?.state === "landed")),
        );
      }),
    );
    expect(project.checks()).toEqual([]);
    expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  },
  60_000,
);

it("does not move main when the user stops the batch while Cake inspects the main checkout", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      const run = yield* actDuring;
      project.during.after = async (cwd, args) => {
        if (cwd !== project.root || args[0] !== "status") return;
        project.during.after = undefined;
        await run(cake.user.stop);
      };
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(isStopped);
      expect(project.subjects()).toEqual(["Base"]);
      expect(git(project.root, "status", "--porcelain")).toBe("");
      yield* cake.startNow;
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it("cannot start a merge once Stop came first", async () => {
  const project = setup();
  const inspecting = gate();
  const merges: string[] = [];
  project.during.before = (cwd, args) => {
    if (args[0] === "merge") merges.push(args.join(" "));
    if (cwd === project.root && args[0] === "status") return inspecting.wait();
  };
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.pass;
      yield* inspecting.reached;
      yield* cake.user.stop;
      inspecting.open();
      yield* cake.until(isStopped);
    }),
  );
  expect(merges).toEqual([]);
  expect(project.subjects()).toEqual(["Base"]);
  expect(git(project.root, "status", "--porcelain")).toBe("");
}, 60_000);

it("confirms Stop only after a merge that had already started", async () => {
  const project = setup();
  const merging = gate();
  project.during.before = (_cwd, args) => {
    if (args[0] === "merge") return merging.wait();
  };
  await project.start((cake) =>
    Effect.gen(function* () {
      const workspace = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.pass;
      yield* merging.reached;
      let confirmed = false;
      const stop = yield* cake.user.stop.pipe(
        Effect.tap(() => Effect.sync(() => (confirmed = true))),
        Effect.forkChild,
      );
      yield* Effect.sleep("1 second");
      expect(confirmed).toBe(false);
      expect(project.subjects()).toEqual(["Base"]);
      merging.open();
      yield* Fiber.join(stop);
      // Everything about the merge is final then.
      expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
      const records = yield* cake.records();
      expect(records.find((item) => item.worktreePath === workspace)).toMatchObject({
        landedTargetCommit: git(project.root, "rev-parse", "main"),
      });
    }),
  );
}, 60_000);

it("can be stopped at once while a check runs", async () => {
  const project = setup();
  writeFileSync(project.at("hold"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      yield* cake.user.stop.pipe(Effect.timeout("2 seconds"));
      expect(existsSync(project.at("hold"))).toBe(true);
    }),
  );
  expect(project.subjects()).toEqual(["Base"]);
}, 60_000);

it.each(["during the check", "while Cake inspects the main checkout"])(
  "checks again with the new command when it changes %s",
  async (moment) => {
    const project = setup();
    const change = () =>
      project.configure({ mergeCheckCommand: `echo again >> '${project.at("second")}'` });
    if (moment === "during the check") writeFileSync(project.at("hold"), "");
    else
      project.during.after = (cwd, args) => {
        if (cwd === project.root && args[0] === "status") change();
      };
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.until(() => project.checks().length === 1);
        if (moment === "during the check") {
          change();
          rmSync(project.at("hold"));
        }
        yield* cake.until(settled);
      }),
    );
    expect(readFileSync(project.at("second"), "utf8")).toBe("again\n");
    expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  },
  60_000,
);

it("checks again when the command changed before an interrupted merge is finished", async () => {
  const project = setup();
  const { index } = await crashBeforeMainMoves(project);
  writeFileSync(join(project.root, ".git/index"), readFileSync(index));
  project.configure({
    mergeCheckCommand: `git -C '${project.root}' log -1 --format=%s main >> '${project.at("second")}'`,
  });
  await project.start((cake) => cake.until(settled));
  expect(readFileSync(project.at("second"), "utf8")).toBe("Base\n");
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  expect(git(project.root, "status", "--porcelain")).toBe("");
}, 60_000);

it("keeps the record of a merge that it could not take back, says so, and finishes it later", async () => {
  const project = setup();
  const lock = join(project.root, ".git/index.lock");
  refuseMerge(project, () => writeFileSync(lock, ""));
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      const queue = yield* cake.until((item) => item?.problem?.summary === "Unfinished merge");
      expect(queue?.problem?.detail).toContain("index.lock");
      const [message] = yield* messages(cake);
      expect(message?.slice(0, 2)).toEqual([
        "The merge queue stopped: Unfinished merge.",
        "Cake was interrupted while it merged, and could neither finish that merge nor take it back. Nothing else merges before that.",
      ]);
      // Cake cannot tell yet whether this work has merged.
      expect(message?.slice(-2)).toEqual([
        "“alpha work” keeps its place and waits.",
        "Cake keeps trying. As soon as it works, the queue goes on by itself.",
      ]);
      // The timer of the work ran out, but nothing starts before this is settled.
      expect(queue?.startsAt).toBeUndefined();
      expect(project.subjects()).toEqual(["Base"]);
      project.during.before = undefined;
      rmSync(lock);
      yield* cake.until(() =>
        cake.request("alpha").pipe(Effect.map((item) => item?.state === "landed")),
      );
    }),
  );
  expect(git(project.root, "rev-parse", "main")).toBe(project.checks()[0]);
  expect(project.checks()).toHaveLength(1);
  expect(git(project.root, "status", "--porcelain")).toBe("");
}, 60_000);

it("keeps the record of a merge whose receipts could not be saved, and saves them later", async () => {
  const project = setup();
  project.during.after = (_cwd, args) => {
    if (args[0] === "merge") chmodSync(project.at("catalog"), 0o500);
  };
  // Saving works again before Cake removes the checkout of the batch.
  project.during.before = (_cwd, args) => {
    if (args[0] === "worktree") chmodSync(project.at("catalog"), 0o700);
  };
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until((item) => item?.problem !== undefined);
      expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
      chmodSync(project.at("catalog"), 0o700);
      yield* cake.until(() =>
        cake.request("alpha").pipe(Effect.map((item) => item?.state === "landed")),
      );
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  expect(project.checks()).toHaveLength(1);
}, 60_000);

it.each<{ what: string; onMain: string; work: Record<string, string> }>([
  { what: "main alone fails", onMain: "BROKEN\n", work: { "alpha.txt": "alpha\n" } },
  { what: "the work fails on it", onMain: "", work: { "right.txt": "right\n" } },
])(
  "judges against the current main when it moves during a check in which $what",
  async ({ onMain, work }) => {
    const project = setup();
    const name = onMain ? "shared.txt" : "left.txt";
    writeFileSync(join(project.root, name), onMain || "left\n");
    git(project.root, "add", "-A");
    git(project.root, "commit", "-qm", "Break main");
    writeFileSync(project.at("hold"), "");
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", work);
        yield* cake.until(() => project.checks().length === 1);
        git(project.root, "revert", "--no-edit", "HEAD");
        rmSync(project.at("hold"));
        yield* cake.until((queue) => queue === undefined || queue.problem !== undefined);
        yield* cake.until(settled);
        expect(yield* cake.request("alpha")).toMatchObject({ state: "landed" });
        expect(
          (yield* cake.storage.state()).coordinatorDigest?.filter(
            (item) => item.autoMergeOutcome?.merged === false,
          ) ?? [],
        ).toEqual([]);
      }),
    );
    expect(project.prompts).toEqual([]);
    expect(project.agent.asked).toEqual([]);
  },
  60_000,
);

it("combines again before it blames a conflict on work, when main moved meanwhile", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "shared.txt": "from alpha\n" });
      writeFileSync(join(project.root, "shared.txt"), "from main\n");
      git(project.root, "commit", "-qam", "Conflict");
      project.during.before = (_cwd, args) => {
        if (!args.includes("rebase")) return;
        project.during.before = undefined;
        git(project.root, "revert", "--no-edit", "HEAD");
      };
      yield* cake.until(settled);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "landed" });
    }),
  );
  expect(project.prompts).toEqual([]);
}, 60_000);

/** The user's own commit on top of the merge, and work of his that is staged and edited again. */
function continueOnMain(root: string) {
  writeFileSync(join(root, "mine.txt"), "mine\n");
  git(root, "add", "mine.txt");
  git(root, "commit", "-qm", "Mine", "--", "mine.txt");
  writeFileSync(join(root, "mine.txt"), "staged\n");
  git(root, "add", "mine.txt");
  writeFileSync(join(root, "mine.txt"), "edited again\n");
}
function expectOwnWork(root: string) {
  expect(git(root, "show", ":mine.txt")).toBe("staged");
  expect(readFileSync(join(root, "mine.txt"), "utf8")).toBe("edited again\n");
  expect(git(root, "status", "--porcelain")).toBe("MM mine.txt");
}

it.each(["right after the merge", "before its receipts could be saved"])(
  "records a merge that the user committed on top of %s, and keeps what he staged",
  async (moment) => {
    const project = setup();
    let checked = "";
    project.during.after = (_cwd, args) => {
      if (args[0] !== "merge") return;
      checked = git(project.root, "rev-parse", "main");
      if (moment !== "right after the merge") return chmodSync(project.at("catalog"), 0o500);
      continueOnMain(project.root);
    };
    await project.start((cake) =>
      Effect.gen(function* () {
        const workspace = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        if (moment !== "right after the merge") {
          yield* cake.until((item) => item?.problem?.summary === "Unfinished merge");
          continueOnMain(project.root);
          chmodSync(project.at("catalog"), 0o700);
        }
        yield* cake.until(() =>
          cake.request("alpha").pipe(Effect.map((item) => item?.state === "landed")),
        );
        const records = yield* cake.records();
        expect(records.find((item) => item.worktreePath === workspace)).toMatchObject({
          landedTargetCommit: checked,
        });
      }),
    );
    expect(project.checks()).toEqual([checked]);
    expect(project.subjects()).toEqual(["Mine", "Work of alpha", "Base"]);
    expectOwnWork(project.root);
  },
  60_000,
);

it("takes back an interrupted merge under the user's later commit, and keeps what he staged", async () => {
  const project = setup();
  const { index } = await crashBeforeMainMoves(project);
  writeFileSync(join(project.root, ".git/index"), readFileSync(index));
  continueOnMain(project.root);
  await project.start((cake) =>
    cake.until(() => cake.request("alpha").pipe(Effect.map((item) => item?.state === "landed"))),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Mine", "Base"]);
  expectOwnWork(project.root);
}, 60_000);

it.each([true, false])(
  "keeps a staged return to the old version of a file that only the user changed (session still waits: %s)",
  async (waits) => {
    const project = setup();
    const unrelated = join(project.root, "unrelated.txt");
    const { index } = await crashBeforeMainMoves(project);
    writeFileSync(join(project.root, ".git/index"), readFileSync(index));
    writeFileSync(unrelated, "changed\n");
    git(project.root, "commit", "-qm", "Mine", "--", "unrelated.txt");
    writeFileSync(unrelated, "base\n");
    git(project.root, "add", "unrelated.txt");
    await project.start((cake) =>
      Effect.gen(function* () {
        const workspace = (yield* cake.request("alpha"))?.workspacePath ?? "";
        if (!waits) yield* cake.storage.invalidateAutoMerge(workspace);
        yield* cake.until(() =>
          Effect.gen(function* () {
            return (
              !(yield* cake.records()).some((item) => item.mergeBatch) &&
              (yield* cake.request("alpha"))?.state === (waits ? "landed" : "canceled")
            );
          }),
        );
      }),
    );
    expect(git(project.root, "show", ":unrelated.txt")).toBe("base");
    expect(readFileSync(unrelated, "utf8")).toBe("base\n");
    expect(git(project.root, "status", "--porcelain")).toBe("M  unrelated.txt");
    expect(project.subjects()).toEqual(
      waits ? ["Work of alpha", "Mine", "Base"] : ["Mine", "Base"],
    );
  },
  60_000,
);

it.each(["a commit", "an uncommitted file"])(
  "leaves out work that got %s by hand while it was checked, and merges the rest",
  async (change) => {
    const project = setup();
    writeFileSync(project.at("hold"), "");
    await project.start((cake) =>
      Effect.gen(function* () {
        const workspace = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.join("beta", { "beta.txt": "beta\n" });
        yield* cake.until(() => project.checks().length === 1);
        writeFileSync(join(workspace, "later.txt"), "later\n");
        if (change === "a commit") {
          git(workspace, "add", "-A");
          git(workspace, "commit", "-qm", "Later");
        }
        rmSync(project.at("hold"));
        yield* cake.until(settled);
        expect(yield* cake.request("beta")).toMatchObject({ state: "landed" });
        expect(yield* cake.request("alpha")).toMatchObject({
          state: "failed",
          outcome: { merged: false },
          message: expect.stringContaining(change === "a commit" ? "HEAD is now" : "later.txt"),
        });
        expect(readFileSync(join(workspace, "later.txt"), "utf8")).toBe("later\n");
      }),
    );
    expect(project.subjects()).toEqual(["Work of beta", "Base"]);
  },
  60_000,
);

it("does not resolve a session that got a commit by hand while Git merged its checked work", async () => {
  const project = setup();
  let workspace = "";
  project.during.before = (_cwd, args) => {
    if (args[0] === "merge") git(workspace, "commit", "-q", "--allow-empty", "-m", "Later");
  };
  await project.start((cake) =>
    Effect.gen(function* () {
      workspace = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(settled);
      expect(yield* cake.request("alpha")).toMatchObject({
        state: "failed",
        outcome: { merged: true, resolutionSucceeded: false },
      });
    }),
  );
  expect(git(workspace, "log", "-1", "--format=%s")).toBe("Later");
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it.each(["the session gets a message", "the command changes"])(
  "drops a failed check when %s right before an agent is told",
  async (what) => {
    const project = setup();
    writeFileSync(join(project.root, "left.txt"), "left\n");
    git(project.root, "add", "-A");
    git(project.root, "commit", "-qm", "Prepare");
    await project.start((cake) =>
      Effect.gen(function* () {
        const workspace = yield* cake.join("alpha", { "right.txt": "right\n" });
        // The check is done. What follows is the last look at main before the consequences.
        project.during.before = async (cwd, args) => {
          if (cwd !== project.root || !args.includes("refs/heads/main^{commit}")) return;
          if (project.checks().length < 1) return;
          project.during.before = undefined;
          if (what === "the command changes") project.configure({ mergeCheckCommand: "true" });
          else await Effect.runPromise(cake.storage.invalidateAutoMerge(workspace));
        };
        yield* cake.until((item) => item === undefined || item.problem !== undefined);
        yield* cake.pass;
        expect(yield* cake.request("alpha")).toMatchObject({
          state: what === "the command changes" ? "landed" : "canceled",
        });
        expect(
          (yield* cake.storage.state()).coordinatorDigest?.filter(
            (item) => item.autoMergeOutcome?.merged === false,
          ) ?? [],
        ).toEqual([]);
      }),
    );
    expect(project.during.before).toBeUndefined();
    expect(project.prompts).toEqual([]);
    expect(project.agent.asked).toEqual([]);
  },
  60_000,
);

it("undoes nothing while Git cannot say whether main has the merge", async () => {
  const project = setup();
  let checked = "";
  project.during.after = (_cwd, args) => {
    if (args[0] !== "merge") return;
    checked = git(project.root, "rev-parse", "main");
    continueOnMain(project.root);
    project.during.before = (cwd, query) => {
      if (cwd === project.root && ["merge-base", "rev-list"].includes(query[0] ?? ""))
        throw new Error("history is unreadable");
      if (query[0] === "read-tree" || query.includes("reset")) undone.push(query.join(" "));
    };
  };
  const undone: string[] = [];
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      const queue = yield* cake.until((item) => item?.problem?.summary === "Unfinished merge");
      expect(queue?.problem?.detail).toContain("history is unreadable");
      expect(undone).toEqual([]);
      project.during.before = undefined;
      yield* cake.until(() =>
        cake.request("alpha").pipe(Effect.map((item) => item?.state === "landed")),
      );
    }),
  );
  expect(project.checks()).toEqual([checked]);
  expect(project.subjects()).toEqual(["Mine", "Work of alpha", "Base"]);
  expectOwnWork(project.root);
}, 60_000);

/** What a manager would pass on after its review. */
const reviewed = Effect.fn("reviewed")(function* (
  cake: { request(sessionId: string): Effect.Effect<AutoMergeRequest | undefined, unknown> },
  sessionId: string,
) {
  return { sessionId, commit: (yield* cake.request(sessionId))?.commit ?? "" };
});

it("merges only what the merge manager chose, once, and tells it the result", async () => {
  const project = setup();
  project.manage("manager");
  await project.start((cake) =>
    Effect.gen(function* () {
      const manager = cake.as("manager");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      yield* cake.join("gamma", { "gamma.txt": "gamma\n" });
      // Their timer ran out half an hour ago.
      for (let round = 0; round < 3; round += 1)
        expect(yield* cake.pass).toMatchObject({
          managers: [{ projectPath: project.root, sessionId: "manager" }],
        });
      expect((yield* cake.pass)?.startsAt).toBeUndefined();
      expect(project.checks()).toEqual([]);
      expect(yield* manager.inspect).toMatchObject({
        batchStart: "automatic",
        sessions: ["alpha", "beta", "gamma"].map((sessionId) => ({
          sessionId,
          title: `${sessionId} work`,
          status: "waiting",
          baseBranch: "main",
          validationClaimed: true,
        })),
      });

      const chosen = [yield* reviewed(cake, "alpha"), yield* reviewed(cake, "gamma")];
      const calls = yield* Effect.all(
        [manager.start(...chosen), manager.start(...chosen)].map(Effect.result),
        { concurrency: "unbounded" },
      );
      expect(calls.map((call) => call._tag).sort()).toEqual(["Failure", "Success"]);
      yield* cake.until((queue) => queue?.sessions.length === 1 && !queue.activity);
      const again = yield* Effect.flip(manager.start(...chosen));
      expect(again.message).toContain("already merged");
      yield* cake.until(() => project.prompts.length === 1);
      expect(yield* manager.inspect).toMatchObject({
        sessions: [{ sessionId: "beta", status: "waiting" }],
        lastBatch: {
          sessions: [
            { sessionId: "alpha", outcome: "merged", landedCommit: expect.any(String) },
            { sessionId: "gamma", outcome: "merged", landedCommit: expect.any(String) },
          ],
        },
      });
    }),
  );
  expect(project.checks()).toHaveLength(1);
  expect(project.subjects()).toEqual(["Work of gamma", "Work of alpha", "Base"]);
  expect(project.prompts).toMatchObject([
    { sessionId: "manager", text: expect.stringContaining("alpha work") },
  ]);
}, 60_000);

it("refuses everyone but the chosen session, and that session's own work", async () => {
  const project = setup();
  project.manage("alpha");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      const alpha = yield* reviewed(cake, "alpha");
      const beta = yield* reviewed(cake, "beta");
      const refusal = <A, E extends { readonly message: string }, R>(
        call: Effect.Effect<A, E, R>,
      ) => Effect.flip(call).pipe(Effect.map((error) => error.message));
      const outsider = cake.as("beta");
      for (const call of [
        outsider.inspect,
        outsider.start(alpha),
        outsider.correct(alpha, "Do it differently"),
      ])
        expect(
          yield* refusal<unknown, { readonly message: string }, never>(call as never),
        ).toContain("not the project's merge manager");
      const manager = cake.as("alpha");
      expect(yield* refusal(manager.start(beta, alpha))).toContain("its own work");
      expect(yield* refusal(manager.correct(alpha, "Merge me"))).toContain("its own work");
      yield* cake.storage.addChild({
        familyId: "family",
        parentSessionId: "beta",
        parentWorkingDirectory: (yield* cake.request("beta"))?.workspacePath ?? "",
        childSessionId: "beta-child",
        childWorkingDirectory: project.root,
        requestId: "beta-child",
        projectPath: project.root,
        createdAt: "2026-01-01T00:00:00.000Z",
      });
      project.manage("beta-child");
      expect(yield* refusal(cake.as("beta-child").start(beta))).toContain("its family's");
      project.manage("alpha");
      expect(yield* refusal(manager.start({ ...beta, commit: "a".repeat(40) }))).toContain(
        `now declares ${beta.commit}`,
      );
      expect(
        yield* refusal(manager.start({ ...beta, commit: beta.commit.slice(0, 12) })),
      ).toContain(`now declares ${beta.commit}`);
      expect(yield* refusal(manager.start({ ...beta, sessionId: "nobody" }))).toContain(
        "has not declared readiness",
      );
      project.autoMerge(false);
      expect(yield* refusal(manager.start(beta))).toContain("only the user starts batches");
      project.autoMerge(true);
      project.configure({ mergeCheckCommand: "" });
      expect(yield* refusal(manager.start(beta))).toContain("no check command");
      project.manage(undefined);
      expect(yield* refusal(manager.start(beta))).toContain("not the project's merge manager");
      expect(yield* cake.request("alpha")).toMatchObject({ state: "ready", readyToMerge: true });
    }),
  );
  expect(project.checks()).toEqual([]);
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Base"]);
}, 60_000);

it("starts nothing of a review that is out of date, and leaves out work that changes after the start", async () => {
  const project = setup();
  project.manage("manager");
  await project.start((cake) =>
    Effect.gen(function* () {
      const manager = cake.as("manager");
      const alphaTree = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      const stale = yield* reviewed(cake, "alpha");
      const beta = yield* reviewed(cake, "beta");
      git(alphaTree, "commit", "-q", "--allow-empty", "-m", "More of alpha");
      yield* cake.redeclare("alpha");
      expect((yield* Effect.flip(manager.start(beta, stale))).message).toContain("not the");
      yield* cake.pass;
      yield* cake.pass;
      expect(project.checks()).toEqual([]);

      yield* manager.start(beta, yield* reviewed(cake, "alpha"));
      // New input for alpha comes in before the queue takes the batch.
      yield* cake.storage.invalidateAutoMerge(alphaTree);
      yield* cake.until(() => project.prompts.length === 1);
      expect((yield* manager.inspect).lastBatch?.sessions).toMatchObject([
        { sessionId: "beta", outcome: "merged" },
        {
          sessionId: "alpha",
          outcome: "not-merged",
          detail: "New input invalidated merge readiness",
        },
      ]);

      // A choice of which nothing is left also ends, and does not block the next one.
      yield* cake.join("gamma", { "gamma.txt": "gamma\n" });
      const gammaTree = (yield* cake.request("gamma"))?.workspacePath ?? "";
      yield* manager.start(yield* reviewed(cake, "gamma"));
      yield* cake.storage.invalidateAutoMerge(gammaTree);
      yield* cake.until(() => project.prompts.length === 2);
      yield* cake.join("delta", { "delta.txt": "delta\n" });
      yield* manager.start(yield* reviewed(cake, "delta"));
      yield* cake.until(() => project.prompts.length === 3);
    }),
  );
  expect(project.subjects()).toEqual(["Work of delta", "Work of beta", "Base"]);
}, 60_000);

const fixBroken = "--- a/broken.txt\n+++ b/broken.txt\n@@ -1 +1 @@\n-BROKEN\n+fixed\n";

it("diagnoses main and a selection in disposable checkouts, then checks only the manager's repaired selection", async () => {
  const project = setup();
  project.manage("manager");
  await project.start((cake) =>
    Effect.gen(function* () {
      const manager = cake.as("manager");
      const tree = yield* cake.join("broken", { "broken.txt": "BROKEN\n" });
      yield* cake.join("other", { "other.txt": "other\n" });
      yield* cake.join("waiting", { "waiting.txt": "waiting\n" });
      const broken = yield* reviewed(cake, "broken");
      const other = yield* reviewed(cake, "other");
      const target = git(project.root, "rev-parse", "main");
      writeFileSync(join(project.root, "unrelated.txt"), "user edits\n");
      yield* manager.start(broken, other);
      yield* cake.until(() => project.prompts.length === 1);
      expect(project.prompts[0]?.text).toContain("waiting work");
      expect(project.checks()).toHaveLength(1);
      expect((yield* Effect.flip(cake.as("other").diagnose("true"))).message).toContain(
        "not the project's merge manager",
      );
      yield* manager.diagnose(
        "test ! -e broken.txt && cat unrelated.txt && echo target-only && echo overwritten > unrelated.txt",
      );
      yield* cake.until(() => project.prompts.length === 2);
      expect(project.prompts[1]?.text).toContain("base\ntarget-only");
      yield* manager.diagnose(
        "test ! -e other.txt && cat broken.txt && echo changed > broken.txt",
        broken,
      );
      yield* cake.until(() => project.prompts.length === 3);
      expect(project.prompts[2]?.text).toContain("Passed.");
      expect(project.prompts[2]?.text).toContain("BROKEN");
      expect(readFileSync(join(tree, "broken.txt"), "utf8")).toBe("BROKEN\n");
      expect(project.subjects()).toEqual(["Base"]);
      expect(project.checks()).toHaveLength(1);
      expect((yield* manager.inspect).batches).toHaveLength(1);
      yield* manager.correct(other, "Check the integration separately.");
      yield* cake.until(() =>
        cake.request("other").pipe(Effect.map((item) => item?.state === "failed")),
      );
      yield* manager.repair(target, fixBroken.replace("+fixed", "+still BROKEN"), broken);
      yield* cake.until(() => project.prompts.length === 5);
      expect(project.subjects()).toEqual(["Base"]);
      expect(project.checks()).toHaveLength(2);
      yield* manager.repair(target, fixBroken, broken);
      yield* cake.until(() => project.prompts.length === 6);
      expect(project.subjects()).toEqual([
        "Merge queue repair: Fix the combination",
        "Work of broken",
        "Base",
      ]);
      expect(project.checks()).toHaveLength(3);
      expect((yield* manager.inspect).batches[0]?.repair).toMatchObject({
        managerSessionId: "manager",
        commit: project.checks().at(-1),
      });
      expect(git(project.root, "rev-parse", "main")).toBe(project.checks().at(-1));
      expect(readFileSync(join(project.root, "unrelated.txt"), "utf8")).toBe("user edits\n");
      expect(readFileSync(join(project.root, "broken.txt"), "utf8")).toBe("fixed\n");
      expect((yield* manager.inspect).lastBatch?.sessions).toMatchObject([
        {
          sessionId: "broken",
          commit: broken.commit,
          outcome: "merged",
          landedCommit: git(project.root, "rev-parse", "main^"),
        },
      ]);
    }),
  );
}, 60000);

it("recovers the exact checked repair after a crash without changing the session receipt", async () => {
  const project = setup();
  project.manage("manager");
  const saved = project.at("repair-records");
  const index = project.at("repair-index");
  refuseMerge(project, () => {
    copyFileSync(project.storage, saved);
    copyFileSync(join(project.root, ".git/index"), index);
  });
  let source = "";
  await project.start((cake) =>
    Effect.gen(function* () {
      const manager = cake.as("manager");
      yield* cake.join("broken", { "broken.txt": "BROKEN\n" });
      const broken = yield* reviewed(cake, "broken");
      source = broken.commit;
      yield* manager.start(broken);
      yield* cake.until(() => project.prompts.length === 1);
      yield* manager.repair(git(project.root, "rev-parse", "main"), fixBroken, broken);
      yield* cake.until((queue) => queue?.problem?.summary === "Waiting for the main checkout");
      expect(project.checks()).toHaveLength(2);
    }),
  );
  project.during.before = undefined;
  copyFileSync(saved, project.storage);
  copyFileSync(index, join(project.root, ".git/index"));
  writeFileSync(join(project.root, "broken.txt"), "fixed\n");
  writeFileSync(join(project.root, "mine.txt"), "mine\n");
  await project.start((cake) =>
    Effect.gen(function* () {
      // The queue drops the session as soon as it sees a receipt. Wait for settlement
      // to copy that receipt to the readiness outcome as well.
      yield* cake.until(() =>
        cake.request("broken").pipe(Effect.map((item) => item?.state === "landed")),
      );
      expect((yield* cake.request("broken"))?.commit).toBe(source);
      expect((yield* cake.request("broken"))?.outcome?.landedCommit).toBe(
        git(project.root, "rev-parse", "main^"),
      );
    }),
  );
  expect(git(project.root, "rev-parse", "main")).toBe(project.checks().at(-1));
  expect(git(project.root, "status", "--porcelain")).toBe("?? mine.txt");
  expect(project.checks()).toHaveLength(2);
}, 60000);

it("does not transplant a repair after main moves or a selected member leaves", async () => {
  const project = setup();
  project.manage("manager");
  await project.start((cake) =>
    Effect.gen(function* () {
      const manager = cake.as("manager");
      yield* cake.join("broken", { "broken.txt": "BROKEN\n" });
      const tree = yield* cake.join("other", { "other.txt": "other\n" });
      const chosen = [yield* reviewed(cake, "broken"), yield* reviewed(cake, "other")];
      const target = git(project.root, "rev-parse", "main");
      expect((yield* Effect.flip(manager.repair(target, fixBroken, ...chosen))).message).toContain(
        "failed manager check",
      );
      yield* manager.start(...chosen);
      yield* cake.until(() => project.prompts.length === 1);
      yield* manager.repair(target, fixBroken, ...chosen);
      git(project.root, "commit", "--allow-empty", "-qm", "Moved");
      yield* cake.until(() => project.prompts.length === 2);
      expect(project.prompts.at(-1)?.text).toContain(
        "Repair stopped.\n\nThe merge manager’s repair was not applied. The target moved in the meantime, so the patch may not fit any more.\n\nThe merge manager has to review the work again.",
      );
      yield* manager.repair(git(project.root, "rev-parse", "main"), fixBroken, ...chosen);
      yield* cake.storage.invalidateAutoMerge(tree);
      yield* cake.until(() => project.prompts.length === 3);
      expect(project.prompts.at(-1)?.text).toContain(
        "Repair stopped.\n\nThe merge manager’s repair was not applied. The selected work changed in the meantime.",
      );
      expect(project.checks()).toHaveLength(1);
      expect(project.subjects()).toEqual(["Moved", "Base"]);
    }),
  );
}, 60000);

it("leaves work that fails to the manager, who has its session correct it", async () => {
  const project = setup();
  project.manage("manager");
  await project.start((cake) =>
    Effect.gen(function* () {
      const manager = cake.as("manager");
      const tree = yield* cake.join("broken", { "broken.txt": "BROKEN\n" });
      yield* cake.join("fine", { "fine.txt": "fine\n" });
      const broken = yield* reviewed(cake, "broken");
      yield* manager.start(broken, yield* reviewed(cake, "fine"));
      yield* cake.until(() => project.prompts.length === 1);
      expect(project.prompts[0]).toMatchObject({
        sessionId: "manager",
        text: expect.stringContaining("this is BROKEN"),
      });
      for (const part of [
        "Check failed",
        "check.sh",
        "broken.txt",
        "fine.txt",
        "Batch duration",
        "Briefly explain",
        "Other queued work",
      ])
        expect(project.prompts[0]?.text).toContain(part);
      expect(yield* manager.inspect).toMatchObject({
        sessions: ["broken", "fine"].map((sessionId) => ({ sessionId, status: "waiting" })),
        lastBatch: {
          sessions: ["broken", "fine"].map((sessionId) => ({ sessionId, outcome: "not-merged" })),
        },
      });
      yield* cake.pass;
      yield* cake.pass;
      expect(yield* cake.notices).toEqual([]);
      expect(project.checks()).toHaveLength(1);
      expect(project.subjects()).toEqual(["Base"]);

      yield* manager.correct(broken, "Use a word that passes. Output: this is BROKEN");
      expect(project.prompts[1]?.sessionId).toBe("broken");
      for (const part of ["Use a word that passes.", "Session manager", "this is BROKEN"])
        expect(project.prompts[1]?.text).toContain(part);
      expect((yield* Effect.flip(manager.start(broken))).message).toContain("not in the queue");
      // The turn of the fake session ends at once, without new readiness.
      yield* cake.until(() =>
        cake.request("broken").pipe(Effect.map((item) => item?.state === "failed")),
      );
      // The manager can ask for a different correction even at the same commit.
      yield* cake.redeclare("broken");
      const insisted = yield* cake.request("broken");
      yield* cake.storage.updateAutoMerge(
        insisted?.id ?? "",
        "ready",
        "",
        undefined,
        undefined,
        true,
      );
      const first = (yield* cake.storage.state()).autoMergeRequests?.find(
        (item) => item.id === "turn-broken",
      );
      yield* cake.storage.updateAutoMerge(
        first?.id ?? "",
        "canceled",
        "Replaced by new readiness",
        undefined,
        undefined,
        false,
      );
      yield* manager.correct(broken, "Change the wording instead.");
      yield* cake.until(() =>
        cake.request("broken").pipe(Effect.map((item) => item?.state === "failed")),
      );
      expect(project.prompts.at(-1)?.text).toContain("Change the wording instead.");
      yield* manager.start(yield* reviewed(cake, "fine"));
      yield* cake.until(() =>
        project.prompts.some(
          (p) =>
            p.sessionId === "manager" &&
            p.text.includes("fine work") &&
            p.text.includes(": merged"),
        ),
      );
      writeFileSync(join(tree, "broken.txt"), "repaired\n");
      git(tree, "commit", "-qam", "Repair broken");
      yield* cake.redeclare("broken");
      const request = yield* cake.request("broken");
      yield* cake.storage.updateAutoMerge(
        request?.id ?? "",
        "ready",
        "",
        undefined,
        undefined,
        true,
      );
      yield* manager.start(yield* reviewed(cake, "broken"));
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Repair broken", "Work of broken", "Work of fine", "Base"]);
}, 60_000);

it("stops the timer's batch when the user chooses a manager, and the manager's when he takes it back", async () => {
  const project = setup();
  writeFileSync(project.at("hold"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      project.manage("manager");
      yield* cake.until((queue) => queue !== undefined && !queue.activity);
      yield* cake.pass;
      expect(project.checks()).toHaveLength(1);

      yield* cake.as("manager").start(yield* reviewed(cake, "alpha"));
      yield* cake.until(() => project.checks().length === 2);
      expect(
        (yield* Effect.flip(cake.as("manager").start(yield* reviewed(cake, "alpha")))).message,
      ).toContain("a batch is running");
      project.manage(undefined);
      // The timer takes over, in a batch of its own.
      yield* cake.until(() => project.checks().length === 3);
      expect(project.subjects()).toEqual(["Base"]);
      rmSync(project.at("hold"));
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  expect(project.prompts).toEqual([]);
}, 60_000);

it("keeps the timer for other projects of the repository, and Start now for the user", async () => {
  const project = setup({}, ["one", "two"]);
  const [one = "", two = ""] = project.projects;
  project.manage("manager", one);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("managed", { "managed.txt": "managed\n" }, { project: one });
      yield* cake.join("timed", { "timed.txt": "timed\n" }, { project: two });
      const other = yield* Effect.flip(
        cake.as("manager", two).start(yield* reviewed(cake, "timed")),
      );
      expect(other.message).toContain("not the project's merge manager");
      yield* cake.until((queue) => queue?.sessions.length === 1 && !queue.activity);
      expect(project.subjects()).toEqual(["Work of timed", "Base"]);
      yield* cake.pass;
      expect(yield* cake.request("managed")).toMatchObject({ state: "ready" });
      yield* cake.startNow;
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of managed", "Work of timed", "Base"]);
}, 60_000);

it("goes on with a manager's batch after a restart, and tells it the result", async () => {
  const project = setup();
  project.manage("manager");
  writeFileSync(project.at("hold"), "");
  let batchId = "";
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      ({ batchId } = yield* cake.as("manager").start(yield* reviewed(cake, "alpha")));
      yield* cake.until(() => project.checks().length === 1);
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      const queue = yield* cake.until((item) => item?.activity === "checking");
      expect(queue?.sessions).toMatchObject([
        { sessionId: "alpha", inBatch: true },
        { sessionId: "beta", inBatch: false },
      ]);
      rmSync(project.at("hold"));
      yield* cake.until(() => project.prompts.length === 1);
    }),
  );
  expect(project.prompts).toMatchObject([
    { sessionId: "manager", text: expect.stringContaining(batchId) },
  ]);
  expect(project.checks()).toHaveLength(1);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

/** Whether anything reached main, or was left behind in its checkout. */
const expectUntouched = (project: ReturnType<typeof setup>) => {
  expect(project.subjects()).toEqual(["Base"]);
  expect(git(project.root, "status", "--porcelain")).toBe("");
};

it.each([
  { startedBy: "timer", then: "the user chooses a manager", next: "manager" },
  { startedBy: "manager", then: "the user chooses another manager", next: "successor" },
  { startedBy: "manager", then: "its manager is resolved", next: "manager" },
] as const)(
  "takes back an interrupted merge of the $startedBy when $then",
  async ({ startedBy, then, next }) => {
    for (const moment of ["after the index", "before the index"]) {
      const project = setup();
      const { index } = await crashBeforeMainMoves(project, startedBy);
      if (moment === "after the index")
        writeFileSync(join(project.root, ".git/index"), readFileSync(index));
      project.manage(next);
      if (then === "its manager is resolved") project.closed.set("manager", "resolved");
      const checks = project.checks().length;
      const merges: string[] = [];
      project.during.before = (_cwd, args) => {
        if (args[0] === "merge") merges.push(args.join(" "));
      };
      await project.start((cake) =>
        Effect.gen(function* () {
          // The batch goes on after the restart, finds nothing that it may still merge, and ends.
          yield* cake.until(() =>
            cake.batches.pipe(Effect.map(([batch]) => batch?.endedAt !== undefined)),
          );
          yield* cake.until((queue) => queue !== undefined && !queue.activity);
          expect(git(project.root, "status", "--porcelain")).toBe("");
          for (let round = 0; round < 3; round += 1) yield* cake.pass;
          expect(merges).toEqual([]);
          expectUntouched(project);
          expect(project.checks()).toHaveLength(checks);
          expect(yield* cake.request("alpha")).toMatchObject({
            state: "ready",
            readyToMerge: true,
          });
          // The work is not lost: whoever decides now can start it.
          project.closed.clear();
          yield* cake.as(next).start(yield* reviewed(cake, "alpha"));
          yield* cake.until(settled);
        }),
      );
      expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
    }
  },
  60_000,
);

it.each([
  { startedBy: "manager", manager: "manager" },
  { startedBy: "user", manager: "manager" },
] as const)(
  "finishes an interrupted merge that the $startedBy started and may still start",
  async ({ startedBy, manager }) => {
    const project = setup();
    const { candidate, index } = await crashBeforeMainMoves(project, startedBy);
    writeFileSync(join(project.root, ".git/index"), readFileSync(index));
    project.manage(manager);
    const checks = project.checks().length;
    await project.start((cake) => cake.until(settled));
    expect(git(project.root, "rev-parse", "main")).toBe(candidate);
    expect(project.checks()).toHaveLength(checks);
  },
  60_000,
);

/** What a Cake saved whose batches ended with it. */
const forgetRunningBatch = (project: ReturnType<typeof setup>) => {
  const file = queueFile(project.at);
  const { version, data } = JSON.parse(readFileSync(file, "utf8"));
  const { running: _, ...old } = data;
  writeFileSync(file, JSON.stringify({ version, data: old }));
};
/** What a Cake without merge managers saved about a merge. */
const forgetStarter = (project: ReturnType<typeof setup>) => {
  const saved = readFileSync(project.storage, "utf8");
  const old = JSON.stringify(
    JSON.parse(saved, (key, value: unknown) => (key === "startedBy" ? undefined : value)),
  );
  expect(saved).toContain('"startedBy"');
  writeFileSync(project.storage, old);
  forgetRunningBatch(project);
};

it.each([true, false])(
  "takes an interrupted merge without a known starter as permission for nothing (managed: %s)",
  async (managed) => {
    const project = setup();
    const { index } = await crashBeforeMainMoves(project);
    writeFileSync(join(project.root, ".git/index"), readFileSync(index));
    forgetStarter(project);
    if (managed) project.manage("manager");
    const checks = project.checks().length;
    await project.start((cake) =>
      Effect.gen(function* () {
        if (!managed) return yield* cake.until(settled);
        yield* cake.until(() => git(project.root, "status", "--porcelain") === "");
        for (let round = 0; round < 3; round += 1) yield* cake.pass;
      }),
    );
    // The timer may start it again, from the beginning.
    expect(project.checks()).toHaveLength(managed ? checks : checks + 1);
    if (managed) expectUntouched(project);
    else expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  },
  60_000,
);

it.each(["is known", "is unknown"])(
  "records a merge that reached main before the restart, also when a new manager decides and its starter %s",
  async (starter) => {
    const project = setup();
    let checked = "";
    project.during.after = (_cwd, args) => {
      if (args[0] !== "merge") return;
      checked = git(project.root, "rev-parse", "main");
      chmodSync(project.at("catalog"), 0o500);
    };
    let workspace = "";
    await project.start((cake) =>
      Effect.gen(function* () {
        workspace = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.until((item) => item?.problem?.summary === "Unfinished merge");
      }),
    );
    chmodSync(project.at("catalog"), 0o700);
    if (starter === "is unknown") forgetStarter(project);
    project.manage("manager");
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.until(() =>
          cake.request("alpha").pipe(Effect.map((item) => item?.state === "landed")),
        );
        const records = yield* cake.records();
        expect(records.find((item) => item.worktreePath === workspace)).toMatchObject({
          landedTargetCommit: checked,
        });
      }),
    );
    expect(project.checks()).toEqual([checked]);
    expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  },
  60_000,
);

it("holds new validated work of a managed project that has no check command", async () => {
  const project = setup();
  project.manage("manager");
  project.configure({ mergeCheckCommand: "" });
  await project.start((cake) =>
    Effect.gen(function* () {
      const workspace = yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { queued: false });
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.summary).toBe("The project has no check command");
      yield* cake.startNow;
      for (let round = 0; round < 3; round += 1) yield* cake.pass;
      expect(yield* cake.operation(workspace)).toBeUndefined();
      expect(yield* cake.as("manager").inspect).toMatchObject({
        checkCommand: "",
        sessions: [{ sessionId: "alpha", status: "held" }],
      });
      expectUntouched(project);
      // A new command makes it wait for the manager, not for the timer.
      yield* cake.save({ mergeCheckCommand: "true" });
      for (let round = 0; round < 3; round += 1) yield* cake.pass;
      expectUntouched(project);
      yield* cake.as("manager").start(yield* reviewed(cake, "alpha"));
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it("keeps the check command while a manager is chosen", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.choose("manager");
      const refused = yield* Effect.flip(cake.save({ mergeCheckCommand: " " }));
      expect(refused.message).toContain("Only the user can remove the merge manager");
      yield* cake.save({ mergeBatchMinutes: 5 });
      yield* cake.choose(null);
      yield* cake.save({ mergeCheckCommand: "" });
    }),
  );
}, 60_000);

it.each(["during the check", "before main moves", "while Cake is closed"])(
  "never merges a manager's batch on the old command when the user changes it %s",
  async (moment) => {
    const project = setup();
    const changed = { mergeCheckCommand: `git rev-parse HEAD >> '${project.at("second")}'` };
    const second = () =>
      existsSync(project.at("second"))
        ? readFileSync(project.at("second"), "utf8").trim().split("\n")
        : [];
    if (moment === "while Cake is closed") {
      const { candidate, index } = await crashBeforeMainMoves(project, "manager");
      writeFileSync(join(project.root, ".git/index"), readFileSync(index));
      project.configure(changed);
      await project.start((cake) =>
        Effect.gen(function* () {
          // Cake takes the merge back, and the batch goes on with the new command.
          yield* cake.until(settled);
        }),
      );
      expect(second()).toEqual([candidate]);
      expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
      return;
    }
    project.manage("manager");
    const inspecting = gate();
    if (moment === "during the check") writeFileSync(project.at("hold"), "");
    else
      project.during.before = (cwd, args) => {
        if (cwd === project.root && args[0] === "status") return inspecting.wait();
      };
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.as("manager").start(yield* reviewed(cake, "alpha"));
        yield* cake.until(() => project.checks().length === 1);
        if (moment === "before main moves") yield* inspecting.reached;
        expect(second()).toEqual([]);
        yield* cake.save(changed);
        rmSync(project.at("hold"), { force: true });
        inspecting.open();
        yield* cake.until(settled);
      }),
    );
    expect(project.checks()).toHaveLength(1);
    expect(second()).toEqual([git(project.root, "rev-parse", "main")]);
    expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  },
  60_000,
);

it("changes settings and the manager only before or after a merge moves main", async () => {
  for (const change of ["command", "manager", "manager, during a merge of its own"] as const) {
    const direct = change === "manager, during a merge of its own";
    const project = setup(direct ? { mergeCheckCommand: "" } : {});
    const merging = gate();
    project.during.before = (_cwd, args) => {
      if (args[0] === "merge") return merging.wait();
    };
    await project.start((cake) =>
      Effect.gen(function* () {
        const workspace = yield* cake.join(
          "alpha",
          { "alpha.txt": "alpha\n" },
          { queued: !direct },
        );
        yield* cake.pass;
        yield* merging.reached;
        let saved = false;
        const saving = yield* Effect.gen(function* () {
          if (change === "command") yield* cake.save({ mergeCheckCommand: "false" });
          else yield* cake.choose("manager");
        }).pipe(
          Effect.tap(() => Effect.sync(() => (saved = true))),
          Effect.forkChild,
        );
        yield* Effect.sleep("500 millis");
        expect(saved).toBe(false);
        merging.open();
        yield* Fiber.join(saving);
        const records = yield* cake.records();
        expect(records.find((item) => item.worktreePath === workspace)).toMatchObject({
          landedTargetCommit: git(project.root, "rev-parse", "main"),
        });
      }),
    );
    expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  }
}, 60_000);

it("lets only the user merge managed work past its manager", async () => {
  const project = setup();
  project.manage("manager");
  await project.start((cake) =>
    Effect.gen(function* () {
      const alpha = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      const own = yield* cake.join("manager", { "own.txt": "own\n" });
      for (const [sessionId, workspace] of [
        ["alpha", alpha],
        ["manager", own],
      ] as const) {
        const refused = yield* Effect.flip(cake.agentMerge(sessionId, workspace));
        expect(refused.message).toContain("session manager, decides what merges");
        expect(yield* cake.operation(workspace)).toBeUndefined();
      }
      expectUntouched(project);
      yield* cake.userMerge("alpha", alpha);
      yield* cake.until(() =>
        cake.operation(alpha).pipe(Effect.map((item) => item?.phase === "landed")),
      );
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it.each(["an agent's merge", "an automatic merge"])(
  "stops %s that began before the user chose a manager",
  async (kind) => {
    const project = setup({ mergeCheckCommand: "" });
    const measuring = gate();
    const merges: string[] = [];
    await project.start((cake) =>
      Effect.gen(function* () {
        const workspace = yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { queued: false });
        project.during.before = (cwd, args) => {
          if (args[0] === "merge") merges.push(args.join(" "));
          // The last command before main moves. Cake asked for permission before it.
          if (cwd === project.root && args[0] === "diff" && args[1] === "--numstat")
            return measuring.wait();
        };
        if (kind === "an agent's merge")
          yield* cake.agentMerge("alpha", workspace).pipe(Effect.forkChild);
        else yield* cake.pass;
        yield* measuring.reached;
        yield* cake.choose("manager");
        measuring.open();
        yield* cake.until(() =>
          cake.operation(workspace).pipe(Effect.map((item) => item?.phase === "failed")),
        );
        expect((yield* cake.operation(workspace))?.error).toContain("decides what merges");
      }),
    );
    expect(merges).toEqual([]);
    expectUntouched(project);
  },
  60_000,
);

it.each([
  { startedBy: "the user", managed: true },
  { startedBy: "an agent", managed: true },
  { startedBy: "an agent", managed: false },
])(
  "resumes a merge of $startedBy that waited for a conflict during a restart (managed: $managed)",
  async ({ startedBy, managed }) => {
    const project = setup({ mergeCheckCommand: "" });
    let workspace = "";
    const reaches = Effect.fn("reaches")(function* (
      operation: Effect.Effect<{ readonly phase: string; readonly error?: string } | undefined>,
      phase: string,
    ) {
      for (let attempt = 0; attempt < 400; attempt += 1) {
        const current = yield* operation;
        if (current?.phase === phase) return current;
        yield* Effect.sleep("50 millis");
      }
      throw new Error(`The merge did not become ${phase}: ${JSON.stringify(yield* operation)}`);
    });
    await project.start((cake) =>
      Effect.gen(function* () {
        workspace = yield* cake.join("alpha", { "shared.txt": "alpha\n" }, { queued: false });
        writeFileSync(join(project.root, "shared.txt"), "main\n");
        git(project.root, "commit", "-qam", "Change main");
        if (startedBy === "the user") yield* cake.userMerge("alpha", workspace);
        else yield* cake.agentMerge("alpha", workspace);
        yield* reaches(cake.operation(workspace), "stalled");
      }),
    );
    writeFileSync(join(workspace, "shared.txt"), "both\n");
    git(workspace, "add", "shared.txt");
    git(workspace, "-c", "core.editor=true", "rebase", "--continue");
    if (managed) project.manage("manager");
    await project.start((cake) =>
      Effect.gen(function* () {
        // Opening the session continues what the restart interrupted.
        yield* worktreeLandings.inspect({ workspacePath: workspace, sessionId: "alpha" });
        if (managed) {
          const refused = yield* reaches(cake.operation(workspace), "failed");
          expect(refused.error).toContain("decides what merges");
          expect(project.subjects()).toEqual(["Change main", "Base"]);
          expect(git(project.root, "status", "--porcelain")).toBe("");
          yield* cake.userMerge("alpha", workspace);
        }
        yield* reaches(cake.operation(workspace), "landed");
      }),
    );
    expect(project.subjects()).toEqual(["Work of alpha", "Change main", "Base"]);
  },
  60_000,
);

const pausedRebaseMerges = [
  "worktrees.merge",
  "worktrees.merge-and-resolve",
  "the Merge button",
  "Auto-merge",
  "the merge queue",
] as const;
it.each(pausedRebaseMerges)(
  "merges with %s after the session finished its conflicting rebase in Git",
  async (how) => {
    const project = setup(
      how === "the merge queue" ? { mergeBatchMinutes: 0 } : { mergeCheckCommand: "" },
    );
    await project.start((cake) =>
      Effect.gen(function* () {
        const workspace = yield* cake.join("alpha", { "shared.txt": "alpha\n" }, { queued: false });
        const target = { sessionId: "alpha", workspacePath: workspace };
        writeFileSync(join(project.root, "shared.txt"), "main\n");
        git(project.root, "commit", "-qam", "Change main");
        expect(yield* worktreeMerges.rebase(target)).toMatchObject({ outcome: "conflicts" });
        // The window shows the session while the rebase is paused.
        yield* worktreeLandings.inspect(target);
        expect(yield* cake.operation(workspace)).toMatchObject({
          kind: "rebase",
          phase: "stalled",
        });

        writeFileSync(join(workspace, "shared.txt"), "both\n");
        git(workspace, "add", "shared.txt");
        git(workspace, "-c", "core.editor=true", "rebase", "--continue");
        writeFileSync(join(project.root, "later.txt"), "later\n");
        git(project.root, "add", "-A");
        git(project.root, "commit", "-qm", "Later");

        if (how === "worktrees.merge")
          expect(yield* cake.agentMerge("alpha", workspace)).toMatchObject({ outcome: "landed" });
        else if (how === "worktrees.merge-and-resolve")
          expect(yield* worktreeMerges.mergeAndResolve(target)).toMatchObject({
            outcome: "landed-and-resolved",
          });
        else if (how === "the Merge button") {
          yield* cake.userMerge("alpha", workspace);
          // No pass meanwhile: it would judge the declaration from before the rebase.
          yield* cake.operation(workspace).pipe(
            Effect.repeat({
              schedule: Schedule.spaced("50 millis"),
              while: (item) => item?.phase !== "landed",
            }),
            Effect.timeout("20 seconds"),
          );
        } else {
          yield* cake.redeclare("alpha");
          yield* cake.until(() => cake.request("alpha").pipe(Effect.map(isLanded)));
        }
      }),
    );
    expect(project.prompts).toEqual([]);
    expect(project.subjects()).toEqual(["Work of alpha", "Later", "Change main", "Base"]);
  },
  60_000,
);

it("forgets a paused rebase when the session is shown again after Git ended it", async () => {
  const project = setup({ mergeCheckCommand: "" });
  await project.start((cake) =>
    Effect.gen(function* () {
      const workspace = yield* cake.join("alpha", { "shared.txt": "alpha\n" }, { queued: false });
      const target = { sessionId: "alpha", workspacePath: workspace };
      writeFileSync(join(project.root, "shared.txt"), "main\n");
      git(project.root, "commit", "-qam", "Change main");
      yield* worktreeMerges.rebase(target);
      yield* worktreeLandings.inspect(target);
      // Leaves the branch behind main.
      git(workspace, "rebase", "--abort");
      expect(yield* worktreeLandings.inspect(target)).not.toHaveProperty("operation");
      expect(yield* cake.operation(workspace)).toBeUndefined();
    }),
  );
}, 60_000);

it("merges queued work whose session gave up its rebase", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      const workspace = yield* cake.join("alpha", { "shared.txt": "alpha\n" });
      const target = { sessionId: "alpha", workspacePath: workspace };
      writeFileSync(join(project.root, "shared.txt"), "main\n");
      git(project.root, "commit", "-qam", "Change main");
      yield* worktreeMerges.rebase(target);
      yield* worktreeLandings.inspect(target);
      yield* cake.pass;
      expect(yield* cake.stuck).toEqual(["alpha"]);
      expect((yield* cake.request("alpha"))?.message).toBe(
        "A rebase of this session is unfinished",
      );
      expect(yield* messages(cake)).toEqual([
        [
          "The merge queue stopped: A rebase of this session is unfinished.",
          "The session began to rebase its branch, and Git has not finished that. Until then its work cannot merge.",
          "Nothing was merged. “alpha work” keeps its place and waits.",
          "The session has to finish the rebase and declare readiness again, or abort the rebase. Then the queue goes on by itself.",
        ],
      ]);

      git(workspace, "rebase", "--abort");
      git(project.root, "reset", "-q", "--hard", "HEAD~1");
      yield* cake.until(settled);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "landed" });
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it("refuses to merge while Git still has the rebase in progress, and says how to end it", async () => {
  const project = setup({ mergeCheckCommand: "" });
  await project.start((cake) =>
    Effect.gen(function* () {
      const workspace = yield* cake.join("alpha", { "shared.txt": "alpha\n" }, { queued: false });
      const target = { sessionId: "alpha", workspacePath: workspace };
      writeFileSync(join(project.root, "shared.txt"), "main\n");
      git(project.root, "commit", "-qam", "Change main");
      yield* worktreeMerges.rebase(target);
      yield* worktreeLandings.inspect(target);
      // Everything is resolved and staged; only the last step is missing.
      writeFileSync(join(workspace, "shared.txt"), "both\n");
      git(workspace, "add", "shared.txt");
      for (const refusal of [
        Effect.flip(cake.agentMerge("alpha", workspace)),
        Effect.flip(worktreeMerges.mergeAndResolve(target)),
        Effect.flip(cake.userMerge("alpha", workspace)),
      ]) {
        const { message } = yield* refusal;
        expect(message).toContain("git rebase --continue");
        expect(message).toContain("git rebase --abort");
      }
      yield* cake.pass;
      expect(yield* cake.request("alpha")).toMatchObject({
        state: "failed",
        message: expect.stringContaining("git rebase --continue"),
      });
      expect(yield* cake.operation(workspace)).toMatchObject({ kind: "rebase", phase: "stalled" });
      expect((yield* cake.records())[0]).not.toHaveProperty("resolveAfterLanding");
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Change main", "Base"]);
}, 60_000);

it.each([
  { how: "resolved", reason: "it is resolved" },
  { how: "missing", reason: "it does not exist any more" },
  { how: "handed off", reason: "it was handed off to another integration" },
] as const)(
  "lets a $how manager decide nothing, and says why",
  async ({ how, reason }) => {
    const project = setup();
    writeFileSync(project.at("hold"), "");
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.choose("manager");
        const manager = cake.as("manager");
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        const alpha = yield* reviewed(cake, "alpha");
        yield* manager.start(alpha);
        yield* cake.until(() => project.checks().length === 1);
        // Its running batch ends too.
        project.closed.set("manager", how);
        yield* cake.until((queue) => queue !== undefined && !queue.activity);
        rmSync(project.at("hold"));
        expect((yield* Effect.flip(manager.inspect)).message).toContain(reason);
        expect((yield* Effect.flip(manager.start(alpha))).message).toContain(reason);
        expect((yield* Effect.flip(manager.correct(alpha, "Change it."))).message).toContain(
          reason,
        );
        expect((yield* Effect.flip(cake.choose("manager"))).message).toContain(reason);
        expect(yield* cake.pass).toMatchObject({
          managers: [{ projectPath: project.root, sessionId: "manager", problem: reason }],
        });
        expect(project.checks()).toHaveLength(1);
        expectUntouched(project);
        yield* cake.startNow;
        yield* cake.until(settled);
      }),
    );
    expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  },
  60_000,
);

const why = <A, E extends { readonly message: string }, R>(call: Effect.Effect<A, E, R>) =>
  Effect.flip(call).pipe(Effect.map((error) => error.message));
/** Joined just now, so the timer does not start by itself. */
const fresh = { minutesAgo: 0 };

it("checks and merges only the sessions that the user selected, and remembers the batch", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, fresh);
      yield* cake.join("beta", { "beta.txt": "beta\n" }, fresh);
      yield* cake.join("gamma", { "gamma.txt": "gamma\n" }, fresh);
      const beta = yield* cake.reviewed("beta");
      const gamma = yield* cake.reviewed("gamma");
      expect(yield* why(cake.user.start(beta, { ...gamma, commit: "a".repeat(40) }))).toContain(
        `now declares ${gamma.commit}`,
      );
      yield* cake.user.start(beta, gamma);
      const queue = yield* cake.until(() =>
        cake.batches.pipe(Effect.map(([batch]) => batch?.endedAt !== undefined)),
      );
      expect(queue?.sessions).toEqual([{ sessionId: "alpha", inBatch: false }]);
      expect(yield* cake.batches).toMatchObject([
        {
          startedBy: "user",
          targetBranch: "main",
          endedAt: expect.any(Number),
          sessions: [
            { sessionId: "beta", title: "beta work", outcome: "merged" },
            {
              sessionId: "gamma",
              outcome: "merged",
              landedCommit: git(project.root, "rev-parse", "main"),
            },
          ],
          checks: [{ of: "batch", result: "passed", sessionIds: ["beta", "gamma"] }],
        },
      ]);
      expect((yield* cake.batches)[0]?.checks[0]).not.toHaveProperty("estimate");
    }),
  );
  expect(project.checks()).toEqual([git(project.root, "rev-parse", "main")]);
  expect(project.subjects()).toEqual(["Work of gamma", "Work of beta", "Base"]);
}, 60_000);

const merged = (...sessionIds: string[]) => ({
  sessions: sessionIds.map((sessionId) => ({
    sessionId,
    outcome: "merged",
    landedCommit: expect.any(String),
  })),
});

it("shows a whole batch as merged before it closes a session, and runs the next one meanwhile", async () => {
  const project = setup();
  const closing = gate();
  const closed: string[] = [];
  let recorded: unknown;
  await project.start((cake) =>
    Effect.gen(function* () {
      const act = yield* actDuring;
      project.during.closing = async (sessionId) => {
        closed.push(sessionId);
        if (sessionId !== "alpha") return;
        recorded = await act(cake.batches);
        await closing.wait();
      };
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      const seen: Array<MergeQueue | undefined> = [];
      const queue = yield* cake.until((item) => {
        seen.push(item);
        return closed.length > 0 && item?.activity === undefined;
      });
      expect(recorded).toMatchObject([merged("alpha", "beta")]);
      expect(queue).toMatchObject({ sessions: [], closing: ["alpha", "beta"] });
      // No look at the queue ever saw a part of the batch merged.
      expect(new Set(seen.map((item) => item?.closing?.length ?? 0))).toEqual(new Set([0, 2]));

      yield* cake.join("gamma", { "gamma.txt": "gamma\n" });
      const next = yield* cake.until((item) => item?.closing?.length === 3);
      expect(next?.closing).toEqual(["alpha", "beta", "gamma"]);
      yield* cake.until(() =>
        cake.batches.pipe(Effect.map(([batch]) => batch?.endedAt !== undefined)),
      );
      expect(yield* cake.batches).toMatchObject([merged("gamma"), merged("alpha", "beta")]);
      expect(closed).toEqual(["alpha"]);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "ready" });

      closing.open();
      yield* cake.until(settled);
      for (const sessionId of ["alpha", "beta", "gamma"])
        expect(isLanded(yield* cake.request(sessionId))).toBe(true);
    }),
  );
  expect(closed).toEqual(["alpha", "beta", "gamma"]);
  expect(project.announced).toEqual(["alpha", "beta", "gamma"]);
  expect(project.checks()).toHaveLength(2);
  expect(project.subjects()).toEqual(["Work of gamma", "Work of beta", "Work of alpha", "Base"]);
}, 60_000);

it.each(["before the first session closed", "while it deleted the first worktree"])(
  "closes the rest of a merged batch once after Cake quit %s",
  async (moment) => {
    const project = setup();
    const resolvedFirst = moment === "while it deleted the first worktree";
    const quitting = gate();
    await project.start((cake) =>
      Effect.gen(function* () {
        const act = yield* actDuring;
        const alpha = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.join("beta", { "beta.txt": "beta\n" });
        let reached = false;
        project.during.closing = async () => {
          if (resolvedFirst)
            await act(cake.storage.invalidateAutoMerge(alpha, undefined, withdrawnByResolution));
          reached = true;
          await quitting.wait();
        };
        yield* cake.until(() => reached);
        expect(yield* cake.batches).toMatchObject([merged("alpha", "beta")]);
      }),
    );
    const closed: string[] = [];
    project.during.closing = async (sessionId) => void closed.push(sessionId);
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.until(() =>
          Effect.all([cake.request("alpha"), cake.request("beta")]).pipe(
            Effect.map((requests) => requests.every((request) => request?.outcome !== undefined)),
          ),
        );
        for (const sessionId of ["alpha", "beta"])
          expect(yield* cake.request(sessionId)).toMatchObject({
            state: "landed",
            outcome: { merged: true, resolutionSucceeded: true },
          });
        yield* cake.pass;
        expect(yield* cake.batches).toMatchObject([merged("alpha", "beta")]);
      }),
    );
    expect(closed).toEqual(resolvedFirst ? ["beta"] : ["alpha", "beta"]);
    expect(project.announced).toEqual(["alpha", "beta"]);
    expect(project.checks()).toHaveLength(1);
    expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
  },
  60_000,
);

it.each(["cannot be resolved", "fails unexpectedly once"])(
  "closes the rest of a merged batch when its first session %s",
  async (what) => {
    const project = setup();
    const refused = what === "cannot be resolved";
    const closed: string[] = [];
    project.during.closing = async (sessionId) => {
      closed.push(sessionId);
      if (sessionId !== "alpha" || closed.length > 1) return undefined;
      if (refused) return "A program still runs";
      throw new Error("The disk is gone");
    };
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.join("beta", { "beta.txt": "beta\n" });
        yield* cake.until(settled);
        expect(yield* cake.request("beta")).toMatchObject({ state: "landed" });
        expect(yield* cake.request("alpha")).toMatchObject({
          state: refused ? "failed" : "landed",
          outcome: { merged: true, resolutionSucceeded: !refused },
        });
        expect(yield* cake.batches).toMatchObject([merged("alpha", "beta")]);
      }),
    );
    expect(closed).toEqual(refused ? ["alpha", "beta"] : ["alpha", "beta", "alpha"]);
  },
  60_000,
);

it("runs what the user selects during a batch as the next one, with the time of the last as estimate", async () => {
  const project = setup();
  writeFileSync(project.at("hold"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      yield* cake.join("beta", { "beta.txt": "beta\n" }, fresh);
      yield* cake.join("gamma", { "gamma.txt": "gamma\n" }, fresh);
      yield* cake.user.start(yield* cake.reviewed("gamma"));
      expect((yield* cake.pass)?.sessions).toEqual([
        { sessionId: "alpha", inBatch: true },
        { sessionId: "beta", inBatch: false },
        { sessionId: "gamma", inBatch: false, chosen: true },
      ]);
      rmSync(project.at("hold"));
      yield* cake.until((item) => item?.sessions.length === 1 && item.activity === undefined);
      const [last, first] = yield* cake.batches;
      expect(last?.checks[0]?.estimate).toEqual({
        duration: (first?.checks[0]?.endedAt ?? 0) - (first?.checks[0]?.startedAt ?? 0),
        runs: 1,
      });
    }),
  );
  expect(project.subjects()).toEqual(["Work of gamma", "Work of alpha", "Base"]);
}, 60_000);

it("keeps held work out of batches, also a running one and after a restart, until it is released", async () => {
  const project = setup();
  writeFileSync(project.at("hold"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      yield* cake.until(() => project.checks().length === 1);
      yield* cake.user.hold(["alpha"], true);
      yield* cake.until(() => project.checks().length === 2);
      rmSync(project.at("hold"));
      const queue = yield* cake.until(
        (item) => item?.sessions.length === 1 && !item.activity && !item.closing,
      );
      // Someone holds it on purpose, so that is no problem of the queue.
      expect(queue).toEqual({
        projectPaths: [project.root],
        sessions: [{ sessionId: "alpha", inBatch: false, held: true }],
      });
      expect((yield* cake.batches)[0]?.sessions).toMatchObject([
        { sessionId: "alpha", outcome: "left", reason: "Held" },
        { sessionId: "beta", outcome: "merged" },
      ]);
      expect(yield* why(cake.user.start(yield* cake.reviewed("alpha")))).toContain("Held");
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startNow;
      for (let round = 0; round < 5; round += 1) yield* cake.pass;
      expect(project.subjects()).toEqual(["Work of beta", "Base"]);
      const chat = cake.as(projectChatSessionId(project.root));
      expect(yield* why(chat.hold(["alpha"], false))).toContain("only the user can release it");
      yield* cake.user.hold(["alpha"], false);
      yield* cake.until(settled);
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Work of beta", "Base"]);
}, 60_000);

it("keeps work that Project Chat holds in its place, also after a restart, until it is released", async () => {
  const project = setup();
  const chat = projectChatSessionId(project.root);
  const reason = "Waiting for the full check of main";
  writeFileSync(project.at("hold"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      yield* cake.until(() => project.checks().length === 1);
      expect(yield* cake.storage.holdLanding("alpha", chat, reason)).toBeUndefined();
      yield* cake.until(() => project.checks().length === 2);
      rmSync(project.at("hold"));
      const queue = yield* cake.until(
        (item) => item?.sessions.length === 1 && !item.activity && !item.closing,
      );
      expect(queue).toEqual({
        projectPaths: [project.root],
        sessions: [{ sessionId: "alpha", inBatch: false, held: true }],
      });
      expect((yield* cake.request("alpha"))?.message).toContain(reason);
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startNow;
      for (let round = 0; round < 5; round += 1) yield* cake.pass;
      expect(project.subjects()).toEqual(["Work of beta", "Base"]);
      expect(yield* cake.storage.releaseLanding("alpha", chat)).toEqual({
        freshReadinessRequired: false,
      });
      yield* cake.until(settled);
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Work of beta", "Base"]);
}, 60_000);

it("lets the user release what Project Chat holds and tells that chat, but refuses other agents", async () => {
  const project = setup();
  const chat = projectChatSessionId(project.root);
  const reason = "Waiting for the full check of main";
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      expect(yield* cake.storage.holdLanding("alpha", chat, reason)).toBeUndefined();
      yield* cake.startNow;
      for (let round = 0; round < 3; round += 1) yield* cake.pass;
      const alpha = yield* cake.reviewed("alpha");

      // The user cannot start it either while it is held, like work that a merge manager holds.
      expect(yield* why(cake.user.start(alpha))).toContain(reason);
      expect(yield* why(cake.as(chat).hold(["alpha"], false))).toContain(
        "sessions.set-landing-hold",
      );
      yield* cake.choose("manager");
      expect(yield* why(cake.as("manager").hold(["alpha"], false))).toContain(
        "only the user, or Project Chat with sessions.set-landing-hold, can release it",
      );
      expect(yield* why(cake.as("alpha").hold(["alpha"], false))).toContain("not the project's");
      expect(yield* cake.storage.releaseLanding("alpha", "manager")).toBeUndefined();
      yield* cake.choose(null);
      yield* cake.pass;
      expect(project.subjects()).toEqual(["Base"]);
      expect((yield* cake.storage.state()).passiveNotices ?? []).toEqual([]);

      yield* cake.user.hold(["alpha"], false);
      const { passiveNotices = [], coordinatorDigest = [] } = yield* cake.storage.state();
      expect(passiveNotices).toHaveLength(1);
      expect(passiveNotices[0]).toMatchObject({
        recipientSessionId: chat,
        title: "Landing hold released",
        text: expect.stringContaining(reason),
      });
      // Nothing that would wake the chat.
      expect(coordinatorDigest).toEqual([]);
      expect((yield* cake.request("alpha"))?.commit).toBe(alpha.commit);
      yield* cake.user.start(alpha);
      yield* cake.until(settled);
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it("keeps the reason of a hold with it, also after a restart, until it is released", async () => {
  const project = setup();
  const chatId = projectChatSessionId(project.root);
  const reason = "Waiting for the full check of main";
  const session = { sessionId: "alpha", inBatch: false, held: true };
  await project.start((cake) =>
    Effect.gen(function* () {
      const chat = cake.as(chatId);
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { minutesAgo: 0 });
      yield* chat.hold(["alpha"], true, "Waiting for a decision");
      yield* chat.hold(["alpha"], true, reason);
      // Holding it again without a reason does not take the reason away.
      yield* chat.hold(["alpha"], true);
      const queue = yield* cake.until((item) => item?.sessions[0]?.held === true);
      expect(queue?.sessions).toEqual([{ ...session, holdReason: reason }]);
      expect(queue?.startsAt).toBeUndefined();
      expect((yield* chat.inspect).sessions[0]).toMatchObject({
        status: "held",
        reason: `Held in the merge queue: ${reason}`,
      });
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      const chat = cake.as(chatId);
      const held =
        (value: boolean) => (item: { sessions: readonly { held?: true }[] } | undefined) =>
          item?.sessions.length === 1 && (item.sessions[0]?.held === true) === value;
      expect((yield* cake.until(held(true)))?.sessions).toEqual([
        { ...session, holdReason: reason },
      ]);
      yield* chat.hold(["alpha"], false);
      expect((yield* cake.until(held(false)))?.sessions).toEqual([
        { sessionId: "alpha", inBatch: false },
      ]);
      yield* cake.user.hold(["alpha"], true);
      expect(yield* why(chat.hold(["alpha"], true, reason))).toContain(
        "only the user can give the reason",
      );
      expect((yield* cake.until(held(true)))?.sessions).toEqual([session]);
    }),
  );
  expect(project.checks()).toEqual([]);
}, 60_000);

it("stops a batch on request, blames nobody, and merges the work in the next one", async () => {
  const project = setup();
  writeFileSync(project.at("hold"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      expect(yield* why(cake.user.stop)).toContain("no batch is running");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      yield* cake.user.stop;
      expect(yield* cake.pass).toMatchObject({ activity: "checking", stopping: true });
      const queue = yield* cake.until(isStopped);
      expect(queue).toMatchObject({
        sessions: [{ sessionId: "alpha", inBatch: false }],
        problem: { summary: "Stopped" },
      });
      expect(yield* cake.batches).toMatchObject([
        {
          sessions: [{ outcome: "left" }],
          checks: [{ result: "stopped" }],
          problem: { summary: "Stopped" },
        },
      ]);
      expect((yield* cake.storage.state()).coordinatorDigest ?? []).toEqual([]);
      for (let round = 0; round < 5; round += 1) yield* cake.pass;
      expect(project.checks()).toHaveLength(1);
      rmSync(project.at("hold"));
      yield* cake.startNow;
      yield* cake.until(settled);
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it("sends selected work back with a note, and checks the rest of the running batch again", async () => {
  const project = setup();
  const correcting = gate();
  project.during.prompted = correcting.wait;
  writeFileSync(project.at("hold"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      yield* cake.until(() => project.checks().length === 1);
      yield* cake.join("gamma", { "gamma.txt": "gamma\n" }, fresh);
      yield* cake.user.sendBack(
        "Rename the setting.\nAnd test it.",
        yield* cake.reviewed("beta"),
        yield* cake.reviewed("gamma"),
      );
      yield* cake.until(() => project.checks().length === 2);
      expect(yield* cake.request("beta")).toMatchObject({
        returned: {
          by: "user",
          task: "Rename the setting.",
          note: "Rename the setting.\nAnd test it.",
        },
      });
      yield* cake.pass;
      expect(
        (yield* cake.work)?.workers.map(({ sessionId, role }) => [sessionId, role]).sort(),
      ).toEqual([
        ["beta", "rework"],
        ["gamma", "rework"],
      ]);
      correcting.open();
      rmSync(project.at("hold"));
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]).toMatchObject({
        sessions: [
          { sessionId: "alpha", outcome: "merged" },
          { sessionId: "beta", outcome: "returned", reason: "Rename the setting.\nAnd test it." },
        ],
        checks: [
          { result: "stopped", sessionIds: ["alpha", "beta"] },
          { result: "passed", sessionIds: ["alpha"] },
        ],
      });
    }),
  );
  expect(project.prompts.map(({ sessionId }) => sessionId).sort()).toEqual(["beta", "gamma"]);
  for (const { text } of project.prompts) expect(text).toContain("The user writes:\n\nRename");
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it("shows who repairs a stopped queue until a batch merges", async () => {
  const project = setup({ mergeCheckCommand: `true && sh -c "! git grep -l BROKEN"` });
  writeFileSync(join(project.root, "shared.txt"), "BROKEN\n");
  git(project.root, "commit", "-qam", "Break main");
  await project.start((cake) =>
    Effect.gen(function* () {
      const chat = cake.as(projectChatSessionId(project.root));
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("fixer", { "fixed.txt": "fixed\n" }, { queued: false });
      yield* cake.storage.updateAutoMerge(
        "turn-fixer",
        "canceled",
        "",
        undefined,
        undefined,
        false,
      );
      expect(yield* why(chat.assignRepair("fixer"))).toContain("no problem of this queue");
      const queue = yield* cake.until((item) => item?.stopped !== undefined);
      expect(queue).toMatchObject({ stopped: "problem", problem: { cause: "batch" } });
      const [batch] = yield* cake.batches;
      expect(batch?.checks.map(({ of, result }) => [of, result])).toEqual([["batch", "exit"]]);
      expect(batch?.checks[0]?.steps).toMatchObject([
        { command: "true", startedAt: expect.any(Number) },
        { command: `sh -c "! git grep -l BROKEN"`, startedAt: expect.any(Number) },
      ]);
      expect(yield* why(chat.assignRepair("nobody"))).toContain("not a session");
      yield* chat.assignRepair("fixer");
      yield* cake.pass;
      expect((yield* cake.work)?.workers).toMatchObject([
        {
          sessionId: "fixer",
          role: "repair-batch",
          task: `Repairing the merge check: sh -c "! git grep -l BROKEN" fails`,
        },
      ]);
      writeFileSync(join(project.root, "shared.txt"), "repaired\n");
      git(project.root, "commit", "-qam", "Repair main");
      yield* cake.startNow;
      yield* cake.until(settled);
      expect((yield* cake.work)?.workers ?? []).toEqual([]);
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Repair main", "Break main", "Base"]);
}, 60_000);

/** Runs a batch until its check runs, and closes Cake. */
async function closeDuringCheck(
  project: ReturnType<typeof setup>,
  work: Readonly<Record<string, Readonly<Record<string, string>>>> = {
    alpha: { "alpha.txt": "alpha\n" },
  },
) {
  writeFileSync(project.at("hold"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      let minutesAgo = 90;
      for (const [sessionId, files] of Object.entries(work))
        yield* cake.join(sessionId, files, { minutesAgo: (minutesAgo -= 10) });
      yield* cake.until(() => project.checks().length === 1);
    }),
  );
  const check = savedCheck(project.at);
  if (!check) throw new Error("No check was saved");
  expect(isAlive(check.process.pid)).toBe(true);
  return check;
}
const ended = ({ process: { pid } }: SavedCheck) =>
  vi.waitFor(() => expect(isAlive(-pid)).toBe(false), { timeout: 15_000 });
/** Merge queue checkouts, and what a check leaves for the next Cake. */
const leftBehind = (project: ReturnType<typeof setup>) => ({
  checkouts: git(project.root, "worktree", "list")
    .split("\n")
    .filter((line) => line.includes("/merge-queue-")),
  checks: readdirSync(join(project.root, ".git"), { recursive: true, encoding: "utf8" }).filter(
    (name) => name.includes("cake-check-"),
  ),
  running: JSON.parse(readFileSync(queueFile(project.at), "utf8")).data.running,
});
const nothing = { checkouts: [], checks: [], running: [] };
/** Merged work leaves the queue a little before its batch ends. */
const cleanedUp = (project: ReturnType<typeof setup>) =>
  Effect.promise(() =>
    vi.waitFor(() => expect(leftBehind(project)).toEqual(nothing), { timeout: 10_000 }),
  );

it("goes on after a restart with the check that still runs, and leaves nothing of it behind", async () => {
  const project = setup();
  const check = await closeDuringCheck(project, {
    alpha: { "alpha.txt": "alpha\n" },
    beta: { "beta.txt": "beta\n" },
  });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.until((queue) => queue?.activity === "checking");
      for (let round = 0; round < 5; round += 1) {
        yield* cake.pass;
        yield* Effect.sleep("50 millis");
      }
      expect(isAlive(check.process.pid)).toBe(true);
      expect(existsSync(check.worktreePath)).toBe(true);
      const [batch] = yield* cake.batches;
      expect(batch).not.toHaveProperty("problem");
      expect(batch?.checks).toMatchObject([{ id: check.runId, logPath: check.process.logPath }]);
      expect(batch?.checks[0]).not.toHaveProperty("result");
      rmSync(project.at("hold"));
      yield* cake.until(settled);
      expect(yield* cake.batches).toMatchObject([
        {
          sessions: [
            { sessionId: "alpha", outcome: "merged" },
            { sessionId: "beta", outcome: "merged" },
          ],
          checks: [{ result: "passed" }],
        },
      ]);
      yield* cleanedUp(project);
    }),
  );
  expect(project.checks()).toEqual([check.commit]);
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
  expect(readFileSync(check.process.logPath, "utf8")).toBe("");
}, 60_000);

it("merges what passed while Cake was closed, with the time at which it did", async () => {
  const project = setup({ mergeCheckCommand: "" });
  project.configure({ mergeCheckCommand: `sh '${project.at("check.sh")}' && echo second` });
  const check = await closeDuringCheck(project);
  rmSync(project.at("hold"));
  await ended(check);
  await new Promise((resolve) => setTimeout(resolve, 2_000));
  const restartedAt = Date.now();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.until(settled);
      const [run] = (yield* cake.batches)[0]?.checks ?? [];
      expect(run?.result).toBe("passed");
      expect(run?.endedAt).toBeLessThan(restartedAt);
      expect(run?.steps?.[1]?.startedAt).toBeLessThan(restartedAt);
      yield* cleanedUp(project);
    }),
  );
  expect(project.checks()).toEqual([check.commit]);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it("gives a batch that failed while Cake was closed to an agent, and checks nothing again", async () => {
  const project = setup();
  const check = await closeDuringCheck(project, {
    alpha: { "alpha.txt": "alpha\n" },
    beta: { "beta.txt": "BROKEN\n" },
  });
  rmSync(project.at("hold"));
  await ended(check);
  await project.start((cake) =>
    Effect.gen(function* () {
      const queue = yield* cake.until((item) => item?.stopped !== undefined);
      expect(queue?.problem).toMatchObject({
        summary: "The agent did not decide",
        checkId: check.runId,
      });
      expect(yield* cake.batches).toMatchObject([
        { agent: { sessionId: "agent" }, checks: [{ id: check.runId, result: "exit" }] },
      ]);
      yield* cleanedUp(project);
    }),
  );
  expect(project.agent.asked).toMatchObject([expect.stringContaining("this is BROKEN")]);
  expect(project.checks()).toEqual([check.commit]);
  expect(project.subjects()).toEqual(["Base"]);
}, 60_000);

it.each([
  { how: "vanished without an exit code", prepare: () => undefined },
  {
    how: "has a number that another process got since",
    prepare: (project: ReturnType<typeof setup>) => {
      const other = spawn("sleep", ["60"], { detached: true, stdio: "ignore" });
      onTestFinished(() => void other.kill("SIGKILL"));
      const file = queueFile(project.at);
      const saved = JSON.parse(readFileSync(file, "utf8"));
      const { process: check } = saved.data.running[0].checks[0];
      Object.assign(check, { pid: other.pid, startedAt: check.startedAt - 60_000 });
      writeFileSync(file, JSON.stringify(saved));
      return other.pid;
    },
  },
])(
  "runs a check again that $how",
  async ({ prepare }) => {
    const project = setup();
    const check = await closeDuringCheck(project);
    signalGroup(check.process.pid, "SIGKILL");
    await ended(check);
    rmSync(project.at("hold"));
    const other = prepare(project);
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.until(settled);
        expect((yield* cake.batches)[0]?.checks).toMatchObject([
          { result: "stopped" },
          { result: "passed" },
        ]);
      }),
    );
    if (other !== undefined) expect(isAlive(other)).toBe(true);
    expect(project.checks()).toEqual([check.commit, check.commit]);
    expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  },
  60_000,
);

it.each(["passed", "failed"])(
  "runs a check again that %s before the computer restarted",
  async (result) => {
    const project = setup();
    const check = await closeDuringCheck(project);
    signalGroup(check.process.pid, "SIGKILL");
    await ended(check);
    rmSync(project.at("hold"));
    writeFileSync(
      join(check.process.directory, "end"),
      `exit ${result === "passed" ? 0 : 1} 0 1000\n`,
    );
    await project.start((cake) => cake.until(settled));
    expect(project.checks()).toEqual([check.commit, check.commit]);
    expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
    expect(project.prompts).toEqual([]);
  },
  60_000,
);

/** The processes of Cake's own script in the group of a check, with the leader last. */
const supervisorsOf = ({ process: { pid } }: SavedCheck) =>
  execFileSync("ps", ["-A", "-ww", "-o", "pgid=,pid=,command="], { encoding: "utf8" })
    .split("\n")
    .flatMap((line) => {
      const [, group, member] = /^ *(\d+) +(\d+) .*cake-merge-check /.exec(line) ?? [];
      return Number(group) === pid ? [Number(member)] : [];
    })
    .sort((left, right) => Number(left === pid) - Number(right === pid));

it("ends the rest of a check whose main process was killed, and runs it again", async () => {
  const project = setup();
  const check = await closeDuringCheck(project);
  process.kill(check.process.pid, "SIGKILL");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.until((queue) => {
        expect(queue?.problem).toBeUndefined();
        return project.checks().length === 2;
      });
      expect(isAlive(-check.process.pid)).toBe(false);
      rmSync(project.at("hold"));
      yield* cake.until(settled);
      yield* cleanedUp(project);
    }),
  );
  expect(project.checks()).toEqual([check.commit, check.commit]);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it("starts no second check while something of the first may run, and does not stop it", async () => {
  const project = setup();
  const waiting = `sh -c 'while [ -e "${project.at("hold")}" ]; do sleep 0.05; done' leftover`;
  project.configure({ mergeCheckCommand: `${waiting} & sh '${project.at("check.sh")}'` });
  const check = await closeDuringCheck(project);
  // The supervisor and its time limit, which would end the rest.
  for (const pid of supervisorsOf(check)) process.kill(pid, "SIGKILL");
  await vi.waitFor(() => expect(isAlive(check.process.pid)).toBe(false));
  await project.start((cake) =>
    Effect.gen(function* () {
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem).toMatchObject({
        summary: "An earlier check may still run",
        detail: expect.stringContaining(String(check.process.pid)),
      });
      yield* cake.user.stop;
      yield* Effect.sleep("2 seconds");
      yield* cake.pass;
      expect(isAlive(-check.process.pid)).toBe(true);
      expect(existsSync(check.worktreePath)).toBe(true);
      expect(project.checks()).toHaveLength(1);
      rmSync(project.at("hold"));
      yield* cake.until(isStopped);
    }),
  );
  expect(project.checks()).toHaveLength(1);
  expect(project.subjects()).toEqual(["Base"]);
}, 60_000);

it("stops a check at its time limit while Cake is closed, and reports that", async () => {
  const project = setup({ mergeCheckTimeoutSeconds: 3 });
  const check = await closeDuringCheck(project);
  await ended(check);
  expect(existsSync(project.at("hold"))).toBe(true);
  await project.start((cake) =>
    Effect.gen(function* () {
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem).toMatchObject({
        summary: "Check ran out of time",
        detail: expect.stringContaining("not finished after 3 seconds"),
      });
      expect((yield* cake.batches)[0]?.checks).toMatchObject([{ result: "timeout" }]);
      yield* cleanedUp(project);
    }),
  );
  expect(project.checks()).toEqual([check.commit]);
  expect(project.subjects()).toEqual(["Base"]);
}, 60_000);

it.each(["after the restart", "just before Cake closes"])(
  "stops a check with everything it started when the user stops the batch %s",
  async (moment) => {
    const project = setup();
    const child = project.at("child");
    // One that a polite signal does not end.
    project.configure({
      mergeCheckCommand: `(trap '' TERM; while [ -e '${project.at("hold")}' ]; do sleep 0.1; done) & echo $! > '${child}'; sh '${project.at("check.sh")}'`,
    });
    const check = await closeDuringCheck(project);
    if (moment === "just before Cake closes")
      await project.start((cake) =>
        Effect.gen(function* () {
          yield* cake.until((queue) => queue?.activity === "checking");
          yield* cake.user.stop;
        }),
      );
    await project.start((cake) =>
      Effect.gen(function* () {
        if (moment === "after the restart") {
          yield* cake.until((queue) => queue?.activity === "checking");
          expect(isAlive(Number(readFileSync(child, "utf8")))).toBe(true);
          yield* cake.user.stop;
        }
        yield* cake.until(isStopped);
        expect(isAlive(-check.process.pid)).toBe(false);
        expect(isAlive(Number(readFileSync(child, "utf8")))).toBe(false);
        expect((yield* cake.batches)[0]).toMatchObject({
          checks: [{ result: "stopped" }],
          problem: { summary: "Stopped" },
        });
        yield* cleanedUp(project);
      }),
    );
    expect(existsSync(project.at("hold"))).toBe(true);
    expect(project.checks()).toEqual([check.commit]);
    expect(project.subjects()).toEqual(["Base"]);
  },
  60_000,
);

it.each(["the command changed", "main moved", "the session left"])(
  "takes no result from before the restart for other work when %s while Cake was closed",
  async (what) => {
    const project = setup();
    const check = await closeDuringCheck(project);
    if (what === "main moved") {
      writeFileSync(join(project.root, "unrelated.txt"), "changed\n");
      git(project.root, "commit", "-qam", "Move main");
    }
    if (what === "the command changed")
      project.configure({ mergeCheckCommand: `echo again >> '${project.at("second")}'` });
    rmSync(project.at("hold"));
    await ended(check);
    await project.start((cake) =>
      Effect.gen(function* () {
        if (what === "the session left") yield* cake.user.hold(["alpha"], true);
        yield* cake.until((queue) =>
          what === "the session left"
            ? cake.batches.pipe(Effect.map(([batch]) => batch?.endedAt !== undefined))
            : settled(queue),
        );
        yield* cleanedUp(project);
      }),
    );
    if (what === "main moved") {
      expect(project.checks()).toHaveLength(2);
      expect(project.checks()[1]).toBe(git(project.root, "rev-parse", "main"));
      expect(project.subjects()).toEqual(["Work of alpha", "Move main", "Base"]);
    } else if (what === "the command changed") {
      expect(readFileSync(project.at("second"), "utf8")).toBe("again\n");
      expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
    } else {
      expect(project.checks()).toHaveLength(1);
      expect(project.subjects()).toEqual(["Base"]);
    }
  },
  60_000,
);

it("loads the file of a Cake whose batches ended with it, and starts such a batch again", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(settled);
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      yield* cake.join("held", { "held.txt": "held\n" });
      yield* cake.user.hold(["held"], true, "Not yet");
    }),
  );
  const file = queueFile(project.at);
  const saved = JSON.parse(readFileSync(file, "utf8"));
  const { running: _, ...data } = saved.data;
  const [alpha] = data.batches;
  const beta = { sessionId: "beta", projectPath: project.root, title: "beta work", commit: "b" };
  const { endedAt: _ended, result: _result, ...run } = alpha.checks[0];
  const { endedAt: _batchEnded, ...open } = alpha;
  data.batches.unshift({ ...open, id: "old", sessions: [beta], checks: [{ ...run, id: "run" }] });
  writeFileSync(file, `${JSON.stringify({ version: 1, data })}\n`);
  await project.start((cake) =>
    Effect.gen(function* () {
      expect(yield* cake.batches).toMatchObject([
        {
          id: "old",
          sessions: [{ sessionId: "beta" }],
          checks: [{ result: "stopped" }],
          problem: { summary: "Interrupted" },
        },
        { sessions: [{ sessionId: "alpha", outcome: "merged" }], checks: [{ result: "passed" }] },
      ]);
      yield* cake.until(() =>
        cake.request("beta").pipe(Effect.map((item) => item?.state === "landed")),
      );
      expect(yield* cake.batches).toHaveLength(3);
      expect(yield* cake.request("held")).toMatchObject({ state: "ready" });
    }),
  );
  expect(existsSync(`${file}.unreadable`)).toBe(false);
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
}, 60_000);

const breakMain = ({ root }: ReturnType<typeof setup>) => {
  writeFileSync(join(root, "shared.txt"), "BROKEN\n");
  git(root, "commit", "-qam", "Break main");
};
/** `worktrees.mergeQueue` as an agent calls it, with the check of its result. */
const readQueue = Effect.fn("readQueue")(function* (
  cake: {
    as(sessionId: string): { inspect: ReturnType<typeof mergeManager.inspect> };
  },
  root: string,
) {
  const inspect = cake.as(projectChatSessionId(root)).inspect;
  const run = Effect.runPromiseWith(yield* Effect.context<Effect.Services<typeof inspect>>());
  const unused = () => Promise.reject(new Error("Only reads"));
  const operations = new CakeOperationRegistry(
    createCakeMergeQueueOperations({
      inspect: () => run(inspect),
      runCommand: unused,
      startBatch: unused,
      requestCorrection: unused,
      rejectWork: unused,
      stopBatch: unused,
      hold: unused,
      setBatchStart: unused,
      assignRepair: unused,
    }),
  );
  const { json } = yield* Effect.promise(() =>
    operations.invoke(
      { command: "worktrees.mergeQueue", input: {} },
      { signal: new AbortController().signal, toolCallId: "read", runtime: {} },
    ),
  );
  return Schema.decodeUnknownSync(ManagedMergeQueue)(json);
});

it.each<{
  stop: string;
  settings?: Partial<ProjectSettings>;
  prepare?: (project: ReturnType<typeof setup>) => void;
  by?: "manager" | "user";
  problem: MergeQueue["problem"];
  /** What the user reads. Numbers of seconds and paths of the test are left out. */
  message: string[];
}>([
  {
    stop: "the agent of a failed batch does not decide",
    prepare: breakMain,
    problem: { summary: "The agent did not decide", detail: "", cause: "batch" },
    message: [
      "The merge check failed, and an agent had to find out how the batch goes on. It ended its turn without a decision.",
      "The command “sh check.sh” failed, N after the check started.\nCake does not recognize an error in the output. Its last line: this is BROKEN",
      "Nothing was merged. “alpha work” and “beta work” keep their places and wait.",
      "Project Chat is told about this and can start the queue again. You don’t have to do anything.",
    ],
  },
  {
    stop: "the check runs out of time",
    settings: { mergeCheckTimeoutSeconds: 1 },
    prepare: ({ at }) => writeFileSync(at("hold"), ""),
    problem: { summary: "Check ran out of time", detail: "", cause: "batch" },
    message: [
      "The check was not finished after N, which is its time limit, so Cake stopped it. Cake does not know why it took so long.",
      "The command “sh check.sh” was still running.",
      "Nothing was merged. “alpha work” and “beta work” keep their places and wait.",
      "Project Chat is told about this and can start the queue again. You don’t have to do anything.",
    ],
  },
  {
    stop: "the check crashes",
    settings: { mergeCheckCommand: "sh -c 'kill -SEGV $$'" },
    problem: { summary: "Check crashed", detail: "", cause: "batch" },
    message: [
      "A program in the check crashed, so there is no result. Cake does not know why it crashed.",
      "It crashed with exit code 139, SIGSEGV. The check had run for N. The command “sh -c 'kill -SEGV $$'” was running at that point.",
      "Nothing was merged. “alpha work” and “beta work” keep their places and wait.",
      "Project Chat is told about this and can start the queue again. You don’t have to do anything.",
    ],
  },
  {
    stop: "a merge manager's batch fails",
    prepare: breakMain,
    by: "manager",
    problem: { summary: "Check failed", detail: "", cause: "batch" },
    message: [
      "The check fails with the work of this batch together. Cake did not check the sessions one by one, so it does not know which one causes it.",
      "The command “sh check.sh” failed, N after the check started.\nCake does not recognize an error in the output. Its last line: this is BROKEN",
    ],
  },
  {
    stop: "Cake cannot finish the batch",
    prepare: ({ during }) => {
      during.before = (_cwd, args) => {
        if (args.includes("--reapply-cherry-picks")) throw new Error("No space left");
      };
    },
    problem: { summary: "Batch stopped", detail: "", cause: "batch" },
    message: [
      "Cake met an error of its own and could not finish the batch. This says nothing about the work.",
      "The error: No space left",
      "Nothing was merged. “alpha work” and “beta work” keep their places and wait.",
      "Project Chat is told about this and can start the queue again. You don’t have to do anything.",
    ],
  },
  {
    stop: "the user stops it",
    prepare: ({ at }) => writeFileSync(at("hold"), ""),
    by: "user",
    problem: { summary: "Stopped", detail: "" },
    message: [
      "The user stopped this batch. Nothing failed.",
      "The command “sh check.sh” was running, N after the check started.",
    ],
  },
])(
  "explains to the user and to Project Chat why the queue stopped after $stop, also after a restart",
  async (item) => {
    const project = setup(item.settings);
    item.prepare?.(project);
    if (item.by === "manager") project.manage("manager");
    const problem = { ...item.problem, detail: expect.stringMatching(/./) };
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.join("beta", { "beta.txt": "beta\n" });
        if (item.by === "manager")
          yield* cake
            .as("manager")
            .start(yield* cake.reviewed("alpha"), yield* cake.reviewed("beta"));
        if (item.by === "user") {
          yield* cake.until(() => project.checks().length === 1);
          yield* cake.user.stop;
        }
        yield* cake.until((queue) => queue?.stopped !== undefined);
        const queue = yield* readQueue(cake, project.root);
        expect(queue).toMatchObject({
          stopped: item.by === "user" ? "user" : "problem",
          problem,
          batches: [{ problem }],
        });
        expect(queue.batches[0]?.problem).toEqual(queue.problem);
        const [notice] = yield* cake.notices;
        const text = notice
          ? notice.autoMergeOutcome?.message.replace(/^The merge queue stopped: .*\n\n/, "")
          : queue.problem?.detail;
        expect(
          text
            ?.replace(/\d+ seconds?/g, "N")
            .replace(/sh '[^”]*…”/g, "sh check.sh”")
            .split("\n\n"),
        ).toEqual(item.message);
        // A stop that somebody wanted, or that the merge manager gets as its result, wakes nobody.
        expect(notice === undefined).toBe(item.by !== undefined);
      }),
    );
    const stored = JSON.parse(readFileSync(project.at("state/merge-queue.json"), "utf8"));
    expect(stored.data.batches[0].problem).toMatchObject(problem);
    await project.start((cake) =>
      Effect.gen(function* () {
        expect(yield* readQueue(cake, project.root)).toMatchObject({ batches: [{ problem }] });
      }),
    );
  },
  60_000,
);

it("lets Project Chat run the queue without a merge manager, and never start one for the user", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      const chat = cake.as(projectChatSessionId(project.root));
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, fresh);
      yield* cake.join("beta", { "beta.txt": "beta\n" }, fresh);
      yield* cake.join("gamma", { "gamma.txt": "gamma\n" }, fresh);
      yield* cake.pass;
      expect(yield* chat.inspect).toMatchObject({
        batchStart: "automatic",
        decides: true,
        mayStart: true,
      });
      yield* chat.start(yield* cake.reviewed("alpha"));
      yield* cake.until((item) => item?.sessions.length === 2 && item.activity === undefined);
      yield* chat.correct(yield* cake.reviewed("gamma"), "Test it.");
      expect(project.prompts).toMatchObject([
        { sessionId: "gamma", text: expect.stringContaining("Project Chat writes:\n\nTest it.") },
      ]);

      yield* chat.setBatchStart("manual");
      const beta = yield* cake.reviewed("beta");
      expect(yield* why(chat.setBatchStart("automatic"))).toContain("Only the user");
      expect(yield* why(chat.start(beta))).toContain("only the user starts batches");
      expect(yield* chat.inspect).toMatchObject({
        batchStart: "manual",
        decides: true,
        mayStart: false,
        batches: [{ startedBy: "project-chat" }],
      });
      // A merge manager does not change that, and then Project Chat only looks.
      project.manage("manager");
      expect(yield* why(cake.as("manager").start(beta))).toContain("only the user starts batches");
      expect(yield* chat.inspect).toMatchObject({ decides: false });
      for (const call of [chat.stop, chat.hold(["beta"], true), chat.correct(beta, "Change it")])
        expect(yield* why(call)).toContain("as merge manager");
      yield* cake.user.start(beta);
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
}, 60_000);

it("starts nothing after an update in a project whose Auto-merge was off, until the user does", async () => {
  const project = setup();
  // The app closed while a merge of the timer was moving main, and Auto-merge was off since.
  await crashBeforeMainMoves(project, "timer");
  forgetRunningBatch(project);
  project.autoMerge(false);
  const checks = project.checks().length;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      yield* cake.until(
        (item) =>
          item?.sessions.length === 2 &&
          item.activity === undefined &&
          git(project.root, "status", "--porcelain") === "",
      );
      for (let round = 0; round < 5; round += 1) yield* cake.pass;
      expectUntouched(project);
      expect(project.checks()).toHaveLength(checks);
      expect(yield* cake.as(projectChatSessionId(project.root)).inspect).toMatchObject({
        batchStart: "manual",
        sessions: [
          { sessionId: "alpha", status: "waiting" },
          { sessionId: "beta", status: "waiting" },
        ],
      });
      yield* cake.startNow;
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
}, 60_000);

/**
 * A check with three steps, each of which notes the commits that it runs on. `types` fails on
 * BROKEN. `tests` fails on FAILING, or as often as `flaky` says. It names the failed test, and runs
 * only that one when Cake asks for a repeat, which waits while `hold-again` exists. `build` waits
 * while `hold-build` exists.
 */
function setupSteps() {
  const project = setup();
  const { at } = project;
  const step = (name: string, script: string) => {
    writeFileSync(
      at(`${name}.sh`),
      `echo "$(git rev-parse HEAD)\${CAKE_MERGE_CHECK_RETRY:+ again}" >> '${at(name)}'\n${script}\n`,
    );
    return `sh '${at(`${name}.sh`)}'`;
  };
  const fail = `{ echo " FAIL  a.test.ts > adds"; echo a.test.ts > "$CAKE_MERGE_CHECK_FAILURE"; exit 1; }`;
  const types = step("types", `if git grep -l BROKEN; then echo "this is BROKEN"; exit 1; fi`);
  const tests = step(
    "tests",
    `while [ -n "$CAKE_MERGE_CHECK_RETRY" ] && [ -e '${at("hold-again")}' ]; do sleep 0.05; done
if [ -s '${at("flaky")}' ]; then sed -i.bak 1d '${at("flaky")}'; ${fail}; fi
if [ -n "$CAKE_MERGE_CHECK_RETRY" ]; then grep -q a.test.ts "$CAKE_MERGE_CHECK_FAILURE" || exit 3; fi
if git grep -l FAILING; then ${fail}; fi`,
  );
  const build = step("build", `while [ -e '${at("hold-build")}' ]; do sleep 0.05; done`);
  project.configure({ mergeCheckCommand: `${types} && ${tests} && ${build}` });
  const ran = (name: "types" | "tests" | "build") =>
    existsSync(at(name)) ? readFileSync(at(name), "utf8").trim().split("\n") : [];
  const failing = `sh -c 'echo part >> "${at("parts")}"; ! git grep -l FAILING'`;
  return {
    ...project,
    ran,
    steps: { types, tests, build },
    /** What the agent runs in place of all tests. */
    failing,
    partRuns: () =>
      existsSync(at("parts")) ? readFileSync(at("parts"), "utf8").trim().split("\n").length : 0,
    failTests: (times: number) => writeFileSync(at("flaky"), "fail\n".repeat(times)),
    /** Everything counts from this commit but the tests, and what never ran. */
    recheck: (commit: string): NonNullable<StartMergeBatchInput["recheck"]> => ({
      commit,
      steps: [
        { step: types, run: "keep", reason: "Only a text file changed" },
        { step: tests, run: "part", command: failing, reason: "The other tests do not read it" },
        { step: build, run: "all" },
      ],
    }),
  };
}
type StepsProject = ReturnType<typeof setupSteps>;
/** What the last batch checked last. */
const lastCheck = Effect.fn("lastCheck")(function* (cake: {
  batches: Effect.Effect<ReadonlyArray<MergeBatchRecord>>;
}) {
  const check = (yield* cake.batches)[0]?.checks.at(-1);
  if (!check?.commit) throw new Error("Nothing was checked");
  return { ...check, commit: check.commit };
});
/** The agent's fix on top of the combined commit, in its own worktree. */
function fixTests({ agent }: StepsProject, combined: string, content = "fixed\n") {
  git(agent.worktree, "reset", "-q", "--hard", combined);
  writeFileSync(join(agent.worktree, "alpha.txt"), content);
  git(agent.worktree, "commit", "-qam", "Fix the tests");
  return git(agent.worktree, "rev-parse", "HEAD");
}
const mainOf = ({ root }: { root: string }) => git(root, "rev-parse", "main");

it.each(["timer", "manager"])(
  "runs only the failed tests again, and merges the batch of the %s when they pass",
  async (by) => {
    const project = setupSteps();
    project.failTests(1);
    if (by === "manager") project.manage("manager");
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
        if (by === "manager")
          yield* cake
            .as("manager")
            .start(yield* cake.reviewed("alpha"), yield* cake.reviewed("beta"));
        yield* cake.until(settled);
        const [batch] = yield* cake.batches;
        expect(batch).toMatchObject({
          unreliable: ["a.test.ts > adds"],
          sessions: [{ outcome: "merged" }, { outcome: "merged" }],
        });
        expect(batch?.problem).toBeUndefined();
        expect(
          batch?.checks.map(({ retry, result, steps }) => [retry, result, steps?.length]),
        ).toEqual([
          [undefined, "exit", 3],
          [true, "passed", 1],
          [undefined, "passed", 1],
        ]);
      }),
    );
    const main = mainOf(project);
    expect(project.ran("types")).toEqual([main]);
    expect(project.ran("tests")).toEqual([main, `${main} again`]);
    expect(project.ran("build")).toEqual([main]);
    expect(project.agent.asked).toEqual([]);
  },
  60_000,
);

it.each([
  { how: "passes while Cake is closed", passes: true },
  { how: "fails while Cake is closed", passes: false },
  { how: "still runs after the restart", passes: true },
  { how: "vanishes", passes: true },
])(
  "goes on after a restart when the second run of failed tests $how",
  async ({ how, passes }) => {
    const project = setupSteps();
    if (passes) project.failTests(1);
    writeFileSync(project.at("hold-again"), "");
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": passes ? "alpha\n" : "FAILING\n" });
        yield* cake.until(() => project.ran("tests").length === 2);
      }),
    );
    const check = savedCheck(project.at);
    if (!check) throw new Error("No check was saved");
    expect(check.retryNote).toBe("a.test.ts\n");
    if (how === "vanishes") signalGroup(check.process.pid, "SIGKILL");
    if (how !== "still runs after the restart") {
      rmSync(project.at("hold-again"));
      await ended(check);
    }
    await project.start((cake) =>
      Effect.gen(function* () {
        if (how === "still runs after the restart") {
          yield* cake.until((queue) => queue?.activity === "checking");
          yield* cake.pass;
          expect(isAlive(check.process.pid)).toBe(true);
          rmSync(project.at("hold-again"));
        }
        yield* cake.until((queue) => settled(queue) || queue?.stopped !== undefined);
        yield* cleanedUp(project);
        const [batch, ...others] = yield* cake.batches;
        expect(others).toEqual([]);
        expect(batch?.checks.map(({ retry, result }) => [retry, result])).toEqual([
          [undefined, "exit"],
          ...(how === "vanishes" ? [[true, "stopped"]] : []),
          [true, passes ? "passed" : "exit"],
          ...(passes ? [[undefined, "passed"]] : []),
        ]);
        if (passes) expect(batch?.unreliable).toEqual(["a.test.ts > adds"]);
      }),
    );
    const { commit } = check;
    expect(project.ran("types")).toEqual([commit]);
    expect(project.ran("tests")).toEqual([
      commit,
      `${commit} again`,
      ...(how === "vanishes" ? [`${commit} again`] : []),
    ]);
    expect(project.ran("build")).toEqual(passes ? [commit] : []);
    expect(project.agent.asked).toHaveLength(passes ? 0 : 1);
    expect(project.subjects()).toEqual(passes ? ["Work of alpha", "Base"] : ["Base"]);
  },
  60_000,
);

it.each(["works", "has just decided"])(
  "starts the work again after a restart when Cake closed while the agent %s",
  async (moment) => {
    const project = setupSteps();
    writeFileSync(project.at("hold-build"), "");
    const working = gate();
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
        project.agent.act = () =>
          Effect.gen(function* () {
            if (moment === "works") yield* Effect.promise(working.wait);
            yield* cake.as("agent").goOn({
              sessions: [yield* cake.reviewed("alpha")],
              ...(yield* wayOut(cake, project)),
            });
            return "complete" as const;
          });
        if (moment === "works") {
          yield* cake.until((queue) => queue?.activity === "repairing");
          yield* working.reached;
        } else yield* cake.until(() => project.ran("build").length === 1);
      }),
    );
    // What the agent let run goes on until Cake is back, and then ends without counting.
    const check = savedCheck(project.at);
    expect(check === undefined).toBe(moment === "works");
    if (check) expect(isAlive(check.process.pid)).toBe(true);
    delete project.agent.act;
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.until(() => project.ran("types").length === 2);
        if (check) expect(isAlive(-check.process.pid)).toBe(false);
        yield* cake.until((queue) => queue?.stopped !== undefined);
        expect(yield* cake.batches).toMatchObject([
          { problem: { summary: "The agent did not decide" } },
          { agent: { sessionId: "agent" }, problem: { summary: "Interrupted" } },
        ]);
        expect((yield* cake.batches)[1]?.checks.every((run) => run.endedAt !== undefined)).toBe(
          true,
        );
        yield* cleanedUp(project);
      }),
    );
    expect(project.agent.asked).toHaveLength(2);
    expect(project.subjects()).toEqual(["Base"]);
  },
  60_000,
);

it("gives the batch to an agent when the failed tests fail again, and runs nothing on main or a part", async () => {
  const project = setupSteps();
  await project.start((cake) =>
    Effect.gen(function* () {
      const work = yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      const queue = yield* cake.until((item) => item?.stopped !== undefined);
      const { commit, id, ...check } = yield* lastCheck(cake);
      expect(project.ran("types")).toEqual([commit]);
      expect(project.ran("tests")).toEqual([commit, `${commit} again`]);
      expect(project.ran("build")).toEqual([]);
      expect(project.agent.asked).toHaveLength(1);
      const alpha = yield* cake.reviewed("alpha");
      for (const part of [
        project.steps.tests,
        "a.test.ts > adds",
        check.steps?.[0]?.logPath ?? "no log",
        mainOf(project),
        commit,
        "alpha work",
        alpha.commit,
        work,
        "beta work",
        "alpha.txt",
        `passed: ${project.steps.types}`,
        `failed: ${project.steps.tests}`,
        `not run: ${project.steps.build}`,
        "context about 120k tokens, prompt cache probably warm for 40 more min, can be tool-pruned",
      ])
        expect(project.agent.asked[0]).toContain(part);
      expect(queue).toMatchObject({
        stopped: "problem",
        problem: { summary: "The agent did not decide", checkId: id, merged: [] },
      });
      expect(queue?.problem?.detail).toContain("a.test.ts > adds");
      expect(queue?.problem?.detail).toContain("and they failed again after");
      expect((yield* cake.batches)[0]).toMatchObject({
        agent: { sessionId: "agent", worktreePath: project.agent.worktree },
      });
      expect(yield* cake.notices).toHaveLength(1);
      for (const sessionId of ["alpha", "beta"])
        expect(yield* cake.request(sessionId)).toMatchObject({ state: "ready" });
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Base"]);
}, 60_000);

it("merges the agent's fix after only the failed and the affected parts ran again", async () => {
  const project = setupSteps();
  let combined = "";
  await project.start((cake) =>
    Effect.gen(function* () {
      // Only the user starts batches here. His start covers the fix.
      yield* setEnabled(project.root, false);
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      yield* cake.join("later", { "later.txt": "later\n" }, { minutesAgo: 40 });
      const sessions = [yield* cake.reviewed("alpha"), yield* cake.reviewed("beta")];
      const repairing = gate();
      project.agent.act = () =>
        Effect.gen(function* () {
          yield* Effect.promise(repairing.wait);
          combined = (yield* lastCheck(cake)).commit;
          const commit = fixTests(project, combined);
          yield* cake.as("agent").goOn({
            sessions,
            repair: { target: mainOf(project), commit, reason: "Use a word that passes" },
            recheck: project.recheck(combined),
          });
          return "complete" as const;
        });
      yield* cake.user.start(...sessions);
      const queue = yield* cake.until((item) => item?.activity === "repairing");
      yield* repairing.reached;
      yield* cake.pass;
      expect(queue?.problem).toBeUndefined();
      expect((yield* cake.pass)?.agentSessionId).toBe("agent");
      expect((yield* cake.work)?.workers).toMatchObject([
        {
          sessionId: "agent",
          role: "repair-batch",
          task: "Repairing the merge check: 1 failing test",
        },
      ]);
      repairing.open();
      yield* cake.until((item) => item?.activity === undefined);
      const [batch] = yield* cake.batches;
      const main = mainOf(project);
      expect(batch).toMatchObject({
        startedBy: "user",
        repair: { managerSessionId: "agent", reason: "Use a word that passes", commit: main },
        sessions: [{ outcome: "merged" }, { outcome: "merged" }],
      });
      expect(batch?.checks.at(-1)).toMatchObject({
        commit: main,
        result: "passed",
        decisions: [
          { step: project.steps.types, from: combined, reason: "Only a text file changed" },
          { step: project.steps.tests, from: combined, command: project.failing },
        ],
      });
      expect(yield* cake.request("later")).toMatchObject({ state: "ready" });
      // Its work is done, so its session closes.
      yield* cake.until(() => Effect.sync(() => !existsSync(project.agent.worktree)));
    }),
  );
  expect(project.ran("types")).toEqual([combined]);
  expect(project.ran("tests")).toEqual([combined, `${combined} again`]);
  expect(project.partRuns()).toBe(1);
  expect(project.ran("build")).toEqual([mainOf(project)]);
  expect(project.agent.asked).toHaveLength(1);
  expect(project.subjects()).toEqual([
    "Merge queue repair: Use a word that passes",
    "Work of beta",
    "Work of alpha",
    "Base",
  ]);
  expect(readFileSync(join(project.root, "alpha.txt"), "utf8")).toBe("fixed\n");
}, 60_000);

it("goes on without the work that the agent rejects, and no later batch takes that along", async () => {
  const project = setupSteps();
  let branch = "";
  await project.start((cake) =>
    Effect.gen(function* () {
      const work = yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      const alpha = yield* cake.reviewed("alpha");
      project.agent.act = () =>
        Effect.gen(function* () {
          const agent = cake.as("agent");
          const { commit } = yield* lastCheck(cake);
          const rest = {
            sessions: [yield* cake.reviewed("beta")],
            recheck: project.recheck(commit),
          };
          expect(yield* why(agent.goOn(rest))).toContain("these are still in the batch: alpha");
          yield* agent.reject(alpha, "Its test never passes.");
          expect(yield* why(agent.reject(alpha, "Again."))).toContain("it is not in the queue");
          yield* agent.goOn(rest);
          return "complete" as const;
        });
      yield* cake.until(settled);
      const [batch] = yield* cake.batches;
      expect(batch?.problem).toBeUndefined();
      expect(batch?.sessions).toMatchObject([
        { sessionId: "alpha", outcome: "left", reason: "Rejected: Its test never passes." },
        { sessionId: "beta", outcome: "merged" },
      ]);
      expect(yield* cake.request("alpha")).toMatchObject({
        state: "failed",
        readyToMerge: false,
        message: expect.stringContaining("rejected this work: Its test never passes."),
        outcome: { merged: false },
      });
      expect(yield* cake.landing("alpha")).toBe("failed");
      // Nothing of it is touched.
      branch = git(work, "rev-parse", "HEAD");
      expect(branch).toBe(alpha.commit);

      yield* cake.join("later", { "later.txt": "later\n" });
      yield* cake.startNow;
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]?.sessions).toMatchObject([{ sessionId: "later" }]);
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("after", { "after.txt": "after\n" });
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]?.sessions).toMatchObject([{ sessionId: "after" }]);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "failed" });
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of after", "Work of later", "Work of beta", "Base"]);
}, 60_000);

it("waits for a session of the batch that is briefly busy, and ends when the agent rejects all work", async () => {
  const project = setupSteps();
  await project.start((cake) =>
    Effect.gen(function* () {
      const work = yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      const alpha = yield* cake.reviewed("alpha");
      project.agent.act = () =>
        Effect.gen(function* () {
          // As while the agent prunes it.
          project.busy.add(work);
          yield* Effect.sleep("2500 millis");
          project.busy.delete(work);
          yield* cake.as("agent").reject(alpha, "It has to be split.");
          return "complete" as const;
        });
      yield* cake.until(settled);
      const [batch] = yield* cake.batches;
      expect(batch?.problem).toBeUndefined();
      expect(batch?.sessions).toMatchObject([{ reason: "Rejected: It has to be split." }]);
      expect(batch?.checks).toHaveLength(2);
    }),
  );
  expect(project.subjects()).toEqual(["Base"]);
}, 60_000);

it("lets the agent look at main and send work back before the rest goes on", async () => {
  const project = setupSteps();
  const correcting = gate();
  project.during.prompted = correcting.wait;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "BROKEN\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      const agent = cake.as("agent");
      let failed = "";
      project.agent.act = () =>
        Effect.gen(function* () {
          if (project.agent.asked.length === 1) {
            failed = (yield* lastCheck(cake)).commit;
            yield* agent.diagnose("test ! -e alpha.txt && echo only main");
            expect(yield* why(agent.diagnose("true"))).toContain("carries out your last decision");
          } else if (project.agent.asked.length === 2)
            yield* agent.diagnose("cat alpha.txt", yield* cake.reviewed("alpha"));
          else {
            yield* agent.correct(yield* cake.reviewed("alpha"), "Use another word.");
            yield* agent.goOn({
              sessions: [yield* cake.reviewed("beta")],
              recheck: {
                commit: failed,
                steps: Object.values(project.steps).map((step) => ({ step, run: "all" as const })),
              },
            });
          }
          return "complete" as const;
        });
      yield* cake.until(() =>
        cake.request("alpha").pipe(Effect.map((item) => item?.returned !== undefined)),
      );
      yield* cake.pass;
      expect((yield* cake.work)?.workers).toContainEqual(
        expect.objectContaining({ sessionId: "alpha", role: "rework", task: "Use another word." }),
      );
      correcting.open();
      yield* cake.until(settled);
      expect(project.agent.asked[1]).toMatch(/Passed\.[^]*\nonly main\n/);
      expect(project.agent.asked[2]).toContain("BROKEN");
      expect((yield* cake.batches)[0]).toMatchObject({
        checks: [{ result: "exit" }, { result: "passed" }],
        sessions: [{ outcome: "returned", reason: "Use another word." }, { outcome: "merged" }],
      });
    }),
  );
  // A failure without named tests goes to the agent at once.
  expect(project.ran("types")).toHaveLength(2);
  expect(project.prompts).toMatchObject([
    { sessionId: "alpha", text: expect.stringContaining("Use another word.") },
  ]);
  expect(project.subjects()).toEqual(["Work of beta", "Base"]);
}, 60_000);

/** A session's changes as its row, its changes view and its branch review show them. */
const shownChanges = Effect.fn("shownChanges")(
  function* (worktreePath: string) {
    const update = yield* worktreeCatalog
      .observe()
      .pipe(
        Stream.runHead,
        Effect.flatMap(Effect.fromOption),
        Effect.provide(
          Layer.merge(
            workLayer(),
            Layer.mock(SessionCatalogChanges, { initialThenChanges: () => Stream.empty }),
          ),
        ),
      );
    if (update._tag !== "Snapshot") throw new Error("Expected a snapshot");
    const panel = yield* worktreeChanges.inspect(worktreePath, {});
    const { range } = yield* resolveBranchComparison({ workspacePath: worktreePath });
    return {
      row: update.worktrees.find((item) => item.worktreePath === worktreePath)?.contributionStats,
      files: panel.files.map((file) => file.path),
      commits: panel.commits.map((commit) => commit.subject),
      reviewed: git(worktreePath, "diff", "--name-only", range.base, range.tip)
        .split("\n")
        .filter(Boolean),
    };
  },
  Effect.provide(Layer.merge(makeGitLive(), NodeFileSystem.layer)),
);

it("shows only the agent's own changes, also on a new combination of its batch", async () => {
  const project = setupSteps();
  const nothing = { row: undefined, files: [], commits: [], reviewed: [] };
  const fix = {
    row: { additions: 1, deletions: 1 },
    files: ["alpha.txt"],
    commits: ["Fix the tests"],
    reviewed: ["alpha.txt"],
  };
  const own = {
    row: { additions: 1, deletions: 0 },
    files: ["beta.txt"],
    commits: ["Work of beta"],
    reviewed: ["beta.txt"],
  };
  const seen: Array<Effect.Success<ReturnType<typeof shownChanges>>> = [];
  const look = (worktree: string) =>
    shownChanges(worktree).pipe(Effect.map((shown) => void seen.push(shown)));
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      const beta = yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      yield* cake.join("gamma", { "gamma.txt": "gamma\n" }, { minutesAgo: 40 });
      const agent = cake.as("agent");
      project.agent.act = (text) =>
        Effect.gen(function* () {
          const combined = /Combined commit, without any repair: ([0-9a-f]{40})/.exec(text)?.[1];
          if (!combined) throw new Error("The agent was told no combined commit");
          const { worktree } = project.agent;
          const first = project.agent.asked.length === 1;
          yield* look(worktree);
          git(worktree, "reset", "-q", "--hard", combined);
          yield* look(worktree);
          const commit = fixTests(project, combined);
          yield* look(worktree);
          yield* look(beta);
          const sessions = [yield* cake.reviewed("alpha"), yield* cake.reviewed("gamma")];
          if (first) yield* agent.correct(yield* cake.reviewed("beta"), "Use another word.");
          const { commit: checked } = yield* lastCheck(cake);
          yield* agent.goOn({
            sessions,
            repair: { target: mainOf(project), commit, reason: "Fix" },
            // Nothing was checked on the moved target yet.
            ...(first
              ? {
                  recheck: {
                    commit: checked,
                    steps: Object.values(project.steps).map((step) => ({
                      step,
                      run: "all" as const,
                    })),
                  },
                }
              : null),
          });
          if (first) {
            // So Cake drops this decision and gives the agent a new combination.
            writeFileSync(join(project.root, "shared.txt"), "moved\n");
            git(project.root, "commit", "-qam", "Moved");
          }
          return "complete" as const;
        });
      yield* cake.until(settled);
      expect(project.agent.asked).toHaveLength(2);
    }),
  );
  expect(seen).toEqual([
    ...[nothing, nothing, fix, own],
    // Until the agent moves to the new combination, its fix is still on the first one.
    ...[fix, nothing, fix, own],
  ]);
  expect(project.subjects()).toEqual([
    "Merge queue repair: Fix",
    "Work of gamma",
    "Work of alpha",
    "Moved",
    "Base",
  ]);
}, 60_000);

const wayOut = Effect.fn("wayOut")(function* (
  cake: { batches: Effect.Effect<ReadonlyArray<MergeBatchRecord>> },
  project: StepsProject,
) {
  const { commit } = yield* lastCheck(cake);
  return {
    repair: { target: mainOf(project), commit: fixTests(project, commit), reason: "Fix" },
    recheck: project.recheck(commit),
  };
});

it.each<{
  how: string;
  outcome?: TurnOutcome;
  /** What happens after a decision that would merge the batch, while its check runs. */
  later?: "turn" | "closed" | "user";
  gives?: string;
  refuses?: true;
  summary: string;
  /** What the user reads about it. */
  says: string;
}>([
  {
    how: "fails",
    outcome: "failed",
    summary: "The agent failed",
    says: "Its turn ended with an error",
  },
  {
    how: "is stopped",
    outcome: "aborted",
    summary: "The agent was stopped",
    says: "Somebody stopped it",
  },
  {
    how: "ends in a way that Cake cannot tell",
    summary: "The agent failed",
    says: "Cake cannot tell how its turn ended",
  },
  {
    how: "gives up",
    gives: "Main is broken.",
    summary: "The agent stopped the batch",
    says: "It gave up, for this reason:\nMain is broken.",
  },
  {
    how: "cannot start",
    refuses: true,
    summary: "No agent could start",
    says: "Cake could not start one",
  },
  {
    how: "fails after its decision",
    outcome: "failed",
    later: "turn",
    summary: "The agent failed",
    says: "Its turn ended with an error",
  },
  {
    how: "is stopped after its decision",
    outcome: "aborted",
    later: "turn",
    summary: "The agent was stopped",
    says: "Somebody stopped it",
  },
  {
    how: "is closed after its decision",
    later: "closed",
    summary: "The agent is gone",
    says: "It cannot go on: it is resolved",
  },
  {
    how: "decided and the user stops the batch",
    later: "user",
    summary: "Stopped",
    says: "Its check had failed before, and an agent had taken over",
  },
])(
  "merges nothing when the agent $how",
  async ({ outcome, later, gives, refuses, summary, says }) => {
    const project = setupSteps();
    if (refuses) project.agent.refuses = refuses;
    writeFileSync(project.at("hold-build"), "");
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
        const ending = gate();
        project.agent.act = () =>
          Effect.gen(function* () {
            if (gives) {
              expect(yield* why(cake.as("agent").giveUp())).toContain("give the reason");
              yield* cake.as("agent").giveUp(gives);
              return "complete" as const;
            }
            if (later) {
              yield* cake.as("agent").goOn({
                sessions: [yield* cake.reviewed("alpha")],
                ...(yield* wayOut(cake, project)),
              });
              if (later === "closed") return "complete" as const;
              yield* Effect.promise(ending.wait);
            }
            return outcome;
          });
        if (later) {
          yield* cake.until(() => project.ran("build").length === 1);
          if (later === "closed") project.closed.set("agent", "resolved");
          if (later === "user") yield* cake.user.stop;
          if (later === "turn") {
            // The check passes first. It still waits for the turn that decided.
            rmSync(project.at("hold-build"));
            yield* cake.until(() =>
              Effect.map(cake.batches, ([batch]) => batch?.checks.at(-1)?.result === "passed"),
            );
            yield* cake.pass;
            ending.open();
          }
        }
        const queue = yield* cake.until((item) => item?.stopped !== undefined);
        expect(queue).toMatchObject({
          stopped: later === "user" ? "user" : "problem",
          problem: { summary, merged: [] },
        });
        // Why there is no decision, and what had failed.
        expect(queue?.problem?.detail).toContain(says);
        expect(queue?.problem?.detail).toContain("a.test.ts > adds");
        if (later === "user") expect(project.agent.stopped).toEqual(["agent"]);
        else {
          const [notice, ...others] = yield* cake.notices;
          expect(others).toEqual([]);
          expect(notice?.autoMergeOutcome?.message).toContain(says);
        }
        expect(yield* cake.request("alpha")).toMatchObject({ state: "ready" });
        if (refuses) {
          expect((yield* cake.batches)[0]?.agent).toBeUndefined();
          expect(project.closed.get("agent")).toBe("resolved");
        } else expect(yield* why(cake.as("agent").diagnose("true"))).toContain("has ended");
      }),
    );
    expect(project.subjects()).toEqual(["Base"]);
  },
  60_000,
);

it.each(["merges", "fails", "is stopped by the user", "is cut off by a restart"])(
  "keeps the agent's session open while its fix is checked, and closes it when the batch %s",
  async (end) => {
    const project = setupSteps();
    const { agent, closed, busy } = project;
    writeFileSync(project.at("hold-build"), "");
    const isClosed = () => Effect.sync(() => closed.get("agent") === "resolved");
    await project.start((cake) =>
      Effect.gen(function* () {
        // So nothing starts again by itself.
        yield* setEnabled(project.root, false);
        yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
        const alpha = yield* cake.reviewed("alpha");
        agent.act = () =>
          Effect.gen(function* () {
            const decision = yield* wayOut(cake, project);
            yield* cake.as("agent").goOn({ sessions: [alpha], ...decision });
            return "complete" as const;
          });
        yield* cake.user.start(alpha);
        yield* cake.until(() => project.ran("build").length === 1);
        for (let look = 0; look < 5; look += 1) {
          yield* cake.pass;
          yield* Effect.sleep("50 millis");
        }
        expect(closed.has("agent")).toBe(false);
        expect(existsSync(agent.worktree)).toBe(true);
        if (end === "is cut off by a restart") return;

        if (end === "is stopped by the user") {
          // Its last turn takes a moment to end.
          busy.add(agent.worktree);
          yield* cake.user.stop;
          yield* cake.until(isStopped);
          yield* cake.pass;
          expect(closed.has("agent")).toBe(false);
          busy.delete(agent.worktree);
        } else if (end === "fails") {
          writeFileSync(join(agent.worktree, "notes.txt"), "not committed\n");
          agent.act = () => Effect.succeed("failed" as const);
          writeFileSync(join(project.root, "shared.txt"), "moved\n");
          git(project.root, "commit", "-qam", "Moved");
        }
        rmSync(project.at("hold-build"));
        yield* cake.until(isClosed);
        const [batch] = yield* cake.batches;
        expect(batch?.problem?.summary).toBe(
          { fails: "The agent failed", "is stopped by the user": "Stopped" }[end],
        );
        if (end !== "fails") return;
        // The session can close before the stop is told.
        yield* cake.until(() => Effect.map(cake.notices, ({ length }) => length > 0));
        const [notice] = yield* cake.notices;
        expect(notice?.autoMergeOutcome).toMatchObject({
          agentSessionId: "agent",
          message: expect.not.stringContaining("session agent"),
          instructions: expect.stringContaining("Cake gave this batch to session agent."),
        });
      }),
    );
    rmSync(project.at("hold-build"), { force: true });
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.until(isClosed);
        yield* cake.until(() =>
          Effect.map(cake.batches, ([batch]) => batch?.agent?.closed === true),
        );
        const [batch, ...others] = yield* cake.batches;
        expect(others).toEqual([]);
        expect(batch?.agent).toMatchObject({ sessionId: "agent", closed: true });
        if (end === "is cut off by a restart") expect(batch?.problem?.summary).toBe("Interrupted");
        if (end !== "merges")
          expect(yield* cake.request("alpha")).toMatchObject({ state: "ready" });
        // Whoever opens it again wants it open.
        closed.delete("agent");
        for (let look = 0; look < 3; look += 1) {
          yield* cake.pass;
          yield* Effect.sleep("50 millis");
        }
        expect(closed.has("agent")).toBe(false);
      }),
    );
    expect(existsSync(join(agent.worktree, "notes.txt"))).toBe(end === "fails");
    expect(existsSync(agent.worktree)).toBe(end === "fails");
    expect(git(project.root, "log", "--branches", "--format=%s")).toContain("Fix the tests");
  },
  60_000,
);

it("keeps no result that is for another commit, or that nobody has", async () => {
  const project = setupSteps();
  const { types, tests, build } = project.steps;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      const agent = cake.as("agent");
      let first = "";
      project.agent.act = () =>
        Effect.gen(function* () {
          const sessions = [yield* cake.reviewed("alpha")];
          const { commit } = yield* lastCheck(cake);
          const target = mainOf(project);
          const all = [types, tests, build].map((step) => ({ step, run: "all" as const }));
          const keep = (step: string) => ({ step, run: "keep" as const, reason: "Trust me" });
          const refusal = (recheck: StartMergeBatchInput["recheck"]) =>
            why(agent.goOn({ sessions, ...(recheck ? { recheck } : null) }));
          if (project.agent.asked.length === 1) {
            first = commit;
            expect(yield* refusal(undefined)).toContain("recheck is missing");
            expect(yield* refusal({ commit: target, steps: all })).toContain("has to be a commit");
            expect(yield* refusal({ commit, steps: all.slice(1) })).toContain("missing in recheck");
            expect(yield* refusal({ commit, steps: [all[0]!, keep(tests), all[2]!] })).toContain(
              "only a step that passed",
            );
            expect(yield* refusal({ commit, steps: [all[0]!, all[1]!, keep(build)] })).toContain(
              "only a step that passed",
            );
            expect(
              yield* refusal({
                commit,
                steps: [all[0]!, all[1]!, { ...keep(build), run: "part", command: "true" }],
              }),
            ).toContain("never ran");
            expect(
              yield* refusal({ commit, steps: [{ step: types, run: "keep" }, ...all.slice(1)] }),
            ).toContain("say why");
            expect(yield* refusal({ commit, steps: [...all, keep("true")] })).toContain(
              "not a step",
            );
            const repair = { target, commit: fixTests(project, commit, "still FAILING\n") };
            yield* agent.goOn({
              sessions,
              repair: { ...repair, reason: "First try" },
              recheck: project.recheck(commit),
            });
          } else {
            expect(commit).not.toBe(first);
            // It only counted there because of the last decision.
            expect(project.agent.asked[1]).toContain(`decided: ${types}`);
            expect(yield* refusal({ commit, steps: [keep(types), ...all.slice(1)] })).toContain(
              "only a step that passed",
            );
            yield* agent.goOn({
              sessions,
              repair: { target, commit: fixTests(project, first), reason: "Second try" },
              recheck: project.recheck(first),
            });
          }
          return "complete" as const;
        });
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]?.repair).toMatchObject({ reason: "Second try" });
      expect(project.ran("types")).toEqual([first]);
      expect(project.ran("build")).toEqual([mainOf(project)]);
    }),
  );
  expect(project.agent.asked).toHaveLength(2);
}, 60_000);

/** What the agent that Cake asked last commits on the combined commit that it was told of. */
function commitOnBatch({ agent }: StepsProject, files: Readonly<Record<string, string>>) {
  const combined = /Combined commit, [^:]*: (\w+)/.exec(agent.asked.at(-1) ?? "")?.[1] ?? "";
  git(agent.worktree, "reset", "-q", "--hard", combined);
  for (const [name, content] of Object.entries(files))
    writeFileSync(join(agent.worktree, name), content);
  git(agent.worktree, "commit", "-qam", "Repair");
  return { combined, commit: git(agent.worktree, "rev-parse", "HEAD") };
}
const runAll = (project: StepsProject, commit: string) => ({
  commit,
  steps: Object.values(project.steps).map((step) => ({ step, run: "all" as const })),
});

it.each([
  { moves: false, title: "" },
  { moves: true, title: ", also when main moves after the second one" },
])(
  "gives a new failure to a new session, and merges both repairs$title",
  async ({ moves }) => {
    const project = setupSteps();
    const { agent } = project;
    const late = gate();
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
        yield* cake.join("beta", { "beta.txt": "BROKEN\n" }, { minutesAgo: 50 });
        const sessions = [yield* cake.reviewed("alpha"), yield* cake.reviewed("beta")];
        const repair = (files: Record<string, string>, reason: string) =>
          Effect.gen(function* () {
            const { combined, commit } = commitOnBatch(project, files);
            const checked = (yield* cake.batches)[0]?.checks.some(
              (check) => check.commit === combined,
            );
            yield* cake.as(agent.asks.at(-1) ?? "").goOn({
              sessions,
              repair: { target: mainOf(project), commit, reason },
              ...(checked ? { recheck: runAll(project, combined) } : null),
            });
          });
        const refusals: string[] = [];
        let closedDuringBatch = false;
        agent.act = () =>
          Effect.gen(function* () {
            if (agent.asked.length === 1) {
              yield* repair({ "beta.txt": "typed\n" }, "Use a known word");
              // Its turn is still open when the next check fails.
              yield* Effect.promise(late.wait);
              return "failed" as const;
            }
            if (agent.asked.length === 2) {
              const first = cake.as("agent");
              const alpha = sessions[0]!;
              for (const call of [
                first.giveUp("I do not like it."),
                first.reject(alpha, "It fails."),
                first.correct(alpha, "Change it."),
                first.diagnose("true"),
                first.goOn({ sessions }),
              ])
                refusals.push(yield* why(call));
              late.open();
              // The queue goes on with its passes while the new session works.
              while (!closedDuringBatch) {
                yield* Effect.sleep("50 millis");
                const [batch] = yield* cake.batches;
                closedDuringBatch =
                  batch?.endedAt === undefined && batch?.earlierAgents?.[0]?.closed === true;
              }
              expect(project.closed.get("agent")).toBe("resolved");
              expect(project.closed.has("agent-2")).toBe(false);
            }
            yield* repair({ "alpha.txt": "fixed\n" }, "Use a word that passes");
            if (moves && agent.asked.length === 2) {
              writeFileSync(join(project.root, "shared.txt"), "moved\n");
              git(project.root, "commit", "-qam", "Moved");
            }
            return "complete" as const;
          });
        yield* cake.until((queue) => queue === undefined || queue.stopped !== undefined);
        expect(agent.asks).toEqual(["agent", "agent-2", ...(moves ? ["agent-2"] : [])]);
        expect(refusals).toHaveLength(5);
        for (const refusal of refusals)
          expect(refusal).toContain("gave the batch to a new session");
        const [batch] = yield* cake.batches;
        expect(batch?.problem).toBeUndefined();
        expect(batch).toMatchObject({
          earlierAgents: [
            {
              sessionId: "agent",
              failure: expect.stringMatching(/ fails$/),
              repair: {
                reason: "Use a known word",
                commit: git(project.root, "rev-parse", "main~1"),
              },
            },
          ],
          agent: { sessionId: "agent-2", failure: "1 failing test" },
          repair: { reason: "Use a word that passes", commit: mainOf(project) },
          sessions: [{ outcome: "merged" }, { outcome: "merged" }],
        });
        for (const part of [
          "a.test.ts > adds",
          "Session agent got:",
          "Use a known word",
          "with the repairs of earlier sessions:",
          "run all tests again",
        ])
          expect(agent.asked[1]).toContain(part);
        expect(agent.stopped).toEqual(["agent"]);
        expect(closedDuringBatch).toBe(true);
        yield* cake.until(() =>
          Effect.sync(() => [...agent.worktrees.values()].every((path) => !existsSync(path))),
        );
      }),
    );
    expect(project.subjects()).toEqual([
      "Merge queue repair: Use a word that passes",
      "Merge queue repair: Use a known word",
      "Work of beta",
      "Work of alpha",
      ...(moves ? ["Moved"] : []),
      "Base",
    ]);
    expect(readFileSync(join(project.root, "alpha.txt"), "utf8")).toBe("fixed\n");
    expect(readFileSync(join(project.root, "beta.txt"), "utf8")).toBe("typed\n");
    // What merged passed every step.
    for (const step of ["types", "tests", "build"] as const)
      expect(project.ran(step).at(-1)).toBe(mainOf(project));
  },
  60_000,
);

it("loads a batch that an earlier version stored with its one agent", async () => {
  const project = setupSteps();
  const stored = {
    id: "stored",
    repository: join(project.root, ".git"),
    projectPaths: [project.root],
    targetBranch: "main",
    startedBy: "timer",
    agent: { sessionId: "old-agent", worktreePath: "/worktrees/old", startedAt: 1 },
    repair: { managerSessionId: "old-agent", reason: "Fix", commit: "a".repeat(40) },
    startedAt: 1,
    endedAt: 2,
    sessions: [],
    checks: [],
  };
  mkdirSync(project.at("state"), { recursive: true });
  writeFileSync(
    project.at("state/merge-queue.json"),
    JSON.stringify({ version: 1, data: { batches: [stored], holds: [], repairs: [] } }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      expect(yield* cake.batches).toEqual([stored]);
      expect(yield* why(cake.as("old-agent").diagnose("true"))).toContain("has ended");
    }),
  );
});

it("tells the new session which earlier repair does not fit any more", async () => {
  const project = setupSteps();
  const { agent } = project;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      yield* cake.join("beta", { "beta.txt": "BROKEN\n" }, { minutesAgo: 50 });
      agent.act = () =>
        Effect.gen(function* () {
          const as = cake.as(agent.asks.at(-1) ?? "");
          const alpha = yield* cake.reviewed("alpha");
          const beta = yield* cake.reviewed("beta");
          const target = mainOf(project);
          const { commit: checked } = yield* lastCheck(cake);
          const recheck = runAll(project, checked);
          const [files, reason] =
            agent.asked.length === 1
              ? [{ "beta.txt": "typed\n" }, "Use a known word"]
              : [{ "alpha.txt": "fixed\n" }, "Use a word that passes"];
          if (agent.asked.length === 2) {
            // The first repair changed only this work.
            yield* as.reject(beta, "Nobody needs it.");
            yield* as.goOn({ sessions: [alpha], recheck });
            return "complete" as const;
          }
          const { commit } = commitOnBatch(project, files);
          yield* as.goOn({
            sessions: agent.asked.length === 1 ? [alpha, beta] : [alpha],
            repair: { target, commit, reason },
            recheck,
          });
          return "complete" as const;
        });
      yield* cake.until((queue) => queue === undefined || queue.stopped !== undefined);
      expect(agent.asks).toEqual(["agent", "agent-2", "agent-2"]);
      expect(agent.asked[2]).toMatch(
        /not in the combined commit below any more[^]*Use a known word/,
      );
      const [batch] = yield* cake.batches;
      expect(batch?.problem).toBeUndefined();
      expect(batch?.earlierAgents?.[0]?.repair).toBeUndefined();
    }),
  );
  expect(project.subjects()).toEqual([
    "Merge queue repair: Use a word that passes",
    "Work of alpha",
    "Base",
  ]);
}, 60_000);

it("keeps the session while its failure comes back, and an earlier repair without a new one", async () => {
  const project = setupSteps();
  const { agent } = project;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      yield* cake.join("beta", { "beta.txt": "BROKEN\n" }, { minutesAgo: 50 });
      agent.act = () =>
        Effect.gen(function* () {
          const as = cake.as(agent.asks.at(-1) ?? "");
          const alpha = yield* cake.reviewed("alpha");
          const beta = yield* cake.reviewed("beta");
          const { commit: checked } = yield* lastCheck(cake);
          const recheck = runAll(project, checked);
          const target = mainOf(project);
          if (agent.asked.length < 3) {
            const word = agent.asked.length === 1 ? "still BROKEN\n" : "typed\n";
            const { commit } = commitOnBatch(project, { "beta.txt": word });
            yield* as.goOn({
              sessions: [alpha, beta],
              repair: { target, commit, reason: `Write ${word.trim()}` },
              recheck,
            });
          } else {
            yield* as.reject(alpha, "Its test never passes.");
            yield* as.goOn({ sessions: [beta], recheck });
          }
          return "complete" as const;
        });
      yield* cake.until((queue) => queue === undefined || queue.stopped !== undefined);
      expect(agent.asks).toEqual(["agent", "agent", "agent-2"]);
      expect(agent.asked[1]).toContain("without any repair");
      expect(agent.asked[2]).not.toContain("still BROKEN");
      const [batch] = yield* cake.batches;
      expect(batch).toMatchObject({
        earlierAgents: [
          { sessionId: "agent", repair: { reason: "Write typed", commit: mainOf(project) } },
        ],
        agent: { sessionId: "agent-2" },
      });
      expect(batch?.repair).toBeUndefined();
      expect(batch?.problem).toBeUndefined();
    }),
  );
  expect(project.subjects()).toEqual(["Merge queue repair: Write typed", "Work of beta", "Base"]);
  expect(readFileSync(join(project.root, "beta.txt"), "utf8")).toBe("typed\n");
}, 60_000);

it("still says what had failed when Cake closes while the user's stop of an agent's batch ends", async () => {
  const project = setupSteps();
  writeFileSync(project.at("hold-build"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      project.agent.act = () =>
        Effect.gen(function* () {
          yield* cake.as("agent").goOn({
            sessions: [yield* cake.reviewed("alpha")],
            ...(yield* wayOut(cake, project)),
          });
          return "complete" as const;
        });
      yield* cake.until(() => project.ran("build").length === 1);
      yield* cake.user.stop;
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.until(isStopped);
      const [batch] = yield* cake.batches;
      expect(batch?.problem).toMatchObject({ summary: "Stopped", merged: [] });
      expect(batch?.problem?.detail).toContain("Its check had failed before");
      expect(batch?.problem?.detail).toContain("a.test.ts > adds");
      yield* cleanedUp(project);
    }),
  );
  expect(project.agent.asked).toHaveLength(1);
  expect(project.subjects()).toEqual(["Base"]);
}, 60_000);

it("starts the work again after a restart when Cake closed between two sessions of a batch", async () => {
  const project = setupSteps();
  const { agent } = project;
  const replacing = gate();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      yield* cake.join("beta", { "beta.txt": "BROKEN\n" }, { minutesAgo: 50 });
      agent.act = () =>
        Effect.gen(function* () {
          const { combined, commit } = commitOnBatch(project, { "beta.txt": "typed\n" });
          agent.starting = replacing.wait;
          yield* cake.as("agent").goOn({
            sessions: [yield* cake.reviewed("alpha"), yield* cake.reviewed("beta")],
            repair: { target: mainOf(project), commit, reason: "Use a known word" },
            recheck: runAll(project, combined),
          });
          return "complete" as const;
        });
      yield* cake.until(() => project.ran("tests").length > 0);
      yield* replacing.reached;
      const [batch] = yield* cake.batches;
      expect(batch?.agent).toBeUndefined();
      expect(batch?.earlierAgents).toMatchObject([{ sessionId: "agent" }]);
    }),
  );
  delete agent.act;
  delete agent.starting;
  const before = project.ran("types").length;
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.until((queue) => queue?.stopped !== undefined);
      expect(yield* cake.batches).toMatchObject([
        { problem: { summary: "The agent did not decide" } },
        {
          earlierAgents: [{ sessionId: "agent", repair: { reason: "Use a known word" } }],
          problem: { summary: "Interrupted" },
        },
      ]);
      yield* cleanedUp(project);
    }),
  );
  expect(project.ran("types").length).toBeGreaterThan(before);
  expect(project.subjects()).toEqual(["Base"]);
}, 60_000);

it.each([
  { fix: false, what: "runs the complete check" },
  { fix: true, what: "asks the agent again" },
])(
  "$what when main moves after a decision (with a repair: $fix)",
  async ({ fix }) => {
    const project = setupSteps();
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
        yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
        const agent = cake.as("agent");
        let first = "";
        const sessionsOf = Effect.gen(function* () {
          const beta = yield* cake.reviewed("beta");
          return fix ? [yield* cake.reviewed("alpha"), beta] : [beta];
        });
        project.agent.act = () =>
          Effect.gen(function* () {
            const target = mainOf(project);
            const sessions = yield* sessionsOf;
            if (project.agent.asked.length === 1) {
              first = (yield* lastCheck(cake)).commit;
              if (!fix) yield* agent.reject(yield* cake.reviewed("alpha"), "It fails.");
              yield* agent.goOn({
                sessions,
                recheck: project.recheck(first),
                ...(fix
                  ? { repair: { target, commit: fixTests(project, first), reason: "Fix" } }
                  : null),
              });
              writeFileSync(join(project.root, "moved.txt"), "moved\n");
              git(project.root, "add", "-A");
              git(project.root, "commit", "-qm", "Moved");
              return "complete" as const;
            }
            const combined = /without any repair: (\w+)/.exec(project.agent.asked[1] ?? "")?.[1];
            const old = { target, commit: fixTests(project, first), reason: "Fix" };
            expect(
              yield* why(agent.goOn({ sessions, repair: old, recheck: project.recheck(first) })),
            ).toContain("checked on an earlier target");
            yield* agent.goOn({
              sessions,
              repair: { ...old, commit: fixTests(project, combined ?? "") },
            });
            return "complete" as const;
          });
        yield* cake.until((queue) => queue === undefined || queue.stopped !== undefined);
        const main = mainOf(project);
        expect(first).not.toBe("");
        // Nothing counts from the commit on the old main.
        for (const step of ["types", "tests", "build"] as const)
          expect(project.ran(step).at(-1)).toBe(main);
        expect((yield* cake.batches)[0]?.checks.at(-1)?.decisions).toBeUndefined();
        expect(project.agent.asked).toHaveLength(fix ? 2 : 1);
        expect(git(project.root, "log", "-1", "--format=%s", "HEAD")).toBe(
          fix ? "Merge queue repair: Fix" : "Work of beta",
        );
      }),
    );
  },
  60_000,
);

it("gives the agent authority over its batch only", async () => {
  const project = setupSteps();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      const agent = cake.as("agent");
      yield* cake.until(() => project.ran("types").length === 1);
      yield* cake.join("other", { "other.txt": "other\n" }, fresh);
      const other = yield* cake.reviewed("other");
      expect(yield* why(cake.as("other").diagnose("true"))).toContain("not the project's merge");
      expect(
        yield* why(cake.as(projectChatSessionId(project.root)).reject(other, "No.")),
      ).toContain("Only the agent of a batch");
      project.agent.act = () =>
        Effect.gen(function* () {
          const { recheck } = yield* wayOut(cake, project);
          for (const call of [
            agent.goOn({ sessions: [other], recheck }),
            agent.diagnose("true", other),
            agent.correct(other, "Change it."),
            agent.reject(other, "I do not like it."),
          ])
            expect(yield* why(call)).toContain("not in the batch that Cake gave you");
          for (const call of [
            agent.hold(["other"], true),
            agent.setBatchStart("manual"),
            agent.assignRepair("other"),
          ])
            expect(yield* why(call)).toContain("not about the rest of the queue");
          expect(yield* why(cake.agentMerge("agent", project.agent.worktree))).toContain(
            "merges only with that batch",
          );
          yield* agent.giveUp("Somebody has to look at alpha.");
          return "complete" as const;
        });
      yield* cake.until((queue) => queue?.stopped !== undefined);
      expect(project.agent.asked).toHaveLength(1);
      expect(yield* cake.request("other")).toMatchObject({ state: "ready" });
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Base"]);
}, 60_000);

it("tells finished work that Cake lands or somebody holds from work that waits for the user", async () => {
  const project = setup();
  const chat = projectChatSessionId(project.root);
  writeFileSync(project.at("hold"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      const passed = Effect.andThen(cake.pass, cake.landing("alpha"));
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { minutesAgo: 0 });
      expect(yield* passed, "its timer runs").toBe("underway");

      yield* setEnabled(project.root, false);
      expect(yield* passed).toBe("waits-for-start");
      yield* cake.user.hold(["alpha"], true);
      expect(yield* passed, "held in the queue").toBe("underway");
      yield* cake.user.hold(["alpha"], false);
      yield* cake.storage.holdLanding("alpha", chat, "Waiting for the full check of main");
      expect(yield* passed, "held by Project Chat").toBe("underway");
      yield* cake.storage.releaseLanding("alpha", chat);
      expect(yield* passed).toBe("waits-for-start");

      yield* cake.user.start(yield* cake.reviewed("alpha"));
      expect(yield* passed, "chosen for the next batch").toBe("underway");
      yield* cake.until(() => project.checks().length === 1);
      expect(yield* passed, "in the running batch").toBe("underway");
      yield* cake.user.stop;
      yield* cake.until((queue) => queue?.activity === undefined);
      expect(yield* passed).toBe("waits-for-start");
      yield* setEnabled(project.root, true);
      expect(yield* passed, "no timer takes what the user stopped").toBe("stopped");

      rmSync(project.at("hold"));
      yield* cake.startNow;
      yield* cake.until(settled);
      expect(yield* cake.landing("alpha")).toBeUndefined();

      yield* cake.join("beta", { "shared.txt": "from beta\n" });
      writeFileSync(join(project.root, "shared.txt"), "from main\n");
      git(project.root, "commit", "-qam", "Conflict");
      yield* cake.until(() =>
        Effect.map(cake.request("beta"), (request) => request?.state === "failed"),
      );
      expect(project.prompts).toMatchObject([{ sessionId: "beta" }]);
      expect(yield* cake.landing("beta")).toBe("failed");
      expect(yield* cake.landing("never declared"), "nothing to land").toBeUndefined();
    }),
  );
}, 60_000);

it("merges chosen work directly while the queue is stopped, and the queue goes on after a restart", async () => {
  const project = setup();
  const chat = projectChatSessionId(project.root);
  writeFileSync(join(project.root, "shared.txt"), "BROKEN\n");
  git(project.root, "commit", "-qam", "Break main");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until((queue) => queue?.stopped === "problem");
      const checks = project.checks().length;

      // As every session with a queue, it does not claim that the final checks passed.
      yield* cake.join(
        "repair",
        { "shared.txt": "repaired\n" },
        { queued: false, needsQueueCheck: true },
      );
      expect(yield* cake.storage.setMergeDirectly("repair", chat, true)).toBeUndefined();
      yield* cake.until(() => cake.request("repair").pipe(Effect.map(isLanded)));
      expect(project.subjects()).toEqual(["Work of repair", "Break main", "Base"]);
      expect(project.checks()).toHaveLength(checks);
      expect(
        (yield* cake.records()).find((item) => item.automaticLandingReceipt?.sessionId === "repair")
          ?.state,
      ).toBe("resolved");
      expect((yield* cake.request("repair"))?.outcome).toMatchObject({
        merged: true,
        resolutionSucceeded: true,
      });
      expect((yield* cake.pass)?.stopped).toBe("problem");

      expect((yield* cake.restart).sessionIds).toEqual(["alpha"]);
      yield* cake.until(settled);
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Work of repair", "Break main", "Base"]);
}, 60_000);

it("takes chosen work out of the running batch, which checks the rest again on the moved main", async () => {
  const project = setup();
  const chat = projectChatSessionId(project.root);
  writeFileSync(project.at("hold"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      yield* cake.until(() => project.checks().length === 1);
      expect(yield* cake.storage.setMergeDirectly("beta", chat, true)).toBeUndefined();
      // The check does not end before that, so nothing waits for it.
      yield* cake.until(() => cake.request("beta").pipe(Effect.map(isLanded)));
      expect(project.subjects()).toEqual(["Work of beta", "Base"]);
      rmSync(project.at("hold"));
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]?.sessions).toMatchObject([
        { sessionId: "alpha", outcome: "merged" },
        { sessionId: "beta", outcome: "left", reason: "Merges directly" },
      ]);
    }),
  );
  expect(project.prompts).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Work of beta", "Base"]);
  // What reached main is what was checked, on top of the direct merge.
  expect(project.checks().at(-1)).toBe(git(project.root, "rev-parse", "main"));
}, 60_000);

it("combines a batch again when other work merges directly during its check", async () => {
  const project = setup();
  const chat = projectChatSessionId(project.root);
  writeFileSync(project.at("hold"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "left.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      yield* cake.join("urgent", { "right.txt": "urgent\n" }, { queued: false });
      yield* cake.storage.setMergeDirectly("urgent", chat, true);
      yield* cake.until(() => cake.request("urgent").pipe(Effect.map(isLanded)));
      rmSync(project.at("hold"));
      // It passed on the old main, but does not fit to what merged meanwhile.
      yield* cake.until((queue) => queue?.stopped !== undefined);
      expect(yield* cake.request("alpha")).toMatchObject({ state: "ready" });
    }),
  );
  expect(project.checks()).toHaveLength(2);
  expect(project.agent.asked).toMatchObject([expect.stringContaining("left and right do not fit")]);
  expect(project.subjects()).toEqual(["Work of urgent", "Base"]);
}, 60_000);

it.each(["Project Chat", "the user"])(
  "keeps work that merges directly while %s holds it, also after a restart",
  async (holder) => {
    const project = setup({ mergeBatchMinutes: 60 });
    const chat = projectChatSessionId(project.root);
    const reason = "Waiting for the release";
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { minutesAgo: 0 });
        if (holder === "Project Chat") yield* cake.storage.holdLanding("alpha", chat, reason);
        else yield* cake.user.hold(["alpha"], true, reason);
        expect(yield* cake.storage.setMergeDirectly("alpha", chat, true)).toBeUndefined();
        for (let round = 0; round < 3; round += 1) yield* cake.pass;
        // Newer readiness is held as well, and waits in the queue, which outlives the app.
        yield* cake.redeclare("alpha");
        for (let round = 0; round < 3; round += 1) yield* cake.pass;
        expect((yield* cake.request("alpha"))?.message).toContain(reason);
      }),
    );
    expectUntouched(project);
    await project.start((cake) =>
      Effect.gen(function* () {
        for (let round = 0; round < 3; round += 1) yield* cake.pass;
        expectUntouched(project);
        const [work] = (yield* cake.as(chat).inspect).sessions;
        expect(work).toMatchObject({ sessionId: "alpha", status: "held", mergeDirectly: true });
        if (holder === "Project Chat") yield* cake.storage.releaseLanding("alpha", chat);
        else yield* cake.user.hold(["alpha"], false);
        yield* cake.until(() => cake.request("alpha").pipe(Effect.map(isLanded)));
      }),
    );
    expect(project.checks()).toEqual([]);
    expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  },
  60_000,
);

it.each(["a merge manager", "batches that only the user starts"])(
  "leaves chosen work in the queue of a project with %s, and merges it once the user ends that",
  async (rule) => {
    const project = setup({ mergeBatchMinutes: 60 });
    const chat = projectChatSessionId(project.root);
    await project.start((cake) =>
      Effect.gen(function* () {
        if (rule === "a merge manager") yield* cake.choose("manager");
        else yield* setEnabled(project.root, false);
        yield* cake.join("queued", { "queued.txt": "queued\n" }, { minutesAgo: 0 });
        yield* cake.join("new", { "new.txt": "new\n" }, { queued: false });
        for (const sessionId of ["queued", "new"])
          expect(yield* cake.storage.setMergeDirectly(sessionId, chat, true)).toBeUndefined();
        for (let round = 0; round < 5; round += 1) yield* cake.pass;
        expectUntouched(project);
        for (const sessionId of ["queued", "new"])
          expect(yield* cake.request(sessionId)).toMatchObject({
            state: "ready",
            queuedAt: expect.any(Number),
          });

        if (rule === "a merge manager") yield* cake.choose(null);
        else yield* setEnabled(project.root, true);
        for (const sessionId of ["queued", "new"])
          yield* cake.until(() => cake.request(sessionId).pipe(Effect.map(isLanded)));
      }),
    );
    expect(project.checks()).toEqual([]);
    expect(project.subjects().toSorted()).toEqual(["Base", "Work of new", "Work of queued"]);
  },
  60_000,
);

it("has the session repair a conflict of its direct merge, and then merges that without the queue", async () => {
  const project = setup({ mergeBatchMinutes: 60 });
  const chat = projectChatSessionId(project.root);
  await project.start((cake) =>
    Effect.gen(function* () {
      const workspace = yield* cake.join(
        "alpha",
        { "shared.txt": "alpha\n" },
        { queued: false, needsQueueCheck: true },
      );
      writeFileSync(join(project.root, "shared.txt"), "main\n");
      git(project.root, "commit", "-qam", "Change main");
      yield* cake.storage.setMergeDirectly("alpha", chat, true);
      const act = yield* actDuring;
      project.during.prompted = () =>
        act(
          Effect.gen(function* () {
            writeFileSync(join(workspace, "shared.txt"), "both\n");
            git(workspace, "add", "shared.txt");
            git(workspace, "-c", "core.editor=true", "rebase", "--continue");
            const declared = yield* cake.request("alpha");
            if (!declared) throw new Error("alpha did not declare");
            yield* cake.storage.recordAutoMerge({
              ...declared,
              id: "repair-turn",
              commit: git(workspace, "rev-parse", "HEAD"),
              state: "ready",
              readyToMerge: true,
              repairAttempt: 1,
              repairOfRequestId: declared.id,
            });
          }),
        );
      yield* cake.until(() => cake.request("alpha").pipe(Effect.map(isLanded)));
      expect((yield* cake.request("alpha"))?.id).toBe("repair-turn");
    }),
  );
  expect(project.prompts).toMatchObject([{ sessionId: "alpha" }]);
  expect(project.checks()).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Change main", "Base"]);
}, 60_000);

it("stops a direct merge when the user chooses a manager right before main moves", async () => {
  const project = setup();
  const chat = projectChatSessionId(project.root);
  const measuring = gate();
  await project.start((cake) =>
    Effect.gen(function* () {
      const workspace = yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { queued: false });
      yield* cake.storage.setMergeDirectly("alpha", chat, true);
      project.during.before = (cwd, args) => {
        if (cwd === project.root && args[0] === "diff" && args[1] === "--numstat")
          return measuring.wait();
      };
      yield* cake.pass;
      yield* measuring.reached;
      expect(yield* cake.storage.setMergeDirectly("alpha", chat, false)).toContain(
        "already landing",
      );
      yield* cake.choose("manager");
      measuring.open();
      yield* cake.until(() =>
        cake.operation(workspace).pipe(Effect.map((item) => item?.phase === "failed")),
      );
    }),
  );
  expectUntouched(project);
}, 60_000);

it("puts work back under the queue when Project Chat takes the choice back", async () => {
  const project = setup({ mergeBatchMinutes: 60 });
  const chat = projectChatSessionId(project.root);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.startWorker("worker");
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" }, { queued: false });
      expect(yield* cake.storage.setMergeDirectly("alpha", "alpha", true)).toContain("Only the");
      expect(yield* cake.storage.setMergeDirectly("alpha", chat, true)).toBeUndefined();
      expect(yield* cake.storage.setMergeDirectly("alpha", chat, false)).toBeUndefined();
      for (let round = 0; round < 3; round += 1) yield* cake.pass;
      const queued = yield* cake.request("alpha");
      expect(queued?.queuedAt).toBeDefined();

      project.executing(["next-turn"]);
      const declare = report(
        {
          sessionId: "alpha",
          workingDirectory: queued?.workspacePath ?? "",
          sessionDirectory: project.at("sessions"),
        },
        { readyToMerge: true, taskCompleted: true },
      );
      expect(yield* declare).toEqual({ eligible: true });
      yield* cake.storage.setMergeDirectly("alpha", chat, true);
      expect(yield* declare).toEqual({ eligible: true, mergeDirectly: true });
    }),
  );
  expectUntouched(project);
}, 60_000);

const besideNames = ["lint", "types", "tests"] as const;
type StepName = "install" | (typeof besideNames)[number];
/**
 * A check that installs and then, with `# parallel`, runs three steps at the same time. Each notes
 * the commits that it runs on, prints a line of its own, and waits while `hold-<name>` exists.
 * `lint` fails on BROKEN. `tests` fails on FAILING, or as often as `failTests` says, and can repeat
 * only what failed.
 */
function setupBeside(join: "# parallel" | "&&" = "# parallel") {
  const project = setup();
  const { at } = project;
  const step = (name: StepName, script = "") => {
    writeFileSync(
      at(`${name}.sh`),
      `echo "$(git rev-parse HEAD)\${CAKE_MERGE_CHECK_RETRY:+ again}" >> '${at(name)}'
echo "output of ${name}"
while [ -e '${at(`hold-${name}`)}' ]; do sleep 0.05; done
${script}
echo "end of ${name}"
`,
    );
    return `sh '${at(`${name}.sh`)}'`;
  };
  const fail = `{ echo " FAIL  a.test.ts > adds"; echo a.test.ts > "$CAKE_MERGE_CHECK_FAILURE"; exit 1; }`;
  const steps = {
    // What it makes is neither committed nor ignored, and the other steps need it.
    install: step("install", "echo made > installed.txt"),
    lint: step(
      "lint",
      `[ -e installed.txt ] || exit 9
if git grep -l BROKEN; then echo "this is BROKEN"; exit 1; fi`,
    ),
    types: step("types", "[ -e installed.txt ] || exit 9"),
    tests: step(
      "tests",
      `[ -e installed.txt ] || exit 9
if [ -s '${at("flaky")}' ]; then sed -i.bak 1d '${at("flaky")}'; ${fail}; fi
if [ -n "$CAKE_MERGE_CHECK_RETRY" ]; then grep -q a.test.ts "$CAKE_MERGE_CHECK_FAILURE" || exit 3; fi
if git grep -l FAILING; then ${fail}; fi`,
    ),
  };
  const commands = Object.values(steps);
  project.configure({
    mergeCheckCommand:
      join === "&&" ? commands.join(" && ") : [commands[0], join, ...commands.slice(1)].join("\n"),
  });
  const ran = (name: StepName) =>
    existsSync(at(name)) ? readFileSync(at(name), "utf8").trim().split("\n") : [];
  return {
    ...project,
    steps,
    ran,
    hold: (...names: StepName[]) => names.forEach((name) => writeFileSync(at(`hold-${name}`), "")),
    release: (...names: StepName[]) => names.forEach((name) => rmSync(at(`hold-${name}`))),
    failTests: (times: number) => writeFileSync(at("flaky"), "fail\n".repeat(times)),
    started: () => besideNames.filter((name) => ran(name).length > 0),
  };
}
type BesideProject = ReturnType<typeof setupBeside>;
const logOf = (run: MergeCheckRun | undefined, step = 0) =>
  readFileSync((run && logPathOf(run, step)) ?? "no log", "utf8");
/** The results of the last batch's runs, by the step that each of them ran. */
const resultsOf = (project: BesideProject, batch: MergeBatchRecord | undefined) =>
  batch?.checks.map(({ command, retry, result }) => [
    Object.entries(project.steps).find(([, step]) => command.includes(step))?.[0],
    ...(retry ? ["again"] : []),
    result ?? "running",
  ]);

it("starts the steps after the mark together, once the ones before it passed", async () => {
  const project = setupBeside();
  project.hold("install", "lint", "types", "tests");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.ran("install").length === 1);
      for (let round = 0; round < 10; round += 1) {
        yield* cake.pass;
        yield* Effect.sleep("50 millis");
      }
      expect(project.started()).toEqual([]);
      expect((yield* cake.batches)[0]?.checks).toMatchObject([
        { next: [project.steps.lint, project.steps.types, project.steps.tests] },
      ]);

      project.release("install");
      yield* cake.until(() => project.started().length === 3);
      yield* cake.until(() => savedChecks(project.at).length === 3);
      const running = (yield* cake.batches)[0]?.checks ?? [];
      expect(resultsOf(project, (yield* cake.batches)[0])).toEqual([
        ["install", "passed"],
        ["lint", "running"],
        ["types", "running"],
        ["tests", "running"],
      ]);
      expect(new Set(running.map(({ round }) => round)).size).toBe(1);
      expect(new Set(running.map(({ commit }) => commit)).size).toBe(1);
      for (const [index, name] of besideNames.entries()) {
        expect(logOf(running[index + 1])).toBe(`output of ${name}\n`);
      }

      // Each ends by itself, and keeps its own time.
      project.release("lint");
      yield* cake.until(() =>
        cake.batches.pipe(Effect.map(([batch]) => batch?.checks[1]?.result === "passed")),
      );
      expect(resultsOf(project, (yield* cake.batches)[0])?.slice(2)).toEqual([
        ["types", "running"],
        ["tests", "running"],
      ]);
      expect(project.subjects()).toEqual(["Base"]);
      project.release("tests", "types");
      yield* cake.until(settled);
      yield* cleanedUp(project);
    }),
  );
  const main = mainOf(project);
  for (const name of ["install", ...besideNames] as const)
    expect(project.ran(name)).toEqual([main]);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it("keeps the order of a plain chain, and ends it at the first failure", async () => {
  const project = setupBeside("&&");
  project.hold("lint");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "BROKEN\n" });
      yield* cake.until(() => project.ran("lint").length === 1);
      for (let round = 0; round < 10; round += 1) {
        yield* cake.pass;
        yield* Effect.sleep("50 millis");
      }
      expect(project.started()).toEqual(["lint"]);
      expect(savedChecks(project.at)).toHaveLength(1);
      project.release("lint");
      yield* cake.until((queue) => queue?.stopped !== undefined);
      const [batch] = yield* cake.batches;
      expect(batch?.checks).toHaveLength(1);
      expect(batch?.checks[0]).not.toHaveProperty("round");
    }),
  );
  expect(project.started()).toEqual(["lint"]);
  expect(project.agent.asked[0]).toContain(`not run: ${project.steps.tests}`);
}, 60_000);

it("lets every step finish when two fail at once, and gives the agent both failures", async () => {
  const project = setupBeside();
  project.hold("tests");
  let combined = "";
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "BROKEN FAILING\n" });
      const repairing = gate();
      project.agent.act = () =>
        Effect.gen(function* () {
          yield* Effect.promise(repairing.wait);
          combined = (yield* lastCheck(cake)).commit;
          git(project.agent.worktree, "reset", "-q", "--hard", combined);
          writeFileSync(join(project.agent.worktree, "alpha.txt"), "fixed\n");
          git(project.agent.worktree, "commit", "-qam", "Fix both");
          yield* cake.as("agent").goOn({
            sessions: [yield* cake.reviewed("alpha")],
            repair: {
              target: mainOf(project),
              commit: git(project.agent.worktree, "rev-parse", "HEAD"),
              reason: "Use a word that passes",
            },
            recheck: {
              commit: combined,
              steps: [
                { step: project.steps.install, run: "all" },
                { step: project.steps.lint, run: "all" },
                { step: project.steps.types, run: "keep", reason: "Only a text file changed" },
                {
                  step: project.steps.tests,
                  run: "part",
                  command: "! git grep -l FAILING",
                  reason: "Nothing else reads it",
                },
              ],
            },
          });
          return "complete" as const;
        });
      yield* cake.until(() =>
        cake.batches.pipe(Effect.map(([batch]) => batch?.checks[1]?.result === "exit")),
      );
      // The failed lint neither ends the tests nor starts the repair before they are done.
      for (let round = 0; round < 10; round += 1) {
        yield* cake.pass;
        yield* Effect.sleep("50 millis");
      }
      expect(project.agent.asked).toEqual([]);
      expect(savedChecks(project.at)).toHaveLength(1);
      project.release("tests");
      yield* cake.until((queue) => queue?.activity === "repairing");
      yield* repairing.reached;
      yield* cake.pass;
      expect((yield* cake.work)?.workers).toMatchObject([
        { task: expect.stringMatching(/^Repairing the merge check: sh .* fails, 1 failing test$/) },
      ]);
      repairing.open();
      yield* cake.until(settled);
      expect(resultsOf(project, (yield* cake.batches)[0])).toEqual([
        ["install", "passed"],
        ["lint", "exit"],
        ["types", "passed"],
        ["tests", "exit"],
        ["tests", "again", "exit"],
        ["install", "passed"],
        ["lint", "passed"],
        [undefined, "passed"],
      ]);
      const checks = (yield* cake.batches)[0]?.checks ?? [];
      expect(logOf(checks[1])).toMatch(/^output of lint\n[^]*this is BROKEN\n$/);
      expect(logOf(checks[2])).toBe("output of types\nend of types\n");
      expect(logOf(checks[3])).toMatch(/^output of tests\n[^]* FAIL {2}a.test.ts > adds\n$/);
      expect(project.agent.asked[0]).toContain(`Log: ${checks[1]?.steps?.[0]?.logPath}\n`);
      expect(project.agent.asked[0]).toContain(`Log: ${checks[4]?.steps?.[0]?.logPath}\n`);
      expect(checks[1]).not.toHaveProperty("failedTests");
      expect(checks[5]?.decisions).toMatchObject([{ step: project.steps.types, from: combined }]);
      expect(checks[7]?.decisions).toMatchObject([
        { step: project.steps.tests, command: "! git grep -l FAILING" },
      ]);
    }),
  );
  const [asked = "", ...others] = project.agent.asked;
  expect(others).toEqual([]);
  for (const part of [
    "2 steps of the merge check failed",
    `Failed step:\n\n    ${project.steps.lint}`,
    `Failed step:\n\n    ${project.steps.tests}`,
    "this is BROKEN",
    "a.test.ts > adds",
    "they failed again",
    `failed: ${project.steps.lint}`,
    `passed: ${project.steps.types}`,
    `failed: ${project.steps.tests}`,
  ])
    expect(asked).toContain(part);
  expect(project.ran("types")).toEqual([combined]);
  expect(project.ran("lint")).toEqual([combined, mainOf(project)]);
  expect(project.ran("tests")).toEqual([combined, `${combined} again`]);
  expect(project.subjects()[0]).toBe("Merge queue repair: Use a word that passes");
}, 60_000);

it("names every failed step in the problem when nobody repairs them", async () => {
  const project = setupBeside();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "BROKEN FAILING\n" });
      const queue = yield* cake.until((item) => item?.stopped !== undefined);
      const checks = (yield* cake.batches)[0]?.checks ?? [];
      expect(queue?.problem).toMatchObject({
        checkId: checks[1]?.id,
        otherCheckIds: [checks[4]?.id],
      });
      expect(queue?.problem?.detail).toMatch(/The lint check .* failed after .*\n.*this is BROKEN/);
      expect(queue?.problem?.detail).toMatch(/The tests .* failed\..*\na\.test\.ts > adds/);
      expect(queue?.problem?.output).toContain("this is BROKEN");
    }),
  );
  expect(project.subjects()).toEqual(["Base"]);
}, 60_000);

it("repeats only the failed tests, after everything beside them ended", async () => {
  const project = setupBeside();
  project.failTests(1);
  project.hold("types");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() =>
        cake.batches.pipe(Effect.map(([batch]) => batch?.checks[3]?.result === "exit")),
      );
      yield* cake.pass;
      yield* Effect.sleep("300 millis");
      expect(project.ran("tests")).toHaveLength(1);
      project.release("types");
      yield* cake.until(settled);
      const [batch] = yield* cake.batches;
      expect(batch).toMatchObject({ unreliable: ["a.test.ts > adds"] });
      expect(resultsOf(project, batch)?.slice(3)).toEqual([
        ["tests", "exit"],
        ["tests", "again", "passed"],
      ]);
    }),
  );
  const main = mainOf(project);
  expect(project.ran("tests")).toEqual([main, `${main} again`]);
  expect(project.ran("types")).toEqual([main]);
  expect(project.agent.asked).toEqual([]);
}, 60_000);

it("keeps what the first steps of a plain chain made for the second run of failed tests", async () => {
  const project = setupBeside("&&");
  project.failTests(1);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(settled);
    }),
  );
  const main = mainOf(project);
  expect(project.ran("install")).toEqual([main]);
  expect(project.ran("tests")).toEqual([main, `${main} again`]);
  expect(project.agent.asked).toEqual([]);
}, 60_000);

it("stops every step when the user stops the batch while several run", async () => {
  const project = setupBeside();
  project.hold(...besideNames);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(
        () => project.started().length === 3 && savedChecks(project.at).length === 3,
      );
      const checks = savedChecks(project.at);
      yield* cake.user.stop.pipe(Effect.timeout("2 seconds"));
      yield* cake.until(isStopped);
      for (const check of checks) expect(isAlive(-check.process.pid)).toBe(false);
      expect(resultsOf(project, (yield* cake.batches)[0])).toEqual([
        ["install", "passed"],
        ["lint", "stopped"],
        ["types", "stopped"],
        ["tests", "stopped"],
      ]);
      yield* cleanedUp(project);
      project.release(...besideNames);
      yield* cake.startNow;
      yield* cake.until(settled);
    }),
  );
  expect(project.ran("tests")).toHaveLength(2);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it("goes on with all steps that ran when Cake closed, and counts what ended meanwhile", async () => {
  const project = setupBeside();
  project.hold(...besideNames);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(
        () => project.started().length === 3 && savedChecks(project.at).length === 3,
      );
    }),
  );
  const [lint, types, tests] = savedChecks(project.at);
  if (!lint || !types || !tests) throw new Error("Not every check was saved");
  for (const check of [lint, types, tests]) expect(isAlive(check.process.pid)).toBe(true);
  project.release("lint");
  await ended(lint);
  signalGroup(types.process.pid, "SIGKILL");
  await ended(types);
  project.release("types");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.until((queue) => queue?.activity === "checking");
      expect(isAlive(tests.process.pid)).toBe(true);
      project.release("tests");
      yield* cake.until(settled);
      expect(resultsOf(project, (yield* cake.batches)[0])).toEqual([
        ["install", "passed"],
        ["lint", "passed"],
        ["types", "stopped"],
        ["tests", "passed"],
        ["types", "passed"],
      ]);
      yield* cleanedUp(project);
    }),
  );
  const main = mainOf(project);
  expect(project.ran("install")).toEqual([main]);
  expect(project.ran("lint")).toEqual([main]);
  expect(project.ran("types")).toEqual([main, main]);
  expect(project.ran("tests")).toEqual([main]);
}, 60_000);

it("goes on with the check that a version with one step at a time saved", async () => {
  const project = setup();
  const check = await closeDuringCheck(project);
  const file = queueFile(project.at);
  const saved = JSON.parse(readFileSync(file, "utf8"));
  const [batch] = saved.data.running;
  const [first] = batch.checks;
  delete batch.checks;
  batch.check = first;
  for (const item of batch.checked) {
    delete item.open;
    delete item.verdict;
  }
  writeFileSync(file, JSON.stringify(saved));
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.until((queue) => queue?.activity === "checking");
      expect(isAlive(check.process.pid)).toBe(true);
      rmSync(project.at("hold"));
      yield* cake.until(settled);
      yield* cleanedUp(project);
    }),
  );
  expect(existsSync(`${file}.unreadable`)).toBe(false);
  expect(project.checks()).toEqual([check.commit]);
}, 60_000);

it.each([
  { beside: "passes", lint: "alpha\n", stopped: "Check ran out of time" },
  { beside: "fails", lint: "BROKEN\n", stopped: "The agent did not decide" },
])(
  "ends only the step that runs out of time, while the one beside it $beside",
  async ({ lint, stopped }) => {
    const project = setupBeside();
    project.configure({ mergeCheckTimeoutSeconds: 2 });
    project.hold("tests");
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": lint });
        const queue = yield* cake.until((item) => item?.stopped !== undefined);
        expect(queue?.problem?.summary).toBe(stopped);
        expect(resultsOf(project, (yield* cake.batches)[0])).toEqual([
          ["install", "passed"],
          ["lint", lint === "BROKEN\n" ? "exit" : "passed"],
          ["types", "passed"],
          ["tests", "timeout"],
        ]);
      }),
    );
    // Only a failure is something to repair, and then the agent hears of both.
    expect(project.agent.asked).toHaveLength(lint === "BROKEN\n" ? 1 : 0);
    if (project.agent.asked[0]) expect(project.agent.asked[0]).toContain("(timeout)");
    expect(project.prompts).toEqual([]);
  },
  60_000,
);

it("repeats only the step that failed while the Mac slept", async () => {
  const project = checkWithNaps([1]);
  const other = project.at("other");
  project.configure({
    mergeCheckCommand: `# parallel\nsh '${project.at("check.sh")}'\necho ran >> '${other}'`,
  });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]?.checks.map(({ result }) => result)).toEqual([
        "sleep",
        "passed",
        "passed",
      ]);
    }),
  );
  expect(readFileSync(other, "utf8")).toBe("ran\n");
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

const textOf = (parts: Iterable<MergeCheckOutput>) => [...parts].map(({ text }) => text).join("");

it("gives each step of a chain its own log, live and after a restart, and the agent that of the failed one", async () => {
  const project = setupBeside("&&");
  project.hold("lint");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "BROKEN\n" });
      yield* cake.until(() => project.ran("lint").length === 1);
      const isLintShown = cake.batches.pipe(
        Effect.map(([batch]) => batch?.checks[0]?.steps?.[1]?.startedAt !== undefined),
      );
      yield* cake.until(() => isLintShown);
      const run = yield* lastCheck(cake);
      expect(textOf(yield* Stream.runCollect(cake.output(run, 0)))).toBe(
        "output of install\nend of install\n",
      );

      // The reader sees the first lines while the step runs, and then only what is new.
      const seen: MergeCheckOutput[] = [];
      const reading = yield* cake.output(run, 1).pipe(
        Stream.runForEach((part) => Effect.sync(() => void seen.push(part))),
        Effect.forkChild,
      );
      yield* cake.until(() => seen.length > 0);
      expect(textOf(seen)).toBe("output of lint\n");
      project.release("lint");
      yield* cake.until((queue) => queue?.stopped !== undefined);
      yield* Fiber.join(reading);
      expect(textOf(seen)).toMatch(/^output of lint\n.*alpha.txt\nthis is BROKEN\n$/);
      expect(seen[1]?.from).toBe(seen[0]?.to);
      const { steps, exitCode } = yield* lastCheck(cake);
      expect(exitCode).toBe(1);
      const [asked = ""] = project.agent.asked;
      expect(asked).toContain(`Log: ${steps?.[1]?.logPath}\n`);
      expect(asked).toContain("this is BROKEN");
      expect(asked).not.toContain("output of install");
    }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      const run = yield* lastCheck(cake);
      const read = (step: number) =>
        Stream.runCollect(cake.output(run, step)).pipe(Effect.map(textOf));
      expect(yield* read(0)).toBe("output of install\nend of install\n");
      expect(yield* read(1)).toContain("this is BROKEN");
      expect(yield* read(2)).toBe("");
    }),
  );
}, 60_000);

it("keeps the logs of a check that passed and of its second run, also across a restart during it", async () => {
  const project = setupBeside("&&");
  project.failTests(1);
  project.hold("types");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.ran("types").length === 1);
    }),
  );
  project.release("types");
  await project.start((cake) => cake.until(settled));
  await project.start((cake) =>
    Effect.gen(function* () {
      const [first, again] = (yield* cake.batches)[0]?.checks ?? [];
      expect([first?.result, again?.result]).toEqual(["exit", "passed"]);
      expect(["install", "lint", "types"].map((_, step) => logOf(first, step))).toEqual(
        ["install", "lint", "types"].map((name) => `output of ${name}\nend of ${name}\n`),
      );
      expect(logOf(first, 3)).toBe("output of tests\n FAIL  a.test.ts > adds\n");
      expect(logOf(again)).toBe("output of tests\nend of tests\n");
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it("lets the user read all of a long log, in parts from its end", async () => {
  const project = setup();
  const lines = Array.from({ length: 40_000 }, (_, line) => `line ${line} ✓`);
  writeFileSync(project.at("long.txt"), `${lines.join("\n")}\n`);
  project.configure({ mergeCheckCommand: `cat '${project.at("long.txt")}' && echo short` });
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(settled);
      const run = yield* lastCheck(cake);
      const parts: MergeCheckOutput[] = [...(yield* Stream.runCollect(cake.output(run)))];
      expect(parts).toHaveLength(1);
      while (parts[0]?.from) parts.unshift(yield* cake.earlierOutput(run, 0, parts[0].from));
      expect(parts.length).toBeGreaterThan(3);
      expect(textOf(parts)).toBe(readFileSync(project.at("long.txt"), "utf8"));
      expect(textOf(yield* Stream.runCollect(cake.output(run, 1)))).toBe("short\n");
    }),
  );
}, 60_000);

it("deletes the logs of a batch that leaves the history, and no others", async () => {
  const project = setup();
  const logs = project.at("catalog/worktree-logs/merge-batches");
  const old = Array.from({ length: MERGE_HISTORY_LIMIT }, (_, index) => `old-${index}`);
  for (const id of [...old, "forgotten"]) {
    mkdirSync(join(logs, id), { recursive: true });
    writeFileSync(join(logs, id, "run-1.log"), "output\n");
  }
  mkdirSync(project.at("state"));
  const batches = old.map((id) => ({
    id,
    repository: join(project.root, ".git"),
    projectPaths: [project.root],
    targetBranch: "main",
    startedBy: "timer",
    startedAt: 1,
    endedAt: 2,
    sessions: [],
    checks: [],
  }));
  writeFileSync(
    queueFile(project.at),
    JSON.stringify({ version: 1, data: { batches, holds: [], repairs: [], running: [] } }),
  );
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(settled);
      yield* cleanedUp(project);
      const [batch, ...others] = yield* cake.batches;
      expect(others.map(({ id }) => id)).toEqual(old.slice(0, -1));
      expect(readdirSync(logs).sort()).toEqual([batch?.id, ...old.slice(0, -1)].sort());
      expect(logOf(batch?.checks[0])).toBe("");
    }),
  );
}, 60_000);

/** The batch that runs, as the view names it when the user confirms Merge now. */
const runningBatch = Effect.fn("runningBatch")(function* (cake: {
  batches: Effect.Effect<ReadonlyArray<MergeBatchRecord>>;
}) {
  const batch = (yield* cake.batches).findLast((item) => item.endedAt === undefined);
  if (!batch) throw new Error("No batch runs");
  return { batchId: batch.id };
});
const commitOnMain = ({ root }: { root: string }, name: string) => {
  writeFileSync(join(root, name), `${name}\n`);
  git(root, "add", name);
  git(root, "commit", "-qm", `Add ${name}`);
};

it("merges the running batch at once during its check, and says what had not finished", async () => {
  const project = setupSteps();
  writeFileSync(project.at("hold-build"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      const work = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      yield* cake.until(() => project.ran("build").length === 1);
      const batch = yield* runningBatch(cake);
      expect(yield* cake.user.mergeNow(batch)).toEqual({ outcome: "merging", ...batch });
      yield* cake.until(settled);
      // The check never got to its end.
      expect(existsSync(project.at("hold-build"))).toBe(true);
      expect(yield* cake.batches).toMatchObject([
        {
          mergedNow: {
            by: "user",
            skipped: [{ command: project.steps.build, status: "unfinished" }],
          },
          sessions: [{ outcome: "merged" }, { outcome: "merged" }],
          checks: [{ result: "stopped", commit: mainOf(project) }],
        },
      ]);
      expect((yield* cake.batches)[0]?.problem).toBeUndefined();
      expect((yield* cake.records()).find((item) => item.worktreePath === work)?.state).toBe(
        "resolved",
      );
      expect(yield* why(cake.user.mergeNow(batch))).toContain("Nothing changed");
    }),
  );
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
}, 60_000);

it("merges without a repair that the agent has not handed over, and stops the agent", async () => {
  const project = setupSteps();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      const alpha = yield* cake.reviewed("alpha");
      const repairing = gate();
      let late = "";
      project.agent.act = () =>
        Effect.gen(function* () {
          const decision = yield* wayOut(cake, project);
          yield* Effect.promise(repairing.wait);
          late = yield* why(cake.as("agent").goOn({ sessions: [alpha], ...decision }));
          return "aborted" as const;
        });
      yield* cake.until((queue) => queue?.activity === "repairing");
      yield* repairing.reached;
      yield* cake.user.mergeNow(yield* runningBatch(cake));
      yield* cake.until(() => project.agent.stopped.length > 0);
      repairing.open();
      yield* cake.until(settled);
      yield* cake.until(() => Effect.sync(() => late !== ""));
      expect(late).toContain("has ended");
      expect(project.agent.stopped).toEqual(["agent"]);
      const [batch] = yield* cake.batches;
      expect(batch).toMatchObject({
        mergedNow: {
          skipped: [
            {
              command: project.steps.tests,
              status: "failed",
              failedTests: { names: ["a.test.ts > adds"] },
            },
            { command: project.steps.build, status: "unfinished" },
          ],
        },
        sessions: [{ outcome: "merged" }],
      });
      expect(batch?.repair).toBeUndefined();
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
  expect(readFileSync(join(project.root, "alpha.txt"), "utf8")).toBe("FAILING\n");
}, 60_000);

it.each(["while its check runs", "while the agent works on the next one", "before Cake used it"])(
  "merges a repair that was handed over, %s",
  async (moment) => {
    const project = setupSteps();
    if (moment === "while its check runs") writeFileSync(project.at("hold-build"), "");
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
        yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
        const sessions = [yield* cake.reviewed("alpha"), yield* cake.reviewed("beta")];
        const asked = gate();
        project.agent.act = () =>
          Effect.gen(function* () {
            if (project.agent.asked.length === 2) {
              yield* Effect.promise(asked.wait);
              return "aborted" as const;
            }
            const { commit } = yield* lastCheck(cake);
            // The second one still fails.
            const content = moment.startsWith("while the agent") ? "FAILING still\n" : "fixed\n";
            yield* cake.as("agent").goOn({
              sessions,
              repair: {
                target: mainOf(project),
                commit: fixTests(project, commit, content),
                reason: "Fix",
              },
              recheck: project.recheck(commit),
            });
            if (moment === "before Cake used it")
              yield* cake.user.mergeNow(yield* runningBatch(cake));
            return "complete" as const;
          });
        if (moment === "while its check runs")
          yield* cake.until(() => project.ran("build").length === 1);
        if (moment === "while the agent works on the next one")
          yield* cake.until(() => project.agent.asked.length === 2);
        if (moment !== "before Cake used it") yield* cake.user.mergeNow(yield* runningBatch(cake));
        asked.open();
        yield* cake.until(settled);
        expect((yield* cake.batches)[0]).toMatchObject({
          repair: { commit: mainOf(project), reason: "Fix" },
          mergedNow: { by: "user" },
          sessions: [{ outcome: "merged" }, { outcome: "merged" }],
        });
      }),
    );
    expect(project.subjects()).toEqual([
      "Merge queue repair: Fix",
      "Work of beta",
      "Work of alpha",
      "Base",
    ]);
  },
  60_000,
);

it("merges onto a main that moved only after the user agreed to that commit", async () => {
  const project = setupSteps();
  writeFileSync(project.at("hold-build"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.ran("build").length === 1);
      const batch = yield* runningBatch(cake);
      const from = mainOf(project);
      commitOnMain(project, "first.txt");
      const target = mainOf(project);
      expect(yield* cake.user.mergeNow(batch)).toEqual({
        outcome: "target-moved",
        targetBranch: "main",
        from,
        target,
      });
      // Nothing changed for the batch.
      expect((yield* cake.pass)?.activity).toBe("checking");
      expect((yield* cake.pass)?.mergingNow).toBeUndefined();

      // It moves once more between the user's answer and the merge.
      const run = yield* actDuring;
      let moved = "";
      project.during.after = async (cwd, args) => {
        if (cwd !== project.root || args[0] !== "status") return;
        project.during.after = undefined;
        commitOnMain(project, "second.txt");
        moved = mainOf(project);
        await run(cake.pass);
      };
      yield* cake.user.mergeNow({ ...batch, target });
      const queue = yield* cake.until((item) => item?.problem !== undefined);
      expect(queue?.problem?.summary).toBe("main moved before the merge");
      expect(project.subjects()).toEqual(["Add second.txt", "Add first.txt", "Base"]);
      expect(yield* cake.user.mergeNow(batch)).toMatchObject({ from: target, target: moved });
      yield* cake.user.mergeNow({ ...batch, target: moved });
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]).toMatchObject({
        mergedNow: { skipped: [{}, {}, {}] },
        sessions: [{ outcome: "merged" }],
      });
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Add second.txt", "Add first.txt", "Base"]);
}, 60_000);

it("merges once when the user chooses Merge now just as the checked batch merges", async () => {
  const project = setup();
  const merging = gate();
  const merges: string[] = [];
  project.during.before = (_cwd, args) => {
    if (args[0] !== "merge") return;
    merges.push(args.join(" "));
    return merging.wait();
  };
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.pass;
      yield* merging.reached;
      const call = yield* why(cake.user.mergeNow(yield* runningBatch(cake))).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Effect.sleep("300 millis");
      merging.open();
      expect(yield* Fiber.join(call)).toContain("Nothing changed");
      yield* cake.until(settled);
      const batches = yield* cake.batches;
      expect(batches).toMatchObject([{ sessions: [{ outcome: "merged" }] }]);
      // It had passed its complete check.
      expect(batches[0]?.mergedNow).toBeUndefined();
    }),
  );
  expect(merges).toHaveLength(1);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it("merges once when the user chooses Merge now between the end of the check and the merge", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      const run = yield* actDuring;
      const answers: unknown[] = [];
      project.during.after = async (cwd, args) => {
        if (cwd !== project.root || args[0] !== "status") return;
        project.during.after = undefined;
        // Twice, as after a double click.
        for (let click = 0; click < 2; click += 1)
          answers.push(await run(Effect.flatMap(runningBatch(cake), cake.user.mergeNow)));
      };
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(settled);
      expect(answers).toMatchObject([{ outcome: "merging" }, { outcome: "merging" }]);
      const batches = yield* cake.batches;
      expect(batches).toMatchObject([{ sessions: [{ outcome: "merged" }] }]);
      expect(batches[0]?.mergedNow).toBeUndefined();
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it("merges chosen waiting work beside a running check, which then checks the rest on the moved main", async () => {
  const project = setup();
  writeFileSync(project.at("hold"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      yield* cake.join("beta", { "beta.txt": "beta\n" }, fresh);
      yield* cake.join("gamma", { "gamma.txt": "gamma\n" }, fresh);
      yield* cake.user.hold(["gamma"], true);
      yield* cake.pass;
      const beta = yield* cake.reviewed("beta");
      expect(
        yield* why(cake.user.mergeNow({ sessions: [beta, yield* cake.reviewed("gamma")] })),
      ).toContain("“gamma work”: Held");
      yield* cake.user.mergeNow({ sessions: [beta] });
      yield* cake.until(() => cake.request("beta").pipe(Effect.map(isLanded)));
      expect(project.subjects()).toEqual(["Work of beta", "Base"]);
      expect(project.checks()).toHaveLength(1);
      expect((yield* cake.batches)[0]).toMatchObject({
        mergedNow: { by: "user", skipped: [{ status: "unfinished" }] },
        sessions: [{ sessionId: "beta", outcome: "merged" }],
        checks: [],
      });
      rmSync(project.at("hold"));
      yield* cake.until((queue) => queue?.sessions.length === 1 && !queue.activity);
      // The rest passed the complete check on what main has now.
      expect(project.checks().at(-1)).toBe(mainOf(project));
      expect((yield* cake.batches)[1]).toMatchObject({ sessions: [{ outcome: "merged" }] });
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Work of beta", "Base"]);
}, 60_000);

it("keeps uncommitted files of main when waiting work merges now, and merges once they are gone", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "shared.txt": "BROKEN\n" });
      yield* cake.until((queue) => queue?.stopped !== undefined);
      writeFileSync(join(project.root, "shared.txt"), "mine\n");
      yield* cake.user.mergeNow({ sessions: [yield* cake.reviewed("alpha")] });
      const queue = yield* cake.until(
        (item) => item?.problem?.summary.includes("Waiting") === true,
      );
      expect(queue?.problem?.summary).toBe("Waiting for shared.txt");
      expect(readFileSync(join(project.root, "shared.txt"), "utf8")).toBe("mine\n");
      git(project.root, "checkout", "--", "shared.txt");
      yield* cake.until(settled);
      // The failure of the batch before is part of what the user skipped.
      expect((yield* cake.batches)[0]).toMatchObject({
        mergedNow: { skipped: [{ status: "failed" }] },
        sessions: [{ outcome: "merged" }],
      });
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it("lets only the user merge now, also through Project Chat, and no other agent", async () => {
  const project = setupSteps();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* setEnabled(project.root, false);
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, fresh);
      const beta = { sessions: [yield* cake.reviewed("beta")] };
      const repairing = gate();
      project.agent.act = () => Effect.promise(repairing.wait).pipe(Effect.as("aborted" as const));
      yield* cake.user.start(yield* cake.reviewed("alpha"));
      yield* cake.until((queue) => queue?.activity === "repairing");
      yield* repairing.reached;
      const batch = yield* runningBatch(cake);
      for (const sessionId of ["agent", "alpha", "beta"])
        for (const input of [batch, beta])
          expect(yield* why(cake.as(sessionId).mergeNow(input))).toContain("Only the user");
      project.manage("manager");
      const chat = cake.as(projectChatSessionId(project.root));
      for (const input of [batch, beta]) {
        expect(yield* why(cake.as("manager").mergeNow(input))).toContain("Only the user");
        expect(yield* why(chat.mergeNow(input))).toContain("as merge manager");
      }
      project.manage(undefined);
      expect(project.subjects()).toEqual(["Base"]);

      // The user asked for it there, so it also works while only the user starts batches.
      yield* chat.mergeNow(batch);
      repairing.open();
      yield* cake.until((queue) => queue?.sessions.length === 1 && !queue.activity);
      expect((yield* cake.batches)[0]).toMatchObject({ mergedNow: { by: "project-chat" } });
      yield* chat.mergeNow(beta);
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]).toMatchObject({
        startedBy: "project-chat",
        mergedNow: { by: "project-chat" },
      });
    }),
  );
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
}, 60_000);

/** Two sessions whose batch stops after its agent handed over a repair, which never merged. */
const stopRepaired = (
  project: StepsProject,
  how: "the user stopped it" | "its agent gave up" = "the user stopped it",
) => {
  if (how === "the user stopped it") writeFileSync(project.at("hold-build"), "");
  return project.start((cake) =>
    Effect.gen(function* () {
      // Then only the user starts something again.
      yield* setEnabled(project.root, false);
      yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" }, { minutesAgo: 50 });
      const sessions = [yield* cake.reviewed("alpha"), yield* cake.reviewed("beta")];
      project.agent.act = () =>
        Effect.gen(function* () {
          if (project.agent.asked.length === 2) {
            yield* cake.as("agent").giveUp("The tests need another design.");
            return "complete" as const;
          }
          const { commit } = yield* lastCheck(cake);
          const content = how === "its agent gave up" ? "FAILING still\n" : "fixed\n";
          yield* cake.as("agent").goOn({
            sessions,
            repair: {
              target: mainOf(project),
              commit: fixTests(project, commit, content),
              reason: "Fix",
            },
            recheck: project.recheck(commit),
          });
          return "complete" as const;
        });
      yield* cake.user.start(...sessions);
      if (how === "the user stopped it") {
        yield* cake.until(() => project.ran("build").length === 1);
        yield* cake.user.stop;
      }
      const queue = yield* cake.until((item) => item?.stopped !== undefined);
      expect(queue?.activity).toBeUndefined();
      expect(project.subjects()).toEqual(["Base"]);
    }),
  );
};

it.each(["the user stopped it", "its agent gave up"] as const)(
  "merges a stopped batch with its repair, also after a restart of Cake, when %s",
  async (how) => {
    const project = setupSteps();
    await stopRepaired(project, how);
    await project.start((cake) =>
      Effect.gen(function* () {
        const sessions = [yield* cake.reviewed("alpha"), yield* cake.reviewed("beta")];
        expect(yield* cake.user.mergeNow({ sessions })).toMatchObject({
          outcome: "merging",
          repair: { reason: "Fix", missingSessionIds: [] },
        });
        yield* cake.until(settled);
        expect((yield* cake.batches)[0]).toMatchObject({
          repair: { commit: mainOf(project), reason: "Fix" },
          mergedNow: {
            by: "user",
            // What had failed before the repair; no step ran on what merges now.
            skipped: [
              { status: "unfinished" },
              { status: how === "its agent gave up" ? "failed" : "unfinished" },
              { status: "unfinished" },
            ],
          },
          sessions: [{ outcome: "merged" }, { outcome: "merged" }],
        });
      }),
    );
    expect(project.subjects()).toEqual([
      "Merge queue repair: Fix",
      "Work of beta",
      "Work of alpha",
      "Base",
    ]);
  },
  60_000,
);

it.each(["while the new session works", "after it gave up and Cake restarted"] as const)(
  "merges the repair of an earlier session too, %s",
  async (when) => {
    const project = setupSteps();
    const { agent } = project;
    const works = when === "while the new session works";
    const merge = (cake: Parameters<Parameters<typeof project.start>[0]>[0]) =>
      Effect.gen(function* () {
        const sessions = [yield* cake.reviewed("alpha"), yield* cake.reviewed("beta")];
        yield* cake.user.mergeNow(works ? yield* runningBatch(cake) : { sessions });
        yield* cake.until(settled);
        const [batch] = yield* cake.batches;
        expect(batch).toMatchObject({
          mergedNow: {
            by: "user",
            skipped: [
              // The first step had passed on the very commit that merges while the batch runs.
              ...(works ? [] : [{ status: "unfinished" }]),
              { status: "failed", failedTests: { names: ["a.test.ts > adds"] } },
              { status: "unfinished" },
            ],
          },
          sessions: [{ outcome: "merged" }, { outcome: "merged" }],
        });
        expect(batch?.openRepair).toBeUndefined();
      });
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* setEnabled(project.root, false);
        yield* cake.join("alpha", { "alpha.txt": "FAILING\n" });
        yield* cake.join("beta", { "beta.txt": "BROKEN\n" }, { minutesAgo: 50 });
        const sessions = [yield* cake.reviewed("alpha"), yield* cake.reviewed("beta")];
        agent.act = () =>
          Effect.gen(function* () {
            const as = cake.as(agent.asks.at(-1) ?? "");
            if (agent.asked.length === 2) {
              if (works) return yield* Effect.never;
              yield* as.giveUp("The tests need another design.");
              return "complete" as const;
            }
            const { commit: checked } = yield* lastCheck(cake);
            const { commit } = commitOnBatch(project, { "beta.txt": "typed\n" });
            yield* as.goOn({
              sessions,
              repair: { target: mainOf(project), commit, reason: "Use a known word" },
              recheck: runAll(project, checked),
            });
            return "complete" as const;
          });
        yield* cake.user.start(...sessions);
        yield* cake.until((queue) => agent.asked.length === 2 && (works || !!queue?.stopped));
        expect(agent.asks).toEqual(["agent", "agent-2"]);
        expect((yield* cake.batches)[0]?.openRepair).toMatchObject({
          reason: "Use a known word",
          sessionIds: ["alpha", "beta"],
        });
        if (works) yield* merge(cake);
      }),
    );
    if (!works) await project.start(merge);
    expect(project.subjects()).toEqual([
      "Merge queue repair: Use a known word",
      "Work of beta",
      "Work of alpha",
      "Base",
    ]);
  },
  60_000,
);

it("leaves a repair out until all of the work that it was made with merges", async () => {
  const project = setupSteps();
  await stopRepaired(project);
  await project.start((cake) =>
    Effect.gen(function* () {
      const alpha = yield* cake.reviewed("alpha");
      expect(yield* cake.user.mergeNow({ sessions: [alpha] })).toMatchObject({
        repair: { reason: "Fix", missingSessionIds: ["beta"] },
      });
      yield* cake.until(() => cake.request("alpha").pipe(Effect.map(isLanded)));
      expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
      yield* cake.user.mergeNow({ sessions: [yield* cake.reviewed("beta")] });
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual([
    "Merge queue repair: Fix",
    "Work of beta",
    "Work of alpha",
    "Base",
  ]);
}, 60_000);

it("merges nothing if the repair does not fit any more, and the next time merges without it", async () => {
  const project = setupSteps();
  await stopRepaired(project);
  await project.start((cake) =>
    Effect.gen(function* () {
      // The repair changes a file that only this work has.
      yield* cake.user.sendBack("Not now.", yield* cake.reviewed("alpha"));
      const sessions = [yield* cake.reviewed("beta")];
      yield* cake.user.mergeNow({ sessions });
      const queue = yield* cake.until((item) => item?.stopped !== undefined);
      expect(queue?.problem).toMatchObject({
        summary: "The repair does not fit",
        detail: expect.stringContaining("Merge now again merges them without any repair"),
      });
      expect(project.subjects()).toEqual(["Base"]);
      expect(yield* cake.user.mergeNow({ sessions })).not.toHaveProperty("repair");
      yield* cake.until(() => cake.request("beta").pipe(Effect.map(isLanded)));
    }),
  );
  expect(project.subjects()).toEqual(["Work of beta", "Base"]);
}, 60_000);

it("does not start the rest of a stopped queue when the user merges a part of it", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "BROKEN\n" });
      yield* cake.until((queue) => queue?.stopped !== undefined);
      const checks = project.checks().length;
      yield* cake.user.mergeNow({ sessions: [yield* cake.reviewed("alpha")] });
      yield* cake.until(() => cake.request("alpha").pipe(Effect.map(isLanded)));
      yield* cake.until((queue) => !queue?.activity);
      expect(yield* cake.pass).toMatchObject({
        stopped: "problem",
        sessions: [{ sessionId: "beta" }],
      });
      expect(project.checks()).toHaveLength(checks);
    }),
  );
}, 60_000);

it("merges held work only after the user saw the hold, and keeps the hold until then", async () => {
  const project = setup();
  const chat = projectChatSessionId(project.root);
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.join("beta", { "beta.txt": "beta\n" });
      yield* cake.user.hold(["alpha"], true, "Wait for the release");
      yield* cake.storage.holdLanding("beta", chat, "Wait for the review");
      yield* cake.pass;
      const sessions = [yield* cake.reviewed("alpha"), yield* cake.reviewed("beta")];
      const refused = yield* why(cake.user.mergeNow({ sessions, heldSessionIds: ["alpha"] }));
      expect(refused).toContain("“beta work”: Project Chat holds it: Wait for the review");
      expect(refused).not.toContain("alpha");
      expect((yield* cake.pass)?.sessions).toMatchObject([{ held: true }, { held: true }]);

      yield* cake.user.mergeNow({ sessions, heldSessionIds: ["alpha", "beta"] });
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]).toMatchObject({
        mergedNow: {
          by: "user",
          holds: [
            { sessionId: "alpha", reason: expect.stringContaining("Wait for the release") },
            { sessionId: "beta", reason: expect.stringContaining("Wait for the review") },
          ],
        },
        sessions: [{ outcome: "merged" }, { outcome: "merged" }],
      });
      for (const sessionId of ["alpha", "beta"])
        expect(isLanded(yield* cake.request(sessionId))).toBe(true);
    }),
  );
  expect(project.subjects()).toEqual(["Work of beta", "Work of alpha", "Base"]);
}, 60_000);

it.each([true, false])(
  "merges a running batch with work that somebody holds meanwhile only if the user confirmed it: %s",
  async (confirmed) => {
    const project = setup();
    writeFileSync(project.at("hold"), "");
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
        yield* cake.join("beta", { "beta.txt": "beta\n" });
        yield* cake.until(() => project.checks().length === 1);
        const batch = yield* runningBatch(cake);
        yield* cake.user.hold(["beta"], true, "Not yet");
        yield* cake.user.mergeNow({
          ...batch,
          ...(confirmed ? { heldSessionIds: ["beta"] } : null),
        });
        yield* cake.until(confirmed ? settled : (queue) => queue?.sessions.length === 1);
        yield* cake.until((queue) => !queue?.activity);
        const [record] = yield* cake.batches;
        const beta = record?.sessions.find((session) => session.sessionId === "beta");
        expect(beta?.outcome).toBe(confirmed ? "merged" : "left");
        expect(beta?.reason).toBe(confirmed ? undefined : "On hold: Not yet");
      }),
    );
    expect(project.subjects()).toEqual([
      ...(confirmed ? ["Work of beta"] : []),
      "Work of alpha",
      "Base",
    ]);
  },
  60_000,
);

it("names what is in the way and what helps when work cannot be forced", async () => {
  const project = setup();
  writeFileSync(project.at("hold"), "");
  await project.start((cake) =>
    Effect.gen(function* () {
      const alpha = yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      yield* cake.until(() => project.checks().length === 1);
      const batch = yield* runningBatch(cake);
      const beta = yield* cake.join("beta", { "beta.txt": "beta\n" }, fresh);
      const waiting = { sessions: [yield* cake.reviewed("beta")] };
      for (const [path, input] of [
        [alpha, batch],
        [beta, waiting],
      ] as const) {
        project.busy.add(path);
        expect(yield* why(cake.user.mergeNow(input))).toMatch(/idle\. It has to finish first/);
        project.busy.delete(path);
        writeFileSync(join(path, "draft.txt"), "draft\n");
        expect(yield* why(cake.user.mergeNow(input))).toMatch(/draft\.txt.*Commit or discard them/);
        rmSync(join(path, "draft.txt"));
      }
      expect((yield* cake.pass)?.activity).toBe("checking");
      expect(project.subjects()).toEqual(["Base"]);

      // Beside a running check, nobody waits for the files.
      writeFileSync(join(project.root, "beta.txt"), "mine\n");
      yield* cake.user.mergeNow(waiting);
      const queue = yield* cake.until((item) => item?.notMerged !== undefined);
      expect(queue?.notMerged?.detail).toContain("beta.txt");
      expect(queue?.activity).toBe("checking");
      rmSync(join(project.root, "beta.txt"));
      yield* cake.user.mergeNow(waiting);
      yield* cake.until(() => cake.request("beta").pipe(Effect.map(isLanded)));
      expect((yield* cake.pass)?.notMerged).toBeUndefined();
      rmSync(project.at("hold"));
      yield* cake.until(settled);
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Work of beta", "Base"]);
}, 60_000);

it("merges work of a project that has no check command any more, if the user forces it", async () => {
  const project = setup();
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "alpha\n" });
      project.configure({ mergeCheckCommand: "" });
      const queue = yield* cake.pass;
      expect(queue?.problem?.summary).toBe("The project has no check command");
      yield* cake.user.mergeNow({ sessions: [yield* cake.reviewed("alpha")] });
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]).toMatchObject({
        combined: { steps: [] },
        mergedNow: { by: "user", skipped: [] },
        sessions: [{ outcome: "merged" }],
      });
    }),
  );
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it("names what failed and what had not finished among steps that run at the same time", async () => {
  const project = setupBeside();
  project.hold("tests");
  await project.start((cake) =>
    Effect.gen(function* () {
      yield* cake.join("alpha", { "alpha.txt": "BROKEN\n" });
      yield* cake.until(() =>
        cake.batches.pipe(
          Effect.map(([batch]) => {
            const results = batch?.checks.map(({ result }) => result ?? "running");
            return results?.join() === "passed,exit,passed,running";
          }),
        ),
      );
      yield* cake.user.mergeNow(yield* runningBatch(cake));
      yield* cake.until(settled);
      expect((yield* cake.batches)[0]).toMatchObject({
        mergedNow: {
          by: "user",
          skipped: [
            { command: project.steps.lint, status: "failed" },
            { command: project.steps.tests, status: "unfinished" },
          ],
        },
        sessions: [{ outcome: "merged" }],
      });
      yield* cleanedUp(project);
    }),
  );
  expect(project.agent.asked).toEqual([]);
  expect(project.subjects()).toEqual(["Work of alpha", "Base"]);
}, 60_000);

it.each([false, true])(
  "merges a batch whose check went on over a restart, and asks first if main moved: %s",
  async (moved) => {
    const project = setup();
    const check = await closeDuringCheck(project);
    if (moved) commitOnMain(project, "other.txt");
    await project.start((cake) =>
      Effect.gen(function* () {
        yield* cake.until((queue) => queue?.activity === "checking");
        const batch = yield* runningBatch(cake);
        const answer = yield* cake.user.mergeNow(batch);
        if (moved) {
          const target = mainOf(project);
          expect(answer).toMatchObject({ outcome: "target-moved", from: check.target, target });
          expect(isAlive(check.process.pid)).toBe(true);
          yield* cake.user.mergeNow({ ...batch, target });
        } else expect(answer).toMatchObject({ outcome: "merging" });
        yield* cake.until(settled);
        expect(isAlive(-check.process.pid)).toBe(false);
        expect((yield* cake.batches)[0]).toMatchObject({
          mergedNow: { by: "user", skipped: [{ status: "unfinished" }] },
          checks: [{ result: "stopped" }],
          sessions: [{ outcome: "merged" }],
        });
        yield* cleanedUp(project);
      }),
    );
    expect(project.checks()).toEqual([check.commit]);
    expect(project.subjects()).toEqual([
      "Work of alpha",
      ...(moved ? ["Add other.txt"] : []),
      "Base",
    ]);
  },
  60_000,
);
