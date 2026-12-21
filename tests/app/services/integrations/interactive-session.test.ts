import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, FileSystem, Layer, Option, Queue, Stream } from "effect";
import { expect, vi } from "vitest";
import type { CakeEvent } from "../../../../src/contracts/application/cake-rpc-contract";
import type { UiPart } from "../../../../src/contracts/conversations/session-contract";
import type { JsonObject } from "../../../../src/contracts/serialization/json-contract";
import { collectGarbage } from "../../../../src/domain/artifacts/artifactGarbageCollection";
import type {
  CakeIntegration,
  IntegrationSnapshot,
  IntegrationTool,
} from "../../../../src/integration-sdk";
import { IntegrationSessionsLive } from "../../../../src/layers/IntegrationSessions";
import { makeProjectSessionRuntimeHostLive } from "../../../../src/layers/ProjectSessionRuntimeHostLive";
import { ArtifactProjection } from "../../../../src/services/artifacts/ArtifactProjection";
import { makeArtifactProjectionLive } from "../../../../src/services/artifacts/ArtifactProjectionLive";
import { ClientConnectionsLive } from "../../../../src/services/clients/ClientConnections";
import { ClientEvents } from "../../../../src/services/clients/ClientEvents";
import { ClientEventsLive } from "../../../../src/services/clients/ClientEventsLive";
import {
  CakeSessionRuntimes,
  type CakeSessionRuntimeAcquireOptions,
} from "../../../../src/services/integrations/CakeSessionRuntimes";
import { forkOriginal } from "../../../../src/services/integrations/history-sources";
import {
  IntegrationRegistry,
  makeIntegrationRegistry,
} from "../../../../src/services/integrations/IntegrationRegistry";
import { ProjectSessionRuntimeHost } from "../../../../src/services/pi/ProjectSessionRuntimeHost";
import { PiModels } from "../../../../src/services/pi/PiModels";
import * as sidecar from "../../../../src/services/pi/runtime/sidecar-runtime";
import { ProjectSessionConfiguration } from "../../../../src/services/project-sessions/ProjectSessionConfiguration";
import {
  RendererRequestCoordinator,
  RendererRequestCoordinatorLive,
} from "../../../../src/services/renderer-requests/RendererRequestCoordinator";
import { ArtifactStorage } from "../../../../src/services/storage/ArtifactStorage";
import { makeArtifactStorageLive } from "../../../../src/services/storage/ArtifactStorageLive";
import { makeMessageBoardStorageLive } from "../../../../src/services/storage/MessageBoardStorageLive";
import { ReviewStorage } from "../../../../src/services/storage/ReviewStorage";
import { SessionBindingStorage } from "../../../../src/services/storage/SessionBindingStorage";
import { SessionCardStorage } from "../../../../src/services/storage/SessionCardStorage";
import { recoveryRecordFileName } from "../../../../src/services/storage/internal/recoveryRecordFiles";
import { RenderedWidgetCapture } from "../../../../src/services/widgets/RenderedWidgetCapture";
import { makeWidgetBrowserOutputsLive } from "../../../../src/services/widgets/WidgetBrowserOutputsLive";
import { WidgetPackages } from "../../../../src/services/widgets/WidgetPackages";
import { RenderedWidgetCaptureError } from "../../../../src/contracts/widgets/rendered-widget-capture-errors";
import interactive, { pixel } from "../../../fixtures/interactive-integration";
import { fakeApplicationState } from "../../../helpers/fakes/applicationState";
import { fakeCakeSessionRuntimes } from "../../../helpers/fakes/cakeSessionRuntimes";
import { fakeSessionArchiveStorage } from "../../../helpers/fakes/sessionArchiveStorage";
import { fakeSessionFamilyStorage } from "../../../helpers/fakes/sessionFamilyStorage";
import { defaultApplicationState } from "../../../../src/contracts/application/application-data";
import { makeIntegrationStorageLive } from "../../helpers/integrationStorage";
import { makeRuntimeRecoveryStorageTestLayer, options } from "../../helpers/piRuntimeFixture";

