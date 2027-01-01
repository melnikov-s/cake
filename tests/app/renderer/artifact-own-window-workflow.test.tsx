/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Schema } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import type { CakeArtifactV1 } from "../../../src/contracts/artifacts/artifact-contract";
import {
  ArtifactDigest,
  decodeArtifactLineageId,
  decodeArtifactRevisionNumber,
  formatArtifactRef,
} from "../../../src/contracts/artifacts/artifact-lineage";
import type { ArtifactState } from "../../../src/contracts/artifacts/artifact-state";
import type { ArtifactWindowTarget } from "../../../src/contracts/artifacts/artifact-window";
import type { JsonValue } from "../../../src/contracts/serialization/json-contract";
import {
  artifactWindowSnapshot,
  artifactWindowTarget,
} from "../../../src/renderer/bootstrap/start-artifact-window";
import type { Client } from "../../../src/renderer/client/Client";
import { RendererRoot } from "../../../src/renderer/components/renderer-root";
import type { RootStore } from "../../../src/renderer/stores/RootStore";
import { artifactObserverWorkflowEvents } from "./artifact-observer-workflow-events";
import { createCommandClientFinishFixture } from "./command-client-finish-fixture";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import type { TestClientOverrides } from "./test-client";

afterEach(cleanup);
const lineageId = decodeArtifactLineageId("floor-plan");
const reference = formatArtifactRef({ lineageId });
const digest = Schema.decodeUnknownSync(ArtifactDigest)("a".repeat(64));
const publishedAt = "2026-01-01T00:00:00.000Z";
const nothing = () => undefined;

/** The one backend that every window of Cake shares. */
function artifactBackend(kind: "markdown" | "widget") {
  let latest = 1;
  let state: ArtifactState = { lineageId, version: 1, value: "first" };
  let tokens = 0;
  const open = new Set<string>();
  const metadata = (revision: number) => ({
    revision: decodeArtifactRevisionNumber(revision),
    digest,
    kind,
    publishedAt,
    publishedBySessionId: "creator",
    workingDirectory: "/project",
  });
  const lineage = () => ({
    id: lineageId,
    global: false,
    title: "Floor plan",
    createdAt: publishedAt,
    latestRevision: decodeArtifactRevisionNumber(latest),
    latest: metadata(latest),
    stableRef: reference,
  });
  const snapshot = (revision: number): CakeArtifactV1 => {
    const shared = {
      protocol: "cake.artifact/v1" as const,
      id: lineageId,
      sessionId: "creator",
      revision,
      title: "Floor plan",
      fallback: { markdown: "Two rooms" },
    };
    return kind === "markdown"
      ? { ...shared, kind, payload: { markdown: `Rooms in revision ${revision}` } }
      : {
          ...shared,
          kind,
          payload: {
            language: "html",
            source: "<p>Editor</p>",
            brief: "Editor",
            generationSessionId: "private",
            browser: { digest: "b".repeat(64) },
          },
        };
  };
  const openArtifactWindow = vi.fn<Client["electron"]["openArtifactWindow"]>(
    async ({ lineageId: id }) => {
      const alreadyOpen = open.has(id);
      open.add(id);
      return { alreadyOpen };
    },
  );
  const stateReplace = vi.fn<Client["artifacts"]["stateReplace"]>(async (input) => {
    state = { lineageId, version: state.version + 1, value: input.value };
    return state;
  });
  const reportViewing = vi.fn<Client["artifacts"]["reportViewing"]>(async () => undefined);
  const client: TestClientOverrides = {
    electron: { setFullscreenSurfaceOpen: async () => undefined, openArtifactWindow },
    inlineWidgets: {
      open: async () => {
        const token = `00000000-0000-4000-8000-${String(++tokens).padStart(12, "0")}`;
        return { token, url: `cake-widget://document/${token}` };
      },
    },
    artifacts: {
      reportViewing,
      referenceMetadata: async (asked) => {
        if (asked !== reference) throw new Error(`Artifact not found: ${asked}`);
        const revision = metadata(latest);
        return {
          lineage: lineage(),
          revision,
          links: [],
          stableRef: reference,
          exactRef: reference,
        };
      },
      detail: async () => ({ lineage: lineage(), links: [], stableRef: reference }),
      history: async () => ({
        items: [metadata(latest)],
        offset: 0,
        limit: 50,
        total: 1,
        hasMore: false,
      }),
      catalog: async () => ({ items: [], offset: 0, limit: 50, total: 0, hasMore: false }),
      readExact: async (_id, revision) => ({
        lineageId,
        metadata: metadata(revision),
        snapshot: snapshot(revision),
      }),
      stateRead: async () => state,
      stateReplace,
    },
  };
  return {
    client,
    openArtifactWindow,
    stateReplace,
    reportViewing,
    publish: () => {
      latest += 1;
    },
  };
}

