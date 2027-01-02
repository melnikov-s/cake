/** @vitest-environment jsdom */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { Effect, Layer, ManagedRuntime, Schema } from "effect";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  ArtifactRevision,
  decodeArtifactLineageId,
} from "../../../src/contracts/artifacts/artifact-lineage";
import type { ArtifactRecord } from "../../../src/contracts/artifacts/artifact-contract";
import type { JsonValue } from "../../../src/contracts/serialization/json-contract";
import * as artifacts from "../../../src/domain/artifacts/globalArtifacts";
import { ArtifactHost } from "../../../src/renderer/components/artifact-host";
import { observeArtifactEvents } from "../../../src/renderer/observers/artifact-events";
import { ArtifactRuntime } from "../../../src/services/artifact-runtime/ArtifactRuntime";
import { ArtifactViews, ArtifactViewsLive } from "../../../src/services/artifacts/ArtifactViews";
import { AutomationRecords } from "../../../src/services/automations/AutomationRecords";
import {
  ClientConnections,
  ClientConnectionsLive,
} from "../../../src/services/clients/ClientConnections";
import { ClientEvents } from "../../../src/services/clients/ClientEvents";
import { ClientEventsLive } from "../../../src/services/clients/ClientEventsLive";
import {
  RendererRequestCoordinator,
  RendererRequestCoordinatorLive,
} from "../../../src/services/renderer-requests/RendererRequestCoordinator";
import { ArtifactStorage } from "../../../src/services/storage/ArtifactStorage";
import { AutomationStorage } from "../../../src/services/storage/AutomationStorage";
import { fakeApplicationState } from "../../helpers/fakes/applicationState";
import { fakeSessionFamilyStorage } from "../../helpers/fakes/sessionFamilyStorage";
import { minutesWidget as minutes } from "../../fixtures/minutes-widget";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { observerClient, observerRuntime } from "./observers/observer-test-runtime";
import { runningWidgets } from "./fixtures/running-widgets";
import { spoken, spokenCapture } from "./fixtures/spoken-capture";
import { createRendererStoreFixture } from "./renderer-store-fixture";

// An HTML widget needs no bundling, and the bundler does not load beside jsdom.
vi.mock("esbuild", () => ({ build: vi.fn() }));

interface WidgetApi {
  dictation: Record<"start" | "resume", () => Promise<unknown>>;
  chat: { send(message: unknown): Promise<unknown> };
  setTools(tools: unknown): Promise<unknown>;
}
interface Listed {
  tools: { name: string }[];
  views: { view: string; surface: string; sessionId: string | null; revision: number }[];
}

const lineageId = decodeArtifactLineageId("minutes");
const widget = {
  protocol: "cake.artifact/v1",
  id: lineageId,
  sessionId: "author",
  revision: 3,
  title: "Minutes",
  kind: "widget",
  payload: {
    language: "html",
    source: minutes,
    brief: "Minutes",
    generationSessionId: "private",
    browser: { digest: "c".repeat(64) },
  },
  fallback: { markdown: "Minutes" },
} as const;
const record: ArtifactRecord = {
  artifact: widget,
  workspacePath: "/project",
  digest: "d".repeat(64),
  createdAt: "",
  updatedAt: "",
};
const tool = (name: string) => ({
  name,
  description: "Reads the minutes",
  inputSchema: { type: "object" },
  outputSchema: true,
});

afterEach(cleanup);

