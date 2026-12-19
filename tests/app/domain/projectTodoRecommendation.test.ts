import { it } from "@effect/vitest";
import { Context, Deferred, Effect, Fiber, Layer } from "effect";
import { expect } from "vitest";
import { projectChatSessionId } from "../../../src/domain/cake-chats/cakeChatLocations";
import { discussRecommendation } from "../../../src/domain/projects/projectTodoRecommendation";
import * as todos from "../../../src/domain/projects/projectTodos";
import {
  SessionRuntimeError,
  type CakeSessionHandle,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import { ApplicationState } from "../../../src/services/storage/ApplicationState";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { projectTodoLayer } from "../helpers/projectTodoHarness";

const scope = "/project";
class TestHandle extends Context.Service<TestHandle, CakeSessionHandle>()(
  "test/RecommendationHandle",
) {}

it.effect.each([
  "latest update",
  "changed pick",
  "new attention",
  "completed task",
  "newer pick during submit",
  "rejected admission",
] as const)("rechecks the Project Chat pick after runtime acquisition: %s", (change) =>
  Effect.gen(function* () {
    const application = yield* ApplicationState;
    const item = yield* todos.create(scope, { title: "Ship", description: "Old status" });
    const pick = yield* todos.recommend(scope, { id: item.id, reason: "Unblocks release" });
    const acquired = yield* Deferred.make<string>();
    const resume = yield* Deferred.make<void>();
    const submits: Parameters<CakeSessionHandle["submit"]>[0][] = [];
    const sessions = Layer.unwrap(
      Effect.gen(function* () {
        const handle = yield* TestHandle;
        return fakeCakeSessionRuntimes({
          acquireSession: (sessionId) =>
            Deferred.succeed(acquired, sessionId).pipe(
              Effect.andThen(Deferred.await(resume)),
              Effect.as(handle),
            ),
        });
      }),
    ).pipe(
      Layer.provide(
        Layer.mock(TestHandle, {
          profile: "CakeChatSession",
          submit: (input) =>
            Effect.gen(function* () {
              submits.push(input);
              if (change === "rejected admission")
                return yield* new SessionRuntimeError({
                  operation: "submit",
                  message: "Admission rejected",
                });
              if (change === "newer pick during submit")
                yield* todos
                  .recommend(scope, { ...pick, reason: "Newer priority" })
                  .pipe(Effect.provideService(ApplicationState, application), Effect.orDie);
              return input.turnId;
            }),
        }),
      ),
    );
    const click = yield* discussRecommendation(scope, pick).pipe(
      Effect.provide(sessions),
      Effect.result,
      Effect.forkChild,
    );
    expect(yield* Deferred.await(acquired)).toBe(projectChatSessionId(scope));
    if (change === "changed pick") yield* todos.recommend(scope, { ...pick, reason: "New reason" });
    if (change === "new attention")
      yield* todos.create(scope, {
        title: "Unrelated decision",
        description: "Needs a decision",
        needsAttention: true,
        attentionReason: "Choose an option",
      });
    if (change === "completed task")
      yield* todos.mutateUser(scope, {
        _tag: "SetState",
        id: item.id,
        expectedRevision: item.revision,
        state: "done",
      });
    if (change === "latest update")
      yield* todos.update(scope, {
        id: item.id,
        expectedRevision: item.revision,
        description: "A release candidate is available",
        status: "Packaged, not verified",
      });
    const before = yield* todos.list(scope);
    yield* Deferred.succeed(resume, undefined);
    const result = yield* Fiber.join(click);
    const currentPick = () =>
      application.snapshot().projects.find((project) => project.path === scope)?.todoRecommendation;
    if (change === "rejected admission") {
      expect(result).toMatchObject({ _tag: "Failure", failure: { message: "Admission rejected" } });
      expect(currentPick()).toEqual(pick);
      expect(yield* todos.list(scope)).toEqual(before);
      return;
    }
    if (result._tag === "Failure") return yield* result.failure;
    const receipt = result.success;
    if (change === "newer pick during submit") {
      expect(receipt?.turnId).toBe(submits[0]?.turnId);
      expect(currentPick()).toEqual({ ...pick, reason: "Newer priority" });
    } else if (change === "latest update") {
      expect(submits).toHaveLength(1);
      expect(submits[0]).toMatchObject({
        turnId: receipt?.turnId,
        delivery: "follow-up",
        attachments: [],
        internal: { _tag: "RecommendedTodo", todoId: item.id, title: item.title },
      });
      expect(submits[0]?.text).toContain("Packaged, not verified");
      expect(submits[0]?.text).toContain("A release candidate is available");
      expect(submits[0]?.text).not.toContain("Old status");
      expect(submits[0]?.text).toContain(
        "recommend one concrete next action, and ask how they want to proceed",
      );
      expect(yield* discussRecommendation(scope, pick).pipe(Effect.provide(sessions))).toBeNull();
      expect(currentPick()).toBeUndefined();
    } else {
      expect(receipt).toBeNull();
      expect(submits).toEqual([]);
    }
    expect(yield* todos.list(scope)).toEqual(before);
  }).pipe(Effect.provide(projectTodoLayer())),
);