// Every way Cake can run a Pi model for a widget. The test fails if any is reached.
vi.mock("../../../../src/services/pi/runtime/sidecar-runtime", () => {
  const model = (name: string) =>
    vi.fn(async () => {
      throw new Error(`A Pi model ran: ${name}`);
    });
  return {
    runInlineWidgetGeneration: model("generation"),
    runInlineWidgetRepair: model("repair"),
    runInlineWidgetVisualReview: model("review"),
  };
});
const noPi = () => {
  for (const run of [
    sidecar.runInlineWidgetGeneration,
    sidecar.runInlineWidgetRepair,
    sidecar.runInlineWidgetVisualReview,
  ])
    expect(run).not.toHaveBeenCalled();
};

const platform = Layer.merge(NodeFileSystem.layer, NodePath.layer);
const sessionId = "10000000-0000-4000-8000-00000000000a";
const connection = 7;
type ToolPart = Extract<UiPart, { kind: "tool" }>;

/** One backend process over `root`. Running it again over the same root is a restart. Only
 * the screenshot itself is faked: source is really compiled, and artifacts, cards and
 * questions go through the production services. */
const backend = (
  root: string,
  plugin: CakeIntegration = interactive,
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
    ClientConnectionsLive,
    ClientEventsLive,
    makeRuntimeRecoveryStorageTestLayer(),
    makeArtifactStorageLive(join(root, "artifacts")),
    makeMessageBoardStorageLive(join(root, "artifacts")),
    makeArtifactProjectionLive(join(root, "cache")),
    makeWidgetBrowserOutputsLive(join(root, "artifacts", "browser-outputs")),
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
const attachments = vi.fn(async () => ({ attached: true }));
const openSessionWith = Effect.fn("Test.openSession")(function* (
  hooks: Pick<CakeSessionRuntimeAcquireOptions, "onTurnSettled"> = {},
) {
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
    initialConfiguration: {
      integration: interactive.id,
      provider: "fixture",
      modelId: "fixture-model",
      thinkingLevel: "off",
      fastMode: false,
    },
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
    response: { cancelled: boolean; value?: { region: string } },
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
  return { handle, coordinator, events, nextQuestion, rows, send, ask, call, respond };
});
const openSession = openSessionWith();

const temporaryRoot = Effect.gen(function* () {
  return yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
}).pipe(Effect.provide(platform));
/** Runs one backend lifetime. A second call over the same root is a restarted Cake. */
const inBackend = <A, E, R>(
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

it.effect("asks a question on its own tool row and keeps the answer after a restart", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const before = yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openSession;
        const updates = yield* Queue.unbounded<ToolPart>();
        yield* session.handle.updates.pipe(
          Stream.runForEach((update) =>
            update._tag === "Event" &&
            update.event.type === "part-updated" &&
            update.event.part.kind === "tool"
              ? Queue.offer(updates, update.event.part)
              : Effect.void,
          ),
          Effect.forkScoped,
        );
        const settled = yield* session.send("Ask me where to deploy");
        const asked = yield* session.nextQuestion;
        // The row was already on screen when Cake saved the question, so it changes live.
        let row = yield* Queue.take(updates);
        while (!row.interview) row = yield* Queue.take(updates);
        expect(row).toMatchObject({
          id: asked.record.id,
          state: "running",
          interview: { sessionId, request: { title: "Where should this deploy?" } },
        });
        yield* session.respond(asked, { cancelled: false, value: { region: "eu-west" } });
        expect(yield* Fiber.join(settled)).toMatchObject({ outcome: "complete" });
        return yield* session.rows;
      }),
      root,
    );
    expect(before).toEqual([
      expect.objectContaining({
        state: "success",
        interviewResult: {
          interviewId: before[0]?.id,
          cancelled: false,
          value: { region: "eu-west" },
        },
      }),
    ]);
    expect(
      yield* inBackend(
        Effect.flatMap(openSession, ({ rows }) => rows),
        root,
      ),
    ).toEqual(before);
    noPi();
  }),
);

