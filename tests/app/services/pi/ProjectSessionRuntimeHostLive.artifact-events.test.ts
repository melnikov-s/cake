import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { Context, Effect, Exit, Layer, ManagedRuntime, Schema, Scope, Stream } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as artifactWorkflows from "../../../../src/domain/artifacts/artifactWorkflows";
import {
  ArtifactLineageId,
  ArtifactRevisionNumber,
} from "../../../../src/contracts/artifacts/artifact-lineage";
import type { CakeArtifactV1 } from "../../../../src/contracts/artifacts/artifact-contract";
import type { CakeEvent } from "../../../../src/contracts/application/cake-rpc-contract";
import { ArtifactProjection } from "../../../../src/services/artifacts/ArtifactProjection";
import { folderSkills } from "../../../../src/services/agent/runtime/agent-resources";
import { loadSkillWidgetTemplates } from "../../../../src/services/pi/runtime/skill-widget-templates";
import { CakeOperationRegistry } from "../../../../src/services/agent/runtime/cake-operation-registry";
import { createCakeArtifactOperations } from "../../../../src/domain/artifacts/cake-artifact-operations";
import { makeArtifactProjectionLive } from "../../../../src/services/artifacts/ArtifactProjectionLive";
import type {
  PreparedProjectSessionRuntime,
  ProjectSessionRuntimeIntegrations,
} from "../../../../src/services/pi/ProjectSessionRuntimeHost";
import { makeCakeSessionRuntimesLayer } from "../../../../src/services/pi/CakeSessionRuntimes";
import {
  CakeSessionRuntimes,
  type CakeSessionRuntimeAcquireOptions,
} from "../../../../src/services/integrations/CakeSessionRuntimes";
import type { CakeSessionRuntimeOptions } from "../../../../src/services/pi/runtime/cake-session-runtime";
import {
  fakeRuntime,
  makeRuntimeRecoveryStorageTestLayer,
  options,
} from "../../helpers/piRuntimeFixture";
import { ProjectSessionRuntimeHost } from "../../../../src/services/pi/ProjectSessionRuntimeHost";
import { makeProjectSessionRuntimeHostLive } from "../../../../src/layers/ProjectSessionRuntimeHostLive";
import { ArtifactStorage } from "../../../../src/services/storage/ArtifactStorage";
import { ArtifactRuntime } from "../../../../src/services/artifact-runtime/ArtifactRuntime";
import { makeMessageBoardStorageLive } from "../../../../src/services/storage/MessageBoardStorageLive";
import { makeArtifactStorageLive } from "../../../../src/services/storage/ArtifactStorageLive";
import { makeSessionArchiveStorageLive } from "../../../../src/services/storage/SessionArchiveStorageLive";
import { ReviewStorage } from "../../../../src/services/storage/ReviewStorage";
import {
  makeSessionFamilyStorageLive,
  SessionFamilyStorage,
} from "../../../../src/services/storage/SessionFamilyStorage";
import { RenderedWidgetCapture } from "../../../../src/services/widgets/RenderedWidgetCapture";
import { WidgetPackages } from "../../../../src/services/widgets/WidgetPackages";
import { makeWidgetTemplatesLive } from "../../../../src/services/widgets/WidgetTemplatesLive";
import { makeWidgetBrowserOutputsLive } from "../../../../src/services/widgets/WidgetBrowserOutputsLive";
import { WidgetBrowserOutputs } from "../../../../src/services/widgets/WidgetBrowserOutputs";
import { RenderedWidgetCaptureError } from "../../../../src/contracts/widgets/rendered-widget-capture-errors";
import { inlineWidgetDocument } from "../../../../src/services/widgets/inline-widget-document-registry";
import { fakeClientEvents } from "../../../helpers/fakes/clientEvents";
import { fakePiModels } from "../../../helpers/fakes/piModels";
import { fakeRendererRequestCoordinator } from "../../../helpers/fakes/rendererRequestCoordinator";

const roots: string[] = [];
const disposals: Array<() => Promise<void>> = [];

