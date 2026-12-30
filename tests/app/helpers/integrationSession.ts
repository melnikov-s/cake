import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { Deferred, Effect, Fiber, FileSystem, Layer, Option, Queue, Stream } from "effect";
import { vi } from "vitest";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import type { CakeEvent } from "../../../src/contracts/application/cake-rpc-contract";
import type {
  ChatConfiguration,
  UiPart,
} from "../../../src/contracts/conversations/session-contract";
import type { JsonObject, JsonValue } from "../../../src/contracts/serialization/json-contract";
import type { CakeIntegration } from "../../../src/integration-sdk";
import { IntegrationSessionsLive } from "../../../src/layers/IntegrationSessions";
import { makeProjectSessionRuntimeHostLive } from "../../../src/layers/ProjectSessionRuntimeHostLive";
import { ArtifactProjection } from "../../../src/services/artifacts/ArtifactProjection";
import { makeArtifactProjectionLive } from "../../../src/services/artifacts/ArtifactProjectionLive";
import { ConnectedClientsLive } from "../../helpers/connectedClients";
import { ClientEvents } from "../../../src/services/clients/ClientEvents";
import { ClientEventsLive } from "../../../src/services/clients/ClientEventsLive";
import {
  CakeSessionRuntimes,
  type CakeSessionRuntimeAcquireOptions,
} from "../../../src/services/integrations/CakeSessionRuntimes";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../src/services/integrations/IntegrationRegistry";
import { PiModels } from "../../../src/services/pi/PiModels";
import { ProjectSessionRuntimeHost } from "../../../src/services/pi/ProjectSessionRuntimeHost";
import { ProjectSessionConfiguration } from "../../../src/services/project-sessions/ProjectSessionConfiguration";
import {
  RendererRequestCoordinator,
  RendererRequestCoordinatorLive,
} from "../../../src/services/renderer-requests/RendererRequestCoordinator";
import { makeArtifactStorageLive } from "../../../src/services/storage/ArtifactStorageLive";
import { makeMessageBoardStorageLive } from "../../../src/services/storage/MessageBoardStorageLive";
import { ReviewStorage } from "../../../src/services/storage/ReviewStorage";
import {
  makeRuntimeRecoveryStorageLive,
  RuntimeRecoveryStorage,
} from "../../../src/services/storage/RuntimeRecoveryStorage";
import { SessionBindingStorage } from "../../../src/services/storage/SessionBindingStorage";
import { RenderedWidgetCapture } from "../../../src/services/widgets/RenderedWidgetCapture";
import { makeWidgetBrowserOutputsLive } from "../../../src/services/widgets/WidgetBrowserOutputsLive";
import { WidgetPackages } from "../../../src/services/widgets/WidgetPackages";
import { makeWidgetTemplatesLive } from "../../../src/services/widgets/WidgetTemplatesLive";
import { pixel } from "../../fixtures/interactive-integration";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeCakeSessionRuntimes } from "../../helpers/fakes/cakeSessionRuntimes";
import { fakeSessionArchiveStorage } from "../../helpers/fakes/sessionArchiveStorage";
import { fakeSessionFamilyStorage } from "../../helpers/fakes/sessionFamilyStorage";
import { makeIntegrationStorageLive } from "./integrationStorage";
import { options } from "./piRuntimeFixture";
import { planLimitsTestLayer } from "./triggerTestLayer";

const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
export const sessionId = "10000000-0000-4000-8000-00000000000a";
const connection = 7;
export type ToolPart = Extract<UiPart, { kind: "tool" }>;

/** One backend process over `root`. Running it again over the same root is a restart. Only
 * the screenshot itself is faked: source is really compiled, and artifacts, cards and
 * questions go through the production services. */