it.effect("tells the agent about a skipped question and shows it as skipped", () =>
  Effect.gen(function* () {
    yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openSession;
        const settled = yield* session.send("Ask me where to deploy");
        const asked = yield* session.nextQuestion;
        yield* session.respond(asked, { cancelled: true });
        expect(yield* Fiber.join(settled)).toMatchObject({ outcome: "complete" });
        expect((yield* session.rows)[0]?.interviewResult).toEqual({
          interviewId: asked.record.id,
          cancelled: true,
        });
        expect((yield* session.handle.snapshot()).parts.at(-1)).toMatchObject({
          text: "You skipped the question.",
        });
      }),
      yield* temporaryRoot,
    );
  }),
);

/** The same agent, except that Stop never aborts the tool call it is waiting on. */
const forgetful: CakeIntegration = {
  ...interactive,
  open: (request) =>
    interactive.open({
      ...request,
      host: {
        resources: () => request.host.resources(),
        tools: request.host.tools?.map((tool): IntegrationTool => ({
          ...tool,
          call: (input, { callId }) => tool.call(input, { callId }),
        })),
      },
    }),
};
it.effect.each([
  { name: "aborts its tool call", plugin: interactive },
  { name: "forgets its tool call", plugin: forgetful },
])("Stop closes an open question when the agent $name", ({ plugin }) =>
  Effect.gen(function* () {
    yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openSession;
        const settled = yield* session.send("Ask me where to deploy");
        const asked = yield* session.nextQuestion;
        expect(yield* session.coordinator.pendingUserInputs()).toHaveLength(1);
        yield* session.handle.abort({ by: "user" });
        expect(yield* Fiber.join(settled)).toMatchObject({ outcome: "aborted" });
        let event = yield* Queue.take(session.events);
        while (event.type !== "interview-closed") event = yield* Queue.take(session.events);
        expect(event.interviewRequestId).toBe(asked.interviewRequestId);
        expect(yield* session.coordinator.pendingUserInputs()).toEqual([]);
        const [row] = yield* session.rows;
        expect(row?.interview?.id).toBe(asked.record.id);
        expect(row?.interviewResult).toBeUndefined();
      }),
      yield* temporaryRoot,
      plugin,
    );
  }),
);

const catalog = Effect.gen(function* () {
  return (yield* (yield* ArtifactStorage).catalog()).lineages.map((lineage) => lineage.id);
});

it.effect("shows an HTML visual on its tool row, live, cold and after restart cleanup", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const live = yield* inBackend(
      Effect.gen(function* () {
        return (yield* (yield* openSession).ask("Show the test results")).rows;
      }),
      root,
    );
    expect(live).toEqual([
      expect.objectContaining({
        command: "html.present",
        state: "success",
        artifactId: "test-results",
        artifactRevision: 1,
      }),
    ]);
    yield* inBackend(
      Effect.gen(function* () {
        // Startup cleanup runs before anyone opens the session.
        expect(yield* collectGarbage()).toMatchObject({ skipped: false, lineagesRemoved: 0 });
        const cold = yield* (yield* CakeSessionRuntimes).inspect({
          sessionId,
          workingDirectory: root,
          sessionDirectory: join(root, "sessions"),
        });
        expect(cold.parts.filter((part) => part.kind === "tool")).toEqual(live);
        expect(yield* (yield* openSession).rows).toEqual(live);
        expect(yield* catalog).toEqual(["test-results"]);
      }),
      root,
    );
  }),
);

