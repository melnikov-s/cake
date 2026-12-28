import { it } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";
import { CAKE_CHAT_TODO_SCOPE } from "../../../src/contracts/projects/project-todos";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import {
  answer,
  discuss,
  discussed,
  recommend,
  recommended,
} from "../../../src/domain/projects/projectTodoRecommendation";
import * as todos from "../../../src/domain/projects/projectTodos";
import {
  SessionRuntimeError,
  type CakeSessionHandle,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { projectTodoLayer } from "../helpers/projectTodoHarness";
import { linkedSessionLayer, workLayer } from "../helpers/workLayer";

const scope = "/project";
class TestHandle extends Context.Service<TestHandle, CakeSessionHandle>()(
  "test/RecommendationHandle",
) {}

/** A Project Chat that opens when `resume` is done, and takes messages with `submit`. */
const openingChat = (
  acquired: Deferred.Deferred<string>,
  resume: Deferred.Deferred<void>,
  submit: CakeSessionHandle["submit"],
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const handle = yield* TestHandle;
      return workLayer({
        acquireSession: (sessionId) =>
          Deferred.succeed(acquired, sessionId).pipe(
            Effect.andThen(Deferred.await(resume)),
            Effect.as(handle),
          ),
      });
    }),
  ).pipe(Layer.provide(Layer.mock(TestHandle, { profile: "CakeChatSession", submit })));

const next = Effect.map(recommended(scope), ([first]) => first);

it.effect.each([
  "latest update",
  "new reason",
  "unrelated attention",
  "completed task",
  "snoozed task",
  "rejected admission",
] as const)("discusses the to-do as it is once Project Chat has opened: %s", (change) =>
  Effect.gen(function* () {
    const item = yield* todos.create(scope, { title: "Ship", description: "Old status" });
    const other = yield* todos.create(scope, { title: "Clean up", description: "" });
    const pick = { id: item.id, reason: "Unblocks release", nextStep: "Test the package" };
    const acquired = yield* Deferred.make<string>();
    const resume = yield* Deferred.make<void>();
    const submits: Parameters<CakeSessionHandle["submit"]>[0][] = [];
    const chat = openingChat(acquired, resume, (input) =>
      Effect.gen(function* () {
        submits.push(input);
        if (change === "rejected admission")
          return yield* new SessionRuntimeError({
            operation: "submit",
            message: "Admission rejected",
          });
        return input.turnId;
      }),
    );
    yield* Effect.gen(function* () {
      yield* recommend(scope, { items: [pick] });
      const click = yield* discuss(scope, item.id).pipe(Effect.result, Effect.forkChild);
      expect(yield* Deferred.await(acquired)).toBe(projectChatSessionId(scope));
      const update = (fields: object) =>
        todos.update(scope, { id: item.id, expectedRevision: item.revision, ...fields });
      if (change === "new reason")
        yield* recommend(scope, { items: [{ ...pick, reason: "New reason" }] });
      if (change === "unrelated attention")
        yield* todos.create(scope, {
          title: "Unrelated decision",
          description: "Needs a decision",
          needsAttention: true,
          attentionReason: "Choose an option",
        });
      if (change === "completed task") yield* update({ state: "done" });
      if (change === "snoozed task") yield* update({ snoozedUntil: "2030-01-01T00:00:00.000Z" });
      if (change === "latest update")
        yield* update({
          description: "A release candidate is available",
          status: "Packaged, not verified",
        });
      const before = yield* todos.list(scope);
      yield* Deferred.succeed(resume, undefined);
      const result = yield* Fiber.join(click);
      // Opening never changes a to-do.
      expect(yield* todos.list(scope)).toEqual(before);
      if (change === "rejected admission") {
        expect(result).toMatchObject({
          _tag: "Failure",
          failure: { message: "Admission rejected" },
        });
        expect((yield* next)?.id).toBe(item.id);
        return;
      }
      if (result._tag === "Failure") return yield* result.failure;
      const receipt = result.success;
      if (change === "completed task" || change === "snoozed task") {
        expect((yield* next)?.id).toBe(other.id);
        expect(receipt).toBeNull();
        expect(submits).toEqual([]);
        return;
      }
      expect(submits).toHaveLength(1);
      const [message] = submits;
      expect(message).toMatchObject({
        turnId: receipt?.turnId,
        delivery: "follow-up",
        attachments: [],
        internal: { _tag: "RecommendedTodo", todoId: item.id, title: item.title },
      });
      // Its reason was about the to-do before the change.
      if (change === "latest update") {
        expect(message?.text).not.toContain("Unblocks release");
        expect(message?.text).not.toContain("Test the package");
      } else expect(message?.text).toContain("Test the package");
      expect(message?.text).toContain(
        "close it with sessions.resolve or todos.update and say so with the reason; do not ask.",
      );
      if (change === "new reason") expect(message?.text).toContain("New reason");
      if (change === "latest update") {
        expect(message?.text).toContain("Packaged, not verified");
        expect(message?.text).toContain("A release candidate is available");
        expect(message?.text).not.toContain("Old status");
      }
      // Accepted, but not answered yet: it could still be removed from the queue.
      expect((yield* next)?.id).toBe(item.id);
      yield* discussed(scope, item.id);
      // The opened one comes back after the others.
      expect((yield* recommended(scope)).map(({ id }) => id)).toEqual([other.id, item.id]);
    }).pipe(Effect.provide(chat));
  }).pipe(Effect.provide(Layer.merge(projectTodoLayer(), linkedSessionLayer()))),
);

