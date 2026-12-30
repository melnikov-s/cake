import { Effect, Layer, Queue, Stream } from "effect";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import type { ConversationSnapshot } from "../../../src/contracts/conversations/session-contract";
import { observeRunningWork } from "../../../src/domain/projects/projectActivity";
import type { SubagentParentRuntime } from "../../../src/domain/subagents/subagentTaskPreparation";
import { ConnectedClientsLive } from "../../helpers/connectedClients";
import { ClientEventsLive } from "../../../src/services/clients/ClientEventsLive";
import type { CakeSessionRuntimeAcquireOptions } from "../../../src/services/integrations/CakeSessionRuntimes";
import { IntegrationRegistry } from "../../../src/services/integrations/IntegrationRegistry";
import { makeCakeSessionRuntimesLayer } from "../../../src/services/pi/CakeSessionRuntimes";
import { TurnCanceledError } from "../../../src/services/pi/runtime/RuntimeTurnCompletion";
import { RendererRequestCoordinatorLive } from "../../../src/services/renderer-requests/RendererRequestCoordinator";
import type { SubagentRecord } from "../../../src/services/storage/SubagentStorage";
import { SubagentCoordinatorLive } from "../../../src/services/subagents/SubagentCoordinator";
import { makeSubagentEnvironmentLayer } from "../../../src/services/subagents/SubagentEnvironment";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakeTaskInputStorage } from "../../helpers/fakes/taskInputStorage";
import { projectRecord } from "../renderer/fixtures/catalog-fixtures";
import { familyStorageHarness } from "./familyStorageHarness";
import {
  fakeRuntime,
  makeRuntimeRecoveryStorageTestLayer,
  options,
  snapshot,
} from "./piRuntimeFixture";
import { makeSubagentStorageTestLayer } from "./subagentStorageFixture";

const model = {
  provider: "test",
  providerName: "Test",
  id: "model",
  name: "Model",
  reasoning: true,
  availableThinkingLevels: ["off"],
  input: ["text"],
  authenticated: true,
  available: true,
  authTypes: [],
} satisfies ConversationSnapshot["models"][number];

/**
 * One backend lifetime with the real session service, subagents and definition of running work.
 * Only the model behind each session is faked: its turn runs until the test ends it.
 */
export const makeRunningWorkHarness = (savedWorkers: readonly SubagentRecord[] = []) => {
  /** The running turn of each session. */
  let nextChange = Promise.withResolvers<void>();
  const changed = () => {
    nextChange.resolve();
    nextChange = Promise.withResolvers<void>();
  };
  const turns = new Map<string, PromiseWithResolvers<void>>();
  const reportsOnly = new Set<string>();
  /** Sessions that accept a message and do not start on it. */
  const held = new Set<string>();
  /** Lets a running session report progress. */
  const progress = new Map<string, () => void>();
  const layer = Layer.mergeAll(
    Layer.mock(IntegrationRegistry, {}),
    fakeTaskInputStorage(),
    familyStorageHarness(new Map()).layer,
    fakeApplicationState(
      {},
      {
        ...defaultApplicationState(),
        projects: [projectRecord({ path: "/cake" }), projectRecord({ path: "/other" })],
      },
    ),
    fakeManagedWorktrees({
      records: () =>
        Effect.succeed([
          {
            projectPath: "/cake",
            worktreePath: "/worktrees/cake",
            branch: "task",
            baseBranch: "main",
            createdAt: "2026-01-01T00:00:00Z",
          },
        ]),
    }),
    SubagentCoordinatorLive.pipe(Layer.provide(makeSubagentStorageTestLayer(savedWorkers))),
    makeSubagentEnvironmentLayer({
      location: (workingDirectory) =>
        Effect.succeed({
          workingDirectory: workingDirectory ?? "/home",
          agentDirectory: "/agent",
          sessionDirectory: "/private-sessions",
        }),
    }),
    RendererRequestCoordinatorLive.pipe(
      Layer.provideMerge(Layer.merge(ClientEventsLive, ConnectedClientsLive)),
    ),
    makeCakeSessionRuntimesLayer({
      sessionIds: () => Stream.empty,
      catalog: () => Stream.empty,
      catalogEntry: () => Effect.succeed(undefined),
      inspect: () => Effect.succeed(undefined),
      changelog: () => Effect.succeed(""),
      createRuntime: (setup) => {
        const sessionId = setup.sessionId ?? "unnamed";
        let streaming = false;
        const stream = (value: boolean) => {
          streaming = value;
          setup.onEvent({ type: "streaming", sessionId, streaming });
        };
        progress.set(sessionId, () => stream(streaming));
        return Effect.succeed({
          ...fakeRuntime(setup, () => undefined),
          sessionId,
          get streaming() {
            return streaming;
          },
          snapshot: async () => ({
            ...snapshot,
            sessionId,
            workspacePath: setup.cwd,
            model: { provider: "test", id: "model", name: "Model" },
            models: [model],
            streaming,
          }),
          notifySubagentCompletion: async () => undefined,
          prompt: async (text) => {
            if (held.has(sessionId)) return new Promise(() => undefined);
            // A subagent's report is its parent's next message, which nobody answers here.
            if (reportsOnly.has(sessionId) && text !== "work") return;
            const turn = Promise.withResolvers<void>();
            turns.set(sessionId, turn);
            changed();
            stream(true);
            await turn.promise.finally(() => {
              turns.delete(sessionId);
              changed();
              stream(false);
            });
          },
          abort: async () => turns.get(sessionId)?.reject(new TurnCanceledError("Stopped")),
        });
      },
    }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
  );
  return {
    layer,
    turns,
    turnChanged: Effect.promise(() => nextChange.promise),
    reportsOnly,
    held,
    progress,
  };
};

const chatControl = { tools: [], invoke: async () => ({}) };

/** What opens a session of each kind, without anything that reports its activity by hand. */
export const sessionOptions = (
  kind: CakeSessionRuntimeAcquireOptions["profile"]["_tag"],
  sessionId: string,
  cwd: string,
  ownerSessionId?: string,
): CakeSessionRuntimeAcquireOptions => ({
  profile: { _tag: kind },
  ...(ownerSessionId ? { ownerSessionId } : null),
  runtime: {
    ...options({ sessionId, cwd }).runtime,
    ...(kind === "CakeChatSession" ? { globalControl: chatControl } : null),
  },
});

export const subagentParent = (session: CakeSessionRuntimeAcquireOptions) =>
  ({
    parentSessionId: session.runtime.sessionId ?? "",
    workingDirectory: session.runtime.cwd,
    options: session,
    runEffect: (effect) => Effect.runPromise(effect),
  }) satisfies SubagentParentRuntime;

/** Follows the running work as a window does. `unread` counts what was sent since. */
export const followRunningWork = Effect.fn("Test.followRunningWork")(function* () {
  const updates = yield* Queue.unbounded<{
    readonly projectPaths: readonly string[];
    readonly sessionIds: readonly string[];
  }>();
  yield* (yield* observeRunningWork()).pipe(
    Stream.runForEach((work) => Queue.offer(updates, work)),
    Effect.forkScoped,
  );
  /** The next update that shows exactly these projects. */
  const shows = Effect.fn("Test.shows")(function* (...projectPaths: string[]) {
    while (true) {
      const work = yield* Queue.take(updates).pipe(Effect.timeout("2 seconds"));
      if (JSON.stringify(work.projectPaths) === JSON.stringify(projectPaths))
        return work.sessionIds;
    }
  });
  return { shows, unread: Queue.size(updates) };
});
