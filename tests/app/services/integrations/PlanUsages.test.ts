import { assert, it } from "@effect/vitest";
import { Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import type { PlanUsageRequest } from "../../../../src/contracts/models/plan-usage";
import {
  planUsageSources,
  readPlanUsages,
} from "../../../../src/domain/model-preferences/plan-usage";
import type { CakeIntegration, PlanLimit } from "../../../../src/integration-sdk";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../../src/services/integrations/IntegrationRegistry";
import { PlanUsages } from "../../../../src/services/integrations/PlanUsages";
import { PiModels } from "../../../../src/services/pi/PiModels";
import { fakePiModels } from "../../../helpers/fakes/piModels";

const integration = (id: string, planUsage?: CakeIntegration["planUsage"]): CakeIntegration => ({
  id,
  name: id.toUpperCase(),
  open: async () => {
    throw new Error("Reading usage must not open a session");
  },
  ...(planUsage ? { planUsage } : null),
});
const week = (usedPercent: number): readonly PlanLimit[] => [{ name: "Week", usedPercent }];
const read = (request: PlanUsageRequest) =>
  Effect.flatMap(PlanUsages, (usages) => usages.read(request));

/** The service over a registry with one integration, which answers with `planUsage`. */
const withIntegration = <A, E>(
  planUsage: NonNullable<CakeIntegration["planUsage"]>,
  test: Effect.Effect<A, E, PlanUsages | IntegrationRegistry>,
) =>
  Effect.gen(function* () {
    const registry = makeIntegrationRegistry(integration("pi"));
    yield* registry.register(integration("agent", planUsage));
    return yield* test.pipe(
      Effect.provide(
        PlanUsages.layer.pipe(Layer.provideMerge(Layer.succeed(IntegrationRegistry, registry))),
      ),
    );
  });

it.effect("reuses a recent answer, says when it was read, and asks again when told to", () => {
  let asked = 0;
  return withIntegration(
    async () => week(++asked),
    Effect.gen(function* () {
      const first = { status: "read", readAt: 0, limits: week(1) } as const;
      assert.deepStrictEqual(yield* read({ id: "agent" }), first);
      yield* TestClock.adjust("1 minute");
      assert.deepStrictEqual(yield* read({ id: "agent" }), first);
      assert.deepStrictEqual(yield* read({ id: "agent", refresh: true }), {
        status: "read",
        readAt: 60_000,
        limits: week(2),
      });
      yield* TestClock.adjust("90 seconds");
      assert.strictEqual(asked, 2);
      yield* read({ id: "agent" });
      assert.strictEqual(asked, 2);
      yield* TestClock.adjust("1 minute");
      yield* read({ id: "agent" });
      assert.strictEqual(asked, 3);
    }),
  );
});

it.effect("two windows that look at once share one read", () => {
  let asked = 0;
  return withIntegration(
    async () => week(++asked),
    Effect.gen(function* () {
      const both = yield* Effect.all([read({ id: "agent" }), read({ id: "agent" })], {
        concurrency: 2,
      });
      assert.deepStrictEqual(both[0], both[1]);
      assert.strictEqual(asked, 1);
    }),
  );
});

it.effect("reports a failed read with its reason, and doesn't try again on the next look", () => {
  let asked = 0;
  return withIntegration(
    async () => {
      asked += 1;
      throw new Error("Signed out.");
    },
    Effect.gen(function* () {
      const failed = { status: "unavailable", readAt: 0, reason: "Signed out." } as const;
      assert.deepStrictEqual(yield* read({ id: "agent" }), failed);
      assert.deepStrictEqual(yield* read({ id: "agent" }), failed);
      assert.strictEqual(asked, 1);
    }),
  );
});

it.effect("gives up on a read that hangs, and stops it", () => {
  let stopped = false;
  return withIntegration(
    (request) =>
      new Promise(() => {
        request?.signal?.addEventListener("abort", () => (stopped = true));
      }),
    Effect.gen(function* () {
      const waiting = yield* Effect.forkChild(read({ id: "agent" }));
      yield* TestClock.adjust("90 seconds");
      const usage = yield* Fiber.join(waiting);
      assert.strictEqual(usage.status, "unavailable");
      assert.isTrue(stopped);
    }),
  );
});

it.effect("refuses an answer it can't show, and shows nothing where no plan applies", () =>
  Effect.gen(function* () {
    const broken = yield* withIntegration(
      async () => [{ name: "Week", usedPercent: Number.NaN }],
      read({ id: "agent" }),
    );
    assert.strictEqual(broken.status, "unavailable");
    const none = yield* withIntegration(async () => undefined, read({ id: "agent" }));
    assert.deepStrictEqual(none, { status: "none" });
  }),
);

it.effect("asks nothing of an integration that was turned off, even with a recent answer", () => {
  let asked = 0;
  return withIntegration(
    async () => week(++asked),
    Effect.gen(function* () {
      yield* read({ id: "agent" });
      yield* (yield* IntegrationRegistry).remove("agent");
      assert.deepStrictEqual(yield* read({ id: "agent" }), { status: "none" });
      assert.deepStrictEqual(yield* read({ id: "agent", refresh: true }), { status: "none" });
      assert.strictEqual(asked, 1);
    }),
  );
});

const model = (provider: string, authenticated: boolean) =>
  ({
    provider,
    providerName: provider,
    id: "model",
    name: "Model",
    reasoning: false,
    supportedThinkingLevels: ["off"],
    fastMode: false,
    input: ["text"],
    authenticated,
    available: authenticated,
    authTypes: ["oauth"],
  }) as const;

it.effect(
  "answers an agent for every plan from the same cache as the view, without the account",
  () => {
    const asked: string[] = [];
    const codex = async () => {
      asked.push("codex");
      if (asked.length > 2) throw new Error("Codex is signed out.");
      return {
        limits: week(30),
        account: { name: "ada@example.com · Plus", note: "Another sign-in." },
      };
    };
    const on = integration("agent", async () => {
      asked.push("agent");
      throw new Error("Signed out.");
    });
    return Effect.gen(function* () {
      const registry = yield* IntegrationRegistry;
      yield* registry.register(on);
      yield* registry.register(integration("no-plan", async () => undefined));
      const failed = {
        id: "agent",
        name: "AGENT",
        readAt: "1970-01-01T00:00:00.000Z",
        status: "unavailable",
        reason: "Signed out.",
      } as const;
      const first = yield* readPlanUsages();
      assert.deepStrictEqual(first, [
        failed,
        {
          id: "openai-codex",
          name: "Codex",
          readAt: "1970-01-01T00:00:00.000Z",
          status: "read",
          limits: week(30),
          note: "Another sign-in.",
        },
      ]);
      yield* TestClock.adjust("1 minute");
      // The view, which does show the account, gets the answer that the agent caused.
      const seen = yield* read({ id: "openai-codex" });
      assert.strictEqual(seen.status === "read" && seen.account?.name, "ada@example.com · Plus");
      assert.deepStrictEqual(yield* readPlanUsages(), first);
      assert.deepStrictEqual([...asked].sort(), ["agent", "codex"]);

      yield* TestClock.adjust("2 minutes");
      assert.deepStrictEqual((yield* readPlanUsages()).at(-1), {
        id: "openai-codex",
        name: "Codex",
        readAt: "1970-01-01T00:03:00.000Z",
        status: "unavailable",
        reason: "Codex is signed out.",
        page: "https://chatgpt.com/settings/usage",
      });
      yield* registry.remove("agent");
      assert.deepStrictEqual(
        (yield* readPlanUsages()).map(({ id }) => id),
        ["openai-codex"],
      );
    }).pipe(
      Effect.provide(
        PlanUsages.layerWith(codex).pipe(
          Layer.provideMerge(
            fakePiModels({ list: () => Effect.succeed([model("openai-codex", true)]) }),
          ),
        ),
      ),
    );
  },
);

it.effect("lists integrations that are on and can tell, and Codex only when in use", () =>
  Effect.gen(function* () {
    const registry = yield* IntegrationRegistry;
    yield* registry.register(
      integration("agent", async () => {
        throw new Error("Listing must not read");
      }),
    );
    yield* registry.register(integration("other"));
    const agent = { id: "agent", name: "AGENT" };
    assert.deepStrictEqual(yield* planUsageSources(), [
      agent,
      { id: "openai-codex", name: "Codex", page: "https://chatgpt.com/settings/usage" },
    ]);
    const models = yield* PiModels;
    const signedOut = { ...models, list: () => Effect.succeed([model("openai-codex", false)]) };
    assert.deepStrictEqual(
      yield* planUsageSources().pipe(Effect.provideService(PiModels, signedOut)),
      [agent],
    );
    yield* registry.register(integration("cake.codex"));
    const expected = [
      agent,
      { id: "openai-codex", name: "Codex", page: "https://chatgpt.com/settings/usage" },
    ];
    assert.deepStrictEqual(
      yield* planUsageSources().pipe(Effect.provideService(PiModels, signedOut)),
      expected,
    );
    assert.deepStrictEqual(yield* planUsageSources(), expected);
  }).pipe(
    Effect.provide(
      fakePiModels({
        list: () => Effect.succeed([model("openai", true), model("openai-codex", true)]),
      }),
    ),
  ),
);
