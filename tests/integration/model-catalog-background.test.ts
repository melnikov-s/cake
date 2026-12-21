import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer, Logger, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, expect, vi } from "vitest";
import { makeBackendLive } from "../../src/backend/BackendLive";
import { resolveCakePaths } from "../../src/config/CakePaths";
import type { CakeEvent } from "../../src/contracts/application/cake-rpc-contract";
import {
  authenticateProvider,
  listIntegrationModels,
} from "../../src/domain/model-preferences/integration-models";
import { runCatalogWorker } from "../../src/domain/model-preferences/model-catalog-changes";
import { modelHandlers } from "../../src/ipc/server/ModelHandlers";
import {
  configureCakeSessionRuntime,
  createCoordinatorRuntime,
  createProjectSessionRuntime,
} from "../../src/layers/CakeOperations";
import { ClientEvents } from "../../src/services/clients/ClientEvents";
import { ClientEventsLive } from "../../src/services/clients/ClientEventsLive";
import { CakeSessionRuntimes } from "../../src/services/integrations/CakeSessionRuntimes";
import { makeCakeChatDurableLive } from "../../src/services/pi-durable/CakeChatDurable";
import { makeCakeSessionRuntimesLive } from "../../src/services/pi/CakeSessionRuntimes";
import { makePiModelsLive } from "../../src/services/pi/live/PiModelsLive";
import { makeRuntimeRecoveryStorageTestLayer, options } from "../app/helpers/piRuntimeFixture";
import { withPiModelRegistry } from "../helpers/fakes/piModels";

const fourHours = 4 * 60 * 60 * 1_000;
const released = (provider: string, id: string) => ({
  id,
  name: id,
  provider,
  api: provider === "anthropic" ? "anthropic-messages" : "openai-responses",
  baseUrl: `https://api.${provider}.com/v1`,
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 32_000,
  maxTokens: 1_024,
});
const lastModified = "Wed, 01 Jan 2098 00:00:00 GMT";