const backend = (
  root: string,
  plugin: CakeIntegration,
  capture: RenderedWidgetCapture["Service"]["capture"] = () =>
    Effect.succeed({ pngBase64: pixel, diagnostics: ["widget=560x480"] }),
) => {
  const piModel = Effect.die(new Error("A Pi model was looked up"));
  const registry = makeIntegrationRegistry({
    id: "pi",
    name: "Pi",
    async open() {
      throw new Error("Do not open Pi");
    },
  });
  const storage = makeIntegrationStorageLive(join(root, "state"));
  const base = Layer.mergeAll(
    storage,
    ConnectedClientsLive,
    ClientEventsLive,
    makeRuntimeRecoveryStorageLive(join(root, "state")),
    makeArtifactStorageLive(join(root, "artifacts")),
    makeMessageBoardStorageLive(join(root, "artifacts")),
    makeArtifactProjectionLive(join(root, "cache")),
    makeWidgetBrowserOutputsLive(join(root, "artifacts", "browser-outputs")),
    planLimitsTestLayer(),
    fakeSessionFamilyStorage(),
    fakeSessionArchiveStorage(),
    fakeApplicationState({ snapshot: defaultApplicationState }),
    Layer.mock(PiModels, {
      list: () => piModel,
      complete: () => piModel,
      resolve: () => piModel,
    }),
    Layer.succeed(RenderedWidgetCapture, { preflight: () => Effect.void, capture }),
    Layer.mock(WidgetPackages, { directory: join(root, "widget-packages") }),
    makeWidgetTemplatesLive(join(root, "widget-templates")),
    Layer.mock(ReviewStorage, {
      agentSessionDirectory: (cwd, id, threadId) => join(cwd, id, threadId),
      reviewContextPath: (cwd, id) => join(cwd, `${id}.md`),
      discussionParentContextPath: (cwd, id, threadId) => join(cwd, id, `${threadId}.md`),
    }),
    Layer.succeed(ProjectSessionConfiguration, {
      agentDirectory: join(root, "agent"),
      sessionDirectory: join(root, "sessions"),
      resolvedSessionDirectory: join(root, "resolved"),
    }),
    Layer.succeed(IntegrationRegistry, registry),
  ).pipe(Layer.provideMerge(platform));
  const requests = RendererRequestCoordinatorLive.pipe(Layer.provideMerge(base));
  const host = makeProjectSessionRuntimeHostLive({
    agentDirectory: join(root, "agent"),
    sessionDirectory: join(root, "sessions"),
    widgetSessionDirectory: join(root, "widget-sessions"),
  }).pipe(Layer.provideMerge(requests));
  const native = fakeCakeSessionRuntimes({
    hasTranscript: () => Effect.succeed(false),
    durableArtifactReferences: () => Effect.succeed({ sessionIds: [], lineageIds: [] }),
  });
  const layer = IntegrationSessionsLive.pipe(Layer.provide(native), Layer.provideMerge(host));
  return Effect.gen(function* () {
    yield* registry.register(plugin);
    return yield* Layer.build(layer);
  });
};

/** What the renderer does: open the conversation, see its rows, and answer questions. */
export const attachments = vi.fn(async () => ({ attached: true }));
interface OpenOptions extends Pick<
  CakeSessionRuntimeAcquireOptions,
  "onTurnSettled" | "onTurnActivityChanged" | "onBackgroundLost" | "waitsForBackground"
