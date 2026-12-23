import assert from "node:assert/strict";
import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Logger, Ref } from "effect";
import { TestClock } from "effect/testing";
import { describe, it as vitestIt } from "vitest";
import {
  generateSessionDescription,
  generateSessionTitle,
  generateWorktreeName,
  labelTopicMessage,
  normalizeSessionTitle,
  normalizeWorktreeName,
  selectInitialSessionLabels,
} from "../../../src/domain/utility-work/utilityWork";
import {
  makePiModelsLayer,
  type PiModels,
  type PiModelsAdapter,
} from "../../../src/services/pi/PiModels";
import { type BoundedCompletionInput, type PiModel } from "../../../src/contracts/pi/model-data";

const selection = {
  provider: "openai",
  modelId: "gpt-5-mini",
  thinkingLevel: "low" as const,
  fastMode: false,
};

const model: PiModel = {
  provider: selection.provider,
  providerName: "OpenAI",
  id: selection.modelId,
  name: "GPT-5 mini",
  reasoning: true,
  supportedThinkingLevels: ["off", "low"],
  fastMode: false,
  input: ["text"],
  authenticated: true,
  available: true,
  authTypes: ["oauth"],
};

const run = <A, E>(effect: Effect.Effect<A, E, PiModels>, complete: PiModelsAdapter["complete"]) =>
  effect.pipe(
    Effect.provide(
      makePiModelsLayer({
        loadCatalog: () => Effect.succeed([model]),
        loadNonChatCatalog: () => Effect.succeed([]),
        refreshCatalog: () => Effect.void,
        login: () => Effect.void,
        logout: () => Effect.void,
        complete,
      }),
    ),
  );

