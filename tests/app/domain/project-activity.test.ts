import { it } from "@effect/vitest";
import { Effect, Fiber, Queue, Stream, SubscriptionRef } from "effect";
import { expect } from "vitest";
import {
  CAKE_CHAT_SESSION_ID,
  cakeChatSideChatSessionId,
} from "../../../src/contracts/cake-chats/cake-chat-identity";
import type { InterviewRecord } from "../../../src/contracts/interviews/interview";
import type { SubagentTaskInput } from "../../../src/contracts/subagents/subagent-data";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { observeInterruptedWork } from "../../../src/domain/projects/projectActivity";
import * as subagentInputs from "../../../src/domain/subagents/subagentInputs";
import * as subagentLifetime from "../../../src/domain/subagents/subagentLifetime";
import * as subagents from "../../../src/domain/subagents/subagents";
import { ClientEvents } from "../../../src/services/clients/ClientEvents";
import {
  CakeSessionRuntimes,
  type CakeSessionRuntimeAcquireOptions,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import { RendererRequestCoordinator } from "../../../src/services/renderer-requests/RendererRequestCoordinator";
import type { SubagentRecord } from "../../../src/services/storage/SubagentStorage";
import { SubagentCoordinator } from "../../../src/services/subagents/SubagentCoordinator";
import {
  followRunningWork,
  makeRunningWorkHarness,
  sessionOptions,
  subagentParent,
} from "../helpers/runningWorkHarness";

const projectChat = projectChatSessionId("/cake");
const chat = sessionOptions("CakeChatSession", projectChat, "/cake");
const globalChat = sessionOptions("CakeChatSession", CAKE_CHAT_SESSION_ID, "/home");
const session = sessionOptions("ProjectSession", "session", "/cake");
const worktree = sessionOptions("ProjectSession", "delegated", "/worktrees/cake");
const other = sessionOptions("ProjectSession", "other", "/other");
const chatSideChat = cakeChatSideChatSessionId(7, projectChat);

type Harness = ReturnType<typeof makeRunningWorkHarness>;

/** Sends a message to a session and leaves its turn running. */
const work = Effect.fn("Test.work")(function* (options: CakeSessionRuntimeAcquireOptions) {
  const handle = yield* (yield* CakeSessionRuntimes).acquire(options);
  yield* handle.prompt("work");
  return handle;
});

/** Starts a subagent, and returns it once its own turn runs. */
const delegate = Effect.fn("Test.delegate")(function* (
  { turns, reportsOnly, turnChanged }: Harness,
  parent: CakeSessionRuntimeAcquireOptions,
  input: Partial<SubagentTaskInput> = {},
) {
  const parentSessionId = parent.runtime.sessionId ?? "";
  reportsOnly.add(parentSessionId);
  const { handleId } = yield* subagents.start(
    { task: "Look", model: { prefer: "current" }, ...input },
    subagentParent(parent),
  );
  const { state } = yield* SubagentCoordinator;
  const sessionId = (yield* SubscriptionRef.get(state)).handles.get(handleId)!.recovery
    .privateSessionId;
  while (!turns.has(sessionId)) yield* turnChanged;
  return { handleId, sessionId, parentSessionId };
});

const sessions = {
  "a Project Chat": chat,
  "a user session": session,
  "a delegated session in a managed worktree": worktree,
  "a side chat of a session": sessionOptions("DiscussionSession", "side", "/cake", "session"),
  "a side chat of a Project Chat": sessionOptions("DiscussionSession", chatSideChat, "/cake"),
  "a review chat": sessionOptions("DiscussionSession", "review", "/worktrees/cake", "delegated"),
  "an automation": sessionOptions("AutomationSession", "automation", "/cake"),
};
it.live.each(Object.entries(sessions))("shows %s while it works", ([, options]) =>
  Effect.gen(function* () {
    const harness = makeRunningWorkHarness();
    yield* Effect.gen(function* () {
      const { shows } = yield* followRunningWork();
      yield* shows();
      yield* work(options);
      expect(yield* shows("/cake")).toContain(options.runtime.sessionId);
      harness.turns.get(options.runtime.sessionId ?? "")?.resolve();
      expect(yield* shows()).toEqual([]);
    }).pipe(Effect.provide(harness.layer));
  }),
);

const workers: Record<string, [CakeSessionRuntimeAcquireOptions, Partial<SubagentTaskInput>?]> = {
  "a Project Chat, in its project": [chat, { projectPath: "/cake" }],
  "a Project Chat, in no project": [chat],
  "a user session": [session],
  "a delegated session in a managed worktree": [worktree],
  "a side chat of a session": [sessions["a side chat of a session"]],
  "a side chat of a Project Chat": [sessionOptions("CakeChatSession", chatSideChat, "/cake")],
  "global Cake Chat, in the project": [globalChat, { projectPath: "/cake" }],
};
it.live.each(Object.entries(workers))(
  "shows a subagent of %s, after its parent's turn has ended",
  ([, [parent, input]]) =>
    Effect.gen(function* () {
      const harness = makeRunningWorkHarness();
      yield* Effect.gen(function* () {
        const { shows } = yield* followRunningWork();
        yield* shows();
        const handle = yield* work(parent);
        const worker = yield* delegate(harness, parent, input);
        const ended = yield* handle.lifecycle.pipe(
          Stream.filter((event) => event._tag === "TurnSettled"),
          Stream.runHead,
          Effect.forkScoped({ startImmediately: true }),
        );
        harness.turns.get(worker.parentSessionId)?.resolve();
        // The parent is idle now, and still counts as a session with work.
        yield* Fiber.join(ended);
        const live = yield* (yield* CakeSessionRuntimes).liveSessions();
        expect(live.find(({ sessionId }) => sessionId === worker.parentSessionId)?.working).toBe(
          false,
        );
        const late = yield* followRunningWork();
        expect(yield* late.shows("/cake")).toEqual(
          expect.arrayContaining([worker.sessionId, worker.parentSessionId]),
        );
        harness.turns.get(worker.sessionId)?.resolve();
        expect(yield* late.shows()).toEqual([]);
      }).pipe(Effect.provide(harness.layer));
    }),
);

it.live("shows a subagent of a subagent, up to the chat that owns them", () =>
  Effect.gen(function* () {
    const harness = makeRunningWorkHarness();
    yield* Effect.gen(function* () {
      const { shows } = yield* followRunningWork();
      yield* shows();
      const outer = yield* delegate(harness, chat);
      const inner = yield* delegate(
        harness,
        sessionOptions("DiscussionSession", outer.sessionId, "/home"),
      );
      harness.turns.get(outer.sessionId)?.resolve();
      while (harness.turns.has(outer.sessionId)) yield* harness.turnChanged;
      const late = yield* followRunningWork();
      expect(yield* late.shows("/cake")).toEqual(
        [inner.sessionId, outer.sessionId, projectChat].sort(),
      );
      harness.turns.get(inner.sessionId)?.resolve();
      expect(yield* late.shows()).toEqual([]);
    }).pipe(Effect.provide(harness.layer));
  }),
);

type Worker = Effect.Success<ReturnType<typeof delegate>>;
const endings = {
  completes: (harness: Harness, worker: Worker) =>
    Effect.sync(() => harness.turns.get(worker.sessionId)?.resolve()),
  fails: (harness: Harness, worker: Worker) =>
    Effect.sync(() => harness.turns.get(worker.sessionId)?.reject(new Error("No model"))),
  "is aborted": (_: Harness, worker: Worker) =>
    subagentLifetime.abort(worker.parentSessionId, worker.handleId),
  "is closed": (_: Harness, worker: Worker) =>
    subagentLifetime.close(worker.parentSessionId, worker.handleId),
};
it.live.each(Object.entries(endings))("clears when a subagent %s", ([, end]) =>
  Effect.gen(function* () {
    const harness = makeRunningWorkHarness();
    yield* Effect.gen(function* () {
      const { shows } = yield* followRunningWork();
      yield* shows();
      const worker = yield* delegate(harness, chat);
      yield* shows("/cake");
      yield* end(harness, worker);
      expect(yield* shows()).toEqual([]);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.live("shows a finished subagent again while it answers a follow-up", () =>
  Effect.gen(function* () {
    const harness = makeRunningWorkHarness();
    yield* Effect.gen(function* () {
      const { shows } = yield* followRunningWork();
      yield* shows();
      const worker = yield* delegate(harness, chat);
      yield* shows("/cake");
      harness.turns.get(worker.sessionId)?.resolve();
      yield* shows();
      yield* subagentInputs.prompt(
        worker.parentSessionId,
        worker.handleId,
        "And now?",
        "follow-up",
        true,
      );
      yield* shows("/cake");
      while (!harness.turns.has(worker.sessionId)) yield* harness.turnChanged;
      harness.turns.get(worker.sessionId)?.resolve();
      yield* shows();
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.live("clears when a session fails or is stopped", () =>
  Effect.gen(function* () {
    const harness = makeRunningWorkHarness();
    yield* Effect.gen(function* () {
      const { shows } = yield* followRunningWork();
      yield* shows();
      const handle = yield* work(session);
      yield* shows("/cake");
      harness.turns.get("session")?.reject(new Error("No model"));
      yield* shows();
      yield* handle.prompt("work");
      yield* shows("/cake");
      yield* handle.abort();
      yield* shows();
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.live("keeps the work of one project out of another", () =>
  Effect.gen(function* () {
    const harness = makeRunningWorkHarness();
    yield* Effect.gen(function* () {
      const { shows } = yield* followRunningWork();
      yield* shows();
      yield* work(other);
      yield* shows("/other");
      const worker = yield* delegate(harness, chat);
      yield* shows("/cake", "/other");
      harness.turns.get("other")?.resolve();
      yield* shows("/cake");
      harness.turns.get(worker.sessionId)?.resolve();
      yield* shows();
      // Global Cake Chat and its own researchers belong to no project.
      yield* work(globalChat);
      yield* delegate(harness, globalChat);
      yield* work(other);
      expect(yield* shows("/other")).toEqual(expect.arrayContaining([CAKE_CHAT_SESSION_ID]));
    }).pipe(Effect.provide(harness.layer));
  }),
);

const question: InterviewRecord = {
  id: "call",
  sessionId: "session",
  request: {
    protocol: "cake.request/v1",
    id: "choice",
    title: "Choose",
    responseSchema: { type: "object", properties: { answer: { type: "boolean" } } },
    view: { type: "form", fields: [{ id: "answer", label: "Answer", type: "checkbox" }] },
    fallback: { markdown: "Choose" },
  },
};
it.live("clears while a session waits for the user, unless its subagent works", () =>
  Effect.gen(function* () {
    const harness = makeRunningWorkHarness();
    yield* Effect.gen(function* () {
      const requests = yield* RendererRequestCoordinator;
      yield* requests.bind({ _tag: "ProjectSession", sessionId: "session" }, 1);
      const events = yield* Queue.unbounded<string>();
      yield* (yield* ClientEvents).application(1).pipe(
        Stream.runForEach(({ type }) => Queue.offer(events, type)),
        Effect.forkScoped,
      );
      expect(yield* Queue.take(events)).toBe("renderer-events-ready");
      const { shows } = yield* followRunningWork();
      yield* shows();
      yield* work(session);
      yield* shows("/cake");
      const answered = new AbortController();
      yield* requests
        .requestInterview("session", question, answered.signal)
        .pipe(Effect.forkScoped);
      yield* shows();
      const worker = yield* delegate(harness, session);
      yield* shows("/cake");
      harness.turns.get(worker.sessionId)?.resolve();
      yield* shows();
      answered.abort();
      yield* shows("/cake");
      harness.turns.get("session")?.resolve();
      yield* shows();
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.live("does not count a message that only waits in a queue", () =>
  Effect.gen(function* () {
    const harness = makeRunningWorkHarness();
    yield* Effect.gen(function* () {
      const { shows } = yield* followRunningWork();
      yield* shows();
      harness.held.add("session");
      const handle = yield* (yield* CakeSessionRuntimes).acquire(session);
      yield* handle.followUp("later");
      yield* work(other);
      expect(yield* shows("/other")).toEqual(["other"]);
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.live("sends nothing for the progress of work that is already shown", () =>
  Effect.gen(function* () {
    const harness = makeRunningWorkHarness();
    yield* Effect.gen(function* () {
      const { shows, unread } = yield* followRunningWork();
      yield* shows();
      const worker = yield* delegate(harness, chat);
      yield* shows("/cake");
      const before = yield* unread;
      const { state } = yield* SubagentCoordinator;
      for (let revision = 0; revision < 50; revision += 1) {
        yield* SubscriptionRef.update(state, (current) => ({ ...current, revision }));
      }
      expect(yield* unread).toBe(before);
      harness.turns.get(worker.sessionId)?.resolve();
      // The very next update must be the end of the turn, not progress.
      yield* shows();
    }).pipe(Effect.provide(harness.layer));
  }),
);

it.live("shows work again after a restart, and nothing that ended before it", () =>
  Effect.gen(function* () {
    const first = makeRunningWorkHarness();
    const saved = yield* Effect.gen(function* () {
      yield* delegate(first, chat);
      const finished = yield* delegate(first, chat);
      const { shows } = yield* followRunningWork();
      yield* shows("/cake");
      first.turns.get(finished.sessionId)?.resolve();
      const { storage, state } = yield* SubagentCoordinator;
      yield* SubscriptionRef.changes(state).pipe(
        Stream.filter(({ handles }) =>
          [...handles.values()].some((handle) => handle.completionDisposition === "notified"),
        ),
        Stream.runHead,
      );
      return yield* storage.list();
    }).pipe(Effect.provide(first.layer), Effect.scoped);
    expect(saved.filter(({ status }) => status === "complete")).toHaveLength(1);

    const second = makeRunningWorkHarness(saved);
    second.reportsOnly.add(projectChat);
    yield* Effect.gen(function* () {
      const { shows } = yield* followRunningWork();
      yield* shows();
      for (const record of saved) yield* subagents.restore(record, subagentParent(chat), true);
      const running = saved.find(({ status }) => status !== "complete")!.privateSessionId;
      expect(yield* shows("/cake")).toEqual([running, projectChat].sort());
      while (!second.turns.has(running)) yield* second.turnChanged;
      second.turns.get(running)?.resolve();
      expect(yield* shows()).toEqual([]);
    }).pipe(Effect.provide(second.layer));
  }),
);

it.live("counts the sessions that a restart of Cake interrupts", () =>
  Effect.gen(function* () {
    const harness = makeRunningWorkHarness();
    yield* Effect.gen(function* () {
      const counts = yield* Queue.unbounded<number>();
      yield* (yield* observeInterruptedWork()).pipe(
        Stream.runForEach(({ sessions }) => Queue.offer(counts, sessions)),
        Effect.forkScoped,
      );
      const next = Queue.take(counts).pipe(Effect.timeout("2 seconds"));
      expect(yield* next).toBe(0);
      yield* work(session);
      expect(yield* next).toBe(1);
      yield* work(other);
      expect(yield* next).toBe(2);
      harness.turns.get("session")?.resolve();
      expect(yield* next).toBe(1);
    }).pipe(Effect.provide(harness.layer));
  }),
);
