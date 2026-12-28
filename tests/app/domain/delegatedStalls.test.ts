import { it } from "@effect/vitest";
import { Context, Effect, Layer, Stream, SubscriptionRef } from "effect";
import * as TestClock from "effect/testing/TestClock";
import { describe, expect } from "vitest";
import {
  CAKE_CHAT_SESSION_ID,
  cakeChatSideChatSessionId,
  isCakeChatSessionId,
} from "../../../src/contracts/cake-chats/cake-chat-identity";
import { splitSessionDigestReminder } from "../../../src/contracts/cake-chats/session-digest-reminder";
import type { InternalInput } from "../../../src/contracts/conversations/internal-input";
import { messageReference } from "../../../src/contracts/conversations/message-reference";
import type {
  ProjectTodos,
  ProjectTodoUpdate,
} from "../../../src/contracts/projects/project-todos";
import type { ScheduledMessage } from "../../../src/contracts/scheduled-messages/scheduled-message-data";
import { shortId } from "../../../src/contracts/project-sessions/session-reference";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import * as sessionChats from "../../../src/domain/conversations/sessionChats";
import { createPrompted } from "../../../src/domain/project-sessions/projectSessionCreation";
import { findLocation } from "../../../src/domain/project-sessions/projectSessionMetadata";
import { acquireOptions } from "../../../src/domain/project-sessions/projectSessionRuntime";
import * as todos from "../../../src/domain/projects/projectTodos";
import * as delegatedStalls from "../../../src/domain/session-families/delegatedStalls";
import * as sessionFamilies from "../../../src/domain/session-families/sessionFamilies";
import type { IntegrationMessage } from "../../../src/integration-sdk";
import { CakeChatConfiguration } from "../../../src/services/cake-chats/CakeChatConfiguration";
import { CakeSessionRuntimes } from "../../../src/services/integrations/CakeSessionRuntimes";
import { IntegrationRegistry } from "../../../src/services/integrations/IntegrationRegistry";
import { makeCakeSessionRuntimesLayer } from "../../../src/services/pi/CakeSessionRuntimes";
import { ScheduledMessages } from "../../../src/services/scheduled-messages/ScheduledMessages";
import { SessionCatalogChanges } from "../../../src/services/session-catalogs/SessionCatalogChanges";
import { RuntimeRecoveryStorage } from "../../../src/services/storage/RuntimeRecoveryStorage";
import { ScheduledMessageStorage } from "../../../src/services/storage/ScheduledMessageStorage";
import { SessionFamilyStorage } from "../../../src/services/storage/SessionFamilyStorage";
import {
  WorktreeLandingCoordinator,
  WorktreeLandingCoordinatorLive,
} from "../../../src/services/worktrees/WorktreeLandingCoordinator";
import { fakeManagedWorktrees } from "../../helpers/fakes/managedWorktrees";
import { fakePiModels } from "../../helpers/fakes/piModels";
import { fakeRendererRequestCoordinator } from "../../helpers/fakes/rendererRequestCoordinator";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";
import { AgentControlTestLive } from "../helpers/agentControlTestLayer";
import { familyStorageHarness } from "../helpers/familyStorageHarness";
import { messageBoardHarness } from "../helpers/messageBoardHarness";
import {
  fakeRuntime,
  makeRuntimeRecoveryStorageTestLayer,
  snapshot,
} from "../helpers/piRuntimeFixture";
import { projectTodoLayer } from "../helpers/projectTodoHarness";
import { makeHeadlessProjectSessionRuntimeMechanismTestLayer } from "./projectSessionRuntimeTestLayer";

const project = "/project";
const chatId = projectChatSessionId(project);
const first = "The refactoring is done. The checks still run in the background.";
const last = "All 214 checks passed. The work is committed as 4be1c02 and ready for your review.";

/** What survives a restart of Cake, and what the agents behind the sessions have said. */
const makeDisk = () => ({
  files: new Map<string, string>(),
  todos: undefined as ProjectTodos | undefined,
  cakeChatTodos: undefined as ProjectTodos | undefined,
  scheduled: [] as readonly ScheduledMessage[],
  histories: new Map<string, IntegrationMessage[]>(),
  resolved: new Set<string>(),
});
type Disk = ReturnType<typeof makeDisk>;

/**
 * One run of Cake with its real storage, session service, result delivery, batches and to-dos,
 * and the workers that drive them. Only the agents behind the sessions are faked.
 */