const mount = (rootStore: RootStore, variant?: "artifact") =>
  render(
    <RendererRoot
      rootStore={rootStore}
      variant={variant}
      openExternalUrl={nothing}
      openSession={nothing}
      openSubagent={nothing}
      openTodo={nothing}
    />,
  );

/** The artifact window, whose client rejects every request for a chat. */
function artifactWindow(client: TestClientOverrides, artifactPage: ArtifactWindowTarget) {
  const openChat = vi.fn(async () => {
    throw new Error("This window must not open a chat");
  });
  const fixture = createRendererStoreFixture({
    client: {
      ...client,
      cakeChats: { open: openChat },
      projectSessions: { open: openChat },
    },
    artifactPage,
  });
  return { ...fixture, openChat };
}

it("opens from the viewer and for an agent, for the chat that shows it", async () => {
  const backend = artifactBackend("markdown");
  using main = createCommandClientFinishFixture(backend.client);
  const view = mount(main.root);
  const user = userEvent.setup();
  await act(async () => main.root.navigationStore.openArtifact("calling", lineageId));
  await user.click(
    (await screen.findAllByRole("button", { name: "Open Floor plan in its own window" }))[0]!,
  );
  expect(backend.openArtifactWindow.mock.lastCall?.[0]).toEqual({
    lineageId,
    sessionId: "calling",
    chatTitle: "Planner",
  });

  for (const asked of [reference, "floor-plan", `${reference}@r1`])
    expect(await act(() => main.invoke("artifacts.open-window", { reference: asked }))).toEqual({
      ok: true,
      command: "artifacts.open-window",
      opened: { reference, alreadyOpen: true },
    });
  expect(backend.openArtifactWindow.mock.lastCall?.[0]).toEqual({
    lineageId,
    sessionId: "calling",
    chatTitle: "Planner",
  });

  const calls = backend.openArtifactWindow.mock.calls.length;
  expect(
    await act(() => main.invoke("artifacts.open-window", { reference: "missing" })),
  ).toMatchObject({ ok: false, error: expect.stringContaining("not found") });
  expect(backend.openArtifactWindow).toHaveBeenCalledTimes(calls);
  view.unmount();
});

it("closes the full-screen view after opening, and names no chat where there is none", async () => {
  const backend = artifactBackend("markdown");
  using main = createCommandClientFinishFixture(backend.client);
  const view = mount(main.root);
  await act(async () => main.root.navigationStore.openArtifact(undefined, lineageId));
  await screen.findByText("Rooms in revision 1");
  await userEvent
    .setup()
    .click(screen.getByRole("button", { name: "Open Floor plan in its own window" }));
  // Its creator is known, but the user did not open it from there.
  expect(backend.openArtifactWindow.mock.lastCall?.[0]).toEqual({ lineageId });
  await waitFor(() => expect(screen.queryByText("Rooms in revision 1")).toBeNull());
  view.unmount();
});

it("offers nothing in the browser version", async () => {
  const backend = artifactBackend("markdown");
  using browser = createRendererStoreFixture({ client: backend.client, browserHost: true });
  const view = mount(browser.root);
  await act(async () => browser.root.navigationStore.openArtifact(undefined, lineageId));
  await screen.findByText("Rooms in revision 1");
  expect(screen.queryByRole("button", { name: /in its own window/ })).toBeNull();
  await expect(browser.root.openArtifactWindow(lineageId)).rejects.toThrow("desktop app");
  expect(backend.openArtifactWindow).not.toHaveBeenCalled();
  view.unmount();
});

