import type { LandingHold } from "../../../src/contracts/project-sessions/session-reporting";
import type { WorktreeRecord } from "../../../src/contracts/worktrees/managed-worktree-data";
import { Clock, Context, Effect, Layer, Stream } from "effect";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vitest";
import { isCakeChatSessionId } from "../../../src/contracts/cake-chats/cake-chat-identity";
import { splitSessionDigestReminder } from "../../../src/contracts/cake-chats/session-digest-reminder";
import type { InternalInput } from "../../../src/contracts/conversations/internal-input";
import type {
  ProjectTodos,
  ProjectTodoUpdate,
} from "../../../src/contracts/projects/project-todos";
import type { ScheduledMessage } from "../../../src/contracts/scheduled-messages/scheduled-message-data";
import {
  codexPlan,
  codexReport,
  codexTurnReport,
} from "../../../src/contracts/triggers/plan-limits";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import * as sessionChats from "../../../src/domain/conversations/sessionChats";
import { createPrompted } from "../../../src/domain/project-sessions/projectSessionCreation";
import { findLocation } from "../../../src/domain/project-sessions/projectSessionMetadata";
import { acquireOptions } from "../../../src/domain/project-sessions/projectSessionRuntime";
import * as runtimeRecovery from "../../../src/domain/project-sessions/runtimeRecovery";
import * as todos from "../../../src/domain/projects/projectTodos";
import * as delegatedStalls from "../../../src/domain/session-families/delegatedStalls";
import * as sessionFamilies from "../../../src/domain/session-families/sessionFamilies";
import type { IntegrationMessage } from "../../../src/integration-sdk";
import { ArtifactGarbageCollector } from "../../../src/services/artifacts/ArtifactGarbageCollector";
import { CakeChatConfiguration } from "../../../src/services/cake-chats/CakeChatConfiguration";
import { CakeSessionRuntimes } from "../../../src/services/integrations/CakeSessionRuntimes";
import { IntegrationRegistry } from "../../../src/services/integrations/IntegrationRegistry";
import { makeCakeSessionRuntimesLayer } from "../../../src/services/pi/CakeSessionRuntimes";
import { PlanLimits } from "../../../src/services/plan-limits/PlanLimits";
import { ScheduledMessages } from "../../../src/services/scheduled-messages/ScheduledMessages";
import { SessionCatalogChanges } from "../../../src/services/session-catalogs/SessionCatalogChanges";
import {
  RuntimeRecoveryStorage,
  type RuntimeRecoveryRecord,
} from "../../../src/services/storage/RuntimeRecoveryStorage";
import { ReviewStorage } from "../../../src/services/storage/ReviewStorage";
import { ScheduledMessageStorage } from "../../../src/services/storage/ScheduledMessageStorage";
import type { ProjectSessionArchiveMetadata } from "../../../src/services/storage/SessionArchiveStorage";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import { WorktreeLandingCoordinatorLive } from "../../../src/services/worktrees/WorktreeLandingCoordinator";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakePiModels } from "../../helpers/fakes/piModels";
import { fakeRendererRequestCoordinator } from "../../helpers/fakes/rendererRequestCoordinator";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";
import { AgentControlTestLive } from "./agentControlTestLayer";
import { familyStorageHarness } from "./familyStorageHarness";
import { messageBoardHarness } from "./messageBoardHarness";
import { fakeRuntime, makeRuntimeRecoveryStorageTestLayer, snapshot } from "./piRuntimeFixture";
import * as projectSessionLifecycle from "../../../src/domain/project-sessions/projectSessionLifecycle";
import { projectTodoLayer } from "./projectTodoHarness";
import { makeHeadlessProjectSessionRuntimeMechanismTestLayer } from "../domain/projectSessionRuntimeTestLayer";

export const project = "/project";
export const chatId = projectChatSessionId(project);
export const first = "The refactoring is done. The checks still run in the background.";
export const last =
  "All 214 checks passed. The work is committed as 4be1c02 and ready for your review.";