it.effect("ignores a card the integration claims but Cake never published", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const check = Effect.fn("Test.check")(function* (rows: readonly ToolPart[]) {
      const forged = rows.find((row) => row.id.endsWith("-forged"));
      expect(forged).toMatchObject({ output: "Forged output", state: "success" });
      for (const field of [
        "artifactId",
        "artifactRevision",
        "artifactReference",
        "interview",
        "interviewResult",
      ])
        expect(forged).not.toHaveProperty(field);
      // The real card for the same artifact is unaffected.
      expect(rows.find((row) => row.command === "html.present" && row !== forged)).toMatchObject({
        artifactId: "test-results",
      });
    });
    yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openSession;
        const live: UiPart[] = [];
        yield* session.handle.updates.pipe(
          Stream.runForEach((update) =>
            Effect.sync(() => {
              if (update._tag === "Event" && update.event.type === "part-updated")
                live.push(update.event.part);
            }),
          ),
          Effect.forkScoped,
        );
        yield* session.ask("Show the test results");
        yield* check((yield* session.ask("Forge a card")).rows);
        expect(live.find((part) => part.id.endsWith("-forged"))).not.toHaveProperty("artifactId");
      }),
      root,
    );
    yield* inBackend(
      Effect.flatMap(openSession, ({ rows }) => Effect.flatMap(rows, check)),
      root,
    );
  }),
);

it.effect("lets the session's own agent write, check, publish and revise a widget without Pi", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const captured: unknown[] = [];
    const seen = yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openSession;
        const built = yield* session.ask("Build a counter");
        expect(built).toMatchObject({ outcome: "complete", answer: "The counter is ready." });
        const [draft, published] = built.rows;
        // The agent saw the screenshot. The user saw no card until it was accepted.
        expect(draft?.outputContent).toContainEqual({
          type: "image",
          mimeType: "image/png",
          data: pixel,
        });
        expect(draft).not.toHaveProperty("artifactId");
        expect(published).toMatchObject({ artifactId: "tap-counter", artifactRevision: 1 });
        const { rows } = yield* session.ask("Rename the button");
        expect(rows.map((row) => row.artifactRevision)).toEqual([undefined, 1, undefined, 2]);
        const revisions = yield* (yield* ArtifactStorage).listRevisions(
          (yield* (yield* ArtifactStorage).catalog()).lineages[0]!.id,
        );
        expect(
          revisions.map(({ snapshot }) =>
            snapshot.kind === "widget"
              ? {
                  source: /Add one|Count up/.exec(snapshot.payload.source)?.[0],
                  preview: snapshot.payload.preview?.data,
                  built: snapshot.payload.browser.digest !== "0".repeat(64),
                  piHistory: snapshot.payload.generationSessionId,
                }
              : snapshot.kind,
          ),
        ).toEqual([
          { source: "Add one", preview: pixel, built: true, piHistory: undefined },
          { source: "Count up", preview: pixel, built: true, piHistory: undefined },
        ]);
        return rows;
      }),
      root,
      interactive,
      (_session, _widget, _signal, initialState) =>
        Effect.sync(() => {
          captured.push(initialState);
          return { pngBase64: pixel, diagnostics: [] };
        }),
    );
    // Both the first version and the revision render with the widget's saved data.
    expect(captured).toEqual([{ count: 3 }, { count: 3 }]);
    yield* inBackend(
      Effect.gen(function* () {
        yield* collectGarbage();
        expect(yield* catalog).toEqual(["tap-counter"]);
        expect(yield* (yield* openSession).rows).toEqual(seen);
      }),
      root,
    );
    noPi();
  }),
);

it.effect("publishes nothing when the agent's widget fails to render", () =>
  Effect.gen(function* () {
    yield* inBackend(
      Effect.gen(function* () {
        const built = yield* (yield* openSession).ask("Build a counter");
        expect(built.outcome).toBe("failed");
        expect(built.rows).toEqual([
          expect.objectContaining({
            state: "error",
            output: expect.stringContaining("count is not defined"),
          }),
        ]);
        expect(yield* catalog).toEqual([]);
        noPi();
      }),
      yield* temporaryRoot,
      interactive,
      () =>
        Effect.fail(
          new RenderedWidgetCaptureError({ kind: "widget", message: "count is not defined" }),
        ),
    );
  }),
);