it("shows only the latest revision of the artifact and opens no chat", async () => {
  const backend = artifactBackend("markdown");
  using own = artifactWindow(backend.client, { lineageId, sessionId: "calling" });
  await using events = artifactObserverWorkflowEvents(own.root);
  const view = mount(own.root, "artifact");
  await screen.findByText("Rooms in revision 1");
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  await waitFor(() => expect(document.title).toContain("Floor plan"));
  // How an agent learns that it is open here, and for which chat.
  await waitFor(() =>
    expect(backend.reportViewing.mock.lastCall?.[0]).toMatchObject({
      navigation: { session: { sessionId: "calling", kind: "project-session" } },
      visible: [{ lineageId, revision: 1, surface: "window" }],
    }),
  );

  backend.publish();
  await act(() => events.emit({ type: "artifact-catalog-invalidated", lineageId }));
  await screen.findByText("Rooms in revision 2");
  expect(screen.queryByText("Rooms in revision 1")).toBeNull();
  expect(own.openChat).not.toHaveBeenCalled();
  view.unmount();
});

it("passes saved changes both ways between the chat and the window, which can close at any time", async () => {
  const backend = artifactBackend("widget");
  using main = createCommandClientFinishFixture(backend.client);
  using own = artifactWindow(backend.client, { lineageId, sessionId: "calling" });
  await using mainEvents = artifactObserverWorkflowEvents(main.root);
  await using ownEvents = artifactObserverWorkflowEvents(own.root);
  const mainView = mount(main.root);
  await act(async () => main.root.navigationStore.openArtifact("calling", lineageId));
  const ownView = mount(own.root, "artifact");
  const tokenPattern = /00000000-0000-4000-8000-\d{12}/;
  const widget = async (container: HTMLElement) => {
    const frame = await waitFor(() => {
      const found = container.querySelector("iframe");
      expect(found?.src).toMatch(tokenPattern);
      return found!;
    });
    const token = tokenPattern.exec(frame.src)![0];
    const posted = vi.spyOn(frame.contentWindow!, "postMessage");
    return {
      frame,
      save: (expectedVersion: number, value: JsonValue) =>
        act(() => {
          window.dispatchEvent(
            new MessageEvent("message", {
              source: frame.contentWindow,
              data: {
                source: "cake-inline-widget",
                token,
                type: "artifact-state-replace",
                value: { id: "save", expectedVersion, value },
              },
            }),
          );
        }),
      receives: (version: number, value: JsonValue) =>
        waitFor(() =>
          expect(posted).toHaveBeenCalledWith(
            expect.objectContaining({ type: "state", value: { lineageId, version, value } }),
            "*",
          ),
        ),
    };
  };
  const inChat = await widget(mainView.container);
  const inWindow = await widget(ownView.container);
  expect(inWindow.frame.getAttribute("sandbox")).toBe(inChat.frame.getAttribute("sandbox"));
  // The backend tells every window after a save.
  const announce = async () => {
    for (const events of [mainEvents, ownEvents])
      await act(() => events.emit({ type: "artifact-state-invalidated", lineageId }));
  };

  inWindow.save(1, "drawn with a pen");
  await waitFor(() => expect(backend.stateReplace).toHaveBeenCalledTimes(1));
  expect(backend.stateReplace.mock.lastCall?.[0]).toMatchObject({ sessionId: "calling" });
  await announce();
  await inChat.receives(2, "drawn with a pen");

  inChat.save(2, "corrected in the chat");
  await waitFor(() => expect(backend.stateReplace).toHaveBeenCalledTimes(2));
  await announce();
  await inWindow.receives(3, "corrected in the chat");

  ownView.unmount();
  inChat.save(3, "after closing");
  await waitFor(() => expect(backend.stateReplace).toHaveBeenCalledTimes(3));
  expect(inChat.frame.isConnected).toBe(true);
  expect(own.openChat).not.toHaveBeenCalled();
  mainView.unmount();
});