/** The real `artifacts.tools` and `artifacts.call`, the real window requests and the real page. */
async function setup(backendTool?: string) {
  const revision = Schema.decodeUnknownSync(ArtifactRevision)({
    lineageId,
    metadata: {
      revision: 3,
      digest: "a".repeat(64),
      kind: "widget",
      publishedAt: "2026-01-01T00:00:00Z",
      publishedBySessionId: "author",
      workingDirectory: "/project",
    },
    snapshot: {
      ...widget,
      payload: {
        ...widget.payload,
        ...(backendTool && {
          runtime: { source: "return { tools: {} };", tools: [tool(backendTool)] },
        }),
      },
    },
  });
  const connections = Layer.merge(ClientConnectionsLive, ClientEventsLive);
  const backend = ManagedRuntime.make(
    Layer.mergeAll(
      RendererRequestCoordinatorLive.pipe(Layer.provideMerge(connections)),
      ArtifactViewsLive.pipe(Layer.provide(ClientConnectionsLive)),
      Layer.mock(ArtifactStorage, {
        read: () => Effect.succeed(revision),
        catalog: () =>
          Effect.succeed({
            lineages: [
              {
                id: lineageId,
                global: true,
                createdAt: "2026-01-01T00:00:00Z",
                latestRevision: revision.metadata.revision,
                revisions: [revision.metadata],
              },
            ],
            links: [],
          }),
      }),
      Layer.mock(ArtifactRuntime, {
        listTools: ({ runtime }) => Effect.succeed(runtime.tools),
        call: () => Effect.succeed("from the backend"),
        lifecycle: () => Effect.die("not used"),
      }),
      AutomationRecords.layer.pipe(Layer.provide(Layer.mock(AutomationStorage, {}))),
      fakeApplicationState(),
      fakeSessionFamilyStorage({}),
    ),
  );
  const { connectionId, events } = await backend.runPromise(
    Effect.gen(function* () {
      return {
        connectionId: (yield* ClientConnections).desktop(7),
        events: yield* ClientEvents,
      };
    }),
  );
  const audio = spokenCapture([spoken("The budget is approved", 0)]);
  const widgets = runningWidgets(minutes);
  const prompt = vi.fn();
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project" })],
    sessions: [sessionSummary({ sessionId: "planning", projectPath: "/project", title: "Plan" })],
    microphone: audio.speech.microphone,
    client: {
      dictation: audio.speech.dictation,
      inlineWidgets: { open: widgets.open },
      sessionChats: { prompt },
      artifacts: {
        stateRead: async () => ({ lineageId, version: 0, value: null }),
        catalog: async () => ({ items: [], offset: 0, limit: 50, total: 0, hasMore: false }),
        reportViewing: (report) =>
          backend.runPromise(
            Effect.flatMap(ArtifactViews, (views) => views.report(connectionId, report)),
          ),
        respondViewTool: ({ callId, result }) =>
          backend.runPromise(
            Effect.flatMap(RendererRequestCoordinator, (coordinator) =>
              coordinator.respondViewTool(connectionId, callId, result),
            ),
          ),
      },
    },
  });
  const { root } = fixture;
  const observer = observerRuntime(
    observerClient({ events: { artifacts: () => events.artifacts(connectionId) } }),
  );
  const stop = observeArtifactEvents(observer, root);
  const show = async (shown: Partial<React.ComponentProps<typeof ArtifactHost>> = {}) => {
    const host = render(
      <StoreProvider store={root}>
        <StoreProvider store={root.fullscreenSurfaceStore}>
          <ArtifactHost
            record={record}
            presentation="side-panel"
            stateSessionId="author"
            openedFrom="planning"
            inlineWidgets={root.inlineWidgetStore}
            {...shown}
          />
        </StoreProvider>
      </StoreProvider>,
    );
    const { frame, page } = await widgets.within(host.container);
    // SAFETY: the test widget publishes these for direct calls from its own code.
    return { ...host, frame, api: Reflect.get(page, "widget") as WidgetApi };
  };
  const invoke = (command: string, input: JsonValue) =>
    backend.runPromise(artifacts.invokeGlobalArtifactCommand(command, input, "an-agent"));
  const listed = async () =>
    // SAFETY: the output schema of artifacts.tools.
    (await invoke("artifacts.tools", { lineageId })) as unknown as Listed;
  return {
    root,
    audio,
    widgets,
    prompt,
    show,
    listed,
    connections: await backend.runPromise(ClientConnections),
    connectionId,
    call: (input: JsonValue = {}, more: { name?: string; view?: string } = {}) =>
      act(() => invoke("artifacts.call", { lineageId, name: "minutes.read", input, ...more })),
    /** Until the window has told the backend about this many views. */
    offered: (count: number) =>
      waitFor(async () => {
        const { views } = await listed();
        expect(views).toHaveLength(count);
        return views;
      }),
    async press(label: string) {
      const view = root.widgetViewsStore.views.find(({ actions }) =>
        actions.some((action) => action.label === label),
      )!;
      await act(async () => {
        view.press(view.actions.find((action) => action.label === label)!.id, true);
      });
    },
    async [Symbol.asyncDispose]() {
      cleanup();
      stop();
      await observer.dispose();
      widgets.close();
      fixture[Symbol.dispose]();
      await backend.dispose();
    },
  };
}

it("lets an agent read the live state of an open view", async () => {
  await using test = await setup();
  await expect(test.call()).rejects.toThrow(
    "neither its backend logic nor an open view has such a tool",
  );
  await test.show();
  const [view] = await test.offered(1);
  expect(view).toMatchObject({ surface: "artifacts", sessionId: "planning", revision: 3 });

  await test.press("Take minutes");
  await test.audio.wait(800);
  await test.press("Mark this moment");
  // The last word is there once a pause has ended the sentence.
  await test.audio.wait(1_600);
  expect(await test.call()).toEqual({ text: "The budget is approved", marks: [800] });
  expect(await test.call({ from: 900 }, { view: view!.view })).toMatchObject({ marks: [] });
});