it.effect("shows images from the agent's own tools and suggests its slash commands", () =>
  Effect.gen(function* () {
    yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openSession;
        const { rows } = yield* session.ask("Show a picture");
        expect(rows[0]?.outputContent).toEqual([
          { type: "text", text: "One photo" },
          { type: "image", mimeType: "image/png", data: pixel },
        ]);
        const { commands } = yield* session.handle.snapshot();
        expect(
          commands.map(({ name, source, argumentHint }) => [name, source, argumentHint]),
        ).toEqual([
          ["review", "extension", "[path]"],
          ["compact", "extension", undefined],
          ["release-notes", "skill", undefined],
        ]);
        expect(yield* session.ask("/review src")).toMatchObject({ answer: "Ran /review src" });
      }),
      yield* temporaryRoot,
    );
  }),
);

it.effect("gives an integration session the widget operations a Pi session has", () =>
  Effect.gen(function* () {
    yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openSession;
        yield* session.ask("Build a counter");
        yield* session.ask("Rename the button");
        const lineageId = "tap-counter";
        const call = session.call;

        expect((yield* call("artifacts.state.read", { lineageId })).result).toMatchObject({
          version: 1,
          value: { count: 3 },
        });
        const saved = yield* call("artifacts.state.replace", {
          lineageId,
          expectedVersion: 1,
          value: { count: 9 },
        });
        expect(saved.result).toMatchObject({ version: 2 });
        expect((yield* call("artifacts.history", { lineageId })).result.revisions).toHaveLength(2);

        // Each of these publishes a card on its own call.
        const shown = yield* call("artifacts.present", {
          reference: "cake://artifact/tap-counter@r1",
        });
        expect(shown.row).toMatchObject({
          artifactId: lineageId,
          artifactRevision: 1,
          artifactReference: "cake://artifact/tap-counter@r1",
        });
        const restored = yield* call("artifacts.restore", {
          lineageId,
          sourceRevision: 1,
          expectedRevision: 2,
        });
        expect(restored.row).toMatchObject({ artifactId: lineageId, artifactRevision: 3 });
        const copy = yield* call("widgets.instantiate", {
          id: "second-counter",
          title: "Second counter",
          reference: "cake://artifact/tap-counter@r3",
          initialState: { count: 0 },
          fallback: { markdown: "Another counter." },
        });
        expect(copy.row).toMatchObject({ artifactId: "second-counter", artifactRevision: 1 });
        const note = yield* call("artifacts.create", {
          artifact: { id: "notes", kind: "markdown", markdown: "One" },
        });
        expect(note.row).toMatchObject({ artifactId: "notes", artifactRevision: 1 });
        const edited = yield* call("artifacts.update", {
          lineageId: "notes",
          expectedRevision: 1,
          edits: [{ oldText: "One", newText: "Two" }],
        });
        expect(edited.row).toMatchObject({ artifactId: "notes", artifactRevision: 2 });

        const attached = yield* call("widgets.attach", {
          id: "counter-tab",
          lineageId,
          slot: "tab",
          target: { kind: "session", sessionId },
        });
        expect(attached.result).toEqual({ attached: true });
        expect(attachments).toHaveBeenCalledWith(
          "widgets.attach",
          expect.objectContaining({ lineageId }),
          expect.any(AbortSignal),
          undefined,
          undefined,
        );

        // Revision instructions are how Pi's specialist is asked. They must not reach it.
        const instructed = yield* call("artifacts.replace", {
          lineageId,
          expectedRevision: 3,
          instructions: "Make it blue",
        });
        expect(instructed.row?.state).toBe("error");
        expect(instructed.result).toContain("Invalid artifacts.replace input");
        noPi();
      }),
      yield* temporaryRoot,
    );
  }),
);