it("sends a repair to a chat and shows the way to it in the main window", async () => {
  const backend = artifactBackend("widget");
  const repairWidget = vi.fn<Client["artifacts"]["repairWidget"]>(async () => ({
    sessionId: "calling",
    title: "Planner",
  }));
  const reportWidgetError = vi.fn<Client["artifacts"]["reportWidgetError"]>(async () => undefined);
  const showMainWindow = vi.fn<Client["electron"]["showMainWindow"]>(async () => undefined);
  using own = artifactWindow(
    {
      ...backend.client,
      electron: { ...backend.client.electron, showMainWindow },
      artifacts: { ...backend.client.artifacts, repairWidget, reportWidgetError },
    },
    { lineageId, sessionId: "calling" },
  );
  const view = mount(own.root, "artifact");
  const frame = await waitFor(() => {
    const found = view.container.querySelector("iframe");
    expect(found?.src).toMatch(/00000000-/);
    return found!;
  });
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        data: {
          source: "cake-inline-widget",
          token: /00000000-0000-4000-8000-\d{12}/.exec(frame.src)![0],
          type: "error",
          value: "Error: no rooms",
        },
      }),
    );
  });
  const expected = { sessionId: "calling", lineageId, revision: 1, text: "Error: no rooms" };
  await waitFor(() =>
    expect(reportWidgetError.mock.calls).toEqual([[{ ...expected, kind: "stopped" }]]),
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: "Repair" }));
  await user.click(await screen.findByRole("button", { name: "Open chat" }));
  expect(repairWidget.mock.calls).toEqual([[expected]]);
  expect(showMainWindow.mock.calls).toEqual([["cake://session/calling"]]);
  expect(own.openChat).not.toHaveBeenCalled();
  view.unmount();
});

it.each([
  [{ stateSessionId: "other" }, { sessionId: "other" }],
  [{ attachmentId: "pinned" }, { attachmentId: "pinned" }],
])("reads the saved state of a widget from the Widgets tab with %o", async (state, access) => {
  const backend = artifactBackend("widget");
  const target = artifactWindowTarget(
    new URLSearchParams({
      artifactWindow: lineageId,
      openedFrom: "calling",
      ...("attachmentId" in state
        ? { attachment: state.attachmentId }
        : { stateFrom: state.stateSessionId }),
    }),
  );
  expect(target).toEqual({ lineageId, sessionId: "calling", ...state });
  const stateRead = vi.fn(backend.client.artifacts!.stateRead!);
  const callTool = vi.fn<Client["artifacts"]["callTool"]>(async () => null);
  using own = artifactWindow(
    { ...backend.client, artifacts: { ...backend.client.artifacts, stateRead, callTool } },
    target!,
  );
  const view = mount(own.root, "artifact");
  await waitFor(() => expect(stateRead).toHaveBeenCalled());
  expect(stateRead.mock.lastCall?.[0]).toEqual({ lineageId, ...access });
  // State access through another session's link does not make that session the caller.
  const frame = await waitFor(() => {
    const found = view.container.querySelector("iframe");
    expect(found?.src).toMatch(/00000000-/);
    return found!;
  });
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        data: {
          source: "cake-inline-widget",
          token: /00000000-0000-4000-8000-\d{12}/.exec(frame.src)![0],
          type: "artifact-tool-call",
          value: { id: "call", name: "refresh", input: {} },
        },
      }),
    );
  });
  await waitFor(() => expect(callTool).toHaveBeenCalled());
  expect(callTool.mock.lastCall?.[0]).toEqual({ lineageId, name: "refresh", input: {} });
  view.unmount();
});

it("takes only appearance and recording preferences from the main window's saved state", () => {
  const appearance = { state: { theme: "dark" }, children: {} };
  expect(
    artifactWindowSnapshot({
      state: { conversation: "calling" },
      children: {
        appShellStore: { state: { workspace: "home" }, children: {} },
        settingsStore: { state: { open: true }, children: { appearance } },
        dictationStore: {
          state: { enabled: true, deviceId: "external", textProcessingMode: "utility" },
        },
      },
    }),
  ).toEqual({
    state: {},
    children: {
      settingsStore: { state: {}, children: { appearance } },
      dictationStore: { state: { deviceId: "external", textProcessingMode: "utility" } },
    },
  });
  expect(artifactWindowSnapshot({ state: {}, children: {} })).toEqual({ state: {}, children: {} });
});