> {
  readonly configuration: ChatConfiguration;
}
export const openIntegrationSession = Effect.fn("Test.openSession")(function* ({
  configuration,
  ...hooks
}: OpenOptions) {
  const root = join((yield* ProjectSessionConfiguration).agentDirectory, "..");
  const prepared = yield* (yield* ProjectSessionRuntimeHost).prepare(root, sessionId);
  yield* prepared.initialize;
  const coordinator = yield* RendererRequestCoordinator;
  yield* coordinator.bind({ _tag: "ProjectSession", sessionId }, connection);
  const events = yield* Queue.unbounded<CakeEvent>();
  const ready = yield* Queue.unbounded<void>();
  yield* (yield* ClientEvents).application(connection).pipe(
    Stream.runForEach((event) =>
      event.type === "renderer-events-ready"
        ? Queue.offer(ready, undefined)
        : Queue.offer(events, event),
    ),
    Effect.forkScoped,
  );
  yield* Queue.take(ready);
  const known = (yield* (yield* SessionBindingStorage).get(sessionId)) !== undefined;
  const { runtime, ...rest } = options({
    cwd: root,
    sessionId,
    sessionDir: join(root, "sessions"),
    agentDir: join(root, "agent"),
    newSession: !known,
    initialConfiguration: configuration,
  });
  const handle = yield* (yield* CakeSessionRuntimes).acquire({
    ...rest,
    ...hooks,
    runtime: {
      ...runtime,
      ...prepared.integrations,
      currentSessionControl: {
        readPolicy: async () => {
          throw new Error("No policy is needed");
        },
        resolved: () => false,
        resolveDeferredStandalone: async () => undefined,
        setResolved: async () => undefined,
        invokeAppControl: attachments,
      },
    },
  });
  const nextQuestion = Effect.gen(function* () {
    while (true) {
      const event = yield* Queue.take(events);
      if (event.type === "interview-requested") return event;
    }
  });
  const rows = handle
    .snapshot()
    .pipe(
      Effect.map(({ parts }) => parts.filter((part): part is ToolPart => part.kind === "tool")),
    );
  const send = Effect.fn("Test.send")(function* (text: string) {
    const listening = yield* Deferred.make<void>();
    const settled = yield* handle.lifecycle.pipe(
      Stream.tap(() => Deferred.succeed(listening, undefined)),
      Stream.filter((event) => event._tag === "TurnSettled"),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
      Effect.forkScoped,
    );
    yield* Deferred.await(listening);
    yield* handle.prompt(text);
    return settled;
  });
  /** Sends one message and returns the tool rows and the agent's answer. */
  const ask = Effect.fn("Test.ask")(function* (text: string) {
    const settled = yield* Fiber.join(yield* send(text));
    const { parts } = yield* handle.snapshot();
    const answer = parts.findLast((part) => part.kind === "text" && part.role === "assistant");
    return {
      outcome: settled.outcome,
      answer: answer?.kind === "text" ? answer.text : undefined,
      rows: yield* rows,
    };
  });
  const respond = (
    asked: Effect.Success<typeof nextQuestion>,
    response: { cancelled: boolean; value?: JsonValue },
  ) =>
    coordinator.respondInterview(connection, sessionId, {
      requestId: asked.requestId,
      interviewRequestId: asked.interviewRequestId,
      sessionId,
      ...response,
    });
  /** The agent makes one Cake call. Returns its result and the row that shows it. */
  const call = Effect.fn("Test.call")(function* (command: string, input: JsonObject) {
    const { outcome, answer, rows } = yield* ask(`Call ${JSON.stringify({ command, input })}`);
    return {
      row: rows.at(-1),
      result: outcome === "complete" ? JSON.parse(answer ?? "null") : answer,
    };
  });
  /** What Cake does with its restart journal when it starts. */
  const replay = Effect.gen(function* () {
    const record = yield* (yield* RuntimeRecoveryStorage).get(sessionId);
    if (record) yield* handle.recover(record.inputs, record.state === "stopped");
  });
  return { handle, coordinator, events, nextQuestion, rows, send, ask, call, respond, replay };
});

export const temporaryRoot = Effect.gen(function* () {
  return yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
}).pipe(Effect.provide(platform));
/** Runs one backend lifetime. A second call over the same root is a restarted Cake. */
export const inBackend = <A, E, R>(
  use: Effect.Effect<A, E, R>,
  ...configuration: Parameters<typeof backend>
) =>
  Effect.gen(function* () {
    // Projected files are read-only copies; remove them so the temporary directory can go.
    const cleaned = Effect.ensuring(
      use,
      Effect.flatMap(ArtifactProjection, (files) => files.cleanup({ retained: [] })).pipe(
        Effect.orDie,
      ),
    );
    return yield* cleaned.pipe(Effect.provide(yield* backend(...configuration)));
  }).pipe(Effect.scoped);