it.effect("instantiates a project skill's widget template from an integration session", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    const skill = join(root, ".agents", "skills", "board");
    yield* Effect.promise(async () => {
      await mkdir(skill, { recursive: true });
      await writeFile(join(skill, "SKILL.md"), "---\nname: board\ndescription: A board\n---\n");
      await writeFile(
        join(skill, "widget.json"),
        JSON.stringify({ language: "html", source: "board.html" }),
      );
      await writeFile(
        join(skill, "board.html"),
        "<!doctype html><html><body><h1>Board</h1></body></html>",
      );
    });
    yield* inBackend(
      Effect.gen(function* () {
        const session = yield* openSession;
        const instance = (template: string) => ({
          id: "my-board",
          title: "My board",
          template,
          initialState: { notes: [] },
          fallback: { markdown: "A board." },
        });
        const missing = yield* session.call("widgets.instantiate", instance("absent"));
        expect(missing.result).toContain("is not loaded in this session");
        const made = yield* session.call("widgets.instantiate", instance("board"));
        expect(made.row).toMatchObject({ artifactId: "my-board", artifactRevision: 1 });
        noPi();
      }),
      root,
    );
  }),
);

const nativeFile = (directory: string, ref: string) =>
  join(
    directory,
    ".cake-interactive-fixture",
    `${createHash("sha256").update(ref).digest("hex")}.json`,
  );
/** Pages of one turn each, newest first. The cursor is the number of parts still older. */
function pageOf(snapshot: IntegrationSnapshot, end = snapshot.parts?.length ?? 0) {
  const parts = snapshot.parts?.slice(0, end) ?? [];
  const start = parts.findLastIndex((part) => part.kind === "text" && part.role === "user");
  return {
    ...snapshot,
    parts: parts.slice(Math.max(start, 0)),
    ...(start > 0 ? { cursor: String(start) } : null),
  };
}
/** Adds branching, and history in pages. A copy keeps every row up to the chosen message. */
async function branch(directory: string, ref: string, messageId: string) {
  const { parts, ...rest } = JSON.parse(await readFile(nativeFile(directory, ref), "utf8"));
  const nativeRef = `${ref}-fork`;
  const end = parts.findIndex((part: { id: string }) => part.id === messageId);
  await writeFile(
    nativeFile(directory, nativeRef),
    JSON.stringify({ ...rest, parts: parts.slice(0, end + 1) }),
  );
  return { nativeRef };
}
const { inspect } = interactive.history!;
const forking: CakeIntegration = {
  ...interactive,
  capabilities: { ...interactive.capabilities, fork: true },
  history: {
    async inspect(binding, directory) {
      const snapshot = await inspect(binding, directory);
      return snapshot && pageOf(snapshot);
    },
    async page(binding, directory, cursor) {
      return pageOf((await inspect(binding, directory))!, Number(cursor));
    },
    fork: ({ nativeRef }, directory, { messageId }) => branch(directory, nativeRef, messageId),
  },
  async open(request) {
    const session = await interactive.open(request);
    return {
      ...session,
      snapshot: async () => pageOf(await session.snapshot()),
      history: async (cursor) => pageOf(await session.snapshot(), Number(cursor)),
      fork: (messageId) => branch(request.workingDirectory, request.nativeRef, messageId),
    };
  },
};
it.effect.each([{ source: "open" }, { source: "closed" }])(
  "forks a session that is $source with only the cards shown by then, across pages of history",
  ({ source }) =>
    Effect.gen(function* () {
      const root = yield* temporaryRoot;
      yield* inBackend(
        Effect.gen(function* () {
          const session = yield* openSession;
          const { rows } = yield* session.ask("Show the test results");
          const forkedAt = (yield* session.handle.snapshot()).parts.at(-1)!.id;
          // Two later turns, so that the forked message is two pages back.
          yield* session.ask("Build a counter");
          yield* session.ask("Rename the button");
          expect((yield* session.handle.snapshot()).parts.map((part) => part.id)).not.toContain(
            forkedAt,
          );
          const location = { workingDirectory: root, sessionDirectory: join(root, "sessions") };
          const fork =
            source === "open"
              ? yield* session.handle.fork(forkedAt, "Branch")
              : yield* forkOriginal(
                  { sessionId, ...location },
                  { messageId: forkedAt, title: "Branch", destinationWorkingDirectory: root },
                );
          expect(fork.artifactPointers.map((pointer) => pointer.lineageId)).toEqual([
            "test-results",
          ]);
          const saved = yield* (yield* SessionCardStorage).get(fork.sessionId);
          expect(saved.map((card) => card.callId)).toEqual(rows.map((row) => row.id));
          const cold = yield* (yield* CakeSessionRuntimes).inspect({
            sessionId: fork.sessionId,
            ...location,
          });
          expect(cold.parts.filter((part) => part.kind === "tool")).toEqual(rows);
        }),
        root,
        forking,
      );
    }),
);