it("makes the caller choose between open views, and calls no closed one", async () => {
  await using test = await setup();
  await test.show();
  const inline = await test.show({ presentation: "inline", openedFrom: null });
  const views = await test.offered(2);
  expect(views.map(({ surface }) => surface).sort()).toEqual(["artifacts", "chat"]);
  await expect(test.call()).rejects.toThrow(
    new RegExp(`2 open views offer minutes.read.*${views[0]!.view}.*${views[1]!.view}`),
  );
  const chosen = views.find(({ surface }) => surface === "chat")!.view;
  expect(await test.call({}, { view: chosen })).toEqual({ text: "", marks: [] });
  await expect(test.call({}, { view: chosen, name: "other" })).rejects.toThrow("has no tool other");

  inline.unmount();
  await test.offered(1);
  await expect(test.call({}, { view: chosen })).rejects.toThrow("is closed");
  expect(await test.call()).toEqual({ text: "", marks: [] });
  // The window itself can end without saying so.
  test.connections.release(test.connectionId);
  expect((await test.listed()).views).toEqual([]);
});

it("prefers the backend tool of the same name, unless the caller chose a view", async () => {
  await using test = await setup("minutes.read");
  await test.show();
  const [view] = await test.offered(1);
  expect((await test.listed()).tools).toMatchObject([{ name: "minutes.read" }]);
  expect(await test.call()).toBe("from the backend");
  expect(await test.call({}, { view: view!.view })).toEqual({ text: "", marks: [] });
});

it("ends a call when its view reloads or closes", async () => {
  await using test = await setup();
  const { api, frame, unmount } = await test.show();
  const handler = vi.fn(() => new Promise(() => {}));
  await act(() => api.setTools([{ ...tool("minutes.read"), handler }]));
  await test.offered(1);
  const reloaded = expect(test.call()).rejects.toThrow("may still have run");
  await waitFor(() => expect(handler).toHaveBeenCalled());
  const page = await act(() => test.widgets.load(frame));
  await reloaded;
  // The new document offered its own tools again.
  await waitFor(async () => expect(await test.call()).toEqual({ text: "", marks: [] }));

  // SAFETY: the test widget publishes these for direct calls from its own code.
  const next = Reflect.get(page, "widget") as WidgetApi;
  await act(() => next.setTools([{ ...tool("minutes.read"), handler }]));
  await test.offered(1);
  const closed = expect(test.call()).rejects.toThrow("may still have run");
  await waitFor(() => expect(handler).toHaveBeenCalledTimes(2));
  unmount();
  await closed;
});

it("checks tools, input and results, and passes on what went wrong", async () => {
  await using test = await setup();
  const { api } = await test.show();
  await test.offered(1);
  await expect(test.call({ from: "start" })).rejects.toThrow("from must be number");
  for (const invalid of [
    [tool("not a name")],
    [tool("same"), tool("same")],
    [{ ...tool("a"), description: "" }],
    [{ ...tool("a"), inputSchema: "object" }],
    [{ ...tool("a"), description: "x".repeat(4_097) }],
    Array.from({ length: 33 }, (_, index) => tool(`tool${index}`)),
    Array.from({ length: 20 }, (_, index) => ({
      ...tool(`tool${index}`),
      description: "x".repeat(4_000),
    })),
  ])
    await expect(api.setTools(invalid)).rejects.toThrow("Invalid tools");
  // The tools from before still work.
  expect(await test.call()).toEqual({ text: "", marks: [] });

  await act(() =>
    api.setTools([
      { ...tool("wrong"), outputSchema: { type: "string" }, handler: () => 5 },
      { ...tool("large"), handler: () => "x".repeat(1_000_001) },
      { ...tool("function"), handler: () => () => 1 },
      { ...tool("nothing"), handler: () => undefined },
      { ...tool("later"), outputSchema: { $async: true, type: "string" }, handler: () => 5 },
      {
        ...tool("failing"),
        handler: () => {
          throw new Error("The minutes are locked");
        },
      },
    ]),
  );
  await waitFor(async () => expect(await test.call({}, { name: "nothing" })).toBeNull());
  for (const [name, reason] of [
    ["wrong", "must be string"],
    ["large", "more than 1000000 characters"],
    ["function", "JSON"],
    ["later", "Asynchronous JSON schemas"],
    ["failing", "The minutes are locked"],
  ] as const)
    await expect(test.call({}, { name })).rejects.toThrow(reason);
});

it("counts no call as a click of the user", async () => {
  await using test = await setup();
  const { api } = await test.show();
  await act(() =>
    api.setTools([
      { ...tool("record"), handler: () => api.dictation.start() },
      { ...tool("send"), handler: () => api.chat.send({ text: "Hello" }) },
    ]),
  );
  await waitFor(() =>
    expect(test.call({}, { name: "record" })).rejects.toThrow("only right after the user clicks"),
  );
  await expect(test.call({}, { name: "send" })).rejects.toThrow("only after the user clicks");
  expect(test.audio.listening).toBe(false);
  expect(test.prompt).not.toHaveBeenCalled();
});
