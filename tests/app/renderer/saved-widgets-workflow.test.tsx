/** @vitest-environment jsdom */
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { Effect } from "effect";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeArtifactLineageId } from "../../../src/contracts/artifacts/artifact-lineage";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import type { ArtifactState } from "../../../src/contracts/artifacts/artifact-state";
import type { Client } from "../../../src/renderer/client/Client";
import { ArtifactHost } from "../../../src/renderer/components/artifact-host";
import { widgetTokenPlaceholder } from "../../../src/services/widgets/inline-widget-frame-document";
import { WidgetBrowserOutputs } from "../../../src/services/widgets/WidgetBrowserOutputs";
import { makeWidgetBrowserOutputsLive } from "../../../src/services/widgets/WidgetBrowserOutputsLive";
import {
  restoreSavedWidget,
  savedWidget,
  savedWidgets,
  type SavedWidgetName,
} from "../../fixtures/saved-widgets";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { runningWidgets } from "./fixtures/running-widgets";
import { createRendererStoreFixture } from "./renderer-store-fixture";

// Saved widgets are never compiled again, and the bundler does not load beside jsdom.
vi.mock("esbuild", () => ({ build: vi.fn() }));

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cake-saved-widgets-"));
});
afterEach(async () => {
  cleanup();
  await rm(root, { recursive: true, force: true });
});

const lineageId = decodeArtifactLineageId("counter");

/** Opened now, or still open from before Cake was updated, with the script that it was saved with. */
type Opened = "now" | "before the update";

async function openCounter(name: SavedWidgetName, opened: Opened) {
  const { language, source, document } = savedWidget(name);
  const browser = await restoreSavedWidget(root, name);
  const widgets = runningWidgets(async () => {
    if (opened === "now")
      return Effect.runPromise(
        Effect.flatMap(WidgetBrowserOutputs, (outputs) => outputs.open(browser)).pipe(
          Effect.provide(makeWidgetBrowserOutputsLive(root)),
        ),
      );
    const token = randomUUID();
    return { token, document: document.replaceAll(widgetTokenPlaceholder, token) };
  });
  let saved: ArtifactState = { lineageId, version: 7, value: { count: 4 } };
  const cakeCall = vi.fn<Client["artifacts"]["cakeCall"]>(async () => ({ sessions: ["planning"] }));
  const problems = vi.fn<Client["artifacts"]["reportWidgetError"]>(async () => undefined);
  const respondViewTool = vi.fn<Client["artifacts"]["respondViewTool"]>(async () => undefined);
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project" })],
    sessions: [sessionSummary({ sessionId: "planning", projectPath: "/project", title: "Plan" })],
    client: {
      inlineWidgets: { open: widgets.open },
      widgetUpdates: {
        events: ({ topic }, consume) => {
          queueMicrotask(() => consume({ kind: "ready", topic }));
          return () => undefined;
        },
      },
      artifacts: {
        stateRead: async () => saved,
        stateReplace: async ({ value, expectedVersion }) => {
          expect(expectedVersion).toBe(saved.version);
          saved = { ...saved, version: saved.version + 1, value };
          return saved;
        },
        cakeCall,
        respondViewTool,
        reportWidgetError: problems,
        reportViewing: async () => undefined,
        catalog: async () => ({ items: [], offset: 0, limit: 50, total: 0, hasMore: false }),
      },
    },
  });
  const stores = fixture.root;
  const host = render(
    <StoreProvider store={stores}>
      <StoreProvider store={stores.fullscreenSurfaceStore}>
        <ArtifactHost
          record={{
            artifact: {
              protocol: "cake.artifact/v1",
              id: lineageId,
              sessionId: "author",
              revision: 1,
              kind: "widget",
              payload: { language, source, brief: "Counter", browser },
              fallback: { markdown: "Counter" },
            },
            workspacePath: "/project",
            digest: "d".repeat(64),
            createdAt: "",
            updatedAt: "",
          }}
          presentation="side-panel"
          stateSessionId="author"
          openedFrom="planning"
          inlineWidgets={stores.inlineWidgetStore}
        />
      </StoreProvider>
    </StoreProvider>,
  );
  const { page } = await widgets.within(host.container);
  return {
    page,
    stores,
    cakeCall,
    respondViewTool,
    problems,
    saved: () => saved,
    shows: (id: string, text: string) =>
      waitFor(() => expect(page.document.getElementById(id)?.textContent).toBe(text)),
    click: (id: string) => act(async () => page.document.getElementById(id)!.click()),
    [Symbol.dispose]() {
      cleanup();
      widgets.close();
      fixture[Symbol.dispose]();
    },
  };
}

describe.each<Opened>(["now", "before the update"])("a saved widget opened %s", (opened) => {
  it.each(savedWidgets)("keeps its data and saves: %s", async (name) => {
    using counter = await openCounter(name, opened);
    await counter.shows("count", "4");
    await counter.click("add");
    expect(counter.problems.mock.calls).toEqual([]);
    await counter.shows("count", "5");
    await counter.click("add");
    await counter.shows("count", "6");
    expect(counter.saved()).toMatchObject({ version: 9, value: { count: 6 } });
  });

  it.each(["2026-11-11-react", "2027-01-01-html", "2027-01-01-react"] as const)(
    "runs commands, and follows events and its chat: %s",
    async (name) => {
      using counter = await openCounter(name, opened);
      await counter.shows("session", CAKE_CHAT_SESSION_ID);
      await counter.shows("event", "ready");
      await counter.click("ask");
      await counter.shows("answer", '{"sessions":["planning"]}');
      expect(counter.cakeCall.mock.calls.map(([input]) => input)).toMatchObject([
        { lineageId, command: "sessions.list", input: { limit: 1 } },
      ]);
    },
  );

  it.each(["2027-01-01-html", "2027-01-01-react"] as const)(
    "offers its toolbar button and its tool: %s",
    async (name) => {
      using counter = await openCounter(name, opened);
      await counter.shows("surface", "artifacts");
      const view = await waitFor(() => {
        const [found] = counter.stores.widgetViewsStore.views;
        expect(found).toMatchObject({
          actions: [{ label: "Add one" }],
          tools: [{ name: "counter.read" }],
        });
        return found!;
      });
      await counter.shows("count", "4");
      await act(async () => view.press("add", true));
      await counter.shows("count", "5");
      await act(() =>
        counter.stores.widgetViewsStore.callTool({
          callId: "call",
          view: view.viewId,
          name: "counter.read",
          input: {},
        }),
      );
      expect(counter.respondViewTool.mock.calls.map(([input]) => input)).toEqual([
        { callId: "call", result: { ok: true, value: { count: 5 } } },
      ]);
    },
  );
});

it("gives a widget from before the SDK had them what Cake offers today", async () => {
  using counter = await openCounter("2026-10-12-react", "now");
  await counter.shows("count", "4");
  const { cake, cakeArtifact } = counter.page as unknown as {
    cake: { view: { getCurrent(): Promise<{ surface: string }> } };
    cakeArtifact: { update(edits: object[]): Promise<{ version: number }> };
  };
  expect((await cake.view.getCurrent()).surface).toBe("artifacts");
  expect(cakeArtifact.update).toBeTypeOf("function");
});