describe("utility work", () => {
  it.effect("runs session naming through PiModels and normalizes the bounded result", () =>
    Effect.gen(function* () {
      let received: BoundedCompletionInput | undefined;
      const title = yield* run(
        generateSessionTitle({
          selection,
          firstUserMessage: "Add a user-configured utility model.",
        }),
        (input) =>
          Effect.sync(() => {
            received = input;
            return '"Implement utility model settings."';
          }),
      );

      assert.equal(title, "Implement utility model settings");
      assert.ok(received);
      assert.match(received.instructions, /user's initial request/);
      assert.match(received.context, /Add a user-configured utility model/);
      assert.equal(received.maximumOutputCharacters, 80);
      assert.equal(received.timeoutMs, 15_000);
    }),
  );

  it.effect(
    "asks where a message belongs with bounded context, and only for a title without one",
    () =>
      Effect.gen(function* () {
        const received: BoundedCompletionInput[] = [];
        const ask = (request: Parameters<typeof labelTopicMessage>[0]["request"], answer: string) =>
          run(labelTopicMessage({ selection, request }), (input) =>
            Effect.sync(() => {
              received.push(input);
              return answer;
            }),
          );
        const subjects = [{ id: "topic-4", kind: "topic" as const, title: "Cobalt routing" }];
        // Models wrap JSON in prose or fences. Only the object counts.
        assert.deepEqual(
          yield* ask(
            {
              message: "m".repeat(9_000),
              attachments: [],
              reply: "r".repeat(9_000),
              previous: { message: "Which port?", subjectId: "topic-4" },
              subjects,
            },
            'Sure:\n```json\n{"subjectId": "topic-4", "title": "Cobalt routing"}\n```',
          ),
          { subjectId: "topic-4", title: "Cobalt routing" },
        );
        const placed = received[0]!;
        const context = JSON.parse(placed.context);
        assert.deepEqual(context.subjects, subjects);
        assert.equal(context.message.length, 4_000);
        assert.equal(context.reply.length, 1_200);
        assert.match(placed.instructions, /a new subject is safer than a wrong one/);
        assert.equal(placed.timeoutMs, 15_000);

        yield* ask(
          { message: "How?", attachments: [], reply: "", subjects: [] },
          '{"title":"Releases"}',
        );
        assert.doesNotMatch(received[1]!.instructions, /which subject/);
        assert.deepEqual(JSON.parse(received[1]!.context), { message: "How?" });

        const error = yield* ask(
          { message: "How?", attachments: [], reply: "", subjects: [] },
          "I cannot tell.",
        ).pipe(Effect.flip);
        assert.equal(error._tag, "UtilityWorkOutputError");
      }),
  );

  it.effect("bounds side-chat titles more tightly than main-session titles", () =>
    Effect.gen(function* () {
      const title = yield* run(
        generateSessionTitle({
          selection,
          firstUserMessage: "Explain collisions",
          style: "side-chat",
        }),
        (input) => {
          assert.equal(input.maximumOutputCharacters, 40);
          assert.match(input.instructions, /2–4 words/);
          return Effect.succeed("A".repeat(80));
        },
      );
      assert.equal(title, "A".repeat(40));
    }),
  );

  it.effect("retries a failed completion once without another user message", () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make(0);
      const title = yield* run(
        generateSessionTitle({ selection, firstUserMessage: "Investigate naming" }),
        () =>
          Effect.gen(function* () {
            const attempt = yield* Ref.getAndUpdate(attempts, (count) => count + 1);
            if (attempt === 0)
              return yield* Effect.fail(new Error("Provider temporarily unavailable"));
            return "Recovered title";
          }),
      );
      assert.equal(title, "Recovered title");
      assert.equal(yield* Ref.get(attempts), 2);
    }),
  );

  it.effect("retries empty title output and bounds exhausted attempts with a diagnostic", () =>
    Effect.gen(function* () {
      const attempts = yield* Ref.make(0);
      const logs: unknown[] = [];
      const error = yield* run(
        generateSessionTitle({ selection, firstUserMessage: "Investigate naming" }),
        () => Ref.update(attempts, (count) => count + 1).pipe(Effect.as("")),
      ).pipe(
        Effect.flip,
        Effect.provide(
          Logger.layer([
            Logger.make((entry) => {
              logs.push(entry.message);
            }),
          ]),
        ),
      );
      assert.equal(error._tag, "UtilityWorkOutputError");
      assert.equal(yield* Ref.get(attempts), 2);
      assert.equal(logs.length, 1);
      assert.match(String(logs[0]), /Automatic session title generation failed/);
    }),
  );

  it.effect("gives a timeout retry its own deadline", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const attempts = yield* Ref.make(0);
      const naming = yield* run(
        generateSessionTitle({ selection, firstUserMessage: "Investigate naming" }),
        () =>
          Effect.gen(function* () {
            const attempt = yield* Ref.getAndUpdate(attempts, (count) => count + 1);
            if (attempt === 0) {
              yield* Deferred.succeed(started, undefined);
              return yield* Effect.never;
            }
            return "Recovered after timeout";
          }),
      ).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* TestClock.adjust(15_000);
      assert.equal(yield* Fiber.join(naming), "Recovered after timeout");
      assert.equal(yield* Ref.get(attempts), 2);
    }),
  );

  it.effect("does not retry interruption or an invalid utility-model selection", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const attempts = yield* Ref.make(0);
      const complete = () =>
        Ref.update(attempts, (count) => count + 1).pipe(
          Effect.andThen(Deferred.succeed(started, undefined)),
          Effect.andThen(Effect.never),
        );
      const naming = yield* run(
        generateSessionTitle({ selection, firstUserMessage: "Investigate naming" }),
        complete,
      ).pipe(Effect.forkChild);
      yield* Deferred.await(started);
      yield* Fiber.interrupt(naming);
      assert.equal(yield* Ref.get(attempts), 1);
      const error = yield* run(
        generateSessionTitle({
          selection: { ...selection, modelId: "missing" },
          firstUserMessage: "Investigate naming",
        }),
        complete,
      ).pipe(Effect.flip);
      assert.equal(error._tag, "UnknownPiModelError");
      assert.equal(yield* Ref.get(attempts), 1);
    }),
  );

  it.effect("selects at most three existing labels from only the user request", () =>
    Effect.gen(function* () {
      let received: BoundedCompletionInput | undefined;
      const labels = [
        { id: "00000000-0000-4000-8000-000000000001", name: "Feature", color: "blue" as const },
        { id: "00000000-0000-4000-8000-000000000002", name: "UI", color: "pink" as const },
        { id: "00000000-0000-4000-8000-000000000003", name: "Testing", color: "green" as const },
        { id: "00000000-0000-4000-8000-000000000004", name: "Tooling", color: "indigo" as const },
      ];
      const selected = yield* run(
        selectInitialSessionLabels({
          selection,
          firstUserMessage: "Build a new multi-select label picker.",
          labels,
        }),
        (input) =>
          Effect.sync(() => {
            received = input;
            return JSON.stringify([labels[1]!.id, labels[0]!.id, labels[2]!.id, labels[3]!.id]);
          }),
      );

      assert.deepEqual(selected, [labels[1]!.id, labels[0]!.id, labels[2]!.id]);
      assert.ok(received);
      assert.match(received.context, /multi-select label picker/);
      assert.doesNotMatch(received.context, /color/);
      assert.match(received.instructions, /Do not create labels/);
    }),
  );

  it.effect("generates a bounded session description", () =>
    Effect.gen(function* () {
      let received: BoundedCompletionInput | undefined;
      const description = yield* run(
        generateSessionDescription({
          selection,
          title: "Add statuses",
          firstUserMessage: "Build customizable project session statuses.",
        }),
        (input) =>
          Effect.sync(() => {
            received = input;
            return "  Organize project sessions with custom workflow statuses.  ";
          }),
      );

      assert.equal(description, "Organize project sessions with custom workflow statuses.");
      assert.ok(received);
      assert.equal(received.maximumOutputCharacters, 560);
      assert.match(received.context, /Build customizable project session statuses/);
    }),
  );

  it.effect("generates an exact three-part worktree slug", () =>
    Effect.gen(function* () {
      let received: BoundedCompletionInput | undefined;
      const name = yield* run(
        generateWorktreeName({
          selection,
          firstUserMessage: "Fix the login redirect.",
        }),
        (input) =>
          Effect.sync(() => {
            received = input;
            return "Fix Login Redirect.";
          }),
      );

      assert.equal(name, "fix-login-redirect");
      assert.ok(received);
      assert.match(received.instructions, /exactly three/);
      assert.throws(() => normalizeWorktreeName("this-has-four-parts"), /invalid worktree name/);
    }),
  );
});