it.effect("counts each skip once, however many windows send it, and starts over after Keep", () =>
  Effect.gen(function* () {
    const { id } = yield* todos.create(scope, { title: "Ship", description: "" });
    const skips = Effect.map(next, (todo) => todo?.skips);
    yield* Effect.all([answer(scope, id, "skip", 0), answer(scope, id, "skip", 0)], {
      concurrency: 2,
    });
    expect(yield* skips).toBe(1);
    yield* answer(scope, id, "skip", 1);
    expect(yield* skips).toBe(2);
    yield* answer(scope, id, "keep", 1);
    expect(yield* skips).toBe(2);
    yield* answer(scope, id, "keep", 2);
    expect(yield* skips).toBe(0);
  }).pipe(Effect.provide(Layer.mergeAll(projectTodoLayer(), workLayer(), linkedSessionLayer()))),
);

it.effect(
  "shows the chat's agent the order, and which of its entries a later change outdated",
  () =>
    Effect.gen(function* () {
      yield* todos.create(scope, { title: "Icons", description: "" });
      const second = yield* todos.create(scope, { title: "Search", description: "" });
      const third = yield* todos.create(scope, { title: "Build", description: "" });
      const entry = (id: string) => ({ id, reason: "It waits for you.", nextStep: "Say yes." });
      const edit = (id: string, expectedRevision: number, description: string) =>
        todos.update(scope, { id, expectedRevision, description });
      const read = Effect.map(recommend(scope, {}), ({ order }) =>
        order.map(({ title, from, reason }) => [title, from, reason === "It waits for you."]),
      );
      const byRule = [
        ["Icons", "rule", false],
        ["Search", "rule", false],
        ["Build", "rule", false],
      ];
      expect(yield* read).toEqual(byRule);
      // Its own edit comes before the ranking, so the entry holds.
      const edited = yield* edit(third.id, third.revision, "Designed.");
      expect(yield* recommend(scope, { items: [entry(third.id), entry(second.id)] })).toMatchObject(
        { shown: third.id, more: 0, order: [entry(third.id), entry(second.id), {}] },
      );
      const before = (yield* ApplicationState).snapshot();
      expect(yield* read).toEqual([
        ["Build", "you", true],
        ["Search", "you", true],
        ["Icons", "rule", false],
      ]);
      expect((yield* ApplicationState).snapshot()).toBe(before);

      yield* edit(third.id, edited.revision, "Approved.");
      expect(yield* read).toEqual([
        ["Build", "outdated", false],
        ["Search", "you", true],
        ["Icons", "rule", false],
      ]);
      yield* recommend(scope, { items: [entry(third.id)] });
      expect((yield* read)[0]).toEqual(["Build", "you", true]);
    }).pipe(Effect.provide(Layer.mergeAll(projectTodoLayer(), workLayer(), linkedSessionLayer()))),
);

it.effect(
  "tells the agent that a text is old until it is written again, also with the same words",
  () => {
    const work = "00000000-0000-4000-8000-000000000099";
    const sessions = workLayer({
      catalogEntry: (_query, id) =>
        Effect.succeed({
          id,
          title: "Work",
          created: "1970-01-01T00:00:00.000Z",
          modified: "1970-01-01T00:01:00.000Z",
          messageCount: 1,
          resolved: false,
        }),
    });
    return Effect.gen(function* () {
      const description = "The design waits for your yes.";
      const created = yield* todos.create(scope, { title: "Design", description });
      const age = Effect.map(recommend(scope, {}), ({ order: [first] }) => [
        first?.updatedAt,
        first?.mayBeOld,
      ]);
      expect(yield* age).toEqual(["1970-01-01T00:00:00.000Z", undefined]);
      yield* TestClock.adjust("2 minutes");
      // A new link changes the to-do, not its text.
      const linked = yield* todos.update(scope, {
        id: created.id,
        expectedRevision: created.revision,
        associations: [{ kind: "session", sessionId: work, title: "Work" }],
      });
      expect(yield* age).toEqual([
        "1970-01-01T00:00:00.000Z",
        [{ sessionId: work, lastActiveAt: "1970-01-01T00:01:00.000Z", resolved: false }],
      ]);
      yield* todos.update(scope, {
        id: created.id,
        expectedRevision: linked.revision,
        description,
      });
      expect(yield* age).toEqual(["1970-01-01T00:02:00.000Z", undefined]);
    }).pipe(Effect.provide(Layer.mergeAll(projectTodoLayer(), sessions, linkedSessionLayer(work))));
  },
);

it.effect("takes only open to-dos of its own project from the chat's agent", () =>
  Effect.gen(function* () {
    const open = yield* todos.create(scope, { title: "Ship", description: "" });
    const done = yield* todos.create(scope, { title: "Old", description: "" });
    yield* todos.update(scope, { id: done.id, expectedRevision: 0, state: "done" });
    const global = yield* todos.create(CAKE_CHAT_TODO_SCOPE, { title: "Other", description: "" });
    const entry = (id: string) => ({ id, reason: "Because.", nextStep: "Do it." });
    const before = (yield* ApplicationState).snapshot();
    for (const id of [done.id, global.id])
      expect(
        yield* recommend(scope, { items: [entry(open.id), entry(id)] }).pipe(Effect.flip),
      ).toMatchObject({ message: "Choose open to-dos of this project that are not snoozed" });
    expect((yield* ApplicationState).snapshot()).toBe(before);
  }).pipe(Effect.provide(Layer.mergeAll(projectTodoLayer(), workLayer(), linkedSessionLayer()))),
);