/** Real Pi runtimes over real files; only pi.dev is scripted. */
const fixture = Effect.fn("ModelCatalogTest.fixture")(function* (input: {
  readonly files?: Record<string, unknown>;
}) {
  const directory = yield* Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), "cake-model-background-"))),
    (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
  );
  const agentDir = join(directory, "agent");
  yield* Effect.promise(() => mkdir(agentDir));
  const save = (name: string, value: unknown) =>
    Effect.promise(() => writeFile(join(agentDir, name), JSON.stringify(value)));
  yield* save("auth.json", { openai: { type: "api_key", key: "fixture-key" } });
  // Pi creates this file on first use, which would count as one more change.
  const files = { "models-store.json": {}, ...input.files };
  for (const [name, value] of Object.entries(files))
    if (value !== undefined) yield* save(name, value);

  const requests: string[] = [];
  const piDev = {
    respond: async (_provider: string, _signal: AbortSignal | undefined): Promise<Response> =>
      new Response(null, { status: 404 }),
  };
  const publish = (...models: ReturnType<typeof released>[]) => {
    piDev.respond = async (provider) => {
      const shard = models.filter((model) => model.provider === provider);
      return shard.length
        ? Response.json(shard, { headers: { "last-modified": lastModified } })
        : new Response(null, { status: 404 });
    };
  };
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  for (const key of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OPENROUTER_API_KEY", "PI_OFFLINE"])
    vi.stubEnv(key, undefined);
  vi.stubGlobal("fetch", async (target: string | URL | Request, init?: RequestInit) => {
    const url = new URL(target instanceof Request ? target.url : target);
    if (url.origin !== "https://pi.dev") throw new Error(`Unexpected request: ${url.origin}`);
    const provider = url.pathname.split("/").at(-1) ?? "";
    requests.push(provider);
    return piDev.respond(provider, init?.signal ?? undefined);
  });

  const context = yield* Layer.build(
    withPiModelRegistry(
      Layer.mergeAll(
        ClientEventsLive,
        makePiModelsLive(agentDir),
        makeCakeSessionRuntimesLive(createProjectSessionRuntime).pipe(
          Layer.provide(
            makeCakeChatDurableLive(createCoordinatorRuntime, configureCakeSessionRuntime),
          ),
          Layer.provide(makeRuntimeRecoveryStorageTestLayer()),
        ),
      ),
    ),
  );
  /** The catalog notifications one window receives. */
  const openWindow = Effect.fn("ModelCatalogTest.openWindow")(function* (connectionId: number) {
    const ready = yield* Queue.unbounded<CakeEvent>();
    const changes = yield* Queue.unbounded<CakeEvent>();
    yield* (yield* ClientEvents).application(connectionId).pipe(
      Stream.runForEach((event) =>
        Queue.offer(event.type === "models-catalog-changed" ? changes : ready, event),
      ),
      Effect.forkScoped,
    );
    yield* Queue.take(ready);
    return changes;
  });
  const listed = Effect.fn("ModelCatalogTest.listed")(function* () {
    return (yield* modelHandlers["models.list"]()).models.map((model) => model.id);
  });
  const openSession = Effect.fn("ModelCatalogTest.openSession")(function* () {
    const session = yield* (yield* CakeSessionRuntimes).acquire(
      options({
        modelPresets: () => ({
          presets: [
            {
              id: "00000000-0000-4000-8000-000000000002",
              name: "Startup model",
              provider: "openai",
              modelId: "gpt-4o",
              thinkingLevel: "off",
              fastMode: false,
            },
          ],
          defaultPresetId: "00000000-0000-4000-8000-000000000002",
        }),
        cwd: directory,
        agentDir,
        sessionDir: join(agentDir, "sessions"),
        newSession: true,
      }),
    );
    return () => session.snapshot().pipe(Effect.map(({ models }) => models.map(({ id }) => id)));
  });
  return { agentDir, context, listed, openSession, openWindow, piDev, publish, requests, save };
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it.effect(
  "finds newly released models at startup and every four hours, for windows and open sessions",
  () =>
    Effect.gen(function* () {
      vi.useFakeTimers({ toFake: ["Date"] });
      const test = yield* fixture({});
      yield* Effect.gen(function* () {
        const changes = yield* test.openWindow(1);
        const composer = yield* test.openSession();
        expect(yield* composer()).not.toContain("released-first");
        test.publish(released("openai", "released-first"));

        yield* runCatalogWorker().pipe(Effect.forkScoped);
        yield* Queue.take(changes);
        expect(test.requests).toEqual(["openai"]);
        expect(yield* composer()).toContain("released-first");
        expect(yield* test.listed()).toContain("released-first");

        test.publish(released("openai", "released-first"), released("openai", "released-second"));
        // Pi's own window decides: a check inside four hours contacts nobody and announces nothing.
        yield* TestClock.adjust("2 hours");
        expect(test.requests).toEqual(["openai"]);

        vi.setSystemTime(Date.now() + fourHours);
        yield* TestClock.adjust("2 hours");
        yield* Queue.take(changes);
        expect(test.requests).toEqual(["openai", "openai"]);
        expect(yield* composer()).toContain("released-second");
        expect(yield* test.listed()).toContain("released-second");
        expect(yield* Queue.size(changes)).toBe(0);
      }).pipe(Effect.provide(test.context));
    }).pipe(Effect.scoped),
);

it.effect("keeps the picker usable while offline and recovers at a later check", () =>
  Effect.gen(function* () {
    const test = yield* fixture({});
    yield* Effect.gen(function* () {
      const changes = yield* test.openWindow(1);
      const contacted = yield* Queue.unbounded<string>();
      let disconnect = () => {};
      test.piDev.respond = (provider) =>
        new Promise((_resolve, reject) => {
          disconnect = () => reject(new Error("offline"));
          Queue.offerUnsafe(contacted, provider);
        });
      const logs = yield* Queue.unbounded<string>();
      yield* runCatalogWorker().pipe(
        Effect.provide(
          Logger.layer([
            Logger.make(({ logLevel, message }) => {
              Queue.offerUnsafe(logs, `${logLevel}: ${String(message)}`);
            }),
          ]),
        ),
        Effect.forkScoped,
      );
      yield* Queue.take(contacted);
      // The check is still waiting on the network; reading the saved catalog must not.
      expect(yield* test.listed()).toContain("gpt-4o");

      for (let attempt = 0; attempt < 3; attempt++) {
        disconnect();
        if (attempt < 2) yield* Queue.take(contacted);
      }
      test.publish(released("openai", "released-later"));
      expect(yield* Queue.take(logs)).toMatch(/^Info: Model catalog check incomplete/);
      yield* TestClock.adjust("4 hours");
      yield* Queue.take(changes);
      expect(yield* Queue.size(logs)).toBe(0);
      expect(yield* test.listed()).toContain("released-later");
    }).pipe(Effect.provide(test.context));
  }).pipe(Effect.scoped),
);

it.effect("tells every window about refreshes by a user or agent, login and logout", () =>
  Effect.gen(function* () {
    const test = yield* fixture({});
    yield* Effect.gen(function* () {
      const windows = [yield* test.openWindow(1), yield* test.openWindow(2)];
      const announced = Effect.forEach(windows, (window) => Queue.take(window));

      test.publish(released("openai", "released-first"));
      yield* modelHandlers["models.refresh"]();
      yield* announced;
      expect(yield* test.listed()).toContain("released-first");

      test.publish(released("openai", "released-second"));
      // The agent command settings.providers.refresh makes this call.
      yield* listIntegrationModels("pi", true);
      yield* announced;
      expect(yield* test.listed()).toContain("released-second");

      test.piDev.respond = async () => Response.json(null);
      yield* modelHandlers["models.refresh"]().pipe(Effect.flip);
      yield* announced;

      // A new account's models arrive without anyone pressing Refresh.
      test.publish(released("anthropic", "released-for-anthropic"));
      yield* runCatalogWorker().pipe(Effect.forkScoped);
      yield* authenticateProvider(undefined, "anthropic", "login", {
        authType: "api_key",
        interaction: { request: async () => "fixture-anthropic-key", notify: () => undefined },
      });
      yield* announced;
      yield* announced;
      expect(test.requests.filter((provider) => provider === "anthropic")).toHaveLength(1);
      const added = (yield* modelHandlers["models.list"]()).models.find(
        (model) => model.id === "released-for-anthropic",
      );
      expect(added).toMatchObject({ authenticated: true, available: true });

      yield* authenticateProvider(undefined, "anthropic", "logout");
      yield* announced;
      expect(yield* Effect.forEach(windows, (window) => Queue.size(window))).toEqual([0, 0]);
    }).pipe(Effect.provide(test.context));
  }).pipe(Effect.scoped),
);

it.effect("shows models Pi's CLI downloaded, in windows and open sessions, without a restart", () =>
  Effect.gen(function* () {
    const test = yield* fixture({});
    yield* Effect.gen(function* () {
      const changes = yield* test.openWindow(1);
      yield* runCatalogWorker().pipe(Effect.forkScoped);
      yield* Queue.take(changes);
      const composer = yield* test.openSession();
      expect(yield* test.listed()).not.toContain("released-in-cli");
      const before = test.requests.length;

      yield* test.save("models-store.json", {
        openai: {
          models: [released("openai", "released-in-cli")],
          checkedAt: Date.now(),
          lastModified: Date.parse(lastModified),
        },
      });
      expect(yield* test.listed()).toContain("released-in-cli");
      yield* Queue.take(changes);
      expect(yield* composer()).toContain("released-in-cli");

      yield* test.save("models.json", {
        providers: {
          local: {
            baseUrl: "http://127.0.0.1:1/v1",
            api: "openai-completions",
            apiKey: "fixture",
            models: [{ id: "added-by-hand" }],
          },
        },
      });
      expect(yield* test.listed()).toContain("added-by-hand");
      yield* Queue.take(changes);
      expect(yield* composer()).toContain("added-by-hand");
      expect(test.requests).toHaveLength(before);
    }).pipe(Effect.provide(test.context));
  }).pipe(Effect.scoped),
);

it.effect("announces the providers that finished before a refresh was canceled", () =>
  Effect.gen(function* () {
    const test = yield* fixture({
      files: {
        "auth.json": {
          openai: { type: "api_key", key: "fixture-key" },
          anthropic: { type: "api_key", key: "fixture-anthropic-key" },
        },
      },
    });
    yield* Effect.gen(function* () {
      const changes = yield* test.openWindow(1);
      const composer = yield* test.openSession();
      yield* runCatalogWorker().pipe(Effect.forkScoped);
      yield* Queue.take(changes);
      test.piDev.respond = (provider, signal) =>
        provider === "openai"
          ? Promise.resolve(
              Response.json([released("openai", "released-before-cancel")], {
                headers: { "last-modified": lastModified },
              }),
            )
          : new Promise((_resolve, reject) =>
              signal?.addEventListener("abort", () => reject(signal.reason), { once: true }),
            );
      const refresh = yield* modelHandlers["models.refresh"]().pipe(Effect.forkScoped);
      yield* Effect.promise(() =>
        vi.waitFor(async () =>
          expect(await readFile(join(test.agentDir, "models-store.json"), "utf8")).toContain(
            "released-before-cancel",
          ),
        ),
      );
      yield* Fiber.interrupt(refresh);
      yield* Effect.promise(() =>
        vi.waitFor(async () =>
          expect(await Effect.runPromise(composer())).toContain("released-before-cancel"),
        ),
      );
      yield* Queue.take(changes);
      expect(yield* test.listed()).toContain("released-before-cancel");
    }).pipe(Effect.provide(test.context));
  }).pipe(Effect.scoped),
);

it.effect("carries models Cake had already downloaded over to Pi's shared file", () =>
  Effect.gen(function* () {
    const test = yield* fixture({
      files: {
        "models-store.json": undefined,
        "models-cache.json": {
          openai: {
            models: [released("openai", "downloaded-by-older-cake")],
            checkedAt: Date.now(),
            lastModified: Date.parse(lastModified),
          },
        },
      },
    });
    expect(yield* test.listed().pipe(Effect.provide(test.context))).toContain(
      "downloaded-by-older-cake",
    );
    expect(test.requests).toEqual([]);
  }).pipe(Effect.scoped),
);

it.live("starts checking on its own when the backend starts", () =>
  Effect.gen(function* () {
    const test = yield* fixture({});
    const windowOpen = yield* Deferred.make<void>();
    test.piDev.respond = async () => {
      await Effect.runPromise(Deferred.await(windowOpen));
      return Response.json([released("openai", "released-overnight")], {
        headers: { "last-modified": lastModified },
      });
    };
    const home = join(test.agentDir, "..", "home");
    const paths = resolveCakePaths({ env: { CAKE_HOME: home }, piAgentDirectory: test.agentDir });
    // Startup must finish although pi.dev has not answered yet.
    const backend = yield* Layer.build(
      makeBackendLive({ paths, homeDirectory: home }, () => Layer.empty),
    );
    yield* Effect.gen(function* () {
      const changes = yield* test.openWindow(1);
      yield* Deferred.succeed(windowOpen, undefined);
      yield* Queue.take(changes);
      expect(yield* test.listed()).toContain("released-overnight");
    }).pipe(Effect.provide(backend));
  }).pipe(Effect.scoped),
);