afterEach(async () => {
  await Promise.all(disposals.splice(0).map((dispose) => dispose()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const markdown = (
  id: string,
  sessionId: string,
  revision: number,
  text: string,
): CakeArtifactV1 => ({
  protocol: "cake.artifact/v1",
  id,
  sessionId,
  revision,
  kind: "markdown",
  title: id,
  payload: { markdown: text },
  fallback: { markdown: text },
  interaction: { mode: "present" },
});

const provideArtifactServices = <A, E>(
  effect: Effect.Effect<A, E, ArtifactStorage | SessionFamilyStorage>,
  artifacts: ArtifactStorage["Service"],
  families: SessionFamilyStorage["Service"],
) =>
  effect.pipe(
    Effect.provideService(ArtifactStorage, artifacts),
    Effect.provideService(SessionFamilyStorage, families),
  );

const makeHarness = async (
  capture?: RenderedWidgetCapture["Service"]["capture"],
  artifactRuntime: Partial<ArtifactRuntime["Service"]> = {},
) => {
  const root = await mkdtemp(join(tmpdir(), "cake-session-runtime-artifact-events-"));
  roots.push(root);
  const events: CakeEvent[] = [];
  const registrations: string[] = [];
  const releases: string[] = [];
  const platform = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer);
  const dependencies = Layer.mergeAll(
    Layer.mock(ArtifactRuntime, {
      status: (lineageId) =>
        Effect.succeed({
          lineageId,
          running: false,
          revision: null,
          attachedRevision: null,
          lastError: null,
        }),
      ...artifactRuntime,
    }),
    makeArtifactStorageLive(join(root, "artifacts")).pipe(Layer.provide(platform)),
    makeMessageBoardStorageLive(join(root, "artifacts")).pipe(Layer.provide(platform)),
    makeSessionArchiveStorageLive(join(root, "resolved-project-metadata"), {
      activeRoot: join(root, "sessions"),
      resolvedRoot: join(root, "resolved-sessions"),
    }).pipe(Layer.provide(platform)),
    makeSessionFamilyStorageLive(join(root, "session-families.json")).pipe(Layer.provide(platform)),
    makeArtifactProjectionLive(join(root, "projection-cache")).pipe(Layer.provide(platform)),
    fakeClientEvents({
      sendTo: () => false,
      broadcast: (event) => {
        events.push(event);
      },
    }),
    fakeRendererRequestCoordinator({
      registerProjectSession: (sessionId) =>
        Effect.sync(() => {
          registrations.push(sessionId);
        }),
      releaseSession: (target) =>
        Effect.sync(() => {
          releases.push(target.sessionId);
        }),
      releaseWorkingDirectory: () => Effect.void,
    }),
    fakePiModels(),
    Layer.mock(RenderedWidgetCapture, capture ? { capture } : {}),
    Layer.mock(WidgetPackages, { directory: join(root, "widget-packages") }),
    makeWidgetTemplatesLive(join(root, "widget-templates")),
    makeWidgetBrowserOutputsLive(join(root, "artifacts", "browser-outputs")),
    Layer.mock(ReviewStorage, {
      agentSessionDirectory: (workingDirectory, sessionId, threadId) =>
        join(workingDirectory, ".cake", sessionId, threadId),
      reviewContextPath: (workingDirectory, sessionId) =>
        join(workingDirectory, ".cake", `${sessionId}.md`),
      discussionParentContextPath: (workingDirectory, sessionId, threadId) =>
        join(workingDirectory, ".cake", sessionId, `${threadId}.md`),
    }),
  );
  const runtime = ManagedRuntime.make(
    makeProjectSessionRuntimeHostLive({
      agentDirectory: join(root, "agent"),
      sessionDirectory: join(root, "sessions"),
      widgetSessionDirectory: join(root, "widget-sessions"),
    }).pipe(Layer.provideMerge(dependencies)),
  );
  disposals.push(async () => {
    await runtime.runPromise(
      Effect.flatMap(ArtifactProjection, (projection) => projection.cleanup({ retained: [] })),
    );
    await runtime.dispose();
  });
  const services = await runtime.runPromise(
    Effect.all({
      artifacts: ArtifactStorage,
      families: SessionFamilyStorage,
      host: ProjectSessionRuntimeHost,
    }),
  );
  return { ...services, events, registrations, releases, root, runtime };
};

const requireArtifactOperations = (integration: ProjectSessionRuntimeIntegrations) => {
  const { linkArtifact, unlinkArtifact, persistArtifact } = integration;
  if (!linkArtifact || !unlinkArtifact || !persistArtifact)
    throw new Error("Expected project artifact runtime integrations");
  return { linkArtifact, unlinkArtifact, persistArtifact };
};

const effectiveLineageIds = (
  sessionId: string,
  artifacts: ArtifactStorage["Service"],
  families: SessionFamilyStorage["Service"],
) =>
  Effect.runPromise(
    provideArtifactServices(
      artifactWorkflows.listEffectiveSessionArtifacts(sessionId),
      artifacts,
      families,
    ).pipe(Effect.map((items) => items.map((item) => item.revision.lineageId))),
  );

describe("ProjectSessionRuntimeHostLive artifact events", () => {
  it("retains the live artifact runtime in Pi publication callbacks when a closed widget advances source", async () => {
    const lifecycle = vi.fn((input: Parameters<ArtifactRuntime["Service"]["lifecycle"]>[0]) =>
      Effect.succeed({
        lineageId: input.target.lineageId,
        revision: input.target.revision,
        running: true,
        attachedRevision: input.target.revision,
        lastError: null,
      }),
    );
    const { host, runtime, root } = await makeHarness(undefined, {
      status: (lineageId) =>
        Effect.succeed({
          lineageId,
          running: true,
          revision: 1,
          attachedRevision: 1,
          lastError: null,
        }),
      lifecycle,
    });
    const prepared = await runtime.runPromise(host.prepare(root, "session-1"));
    const { persistArtifact } = requireArtifactOperations(prepared.integrations);
    const widget: CakeArtifactV1 = {
      protocol: "cake.artifact/v1",
      id: "dashboard",
      sessionId: "session-1",
      revision: 1,
      kind: "widget",
      fallback: { markdown: "Dashboard" },
      payload: {
        language: "html",
        source: "<!doctype html><html><body>Dashboard</body></html>",
        brief: "Dashboard",
        browser: { digest: "b".repeat(64) },
        runtime: { source: "return {tools:{}};", tools: [] },
      },
    };
    await persistArtifact(widget);
    expect(lifecycle).not.toHaveBeenCalled();
    await persistArtifact({ ...widget, revision: 2 });
    expect(lifecycle).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "start",
        target: expect.objectContaining({ revision: 2, lineageId: "dashboard" }),
      }),
    );
  });
  it("keeps a prepared replacement alive after the previous shared runtime releases its own host", async () => {
    const { host, root, runtime, events, registrations } = await makeHarness();
    await runtime.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const callbacks: Array<NonNullable<CakeSessionRuntimeOptions["emitExtensionUiIntent"]>> =
            [];
          const context = yield* Layer.build(
            makeCakeSessionRuntimesLayer({
              sessionIds: () => Stream.empty,
              catalog: () => Stream.empty,
              catalogEntry: () => Effect.succeed(undefined),
              inspect: () => Effect.succeed(undefined),
              changelog: () => Effect.succeed(""),
              createRuntime: (runtimeOptions) =>
                Effect.sync(() => {
                  if (!runtimeOptions.emitExtensionUiIntent)
                    throw new Error("Missing runtime intent callback");
                  callbacks.push(runtimeOptions.emitExtensionUiIntent);
                  return fakeRuntime(runtimeOptions, () => undefined);
                }),
            }).pipe(Layer.provide(makeRuntimeRecoveryStorageTestLayer())),
          );
          const runtimes = Context.get(context, CakeSessionRuntimes);
          const acquireOptions = (
            prepared: PreparedProjectSessionRuntime,
          ): CakeSessionRuntimeAcquireOptions => ({
            ...options(),
            runtime: {
              ...options().runtime,
              emitExtensionUiIntent: prepared.integrations.emitExtensionUiIntent,
            },
            onInitialize: prepared.initialize,
            onRelease: prepared.release,
          });
          const first = yield* host.prepare(root, "session-1");
          const owner = yield* Scope.make();
          yield* runtimes.acquire(acquireOptions(first)).pipe(Scope.provide(owner));
          const replacement = yield* host.prepare(root, "session-1");
          const unused = yield* host.prepare(root, "session-1");
          const cacheHit = yield* Scope.make();
          yield* runtimes.acquire(acquireOptions(unused)).pipe(Scope.provide(cacheHit));
          expect(registrations).toEqual(["session-1"]);
          yield* Scope.close(cacheHit, Exit.void);
          yield* Scope.close(owner, Exit.void);
          const nextOwner = yield* Scope.make();
          yield* runtimes.acquire(acquireOptions(replacement)).pipe(Scope.provide(nextOwner));
          expect(registrations).toEqual(["session-1", "session-1"]);
          expect(callbacks).toHaveLength(2);
          callbacks[0]!({ kind: "notify", id: "stale", message: "Stale", tone: "info" });
          callbacks[1]!({ kind: "notify", id: "live", message: "Connected", tone: "info" });
          callbacks[1]!({ kind: "editor-text", text: "draft", mode: "replace" });
          expect(
            events
              .filter((event) => event.type === "extension-ui-intent")
              .map((event) => event.intent.kind),
          ).toEqual(["notify", "editor-text"]);
          yield* Scope.close(nextOwner, Exit.void);
          callbacks[1]!({ kind: "notify", id: "closed", message: "Closed", tone: "info" });
          expect(events).toHaveLength(2);
        }),
      ),
    );
  });

  it("owns each prepared host independently across replacement and unused candidates", async () => {
    const { host, root, runtime, events, registrations, releases } = await makeHarness();
    const first = await runtime.runPromise(host.prepare(root, "native"));
    const replacement = await runtime.runPromise(host.prepare(root, "native"));
    const unused = await runtime.runPromise(host.prepare(root, "native"));
    expect(registrations).toEqual([]);
    await runtime.runPromise(first.initialize);
    await runtime.runPromise(replacement.initialize);
    expect(registrations).toEqual(["native", "native"]);
    await runtime.runPromise(first.release);
    await runtime.runPromise(unused.release);
    expect(releases).toEqual([]);
    const emitFirst = first.integrations.emitExtensionUiIntent;
    const emitReplacement = replacement.integrations.emitExtensionUiIntent;
    if (!emitFirst || !emitReplacement) throw new Error("Missing native extension intent port");
    emitFirst({ kind: "notify", id: "stale", message: "Stale", tone: "info" });
    emitReplacement({ kind: "notify", id: "live", message: "Connected", tone: "info" });
    emitReplacement({ kind: "editor-text", text: "draft", mode: "replace" });
    expect(events).toEqual([
      {
        type: "extension-ui-intent",
        sessionId: "native",
        intent: { kind: "notify", id: "live", message: "Connected", tone: "info" },
      },
      {
        type: "extension-ui-intent",
        sessionId: "native",
        intent: { kind: "editor-text", text: "draft", mode: "replace" },
      },
    ]);
    await runtime.runPromise(replacement.release);
    expect(releases).toEqual(["native"]);
    emitReplacement({ kind: "notify", id: "closed", message: "Closed", tone: "info" });
    expect(events).toHaveLength(2);
  });

  it("instantiates retained output with independent state, captures new pixels, and reopens without changing source r1", async () => {
    const tokens: string[] = [];
    const capture = vi.fn<RenderedWidgetCapture["Service"]["capture"]>(
      (_sessionId, widget, _signal, state) => {
        tokens.push(widget.token);
        expect(inlineWidgetDocument(widget.token)).toContain("retained implementation");
        return Effect.succeed({
          pngBase64: Buffer.from(JSON.stringify(state)).toString("base64"),
          diagnostics: [],
        });
      },
    );
    const { host, root, runtime } = await makeHarness(capture);
    const prepared = await runtime.runPromise(host.prepare(root, "parent"));
    await runtime.runPromise(prepared.initialize);
    const integration = prepared.integrations;
    const browser = await runtime.runPromise(
      Effect.flatMap(WidgetBrowserOutputs, (outputs) =>
        outputs.retain({
          token: "00000000-0000-4000-8000-000000000001",
          document: "<html>retained implementation</html>",
        }),
      ),
    );
    const template: CakeArtifactV1 = {
      protocol: "cake.artifact/v1",
      id: "template",
      sessionId: "parent",
      revision: 1,
      kind: "widget",
      title: "Template",
      payload: {
        language: "html",
        source: "<html>retained implementation</html>",
        browser,
        brief: "Original hardcoded seed is not document data",
        generationSessionId: "accepted-generation",
        preview: {
          mimeType: "image/png",
          data: Buffer.from("template-preview").toString("base64"),
        },
      },
      fallback: { markdown: "Template fallback" },
      interaction: { mode: "present" },
    };
    await integration.persistArtifact!(template, {
      expectedVersion: 0,
      value: { title: "Template live data" },
    });
    const appendEntry = vi.fn();
    const generation = vi.fn();
    const revision = vi.fn();
    const registry = new CakeOperationRegistry(
      createCakeArtifactOperations(
        { appendEntry },
        {
          ...integration,
          persistArtifact: integration.persistArtifact!,
          generateInlineWidget: generation,
          reviseInlineWidget: revision,
        },
      ),
    );
    const context = {
      toolCallId: "reuse",
      signal: new AbortController().signal,
      runtime: { sessionId: "parent", entryId: "assistant" },
    };
    const input = {
      id: "independent",
      title: "Independent document",
      reference: "cake://artifact/template@r1",
      initialState: { title: "New independent data" },
      fallback: { markdown: "New fallback" },
    };
    const result = await registry.invoke({ command: "widgets.instantiate", input }, context);
    expect(result.content[1]).toEqual({
      type: "image",
      mimeType: "image/png",
      data: Buffer.from(JSON.stringify(input.initialState)).toString("base64"),
    });
    expect(result.details).toMatchObject({
      result: {
        exactRef: "cake://artifact/independent@r1",
        execution: {
          reusedFrom: input.reference,
          retainedBrowserOutput: true,
          generated: false,
          compiled: false,
          modelReviewed: false,
        },
      },
    });
    expect(appendEntry).toHaveBeenCalledExactlyOnceWith(
      "cake.artifact/v1",
      expect.objectContaining({ exactRef: "cake://artifact/independent@r1" }),
    );
    const created = (await integration.resolveArtifact!("cake://artifact/independent@r1")).record
      .artifact;
    expect(created).toMatchObject({
      id: input.id,
      title: input.title,
      revision: 1,
      fallback: input.fallback,
      payload: {
        language: "html",
        source: template.payload.source,
        browser,
        generationSessionId: "accepted-generation",
      },
    });
    const initial = await integration.readArtifactState!(input.id);
    expect(initial).toMatchObject({ version: 1, value: input.initialState });
    await integration.updateArtifactState!({
      lineageId: Schema.decodeUnknownSync(ArtifactLineageId)(input.id),
      expectedVersion: initial.version,
      edits: [{ op: "set", path: "/title", value: "Edited independent data" }],
    });
    await runtime.runPromise(prepared.release);
    const reopened = await runtime.runPromise(
      host.prepare(root, "parent").pipe(Effect.map((prepared) => prepared.integrations)),
    );
    expect(await reopened.readArtifactState!(input.id)).toMatchObject({
      version: 2,
      value: { title: "Edited independent data" },
    });
    expect(await reopened.readArtifactState!("template")).toMatchObject({
      version: 1,
      value: { title: "Template live data" },
    });
    expect(
      (await reopened.resolveArtifact!("cake://artifact/independent@r1")).record.artifact,
    ).toEqual(created);
    expect(tokens.every((token) => inlineWidgetDocument(token) === undefined)).toBe(true);
    expect(generation).not.toHaveBeenCalled();
    expect(revision).not.toHaveBeenCalled();

    for (const reference of ["template", "cake://artifact/template"]) {
      await expect(
        registry.invoke(
          { command: "widgets.instantiate", input: { ...input, id: "invalid", reference } },
          context,
        ),
      ).rejects.toThrow();
    }
    const missingState = {
      id: input.id,
      title: input.title,
      reference: input.reference,
      fallback: input.fallback,
    };
    await expect(
      registry.invoke({ command: "widgets.instantiate", input: missingState }, context),
    ).rejects.toThrow();
    await expect(
      registry.invoke(
        { command: "widgets.instantiate", input: { ...input, id: "template" } },
        context,
      ),
    ).rejects.toThrow("new lineage ID");
    const independentSession = await runtime.runPromise(
      host.prepare(root, "unlinked").pipe(Effect.map((prepared) => prepared.integrations)),
    );
    const unlinkedRegistry = new CakeOperationRegistry(
      createCakeArtifactOperations(
        { appendEntry },
        {
          ...independentSession,
          persistArtifact: independentSession.persistArtifact!,
        },
      ),
    );
    await expect(
      unlinkedRegistry.invoke(
        { command: "widgets.instantiate", input: { ...input, id: "unlinked-instance" } },
        { ...context, runtime: { ...context.runtime, sessionId: "unlinked" } },
      ),
    ).rejects.toThrow();
    await reopened.persistArtifact!(markdown("not-widget", "parent", 1, "Text"));
    await expect(
      registry.invoke(
        {
          command: "widgets.instantiate",
          input: { ...input, id: "invalid", reference: "not-widget@r1" },
        },
        context,
      ),
    ).rejects.toThrow("widget template");
    expect(capture).toHaveBeenCalledTimes(1);
    // A colliding new ID goes through the existing atomic repository rule; no state is overwritten.
    await expect(
      registry.invoke({ command: "widgets.instantiate", input }, context),
    ).rejects.toThrow();
    expect(await reopened.readArtifactState!(input.id)).toMatchObject({
      version: 2,
      value: { title: "Edited independent data" },
    });
  });

  it("does not publish an instance when retained-output capture fails or cancellation wins", async () => {
    const controller = new AbortController();
    const tokens: string[] = [];
    let cancel = false;
    const { host, root, runtime } = await makeHarness((_sessionId, widget) => {
      tokens.push(widget.token);
      if (cancel) {
        controller.abort();
        return Effect.succeed({ pngBase64: "cG5n", diagnostics: [] });
      }
      return Effect.fail(
        new RenderedWidgetCaptureError({ kind: "infrastructure", message: "Capture failed" }),
      );
    });
    const integration = await runtime.runPromise(
      host.prepare(root, "parent").pipe(Effect.map((prepared) => prepared.integrations)),
    );
    const browser = await runtime.runPromise(
      Effect.flatMap(WidgetBrowserOutputs, (outputs) =>
        outputs.retain({
          token: "00000000-0000-4000-8000-000000000002",
          document: "<html>Retained</html>",
        }),
      ),
    );
    await integration.persistArtifact!({
      protocol: "cake.artifact/v1",
      id: "template",
      sessionId: "parent",
      revision: 1,
      kind: "widget",
      payload: {
        language: "html",
        source: "<html>Retained</html>",
        browser,
        brief: "Template",
        generationSessionId: "accepted",
      },
      fallback: { markdown: "Fallback" },
      interaction: { mode: "present" },
    });
    const appendEntry = vi.fn();
    const registry = new CakeOperationRegistry(
      createCakeArtifactOperations(
        { appendEntry },
        { ...integration, persistArtifact: integration.persistArtifact! },
      ),
    );
    const input = {
      id: "not-published",
      title: "Not published",
      reference: "template@r1",
      initialState: null,
      fallback: { markdown: "Fallback" },
    };
    const context = {
      toolCallId: "reuse",
      signal: controller.signal,
      runtime: { sessionId: "parent", entryId: "assistant" },
    };
    await expect(
      registry.invoke({ command: "widgets.instantiate", input }, context),
    ).rejects.toThrow("Capture failed");
    cancel = true;
    await expect(
      registry.invoke({ command: "widgets.instantiate", input }, context),
    ).rejects.toThrow();
    expect((await integration.listArtifactMetadata!()).map((item) => item.lineageId)).toEqual([
      "template",
    ]);
    expect(await integration.readArtifactState!("template")).toMatchObject({
      version: 0,
      value: null,
    });
    expect(appendEntry).not.toHaveBeenCalled();
    expect(tokens.every((token) => inlineWidgetDocument(token) === undefined)).toBe(true);
  });

  it("hands off an accepted image and retrieves the pinned revision in an independent session after replacement", async () => {
    const { host, root, runtime } = await makeHarness();
    const parent = await runtime.runPromise(
      host.prepare(root, "parent").pipe(Effect.map((prepared) => prepared.integrations)),
    );
    const independent = await runtime.runPromise(
      host.prepare(root, "independent").pipe(Effect.map((prepared) => prepared.integrations)),
    );
    const makeRegistry = (integration: ProjectSessionRuntimeIntegrations) =>
      new CakeOperationRegistry(
        createCakeArtifactOperations(
          { appendEntry: () => undefined },
          {
            ...integration,
            persistArtifact: requireArtifactOperations(integration).persistArtifact,
            generateInlineWidget: async () => ({
              language: "react",
              source: "export default function First(){return <main>Approved</main>}",
              generationSessionId: "private-generation",
              browser: { digest: "a".repeat(64) },
              preview: {
                mimeType: "image/png",
                data: Buffer.from("accepted-r1").toString("base64"),
              },
            }),
          },
        ),
      );
    const context = (sessionId: string) => ({
      signal: new AbortController().signal,
      toolCallId: "handoff",
      runtime: {
        sessionId: sessionId,
        sessionFile: "/sessions/parent.jsonl",
        entryId: "assistant",
      },
    });
    const published = await makeRegistry(parent).invoke(
      {
        command: "widgets.present",
        input: {
          widget: {
            id: "approved-design",
            title: "Approved",
            brief: "Intent only",
            fallback: { markdown: "Fallback" },
          },
        },
      },
      context("parent"),
    );
    expect(published.content[1]).toEqual({
      type: "image",
      mimeType: "image/png",
      data: Buffer.from("accepted-r1").toString("base64"),
    });
    expect(published.details).toMatchObject({
      result: { exactRef: "cake://artifact/approved-design@r1" },
    });

    const resolved = await parent.resolveArtifact!("cake://artifact/approved-design@r1");
    if (resolved.record.artifact.kind !== "widget") throw new Error("Expected widget");
    await parent.persistArtifact!({
      ...resolved.record.artifact,
      revision: 2,
      payload: {
        ...resolved.record.artifact.payload,
        source: "export default function Second(){return <main>Different</main>}",
        preview: { mimeType: "image/png", data: Buffer.from("accepted-r2").toString("base64") },
      },
    });
    const registry = makeRegistry(independent);
    const request = {
      command: "artifacts.preview",
      input: { reference: "cake://artifact/approved-design@r1" },
    };
    await expect(registry.invoke(request, context("independent"))).rejects.toThrow();
    await independent.linkArtifact!(request.input.reference);
    const preview = await registry.invoke(request, context("independent"));
    expect(preview.content[1]).toEqual(published.content[1]);
    expect(preview.details).toMatchObject({
      result: {
        selectedRevision: 1,
        latestRevision: 2,
        linkMode: "pinned",
        exactRef: request.input.reference,
      },
    });
    expect(preview.text).not.toContain("private-generation");
    expect(preview.text).not.toContain("export default");
    const pinned = await independent.resolveArtifact!(request.input.reference);
    expect(await readFile(join(pinned.metadata.exactPath, "preview.png"), "utf8")).toBe(
      "accepted-r1",
    );
    expect(await readFile(join(pinned.metadata.exactPath, "source.tsx.txt"), "utf8")).toContain(
      "function First",
    );
    expect(pinned.record.digest).toBe(resolved.record.digest);
    // Disposable cache removal must not lose the stored capture or change revision selection.
    await runtime.runPromise(
      Effect.flatMap(ArtifactProjection, (projection) => projection.cleanupSession("independent")),
    );
    expect((await registry.invoke(request, context("independent"))).content[1]).toEqual(
      published.content[1],
    );
    const pointers: unknown[] = [];
    const present = new CakeOperationRegistry(
      createCakeArtifactOperations(
        {
          appendEntry: (_type, data) => {
            pointers.push(data);
          },
        },
        { ...independent, persistArtifact: requireArtifactOperations(independent).persistArtifact },
      ),
    );
    const catalogBefore = await runtime.runPromise(
      Effect.flatMap(ArtifactStorage, (storage) => storage.catalog()),
    );
    const liveBefore = await independent.readArtifactState!("approved-design");
    for (const [reference, revision] of [
      ["cake://artifact/approved-design", 2],
      ["cake://artifact/approved-design@r1", 1],
      ["cake://artifact/approved-design@r1", 1],
    ] as const) {
      const result = await present.invoke(
        { command: "artifacts.present", input: { reference } },
        context("independent"),
      );
      expect(result.details).toMatchObject({ result: { selectedRevision: revision } });
    }
    expect(pointers).toHaveLength(3);
    expect(pointers).toEqual(
      [2, 1, 1].map((revision) =>
        expect.objectContaining({
          revision,
          presentation: "selected-revision",
        }),
      ),
    );
    expect(
      await runtime.runPromise(Effect.flatMap(ArtifactStorage, (storage) => storage.catalog())),
    ).toEqual(catalogBefore);
    expect(await independent.readArtifactState!("approved-design")).toEqual(liveBefore);
    await independent.unlinkArtifact!("approved-design");
    await expect(
      present.invoke(
        {
          command: "artifacts.present",
          input: { reference: "cake://artifact/approved-design" },
        },
        context("independent"),
      ),
    ).rejects.toThrow();
    expect(pointers).toHaveLength(3);
    await independent.linkArtifact!("cake://artifact/approved-design@r1");
    const second = await parent.resolveArtifact!("cake://artifact/approved-design@r2");
    expect(await readFile(join(second.metadata.exactPath, "preview.png"), "utf8")).toBe(
      "accepted-r2",
    );
    await independent.unlinkArtifact!("approved-design");
    await parent.unlinkArtifact!("approved-design");
  });
  it("invalidates successful agent family links and unlinks but not failed mutations", async () => {
    const { artifacts, families, host, events, root, runtime } = await makeHarness();
    await runtime.runPromise(
      families.addChild({
        familyId: "family-1",
        parentSessionId: "parent",
        parentWorkingDirectory: root,
        childSessionId: "child",
        childWorkingDirectory: root,
        requestId: "request-1",
        projectPath: root,
        createdAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    const lineageId = Schema.decodeUnknownSync(ArtifactLineageId)("shared");
    await runtime.runPromise(
      artifacts.publish({
        lineageId,
        expectedLatestRevision: 0,
        snapshot: markdown("shared", "author", 1, "Shared"),
        workingDirectory: root,
      }),
    );
    const integration = requireArtifactOperations(
      await runtime.runPromise(
        host.prepare(root, "parent").pipe(Effect.map((prepared) => prepared.integrations)),
      ),
    );

    await integration.linkArtifact("cake://artifact/shared");

    expect(events).toEqual([{ type: "artifact-catalog-invalidated", lineageId: "shared" }]);
    await expect(effectiveLineageIds("parent", artifacts, families)).resolves.toEqual(["shared"]);
    await expect(effectiveLineageIds("child", artifacts, families)).resolves.toEqual(["shared"]);
    await expect(effectiveLineageIds("unrelated", artifacts, families)).resolves.toEqual([]);

    events.length = 0;
    await expect(integration.linkArtifact("cake://artifact/missing")).rejects.toThrow();
    expect(events).toEqual([]);

    await integration.unlinkArtifact("shared");

    expect(events).toEqual([{ type: "artifact-catalog-invalidated", lineageId: "shared" }]);
    await expect(effectiveLineageIds("parent", artifacts, families)).resolves.toEqual([]);
    await expect(effectiveLineageIds("child", artifacts, families)).resolves.toEqual([]);
    await expect(effectiveLineageIds("unrelated", artifacts, families)).resolves.toEqual([]);

    events.length = 0;
    await expect(integration.unlinkArtifact("shared")).rejects.toThrow();
    expect(events).toEqual([]);
  });

  it("keeps create and update on their existing artifact-updated event path", async () => {
    const { host, events, root, runtime } = await makeHarness();
    const integration = requireArtifactOperations(
      await runtime.runPromise(
        host.prepare(root, "parent").pipe(Effect.map((prepared) => prepared.integrations)),
      ),
    );

    await integration.persistArtifact(markdown("created", "parent", 1, "One"));
    await integration.persistArtifact(markdown("created", "parent", 2, "Two"));

    expect(events.map((event) => event.type)).toEqual(["artifact-updated", "artifact-updated"]);
    expect(
      events.map((event) =>
        event.type === "artifact-updated" ? event.record.artifact.revision : undefined,
      ),
    ).toEqual([1, 2]);
  });
});

describe("widgets.update-from-template", () => {
  const page = (text: string) => `<!doctype html><html><body><p>${text}</p></body></html>`;
  const skillFolder = (place: string, name = "notes-board") =>
    join(place, ".agents", "skills", name);
  const writeTemplate = async (place: string, source: string, name = "notes-board") => {
    const folder = skillFolder(place, name);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "SKILL.md"), `---\nname: ${name}\ndescription: Notes\n---\n`);
    await writeFile(
      join(folder, "widget.json"),
      JSON.stringify({ language: "html", source: "board.html" }),
    );
    await writeFile(join(folder, "board.html"), source);
  };
  type Capture = RenderedWidgetCapture["Service"]["capture"];
  /** Real files, compiler and storage. Only the desktop window that takes the picture is fake. */
  const makeBoard = async () => {
    const rendered: { document: string; state: unknown }[] = [];
    let during: (() => Promise<unknown>) | undefined;
    const capture: Capture = (_sessionId, widget, _signal, state) =>
      Effect.gen(function* () {
        const document = inlineWidgetDocument(widget.token) ?? "";
        rendered.push({ document, state });
        if (document.includes("cannot start"))
          return yield* new RenderedWidgetCaptureError({
            kind: "widget",
            message: "ReferenceError: board is not defined",
          });
        yield* Effect.promise(async () => during?.());
        return { pngBase64: "cG5n", diagnostics: [] };
      });
    const harness = await makeHarness(capture);
    const { host, root, runtime, artifacts } = harness;
    const project = join(root, "project");
    const home = join(root, "home");
    await writeTemplate(project, page("version one"));
    const session = async (sessionId: string, folder = project) => {
      const { integrations } = await runtime.runPromise(host.prepare(folder, sessionId));
      const cards = vi.fn();
      const registry = new CakeOperationRegistry(
        createCakeArtifactOperations(
          { appendEntry: cards },
          {
            ...integrations,
            cwd: folder,
            persistArtifact: integrations.persistArtifact!,
            generateInlineWidget: undefined,
            resolveWidgetTemplate: loadSkillWidgetTemplates(
              async () =>
                [...(await folderSkills(folder)), ...(await folderSkills(home))].map((skill) => ({
                  name: skill.name,
                  baseDir: join(skill.path, ".."),
                })),
              integrations.compileArtifactBrowser,
            ),
          },
        ),
      );
      const call = (command: string, input: object, withoutRow = false) =>
        registry.invoke(
          { command, input },
          {
            toolCallId: "call",
            signal: new AbortController().signal,
            runtime: { sessionId, entryId: "assistant" },
            ...(withoutRow ? { withoutRow } : null),
          },
        );
      return { integrations, cards, call };
    };
    const owner = await session("owner");
    await owner.call("widgets.instantiate", {
      template: "notes-board",
      id: "my-notes",
      title: "My notes",
      initialState: { notes: ["first"] },
      fallback: { markdown: "Notes" },
    });
    const lineageId = Schema.decodeUnknownSync(ArtifactLineageId)("my-notes");
    const read = (revision?: number) =>
      runtime.runPromise(
        artifacts.read(
          lineageId,
          revision === undefined
            ? undefined
            : Schema.decodeUnknownSync(ArtifactRevisionNumber)(revision),
        ),
      );
    const widget = async (revision?: number) => {
      const snapshot = (await read(revision))?.snapshot;
      if (snapshot?.kind !== "widget") throw new Error("Expected a widget");
      return snapshot;
    };
    /** Publishes the next revision with a changed payload, as another command would. */
    const revise = async (
      change: Partial<Extract<CakeArtifactV1, { kind: "widget" }>["payload"]>,
      title?: string,
    ) => {
      const current = await widget();
      return owner.integrations.persistArtifact!({
        ...current,
        ...(title === undefined ? null : { title }),
        revision: current.revision + 1,
        payload: { ...current.payload, ...change },
      });
    };
    rendered.length = 0;
    owner.cards.mockClear();
    return {
      ...harness,
      ...owner,
      project,
      home,
      rendered,
      session,
      lineageId,
      read,
      widget,
      revise,
      update: (template?: string) =>
        owner.call("widgets.update-from-template", {
          lineageId,
          ...(template === undefined ? null : { template }),
        }),
      /** The user's click on Update: no row of the conversation shows the new revision. */
      click: () => owner.call("widgets.update-from-template", { lineageId }, true),
      /** What decides whether the user sees the Update button. */
      check: async (id: string = lineageId, by = owner) =>
        (await by.call("widgets.update-from-template", { lineageId: id, check: true })).json,
      state: () => runtime.runPromise(artifacts.readState(lineageId)),
      whileRendering: (action: () => Promise<unknown>) => {
        during = action;
      },
    };
  };

  it("publishes the current program under the same ID, with links, runtime, saved state and history kept", async () => {
    const board = await makeBoard();
    const backend = { source: "return {tools:{}};", tools: [] };
    await board.revise({ runtime: backend });
    await board.integrations.updateArtifactState!({
      lineageId: board.lineageId,
      expectedVersion: 1,
      edits: [{ op: "set", path: "/notes/1", value: "second" }],
    });
    const { links } = await board.runtime.runPromise(board.artifacts.catalog());
    const before = await board.widget();
    await writeTemplate(board.project, page("version two"));
    board.events.length = 0;

    const { json, content } = await board.update();

    expect(json).toMatchObject({
      updated: true,
      template: "notes-board",
      previousRef: "cake://artifact/my-notes@r2",
      exactRef: "cake://artifact/my-notes@r3",
    });
    expect(content[1]).toEqual({ type: "image", mimeType: "image/png", data: "cG5n" });
    expect(board.rendered).toEqual([
      {
        document: expect.stringContaining("version two"),
        state: { notes: ["first", "second"] },
      },
    ]);
    const after = await board.widget();
    expect(after).toMatchObject({
      id: "my-notes",
      title: "My notes",
      revision: 3,
      payload: { source: page("version two"), runtime: backend, brief: before.payload.brief },
    });
    expect(await board.state()).toMatchObject({
      version: 2,
      value: { notes: ["first", "second"] },
    });
    expect((await board.runtime.runPromise(board.artifacts.catalog())).links).toEqual(links);
    expect(await board.widget(2)).toEqual(before);
    // The event that moves open views to any new revision.
    expect(board.events).toEqual([
      expect.objectContaining({
        type: "artifact-updated",
        record: expect.objectContaining({ artifact: expect.objectContaining({ revision: 3 }) }),
      }),
    ]);
    expect(board.cards).toHaveBeenCalledExactlyOnceWith(
      "cake.artifact/v1",
      expect.objectContaining({ exactRef: "cake://artifact/my-notes@r3" }),
    );

    // The updated widget still follows its template.
    await writeTemplate(board.project, page("version three"));
    expect((await board.update()).json).toMatchObject({ updated: true });
  });

  it("publishes nothing when the widget already has the current program", async () => {
    const board = await makeBoard();
    expect((await board.update()).json).toMatchObject({
      updated: false,
      exactRef: "cake://artifact/my-notes@r1",
    });
    expect((await board.widget()).revision).toBe(1);
    expect(board.rendered).toEqual([]);
    expect(board.cards).not.toHaveBeenCalled();
  });

  it.each([
    [
      "is missing",
      async (project: string) => rm(skillFolder(project), { recursive: true }),
      /"notes-board" is not loaded in this session\. Cake has no template with that name either/,
    ],
    [
      "does not compile",
      async (project: string) => {
        await writeTemplate(project, "export default function Board() { return <p>; }");
        await writeFile(
          join(skillFolder(project), "widget.json"),
          JSON.stringify({ language: "react", source: "board.html" }),
        );
      },
      /"notes-board" could not be prepared/,
    ],
    [
      "does not render",
      async (project: string) => writeTemplate(project, page("cannot start")),
      /board is not defined/,
    ],
  ])("changes nothing when the template %s", async (_reason, damage, message) => {
    const board = await makeBoard();
    const before = await board.widget();
    const state = await board.state();
    await damage(board.project);
    await expect(board.update()).rejects.toThrow(message);
    expect(await board.widget()).toEqual(before);
    expect(await board.state()).toEqual(state);
    expect(board.cards).not.toHaveBeenCalled();
  });

  it("refuses a widget with its own source until the caller names the template to adopt", async () => {
    const board = await makeBoard();
    await board.revise({ source: page("my own change"), generationSessionId: "private-history" });
    await writeTemplate(board.project, page("version two"));
    await expect(board.update()).rejects.toThrow(
      /source of widget my-notes was changed after it came from template "notes-board"/,
    );
    expect((await board.widget()).revision).toBe(2);

    expect((await board.update("notes-board")).json).toMatchObject({ updated: true });
    const adopted = await board.widget();
    expect(adopted.payload.source).toBe(page("version two"));
    expect(adopted.payload).not.toHaveProperty("generationSessionId");
    expect(await board.state()).toMatchObject({ version: 1, value: { notes: ["first"] } });
    // From now on it follows the adopted template.
    expect((await board.update()).json).toMatchObject({ updated: false });
  });

  it("refuses a widget that no template made, and other kinds of artifact", async () => {
    const board = await makeBoard();
    const { template: _template, ...payload } = (await board.widget()).payload;
    await board.integrations.persistArtifact!({
      ...(await board.widget()),
      id: "hand-written",
      payload: { ...payload, brief: "A board. Reused implementation from skill:notes-board." },
    });
    const update = (input: object) => board.call("widgets.update-from-template", input);
    await expect(update({ lineageId: "hand-written" })).rejects.toThrow(
      /was not made from a template.*name it in template/,
    );
    await writeTemplate(board.project, page("other"), "other-board");
    expect(
      (await update({ lineageId: "hand-written", template: "other-board" })).json,
    ).toMatchObject({ updated: true, template: "other-board" });
    await board.integrations.persistArtifact!(markdown("text", "owner", 1, "Text"));
    await expect(update({ lineageId: "text", template: "notes-board" })).rejects.toThrow(
      "Only widgets can be updated",
    );
  });

  it("recognizes a widget from before Cake recorded the template, unless its source changed", async () => {
    const board = await makeBoard();
    const { template: _template, ...payload } = (await board.widget()).payload;
    const original = await board.widget();
    for (const id of ["older", "older-changed"])
      await board.integrations.persistArtifact!({ ...original, id, payload });
    await board.integrations.persistArtifact!({
      ...original,
      id: "older-changed",
      revision: 2,
      payload: { ...payload, source: page("my own change") },
    });
    await writeTemplate(board.project, page("version two"));
    const update = (lineageId: string) => board.call("widgets.update-from-template", { lineageId });
    expect((await update("older")).json).toMatchObject({
      updated: true,
      template: "notes-board",
      exactRef: "cake://artifact/older@r2",
    });
    await expect(update("older-changed")).rejects.toThrow("was changed after it came from");
  });

  it("keeps what the user saves while the new program renders", async () => {
    const board = await makeBoard();
    await writeTemplate(board.project, page("version two"));
    board.whileRendering(() =>
      board.integrations.updateArtifactState!({
        lineageId: board.lineageId,
        expectedVersion: 1,
        edits: [{ op: "set", path: "/notes/0", value: "edited meanwhile" }],
      }),
    );
    expect((await board.update()).json).toMatchObject({ updated: true });
    expect(await board.state()).toMatchObject({
      version: 2,
      value: { notes: ["edited meanwhile"] },
    });
  });

  it("does not overwrite a revision published while the new program renders", async () => {
    const board = await makeBoard();
    await writeTemplate(board.project, page("version two"));
    board.whileRendering(() => board.revise({}, "Renamed meanwhile"));
    await expect(board.update()).rejects.toThrow(/is at revision 2, not 1/);
    expect(await board.widget()).toMatchObject({
      revision: 2,
      title: "Renamed meanwhile",
      payload: { source: page("version one") },
    });
  });

  it("finds the template by name after its skill moved to another allowed folder", async () => {
    const board = await makeBoard();
    await mkdir(join(board.home, ".agents", "skills"), { recursive: true });
    await rename(skillFolder(board.project), skillFolder(board.home));
    expect((await board.update()).json).toMatchObject({ updated: false });
    await writeTemplate(board.home, page("version two"));
    expect((await board.update()).json).toMatchObject({ updated: true });
    expect((await board.widget()).payload.source).toBe(page("version two"));
  });

  it("updates a widget from a project's skill to Cake's own template of that name, once the skill is gone", async () => {
    const board = await makeBoard();
    const { template: _template, ...payload } = (await board.widget()).payload;
    // Made before Cake recorded where a widget came from.
    await board.integrations.persistArtifact!({ ...(await board.widget()), id: "older", payload });
    await board.integrations.templateLibrary!.save({
      name: "notes-board",
      description: "Notes",
      instructions: "Data: {notes: string[]}.",
      language: "html",
      source: page("Cake's own"),
      sample: { notes: [] },
    });
    // The skill still comes first.
    expect((await board.update()).json).toMatchObject({ updated: false });

    await rm(skillFolder(board.project), { recursive: true });
    for (const lineageId of ["my-notes", "older"])
      expect((await board.call("widgets.update-from-template", { lineageId })).json).toMatchObject({
        updated: true,
        template: "notes-board",
      });
    expect((await board.widget()).payload.source).toBe(page("Cake's own"));
    expect(await board.state()).toMatchObject({ version: 1, value: { notes: ["first"] } });
  });

  it("denies a session that the widget is not linked to", async () => {
    const board = await makeBoard();
    await writeTemplate(board.project, page("version two"));
    const stranger = await board.session("stranger");
    for (const template of [{}, { template: "notes-board" }])
      await expect(
        stranger.call("widgets.update-from-template", { lineageId: "my-notes", ...template }),
      ).rejects.toThrow(/not linked/i);
    expect((await board.widget()).revision).toBe(1);
    expect(board.rendered).toEqual([]);
  });

  it("carries the template's guide to another project, and only to sessions with access", async () => {
    const board = await makeBoard();
    const folder = skillFolder(board.project);
    const guideOf = (session: typeof board.integrations) => session.readWidgetGuide!("my-notes");
    const withGuide = async (text: string, file = "guide.md") => {
      await writeFile(join(folder, "guide.md"), text);
      await writeFile(
        join(folder, "widget.json"),
        JSON.stringify({ language: "html", source: "board.html", guide: file }),
      );
    };
    // Made before the template had a guide.
    expect(await guideOf(board.integrations)).toBeUndefined();
    await withGuide("Add notes with /notes/-.\n");
    expect(await board.check()).toMatchObject({ updateAvailable: true });
    expect((await board.update()).json).toMatchObject({ updated: true });
    expect(await guideOf(board.integrations)).toEqual({
      exactRef: "cake://artifact/my-notes@r2",
      text: "Add notes with /notes/-.",
    });
    expect((await board.update()).json).toMatchObject({ updated: false });

    const other = await board.session("other-project", join(board.root, "elsewhere"));
    expect(await guideOf(other.integrations)).toBeUndefined();
    await expect(other.call("artifacts.guide", { lineageId: "my-notes" })).rejects.toThrow(
      /not linked/i,
    );
    await other.integrations.linkArtifact!("cake://artifact/my-notes");
    await rm(folder, { recursive: true });
    expect((await other.call("artifacts.guide", { lineageId: "my-notes" })).json).toMatchObject({
      guide: "Add notes with /notes/-.",
    });
    // A copy is used in the same way.
    await other.call("widgets.instantiate", {
      reference: "cake://artifact/my-notes@r2",
      id: "copy",
      title: "Copy",
      initialState: { notes: [] },
      fallback: { markdown: "Copy" },
    });
    expect(await other.integrations.readWidgetGuide!("copy")).toMatchObject({
      text: "Add notes with /notes/-.",
    });

    // A template without a guide leaves the widget's own.
    await writeTemplate(board.project, page("version two"));
    await board.update();
    expect(await guideOf(board.integrations)).toMatchObject({ text: "Add notes with /notes/-." });

    for (const [text, file, reason] of [
      ["x".repeat(8_001), "guide.md", "1 to 8000 characters"],
      [" ", "guide.md", "1 to 8000 characters"],
      ["Fine", "../../../outside.md", "must stay inside"],
    ] as const) {
      await writeFile(join(board.project, "outside.md"), "Outside");
      await withGuide(text, file);
      await expect(board.update()).rejects.toThrow(reason);
    }
    expect(await guideOf(board.integrations)).toMatchObject({ text: "Add notes with /notes/-." });
  });

  it("says that a newer version exists from the files alone, until the widget has it", async () => {
    const board = await makeBoard();
    const current = { updateAvailable: false, template: "notes-board" };
    expect(await board.check()).toEqual({ ...current, exactRef: "cake://artifact/my-notes@r1" });

    // It would not compile, so an answer proves that nothing was compiled.
    await writeTemplate(board.project, "export default function Board() { return <p>; }");
    await writeFile(
      join(skillFolder(board.project), "widget.json"),
      JSON.stringify({ language: "react", source: "board.html" }),
    );
    expect(await board.check()).toMatchObject({ updateAvailable: true });

    await writeTemplate(board.project, page("version two"));
    expect(await board.check()).toEqual({
      updateAvailable: true,
      template: "notes-board",
      exactRef: "cake://artifact/my-notes@r1",
    });
    expect(board.rendered).toEqual([]);
    expect(board.cards).not.toHaveBeenCalled();
    expect((await board.widget()).revision).toBe(1);

    await board.update();
    expect(await board.check()).toEqual({ ...current, exactRef: "cake://artifact/my-notes@r2" });
    // The user's Undo. The newer version is offered again.
    await board.integrations.restoreArtifact!({
      lineageId: "my-notes",
      sourceRevision: 1,
      expectedRevision: 2,
    });
    expect((await board.widget()).payload.source).toBe(page("version one"));
    expect(await board.check()).toMatchObject({
      updateAvailable: true,
      exactRef: "cake://artifact/my-notes@r3",
    });
  });

  it("moves the cards that are there when the user updates, but not when an agent's row shows it", async () => {
    const board = await makeBoard();
    const replaces = async () => (await board.read())?.metadata.replacesFromRevision;
    await writeTemplate(board.project, page("version two"));
    await board.update();
    expect(board.cards).toHaveBeenCalledOnce();
    expect(await replaces()).toBeUndefined();

    await writeTemplate(board.project, page("version three"));
    await board.click();
    await writeTemplate(board.project, page("version four"));
    await board.click();
    expect(board.cards).toHaveBeenCalledOnce();
    expect((await board.widget()).revision).toBe(4);
    expect(await replaces()).toBe(2);
    await board.integrations.restoreArtifact!({
      lineageId: "my-notes",
      sourceRevision: 3,
      expectedRevision: 4,
    });
    expect(await replaces()).toBe(2);
    await board.revise({ source: page("an agent's change") });
    expect(await replaces()).toBeUndefined();
  });

  it("offers no update for a new widget runtime or library alone", async () => {
    const board = await makeBoard();
    await board.revise({ browser: { digest: "b".repeat(64) } });
    expect(await board.check()).toMatchObject({ updateAvailable: false });
    expect((await board.update()).json).toMatchObject({ updated: true });
  });

  it("offers no update where it would replace changes, or without a template", async () => {
    const board = await makeBoard();
    const original = await board.widget();
    const { template: _template, ...payload } = original.payload;
    await board.integrations.persistArtifact!({
      ...original,
      id: "hand-written",
      payload: { ...payload, brief: "A board" },
    });
    await writeTemplate(board.project, page("version two"));
    expect(await board.check("hand-written")).toMatchObject({
      updateAvailable: false,
      reason: expect.stringContaining("was not made from a template"),
    });

    await board.revise({ source: page("my own change") });
    expect(await board.check()).toMatchObject({
      updateAvailable: false,
      reason: expect.stringContaining("was changed after it came from"),
    });
    await rm(skillFolder(board.project), { recursive: true });
    await board.integrations.restoreArtifact!({
      lineageId: "my-notes",
      sourceRevision: 1,
      expectedRevision: 2,
    });
    expect(await board.check()).toMatchObject({
      updateAvailable: false,
      template: "notes-board",
      reason: expect.stringContaining("Cake has no template with that name either"),
    });
  });

  it("does not compare a skill's template between two checkouts, but Cake's own", async () => {
    const board = await makeBoard();
    const checkout = join(board.root, "checkout");
    await writeTemplate(checkout, page("another branch"));
    const other = await board.session("other", checkout);
    await other.integrations.linkArtifact!("cake://artifact/my-notes");
    expect(await board.check("my-notes", other)).toMatchObject({
      updateAvailable: false,
      reason: expect.stringContaining("Which one is newer is unknown"),
    });

    await rm(skillFolder(checkout), { recursive: true });
    board.events.length = 0;
    await board.integrations.templateLibrary!.save({
      name: "notes-board",
      description: "Notes",
      instructions: "Data: {notes: string[]}.",
      language: "html",
      source: page("Cake's own"),
      sample: { notes: [] },
    });
    // Open windows look again.
    expect(board.events).toEqual([{ type: "widget-templates-invalidated" }]);
    expect(await board.check("my-notes", other)).toMatchObject({ updateAvailable: true });
  });
});