const start = Effect.fn("DelegatedStallsTest.start")(function* (disk: Disk) {
  /** Ends the running turn of a session with its answer. */
  const running = new Map<string, (text: string) => void>();
  const background = new Set<string>();
  const questions = new Set<string>();
  const inputs: { sessionId: string; text: string; internal: InternalInput | undefined }[] = [];
  const settings = { unreadable: false };
  let reads = 0;
  const say = (sessionId: string, role: "user" | "assistant", text: string) => {
    const history = disk.histories.get(sessionId) ?? [];
    disk.histories.set(sessionId, history);
    const id = `${role}-${history.length}`;
    history.push({ id, role, text });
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
          say(sessionId, "user", text);
          setup.onInitialTranscriptPersisted?.();
          const turn = Promise.withResolvers<string>();
          running.set(sessionId, turn.resolve);
          stream(true);
          const answer = await turn.promise;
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
  }).pipe(Layer.provideMerge(makeRuntimeRecoveryStorageTestLayer()));
  const context = yield* Layer.build(
    Layer.mergeAll(
      makeHeadlessProjectSessionRuntimeMechanismTestLayer(),
      messageBoardHarness().layer,
      familyStorageHarness(disk.files).layer,
      projectTodoLayer({
        ...(disk.todos ? { initialTodos: disk.todos } : null),
        ...(disk.cakeChatTodos ? { initialCakeChatTodos: disk.cakeChatTodos } : null),
      }),
      fakeManagedWorktrees({ records: () => Effect.succeed([]), awaitSetup: () => Effect.void }),
      fakePiModels({ resolve: (selection) => Effect.succeed(selection) }),
      fakeSessionArchiveStorage({
        locate: (id) =>
          Effect.sync(() =>
            disk.resolved.has(id) ? "resolved" : disk.histories.has(id) ? "active" : undefined,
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
    sessionFamilies.initialize("/cake/sessions", "/cake/resolved", () => Effect.succeed(false)),
  );
  yield* run(sessionFamilies.runWorker).pipe(Effect.forkScoped);
  yield* run(delegatedStalls.runWorker).pipe(Effect.forkScoped);

  /** Lets time pass for the workers, and real promises settle in between. */
  const pass = Effect.fn("DelegatedStallsTest.pass")(function* (seconds: number) {
    for (let second = 0; second < seconds; second++) {
      yield* Effect.promise(() => new Promise((resolve) => setImmediate(resolve)));
      yield* TestClock.adjust("1 second");
    }
    yield* Effect.promise(() => new Promise((resolve) => setImmediate(resolve)));
  });
  const answer = Effect.fn("DelegatedStallsTest.answer")(function* (
    sessionId: string,
    text: string,
  ) {
    const end = running.get(sessionId);
    if (!end) throw new Error(`${sessionId} has no running turn`);
    end(text);
    yield* pass(3);
  });
  const launch = Effect.fn("DelegatedStallsTest.launch")(function* (
    settings: { readonly by?: string; readonly purpose?: "user" | "delegated" } = {},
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
        source: requester,
        requester,
      }),
    );
    yield* pass(3);
    return sessionId;
  });
  /** The user writes in a session. */
  const ask = Effect.fn("DelegatedStallsTest.ask")(function* (sessionId: string, text: string) {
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
  const handled = Effect.fn("DelegatedStallsTest.handled")(function* () {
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
  const todoOf = (sessionId: string) => run(todos.ofSession(sessionId));
  const setTodo = Effect.fn("DelegatedStallsTest.setTodo")(function* (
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
    inputs,
    say,
    pass,
    answer,
    ask,
    launch,
    handled,
    turnsOf,
    wakes,
    todoOf,
    setTodo,
    reads: () => reads,
  };
});

/** Runs Cake until `use` ends, then closes it. What it saved stays on the disk. */
const cakeRun = <A, E, R>(
  disk: Disk,
  use: (cake: Effect.Success<ReturnType<typeof start>>) => Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const cake = yield* start(disk);
      const result = yield* use(cake);
      disk.todos = yield* cake.run(todos.list(project));
      return result;
    }),
  );

/** Long enough for the grace period and a full batch window. */
const WAKE = 400;

describe("delegated sessions without a next step", () => {
  it.effect("after a lost report, wakes the owner once and then asks the user", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      // The result came in a later turn that Cake tied to nobody.
      cake.say(worker, "assistant", last);
      yield* cake.pass(WAKE);

      expect(cake.wakes()).toHaveLength(1);
      const [wake] = cake.wakes();
      expect(wake?.text).toContain(last);
      expect(wake?.text).not.toContain(first);
      expect(wake?.text).toContain(messageReference(worker, "assistant-2"));
      // A quiet background turn: nothing in it is a message of the user.
      expect(wake?.internal?._tag).toBe("UpdateBatch");
      expect(wake?.internal).toMatchObject({ sessionReports: [{ text: last }] });

      // The owner still works on it, so it can still give the session a next step.
      yield* cake.pass(WAKE);
      expect((yield* cake.todoOf(worker))?.needsAttention).not.toBe(true);
      yield* cake.answer(chatId, "Noted.");
      yield* cake.pass(WAKE);
      expect(yield* cake.todoOf(worker)).toMatchObject({
        state: "open",
        needsAttention: true,
        attentionReason: expect.stringContaining("Decide what happens with “Refactor the parser”"),
      });

      // The user's dismissal is final for this stall.
      yield* cake.setTodo(worker, { needsAttention: false });
      yield* cake.pass(WAKE * 2);
      expect((yield* cake.todoOf(worker))?.needsAttention).toBe(false);
      expect(cake.wakes()).toHaveLength(1);
      // Nobody woke the worker, and nothing landed or was resolved.
      expect(cake.turnsOf(worker)).toHaveLength(1);
      expect((yield* cake.storage.state()).autoMergeRequests ?? []).toEqual([]);

      // The user goes on with the worker, which owes the owner nothing for that.
      const answer = "I also fixed the flaky timer test in 9a01c77.";
      yield* cake.ask(worker, "Fix the flaky timer test too.");
      yield* cake.answer(worker, answer);
      yield* cake.pass(WAKE);
      expect(cake.wakes()).toHaveLength(2);
      expect(cake.wakes()[1]?.text).toContain(answer);
    }),
  );

  it.effect("after a crash, wakes the owner once with what the worker said last", () =>
    Effect.gen(function* () {
      const disk = makeDisk();
      const partial = "The parser is split in two files. Next I run its checks.";
      const worker = yield* cakeRun(disk, (cake) =>
        Effect.gen(function* () {
          const sessionId = yield* cake.launch();
          cake.say(sessionId, "assistant", partial);
          return sessionId;
        }),
      );
      yield* cakeRun(disk, (cake) =>
        Effect.gen(function* () {
          yield* cake.pass(WAKE);
          // The report of the interrupted turn comes first, and the owner leaves it at that.
          expect(cake.turnsOf(chatId)).toHaveLength(1);
          expect(cake.wakes()).toHaveLength(0);
          yield* cake.answer(chatId, "It was interrupted.");
          yield* cake.pass(WAKE);
          expect(cake.wakes()).toHaveLength(1);
          expect(cake.wakes()[0]?.text).toContain(partial);
          yield* cake.answer(chatId, "Noted.");
          yield* cake.pass(WAKE);
          expect((yield* cake.todoOf(worker))?.needsAttention).toBe(true);
          expect(cake.wakes()).toHaveLength(1);
        }),
      );
    }),
  );

  it.effect("does not repeat a wake after a restart, before or after its delivery", () =>
    Effect.gen(function* () {
      const disk = makeDisk();
      const worker = yield* cakeRun(disk, (cake) =>
        Effect.gen(function* () {
          const sessionId = yield* cake.handled();
          yield* cake.pass(90);
          expect((yield* cake.storage.state()).coordinatorDigest).toHaveLength(1);
          expect(cake.wakes()).toHaveLength(0);
          return sessionId;
        }),
      );
      yield* cakeRun(disk, (cake) =>
        Effect.gen(function* () {
          yield* cake.pass(WAKE);
          expect(cake.wakes()).toHaveLength(1);
          yield* cake.answer(chatId, "Noted.");
        }),
      );
      yield* cakeRun(disk, (cake) =>
        Effect.gen(function* () {
          yield* cake.pass(WAKE);
          expect(cake.wakes()).toHaveLength(0);
          expect((yield* cake.todoOf(worker))?.needsAttention).toBe(true);
        }),
      );
    }),
  );

  it.effect("tells of several stalls in one turn, each once", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const workers = [yield* cake.launch(), yield* cake.launch()];
      for (const worker of workers) yield* cake.answer(worker, first);
      yield* cake.pass(310);
      yield* cake.answer(chatId, "I wait for both.");
      yield* cake.pass(WAKE);
      expect(cake.wakes()).toHaveLength(1);
      for (const worker of workers)
        expect(cake.wakes()[0]?.text).toContain(messageReference(worker, "assistant-1"));
    }),
  );

  it.effect("leaves the session alone once the owner gives it a next step", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      yield* cake.pass(WAKE);
      expect(cake.wakes()).toHaveLength(1);
      cake.background.add(worker);
      yield* cake.answer(chatId, "I started its checks again.");
      yield* cake.pass(WAKE);
      expect((yield* cake.todoOf(worker))?.needsAttention).not.toBe(true);
      expect(cake.wakes()).toHaveLength(1);
    }),
  );

  it.effect("withdraws a wake that was not delivered when the session goes on", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      yield* cake.pass(90);
      expect((yield* cake.storage.state()).coordinatorDigest).toHaveLength(1);
      cake.background.add(worker);
      yield* cake.setTodo(worker, { status: "Checks run again" });
      yield* cake.pass(WAKE);
      expect((yield* cake.storage.state()).coordinatorDigest).toEqual([]);
      expect(cake.wakes()).toHaveLength(0);
    }),
  );

  it.effect("asks the user when the wake cannot reach a stopped chat", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      yield* cake.run(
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
      yield* cake.pass(WAKE * 2);
      expect((yield* cake.todoOf(worker))?.needsAttention).not.toBe(true);
      yield* cake.pass(WAKE);
      expect((yield* cake.todoOf(worker))?.needsAttention).toBe(true);
      expect(cake.wakes()).toHaveLength(0);
    }),
  );

  it.effect("asks the user, without a wake, when the session cannot be read", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      cake.settings.unreadable = true;
      yield* cake.pass(WAKE);
      expect(yield* cake.todoOf(worker)).toMatchObject({
        needsAttention: true,
        attentionReason: expect.stringContaining("Cake could not read it"),
      });
      const reads = cake.reads();
      yield* cake.pass(WAKE);
      expect(cake.reads()).toBe(reads);
      expect(cake.wakes()).toHaveLength(0);
    }),
  );

  it.effect("reads the messages of an idle session once, not on every event", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      yield* cake.pass(WAKE);
      yield* cake.answer(chatId, "Noted.");
      yield* cake.pass(WAKE);
      yield* cake.setTodo(worker, { needsAttention: false });
      yield* cake.pass(WAKE);
      const reads = cake.reads();
      const other = yield* cake.run(todos.create(project, { title: "Other", description: "" }));
      for (let revision = other.revision; revision < other.revision + 5; revision++) {
        yield* cake.run(
          todos.update(project, {
            id: other.id,
            expectedRevision: revision,
            status: `Step ${revision}`,
          }),
        );
        yield* cake.pass(90);
      }
      expect(cake.reads()).toBe(reads);
    }),
  );

  type Cake = Effect.Success<ReturnType<typeof start>>;
  const schedule = (
    cake: Cake,
    message: Pick<ScheduledMessage, "targetSessionId" | "text" | "trigger">,
  ) =>
    cake.run(
      Effect.flatMap(ScheduledMessages, (scheduled) =>
        scheduled.transact((messages) =>
          Effect.succeed([
            ...messages,
            {
              ...message,
              id: crypto.randomUUID(),
              createdAt: "1970-01-01T00:00:00.000Z",
              ...(message.trigger ? null : { sendAt: "1970-01-02T00:00:00.000Z" }),
            },
          ]),
        ),
      ),
    );
  const nextSteps: Record<string, (cake: Cake, worker: string) => Effect.Effect<unknown, unknown>> =
    {
      "a command runs in the background": (cake, worker) =>
        Effect.sync(() => cake.background.add(worker)),
      "a turn runs": (cake, worker) => Effect.sync(() => cake.running.set(worker, () => undefined)),
      "it asked the user a question": (cake, worker) =>
        Effect.sync(() => cake.questions.add(worker)),
      "Cake will land its declared work": (cake, worker) =>
        cake.run(
          Effect.gen(function* () {
            const landing = yield* WorktreeLandingCoordinator;
            const state = yield* SubscriptionRef.updateAndGet(landing.state, (state) => ({
              ...state,
              autoMergeProjects: [
                { projectPath: project, enabled: true, epoch: "epoch", status: "enabled" },
              ],
            }));
            yield* cake.storage.recordAutoMerge({
              id: "declaration",
              sessionId: worker,
              projectPath: project,
              workspacePath: "/tree",
              epoch: "epoch",
              commit: "a".repeat(40),
              runId: state.autoMergeRunId ?? "",
              state: "ready",
              readyToMerge: true,
              message: "Waiting for the session to become idle",
            });
          }),
        ),
      "a landing is in progress": (cake, worker) =>
        cake.run(
          Effect.gen(function* () {
            const landing = yield* WorktreeLandingCoordinator;
            yield* SubscriptionRef.update(landing.state, (state) => ({
              ...state,
              operations: new Map([
                [
                  "/tree",
                  {
                    operationId: "landing",
                    workspacePath: "/tree",
                    sessionId: worker,
                    kind: "landing" as const,
                    phase: "rebasing" as const,
                    allowDirtyTarget: false,
                  },
                ],
              ]),
            }));
          }),
        ),
      "a reply is owed": (cake, worker) =>
        cake.storage.recordTurn({
          sessionId: worker,
          senderSessionId: chatId,
          turnId: "follow-up",
          requestMessageId: "follow-up",
          threadId: "follow-up",
          reported: false,
          resultDelivery: "reply",
        }),
      "a message to it is scheduled": (cake, worker) =>
        schedule(cake, { targetSessionId: worker, text: "Continue." }),
      "a message to the owner about it is scheduled": (cake, worker) =>
        schedule(cake, { targetSessionId: chatId, text: `Check session ${shortId(worker)}.` }),
      "a scheduled message waits for it": (cake, worker) =>
        schedule(cake, {
          targetSessionId: chatId,
          text: "Review the result.",
          trigger: {
            condition: { _tag: "SessionFinished", session: { sessionId: worker, title: "Worker" } },
            state: {},
          },
        }),
      "its to-do is snoozed": (cake, worker) =>
        cake.setTodo(worker, { snoozedUntil: "1970-01-02T00:00:00.000Z" }),
      "its to-do is in Needs attention": (cake, worker) =>
        cake.setTodo(worker, { needsAttention: true, attentionReason: "Choose the format." }),
      "its to-do is done": (cake, worker) => cake.setTodo(worker, { state: "done" }),
      "it was resolved": (cake, worker) => Effect.sync(() => cake.disk.resolved.add(worker)),
    };
  it.effect.each(Object.keys(nextSteps))("wakes nobody when %s", (name) =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.handled();
      yield* nextSteps[name]!(cake, worker);
      const before = yield* cake.todoOf(worker);
      yield* cake.pass(WAKE * 3);
      expect(cake.turnsOf(chatId)).toHaveLength(1);
      expect(yield* cake.todoOf(worker)).toEqual(before);
    }),
  );

  it.effect("ignores User Sessions and what a Side Chat delegated", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const user = yield* cake.launch({ purpose: "user" });
      yield* cake.answer(user, last);
      const sideChat = cakeChatSideChatSessionId(1, chatId);
      const delegated = yield* cake.launch({ by: sideChat });
      yield* cake.answer(delegated, last);
      yield* cake.pass(WAKE * 3);
      expect(cake.wakes()).toHaveLength(0);
      const { completionInbox } = yield* cake.storage.state();
      expect(completionInbox?.filter(({ id }) => id.startsWith("stall:")) ?? []).toEqual([]);
    }),
  );

  it.effect("wakes global Cake Chat for its own session, and flags its to-do there", () =>
    Effect.gen(function* () {
      const cake = yield* start(makeDisk());
      const worker = yield* cake.launch({ by: CAKE_CHAT_SESSION_ID });
      yield* cake.answer(worker, last);
      yield* cake.pass(310);
      yield* cake.answer(CAKE_CHAT_SESSION_ID, "Noted.");
      yield* cake.pass(WAKE);
      expect(cake.turnsOf(CAKE_CHAT_SESSION_ID)).toHaveLength(2);
      yield* cake.answer(CAKE_CHAT_SESSION_ID, "Noted.");
      yield* cake.pass(WAKE);
      expect(yield* cake.todoOf(worker)).toMatchObject({
        needsAttention: true,
        attentionReason: expect.stringContaining("Cake Chat did not continue it"),
      });
      expect(cake.turnsOf(chatId)).toHaveLength(0);
    }),
  );
});
