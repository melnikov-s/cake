import { Effect, Option, Schema, Stream, SubscriptionRef } from "effect";
import type { InterruptedWork } from "../../contracts/application/source-update";
import {
  cakeChatSideChatParentId,
  isCakeChatSessionId,
} from "../../contracts/cake-chats/cake-chat-identity";
import {
  CakeSessionRuntimes,
  type LiveSession,
} from "../../services/integrations/CakeSessionRuntimes";
import { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { ChatMemoryStorage } from "../../services/storage/ChatMemoryStorage";
import {
  SubagentCoordinator,
  type SubagentHandleState,
} from "../../services/subagents/SubagentCoordinator";
import { ManagedWorktrees } from "../../services/worktrees/ManagedWorktrees";
import { projectChatSessionId } from "../cake-chats/cakeChatLocations";

const sameStrings = Schema.toEquivalence(Schema.Array(Schema.String));

interface RunningWork {
  readonly projectPaths: ReadonlyArray<string>;
  /** Sessions that work, and the sessions whose subagents or side chats do. */
  readonly sessionIds: ReadonlyArray<string>;
  /** Handles of the subagents that work. A to-do names these, not their sessions. */
  readonly subagentIds: ReadonlyArray<string>;
  /** To-dos a chat is discussing or creating, until the reply ends or is removed. */
  readonly openedTodoIds: ReadonlyArray<string>;
  /**
   * The latest event of those sessions, and of sessions whose agent left a command running. A
   * server can run for weeks, so such a command makes neither the session nor its project work.
   * Not observed: it changes with every token.
   */
  readonly lastEventAt?: number;
}

/** A conversation, the directory it runs in, and the conversation it works for. */
interface Conversation {
  readonly directory?: string;
  readonly ownerSessionId?: string;
  readonly working: boolean;
}

/** Before a worker has a session, only its handle says that it is about to run. */
export const workerActive = ({ status }: SubagentHandleState) =>
  status === "queued" || status === "running";

/**
 * The one definition of work in progress. Every kind of agent work opens a session, so a new kind
 * counts without being named here.
 */
export const workingSessions = Effect.fn("Projects.workingSessions")(function* () {
  const { handles } = yield* SubscriptionRef.get((yield* SubagentCoordinator).state);
  const live = yield* (yield* CakeSessionRuntimes).liveSessions();
  const waits = yield* (yield* RendererRequestCoordinator).pendingUserInputs();
  const conversations = new Map<string, Conversation>();
  for (const { sessionId, workingDirectory, ...session } of live)
    conversations.set(sessionId, { ...session, directory: workingDirectory });
  for (const handle of handles.values()) {
    const { privateSessionId, parentProfile } = handle.recovery;
    conversations.set(privateSessionId, {
      // Without a project, a chat's worker runs in the home directory, which says nothing.
      directory:
        handle.projectPath ??
        (parentProfile === "CakeChatSession" ? undefined : handle.workingDirectory),
      ownerSessionId: handle.parentSessionId,
      working: workerActive(handle) || conversations.get(privateSessionId)?.working === true,
    });
  }

  const waiting = new Set(waits.map(({ sessionId }) => sessionId));
  const sessionIds = new Set<string>();
  for (const [worker, { working }] of conversations) {
    if (!working || waiting.has(worker)) continue;
    let sessionId: string | undefined = worker;
    while (sessionId && !sessionIds.has(sessionId)) {
      sessionIds.add(sessionId);
      sessionId =
        conversations.get(sessionId)?.ownerSessionId ?? cakeChatSideChatParentId(sessionId);
    }
  }
  const subagentIds = [...handles.values()].flatMap(({ handleId, recovery }) =>
    sessionIds.has(recovery.privateSessionId) ? [handleId] : [],
  );
  return { live, conversations, sessionIds, subagentIds };
});

/**
 * Work belongs to the project it runs in and to the projects of the conversations it works for: a
 * Project Chat's web researcher runs in no project at all.
 */
export const runningWork = Effect.fn("Projects.runningWork")(function* () {
  const { projects } = (yield* ApplicationState).snapshot();
  const worktrees = yield* (yield* ManagedWorktrees).records();
  const { live, conversations, sessionIds, subagentIds } = yield* workingSessions();

  const registered = new Set(projects.map(({ path }) => path));
  const projectOfWorktree = new Map(
    worktrees.map(({ worktreePath, projectPath }) => [worktreePath, projectPath]),
  );
  const projectOfChat = new Map(projects.map(({ path }) => [projectChatSessionId(path), path]));
  const projectOf = (sessionId: string) => {
    // Global Cake Chat runs in the home directory, even if that is also a project.
    if (isCakeChatSessionId(sessionId)) return projectOfChat.get(sessionId);
    const directory = conversations.get(sessionId)?.directory;
    const project = directory && (projectOfWorktree.get(directory) ?? directory);
    return project && registered.has(project) ? project : undefined;
  };

  const projectPaths = new Set<string>();
  for (const sessionId of sessionIds) {
    const project = projectOf(sessionId);
    if (project) projectPaths.add(project);
  }
  const events = live.flatMap(({ sessionId, backgroundCommand, lastEventAt }) =>
    sessionIds.has(sessionId) || backgroundCommand ? [lastEventAt] : [],
  );
  return {
    projectPaths: [...projectPaths].sort(),
    sessionIds: [...sessionIds].sort(),
    subagentIds: subagentIds.sort(),
    openedTodoIds: openedIn(live),
    ...(events.length ? { lastEventAt: Math.max(...events) } : null),
  } satisfies RunningWork;
});

const openedIn = (live: ReadonlyArray<LiveSession>) =>
  live.flatMap(({ openedTodoIds = [] }) => openedTodoIds).sort();

/** The sessions and subagents at work right now, as to-dos name them, and the to-dos opened. */
export const todoActivity = Effect.fn("Projects.todoActivity")(function* () {
  const { live, sessionIds, subagentIds } = yield* workingSessions();
  return {
    working: new Set([...sessionIds, ...subagentIds]),
    opened: new Set(openedIn(live)),
  };
});

/** The to-do or topic that each Project Chat is about now, by project path. Read from chat memory,
 * so it is also known while the chat is closed or still opening. */
export const currentSubjects = Effect.fn("Projects.currentSubjects")(function* (
  paths: readonly string[],
) {
  const memory = yield* Effect.serviceOption(ChatMemoryStorage);
  if (Option.isNone(memory)) return {};
  const found = yield* Effect.forEach(paths, (path) =>
    memory.value.discussionSubjects(projectChatSessionId(path), []).pipe(
      Effect.map(({ current }) => (current === undefined ? [] : [[path, current] as const])),
      // Chat memory reports itself when it can't be opened. The project list must still load.
      Effect.catch((error) =>
        Effect.logDebug("Could not read a chat's current subject", error).pipe(Effect.as([])),
      ),
    ),
  );
  return Object.fromEntries(found.flat());
});

/** Emits once subscribed, then whenever `currentSubjects` may differ. */
export const currentSubjectChanges = Effect.fn("Projects.currentSubjectChanges")(function* () {
  const memory = yield* Effect.serviceOption(ChatMemoryStorage);
  return Option.isNone(memory) ? Stream.empty : memory.value.changes();
});

/** Emits once subscribed, then whenever `runningWork` may differ in more than `lastEventAt`. */
export const runningWorkChanges = Effect.fn("Projects.runningWorkChanges")(function* () {
  const application = yield* ApplicationState;
  const workers = yield* SubagentCoordinator;
  return Stream.mergeAll(
    [
      (yield* CakeSessionRuntimes).liveSessionChanges(),
      (yield* RendererRequestCoordinator).pendingUserInputChanges(),
      // A worker's state also changes with every token.
      SubscriptionRef.changes(workers.state).pipe(
        Stream.map(({ handles }) =>
          [...handles.values()].filter(workerActive).map(({ handleId }) => handleId),
        ),
        Stream.changesWith(sameStrings),
        Stream.map(() => undefined),
      ),
      application.changes().pipe(
        Stream.map(({ state }) => state.projects.map(({ path }) => path)),
        Stream.changesWith(sameStrings),
        Stream.map(() => undefined),
      ),
    ],
    { concurrency: "unbounded" },
  ).pipe(Stream.buffer({ capacity: 1, strategy: "sliding" }));
});

export const sameRunningWork = (left: RunningWork, right: RunningWork) =>
  sameStrings(left.projectPaths, right.projectPaths) &&
  sameStrings(left.sessionIds, right.sessionIds) &&
  sameStrings(left.subagentIds, right.subagentIds) &&
  sameStrings(left.openedTodoIds, right.openedTodoIds);

/** Current first, then on every change. Reads only open sessions, never saved ones. */
export const observeRunningWork = Effect.fn("Projects.observeRunningWork")(function* () {
  return (yield* runningWorkChanges()).pipe(
    Stream.mapEffect(runningWork),
    Stream.changesWith(sameRunningWork),
  );
});

/** What a restart of Cake interrupts right now. */
export const observeInterruptedWork = Effect.fn("Projects.observeInterruptedWork")(function* () {
  return (yield* runningWorkChanges()).pipe(
    Stream.mapEffect(() =>
      Effect.map(workingSessions(), ({ live, sessionIds }): InterruptedWork => ({
        sessions: sessionIds.size,
        backgroundCommands: live.filter(({ backgroundCommand }) => backgroundCommand).length,
      })),
    ),
    Stream.changesWith(
      (left, right) =>
        left.sessions === right.sessions && left.backgroundCommands === right.backgroundCommands,
    ),
  );
});