/** What survives a restart of Cake, and what the agents behind the sessions have said. */
interface Disk {
  readonly files: Map<string, string>;
  todos?: ProjectTodos;
  cakeChatTodos?: ProjectTodos;
  scheduled: readonly ScheduledMessage[];
  recovery: readonly RuntimeRecoveryRecord[];
  readonly histories: Map<string, IntegrationMessage[]>;
  readonly resolved: Map<string, ProjectSessionArchiveMetadata>;
  /** Inputs that an agent has read, as its transcript tells. */
  readonly read: Set<string>;
}
export const makeDisk = (): Disk => ({
  files: new Map(),
  scheduled: [],
  recovery: [],
  histories: new Map(),
  resolved: new Map(),
  read: new Set(),
});

/**
 * One run of Cake with its real storage, session service, result delivery, batches and to-dos,
 * and the workers that drive them. Only the agents behind the sessions are faked.
 */
export const start = Effect.fn("DelegatedWork.start")(function* (disk: Disk) {
  /** Ends the running turn of a session with its answer, or with the provider's error. */
  const running = new Map<string, (end: string | { readonly error: string }) => void>();
  const clock = yield* Clock.Clock;
  const now = () => clock.currentTimeMillisUnsafe();
  const background = new Set<string>();
  const questions = new Set<string>();
  const inputs: { sessionId: string; text: string; internal: InternalInput | undefined }[] = [];
  const settings = { unreadable: false };
  /** Sessions whose agent does not start. */
  const refused = new Set<string>();
  const worktrees: WorktreeRecord[] = [];
  let worktreeSessionId: string | undefined;
  const worktree: WorktreeRecord = {
    projectPath: project,
    worktreePath: "/tree",
    branch: "agent/parser",
    baseBranch: "main",
    createdAt: "1970-01-01T00:00:00.000Z",
  };
  let reads = 0;
  const say = (sessionId: string, role: "user" | "assistant", text: string) => {
    const history = disk.histories.get(sessionId) ?? [];
    disk.histories.set(sessionId, history);
    const id = `${role}-${history.length}`;
    history.push({ id, role, text, timestamp: now() });
    return id;
  };
  const sessions = makeCakeSessionRuntimesLayer({
    sessionIds: () => Stream.empty,
    catalog: () => Stream.empty,
    catalogEntry: () => Effect.succeed(undefined),
    inspect: () => Effect.succeed(undefined),
    changelog: () => Effect.succeed(""),
    createRuntime: (setup) => {
      const sessionId = setup.sessionId ?? "unnamed";
      const stream = (streaming: boolean) =>
        setup.onEvent({ type: "streaming", sessionId, streaming });
      return Effect.succeed({
        ...fakeRuntime(setup, () => undefined),
        sessionId,
        sessionFile: `/sessions/${sessionId}.jsonl`,
        get streaming() {
          return running.has(sessionId);
        },
        snapshot: async () => ({ ...snapshot, sessionId, streaming: running.has(sessionId) }),
        hasConsumedInput: (turnId) => disk.read.has(turnId),
        prompt: async (
          text,
          _lane,
          _attachments,
          _markdown,
          turnId,
          _mode,
          _title,
          _r,
          internal,
        ) => {
          inputs.push({ sessionId, text, internal });
          if (turnId) disk.read.add(turnId);
          say(sessionId, "user", text);
          setup.onInitialTranscriptPersisted?.();
          const turn = Promise.withResolvers<string | { readonly error: string }>();
          running.set(sessionId, turn.resolve);
          stream(true);
          const answer = await turn.promise;
          if (typeof answer !== "string") {
            const result = { stopReason: "error", text: "", errorMessage: answer.error } as const;
            const reports = [
              codexReport({ ...result, provider: codexPlan.id, model: "gpt" }, now()),
              turnId && codexTurnReport(turnId, result, now(), sessionId),
            ];
            for (const report of reports)
              if (report) Context.get(context, PlanLimits).report(report);
            if (turnId) setup.onTurnResult?.(turnId, result);
            running.delete(sessionId);
            stream(false);
            return;
          }
          const entryId = say(sessionId, "assistant", answer);
          const requester = isCakeChatSessionId(sessionId) ? undefined : chatId;
          if (turnId)
            setup.onTurnResult?.(turnId, {
              stopReason: "stop",
              entryId,
              text: answer,
              ...(requester ? { respondsToSessionId: requester } : null),
            });
          running.delete(sessionId);
          stream(false);
        },
      });
    },
  }).pipe(Layer.provideMerge(makeRuntimeRecoveryStorageTestLayer(disk.recovery)));
  const context = yield* Layer.build(
    Layer.mergeAll(
      makeHeadlessProjectSessionRuntimeMechanismTestLayer(),
      messageBoardHarness().layer,
      familyStorageHarness(disk.files).layer,
      projectTodoLayer({
        ...(disk.todos ? { initialTodos: disk.todos } : null),
        ...(disk.cakeChatTodos ? { initialCakeChatTodos: disk.cakeChatTodos } : null),
      }),
      fakeManagedWorktrees({
        records: () => Effect.sync(() => [...worktrees]),
        createCheckout: () =>
          Effect.sync(() => {
            worktrees.push(worktree);
            return worktree;
          }),
        awaitSetup: () => Effect.void,
      }),
      fakePiModels({ resolve: (selection) => Effect.succeed(selection) }),
      fakeSessionArchiveStorage({
        resolveProject: (sessionId, { cwd, activeRoot, resolvedRoot }, context) =>
          Effect.sync(() => {
            disk.resolved.set(sessionId, {
              version: 2,
              sessionId,
              projectPath: context.projectPath,
              projectName: context.projectName,
              workingDirectory: cwd,
              activeRoot,
              resolvedRoot,
              createdAt: "2026-01-01T00:00:00.000Z",
              modifiedAt: "2026-01-01T00:00:00.000Z",
            });
            return true;
          }),
        resolvedProjectEntry: (sessionId) => Effect.sync(() => disk.resolved.get(sessionId)),
        deleteResolvedProject: (sessionId) =>
          Effect.sync(() => {
            disk.resolved.delete(sessionId);
            disk.histories.delete(sessionId);
          }),
        locate: (id, { cwd }) =>
          Effect.sync(() =>
            disk.resolved.has(id)
              ? "resolved"
              : disk.histories.has(id) &&
                  (cwd === worktree.worktreePath) === (id === worktreeSessionId)
                ? "active"
                : undefined,
          ),
      }),
      fakeRendererRequestCoordinator({
        presentAgentAction: () => Effect.void,
        pendingUserInputs: () =>
          Effect.sync(() =>
            [...questions].map((sessionId) => ({ sessionId, reason: "A question" })),
          ),
      }),
      SessionCatalogChanges.layer,
      Layer.mock(ArtifactGarbageCollector, { request: () => Effect.void }),
      Layer.mock(ReviewStorage, {
        deleteSession: () => Effect.void,
        agentSessionDirectory: () => "/reviews",
        reviewContextPath: () => "/reviews/context",
        discussionParentContextPath: () => "/reviews/parent",
      }),
      WorktreeLandingCoordinatorLive,
      ScheduledMessages.layer.pipe(
        Layer.provide(
          Layer.succeed(ScheduledMessageStorage, {
            load: () => Effect.sync(() => [...disk.scheduled]),
            save: (messages) =>
              Effect.sync(() => {
                disk.scheduled = [...messages];
              }),
          }),
        ),
      ),
      Layer.succeed(CakeChatConfiguration, {
        location: { workingDirectory: "/home", sessionDirectory: "/chat" },
        agentDirectory: "/cake",
      }),
      Layer.effect(
        CakeSessionRuntimes,
        // Only integrations report a command that outlives its turn.
        Effect.map(CakeSessionRuntimes, (real) =>
          CakeSessionRuntimes.of({
            ...real,
            acquireSession: (sessionId) =>
              refused.has(sessionId)
                ? Effect.die(new Error("The agent does not start"))
                : real.acquireSession(sessionId),
            liveSessions: () =>
              Effect.map(real.liveSessions(), (live) =>
                live.map((session) => ({
                  ...session,
                  backgroundCommand: background.has(session.sessionId),
                })),
              ),
          }),
        ),
      ).pipe(Layer.provideMerge(sessions)),
      // The last one wins over what the shared layers bring.
      Layer.mock(IntegrationRegistry, {
        list: () => Effect.succeed([]),
        reader: () =>
          Effect.succeed({
            id: "pi",
            history: {
              inspect: async ({ sessionId }) => {
                reads++;
                if (settings.unreadable) throw new Error("The transcript is damaged");
                return { messages: disk.histories.get(sessionId) ?? [], streaming: false };
              },
            },
          }),
      }),
    ).pipe(Layer.provideMerge(AgentControlTestLive)),
  );
  const run = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.provide(context));
  const storage = Context.get(context, SessionFamilyStorage);
  yield* run(Effect.flatMap(ScheduledMessages, (scheduled) => scheduled.initialize()));
  yield* run(
    sessionFamilies.initialize("/cake/sessions", "/cake/resolved", (sessionId, turnId) =>
      Effect.gen(function* () {
        const saved = yield* (yield* RuntimeRecoveryStorage).get(sessionId);
        return saved?.inputs.some((input) => !turnId || input.turnId === turnId) ?? false;
      }),
    ),
  );
  yield* run(runtimeRecovery.initialize());
  yield* run(sessionFamilies.runWorker).pipe(Effect.forkScoped);
  yield* run(delegatedStalls.runWorker).pipe(Effect.forkScoped);

  /** Let workers start delivery, then wait for its disk reads before advancing time. */
  const pass = Effect.fn("DelegatedWork.pass")(function* (seconds: number) {
    for (let second = 0; second < seconds; second++) {
      yield* TestClock.adjust(0);
      // Batch admission checks the transcript on disk. Don't let virtual time expire
      // the delivery while that real I/O is still in flight.
      yield* storage.withNoticeDelivery(chatId, "test.settle-delivery", Effect.void);
      yield* TestClock.adjust("1 second");
    }
    yield* TestClock.adjust(0);
  });
  const answer = Effect.fn("DelegatedWork.answer")(function* (sessionId: string, text: string) {
    const end = running.get(sessionId);
    if (!end) throw new Error(`${sessionId} has no running turn`);
    end(text);
    yield* pass(3);
  });
  /** The provider refuses to go on with the running turn. */
  const fail = Effect.fn("DelegatedWork.fail")(function* (sessionId: string, error: string) {
    const end = running.get(sessionId);
    if (!end) throw new Error(`${sessionId} has no running turn`);
    end({ error });
    yield* pass(3);
  });
  const launch = Effect.fn("DelegatedWork.launch")(function* (
    settings: {
      readonly by?: string;
      readonly purpose?: "user" | "delegated";
      /** Only one such session at a time, in a worktree of its own. */
      readonly landingHold?: LandingHold;
      /** The same worktree, without a hold. */
      readonly worktree?: boolean;
    } = {},
  ) {
    const requester = {
      kind: "cake-chat" as const,
      sessionId: settings.by ?? chatId,
      title: "Project Chat",
    };
    const { sessionId } = yield* run(
      createPrompted({
        projectPath: project,
        name: "Refactor the parser",
        initialPrompt: "Refactor the parser and run its checks.",
        model: { provider: "p", modelId: "m", thinkingLevel: "off", fastMode: false },
        purpose: settings.purpose ?? "delegated",
        ...(settings.landingHold ? { landingHold: settings.landingHold } : null),
        ...(settings.landingHold || settings.worktree ? { worktreeName: "parser" } : null),
        source: requester,
        requester,
      }),
    );
    if (settings.landingHold || settings.worktree) worktreeSessionId = sessionId;
    yield* pass(3);
    return sessionId;
  });
  /** The user writes in a session. */
  const ask = Effect.fn("DelegatedWork.ask")(function* (sessionId: string, text: string) {
    yield* run(
      Effect.scoped(
        Effect.gen(function* () {
          const location = yield* findLocation({ sessionId });
          yield* (yield* CakeSessionRuntimes).acquire(
            yield* acquireOptions({ location, sessionId, newSession: false }),
          );
          yield* sessionChats.deliver(
            { sessionId, text, attachments: [], renderUserMessageAsMarkdown: false },
            "prompt",
            "human",
          );
        }),
      ),
    );
    yield* pass(3);
  });
  /** A delegated worker whose first answer reached its owner, which left it without a next step. */
  const handled = Effect.fn("DelegatedWork.handled")(function* () {
    const sessionId = yield* launch();
    yield* answer(sessionId, first);
    yield* pass(310);
    expect(turnsOf(chatId)).toHaveLength(1);
    yield* answer(chatId, "I wait for the checks.");
    return sessionId;
  });
  const turnsOf = (sessionId: string) => inputs.filter((input) => input.sessionId === sessionId);
  const wakes = () =>
    turnsOf(chatId).filter(({ text }) =>
      (splitSessionDigestReminder(text).reminder ?? text).includes("Idle with no next step"),
    );
  /** Resolves a session as a merge or a person does, or as the agent `by` does. */
  const resolve = (sessionId: string, by?: string) =>
    run(projectSessionLifecycle.resolve({ sessionId }, { resolvedBy: by }));
  /** The user stopped Project Chat, so nothing wakes it. */
  const stopChat = run(
    Effect.flatMap(RuntimeRecoveryStorage, (recovery) =>
      recovery.update({
        sessionId: chatId,
        workingDirectory: project,
        sessionDirectory: "/chat",
        profile: "CakeChatSession",
        transcriptPersisted: true,
        inputs: [],
        state: "stopped",
      }),
    ),
  );
  const remove = (sessionId: string) => run(projectSessionLifecycle.deleteResolved(sessionId));
  const todoOf = (sessionId: string) => run(todos.ofSession(sessionId));
  const setTodo = Effect.fn("DelegatedWork.setTodo")(function* (
    sessionId: string,
    fields: Omit<ProjectTodoUpdate, "id" | "expectedRevision">,
  ) {
    const item = yield* todoOf(sessionId);
    if (!item) throw new Error("The session has no to-do");
    yield* run(todos.update(project, { id: item.id, expectedRevision: item.revision, ...fields }));
  });
  return {
    disk,
    run,
    storage,
    running,
    background,
    questions,
    settings,
    refused,
    inputs,
    say,
    pass,
    answer,
    fail,
    ask,
    launch,
    handled,
    turnsOf,
    wakes,
    resolve,
    stopChat,
    remove,
    todoOf,
    setTodo,
    reads: () => reads,
  };
});

/** Runs Cake until `use` ends, then closes it. What it saved stays on the disk. */
export const cakeRun = <A, E, R>(
  disk: Disk,
  use: (cake: Effect.Success<ReturnType<typeof start>>) => Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const cake = yield* start(disk);
      const result = yield* use(cake);
      disk.todos = yield* cake.run(todos.list(project));
      disk.recovery = yield* cake.run(
        Effect.flatMap(RuntimeRecoveryStorage, (recovery) => recovery.list()),
      );
      return result;
    }),
  );