it.effect("opens and previews a conversation whose card record is damaged, and says so", () =>
  Effect.gen(function* () {
    const root = yield* temporaryRoot;
    yield* inBackend(
      Effect.flatMap(openSession, ({ ask }) => ask("Show the test results")),
      root,
    );
    const file = join(root, "state", "session-cards", recoveryRecordFileName(sessionId));
    const damaged = (yield* Effect.promise(() => readFile(file, "utf8"))).slice(0, -20);
    yield* Effect.promise(() => writeFile(file, damaged));
    const warning = expect.objectContaining({
      kind: "notice",
      tone: "warning",
      title: "Questions, visuals and widgets are missing",
      detail: expect.stringContaining(file),
    });
    yield* inBackend(
      Effect.gen(function* () {
        const cold = yield* (yield* CakeSessionRuntimes).inspect({
          sessionId,
          workingDirectory: root,
          sessionDirectory: join(root, "sessions"),
        });
        expect(cold.parts.at(-1)).toEqual(warning);
        expect(cold.parts).toHaveLength(4);
        const session = yield* openSession;
        const opened = (yield* session.handle.snapshot()).parts;
        expect(opened).toEqual(cold.parts);
        expect(opened.find((part) => part.kind === "tool")).not.toHaveProperty("artifactId");
        // New cards still work while the conversation is open, below a warning that stays put.
        const { rows } = yield* session.ask("Build a counter");
        expect(rows.at(-1)).toMatchObject({ artifactId: "tap-counter" });
        expect((yield* session.handle.snapshot()).parts[3]).toEqual(warning);
        // Cleanup refuses to run past the damage, which is left as it was found.
        yield* Effect.flip(collectGarbage());
        expect((yield* catalog).toSorted()).toEqual(["tap-counter", "test-results"]);
        expect(yield* Effect.promise(() => readFile(file, "utf8"))).toBe(damaged);
      }),
      root,
    );
  }),
);

it.effect.each([{ prompt: "Ask, then time out" }, { prompt: "Ask with execute, then time out" }])(
  "closes a question when its turn ends without waiting for it: $prompt",
  ({ prompt }) =>
    Effect.gen(function* () {
      yield* inBackend(
        Effect.gen(function* () {
          const session = yield* openSession;
          const settled = yield* session.send(prompt);
          const asked = yield* session.nextQuestion;
          expect(yield* Fiber.join(settled)).toMatchObject({ outcome: "failed" });
          let event = yield* Queue.take(session.events);
          while (event.type !== "interview-closed") event = yield* Queue.take(session.events);
          expect(event.interviewRequestId).toBe(asked.interviewRequestId);
          expect(yield* session.coordinator.pendingUserInputs()).toEqual([]);
          // A click that was already on its way is refused, so the user is not told it was sent.
          yield* Effect.flip(
            session.respond(asked, { cancelled: false, value: { region: "eu-west" } }),
          );
        }),
        yield* temporaryRoot,
      );
    }),
);

it.effect("closes the question at once, even while Cake is busy settling an earlier turn", () =>
  Effect.gen(function* () {
    yield* inBackend(
      Effect.gen(function* () {
        const reached = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const session = yield* openSessionWith({
          onTurnSettled: () =>
            Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(release))),
        });
        yield* session.send("Hello");
        yield* Deferred.await(reached);
        yield* session.handle.prompt("Ask with execute, then time out");
        yield* session.nextQuestion;
        let event = yield* Queue.take(session.events);
        while (event.type !== "interview-closed") event = yield* Queue.take(session.events);
        expect(yield* session.coordinator.pendingUserInputs()).toEqual([]);
        yield* Deferred.succeed(release, undefined);
      }),
      yield* temporaryRoot,
    );
  }),
);
