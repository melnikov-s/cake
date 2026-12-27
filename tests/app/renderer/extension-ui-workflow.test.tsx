/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CakeEvent } from "../../../src/contracts/application/cake-rpc-contract";
import type { Client } from "../../../src/renderer/client/Client";
import { App } from "../../../src/renderer/components/app";
import { toStoreEvent } from "../../../src/renderer/events/StoreEvent";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const requestId = "00000000-0000-4000-8000-000000000001";
const uiRequestId = "00000000-0000-4000-8000-000000000002";
type UiRequest = Extract<CakeEvent, { type: "ui-request" }>;

function renderExtensionUi(respondToUi: Client["artifacts"]["respondToUi"], withSession = false) {
  const fixture = createRendererStoreFixture({
    projects: withSession ? [projectRecord({ path: "/project", name: "Project" })] : [],
    sessions: withSession
      ? ["session-1", "session-2"].map((sessionId) =>
          sessionSummary({ sessionId, projectPath: "/project" }),
        )
      : [],
    client: {
      projectSessions: { open: async () => undefined },
      workspaces: { loadStagedSlashCommands: async () => [] },
      artifacts: { respondToUi, effective: async () => [] },
    },
  });
  // This fixture exercises the extension landing surface, not global Cake Chat startup.
  if (!withSession) fixture.root.navigationStore.showEmptyWorkbench();
  if (withSession) {
    fixture.root.sessionRegistry.load("session-1", "/project");
    applyConversationUpdate(fixture.models.projectConversation("session-1", "/project"), {
      _tag: "Snapshot",
      revision: 1,
      snapshot: {
        sessionId: "session-1",
        sessionFile: "/sessions/one.jsonl",
        parts: [],
        models: [],
        thinkingLevel: "off",
        availableThinkingLevels: ["off"],
        streaming: false,
        diagnostics: [],
        commands: [],
        compatibility: { resources: [], diagnostics: [] },
        extensionUi: { statuses: [] },
        tree: [],
      },
    });
    fixture.root.navigationStore.selectProjectSession("session-1");
    fixture.root.projectWorkbenchStore.showLoadedSession("session-1");
    fixture.root.sessionLayoutStore.ensureSession("session-1");
  }
  let revision = 1;
  const view = render(
    <StoreProvider store={fixture.root}>
      <App />
    </StoreProvider>,
  );
  async function publish(event: CakeEvent) {
    await act(async () => {
      const translated = toStoreEvent(event);
      if (!translated) throw new Error(`Unsupported extension event: ${event.type}`);
      fixture.root.extensionUiStore.receive(translated);
    });
  }
  return {
    user: userEvent.setup(),
    publish,
    setStatus(key: string, text: string | undefined) {
      act(() =>
        applyConversationUpdate(fixture.models.projectConversation("session-1", "/project"), {
          _tag: "Event",
          revision: ++revision,
          event: {
            _tag: "ExtensionUi",
            sessionId: "session-1",
            event: { kind: "status", key, ...(text === undefined ? null : { text }) },
          },
        }),
      );
    },
    openSettings() {
      act(() => fixture.root.navigationStore.showSettings());
    },
    navigateToSession(sessionId: string) {
      act(() => {
        fixture.root.sessionRegistry.load(sessionId, "/project");
        fixture.root.navigationStore.showLoadedProjectSession(sessionId);
      });
    },
    request(overrides: Partial<UiRequest> = {}) {
      return publish({
        type: "ui-request",
        requestId,
        uiRequestId,
        sessionId: "provider-settings:1",
        kind: "secret",
        title: "Provider authentication",
        message: "Enter your API key",
        ...overrides,
      });
    },
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

beforeEach(() => {
  Object.defineProperty(SVGElement.prototype, "getBBox", {
    configurable: true,
    value: () => ({ x: 0, y: 0, width: 24, height: 24 }),
  });
  vi.stubGlobal("matchMedia", (query: string): MediaQueryList => ({
    media: query,
    matches: query === "(prefers-reduced-motion: reduce)",
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
  }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Reflect.deleteProperty(SVGElement.prototype, "getBBox");
  vi.unstubAllGlobals();
});

const response = (value: string | undefined, cancelled = false) => ({
  operationId: requestId,
  uiRequestId,
  sessionId: "provider-settings:1",
  value,
  cancelled,
});

describe("Extension UI workflow", () => {
  it("submits session-less provider credentials and dismisses the request", async () => {
    const respond = vi.fn<Client["artifacts"]["respondToUi"]>(async () => undefined);
    using fixture = renderExtensionUi(respond);
    await fixture.request();
    expect(screen.getByRole("alertdialog", { name: "Provider authentication" })).toBeDefined();
    expect(screen.getByText("Enter your API key")).toBeDefined();
    const input = screen.getByLabelText("Provider authentication", { selector: "input" });
    expect(input.getAttribute("type")).toBe("password");
    await fixture.user.type(input, "secret-key");
    await fixture.user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(respond).toHaveBeenCalledExactlyOnceWith(response("secret-key"));
  });

  it("returns selected option IDs and edited multiline text rather than presentation labels", async () => {
    const respond = vi.fn<Client["artifacts"]["respondToUi"]>(async () => undefined);
    using fixture = renderExtensionUi(respond);
    await fixture.request({
      kind: "select",
      title: "Deployment target",
      options: [
        { id: "staging", label: "Preview environment" },
        { id: "prod", label: "Production" },
      ],
    });
    await fixture.user.selectOptions(
      screen.getByRole("combobox", { name: "Deployment target" }),
      "staging",
    );
    await fixture.user.click(screen.getByRole("button", { name: "Continue" }));
    expect(respond).toHaveBeenLastCalledWith(response("staging"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await fixture.request({
      kind: "editor",
      title: "Release notes",
      initialValue: "Initial notes",
      multiline: true,
    });
    const editor = screen.getByRole("textbox", { name: "Release notes" });
    expect(editor.getAttribute("placeholder")).toBeNull();
    await fixture.user.clear(editor);
    await fixture.user.type(editor, "Summary\nChanges");
    await fixture.user.click(screen.getByRole("button", { name: "Continue" }));
    expect(respond).toHaveBeenLastCalledWith(response("Summary\nChanges"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it.each([
    ["Confirm", "true", false],
    ["Decline", "false", false],
    ["Cancel", undefined, true],
  ] as const)(
    "distinguishes %s from the other confirmation responses",
    async (action, value, cancelled) => {
      const respond = vi.fn<Client["artifacts"]["respondToUi"]>(async () => undefined);
      using fixture = renderExtensionUi(respond);
      await fixture.request({
        kind: "confirm",
        title: "Publish changes",
        message: "Publish this release?",
      });
      await fixture.user.click(screen.getByRole("button", { name: action }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
      expect(respond).toHaveBeenCalledExactlyOnceWith(response(value, cancelled));
    },
  );

  it("shows a failed response and accepts a subsequent request", async () => {
    const respond = vi
      .fn<Client["artifacts"]["respondToUi"]>()
      .mockRejectedValueOnce(new Error("Authentication service unavailable"))
      .mockResolvedValue(undefined);
    using fixture = renderExtensionUi(respond);
    await fixture.request({ kind: "text", title: "Account" });
    await fixture.user.type(screen.getByRole("textbox", { name: "Account" }), "first");
    await fixture.user.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByText("Authentication service unavailable");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await fixture.request({ kind: "manual_code", title: "Verification code" });
    await fixture.user.type(screen.getByRole("textbox", { name: "Verification code" }), "123456");
    await fixture.user.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() =>
      expect(screen.queryByText("Authentication service unavailable")).toBeNull(),
    );
    expect(respond).toHaveBeenLastCalledWith(response("123456"));
  });

  it("applies editor intents only to the active composer and dismisses extension notifications", async () => {
    using fixture = renderExtensionUi(async () => undefined, true);
    const composer = screen.getByRole("combobox", { name: "Message" });
    await fixture.user.type(composer, "existing");
    await fixture.publish({
      type: "extension-ui-intent",
      sessionId: "session-1",
      intent: { kind: "editor-text", text: " appended", mode: "insert" },
    });
    await fixture.publish({
      type: "extension-ui-intent",
      sessionId: "other",
      intent: { kind: "editor-text", text: "wrong", mode: "replace" },
    });
    expect(screen.getByDisplayValue("existing appended")).toBe(composer);
    await fixture.publish({
      type: "extension-ui-intent",
      sessionId: "session-1",
      intent: { kind: "notify", id: "notice", message: "Connected", tone: "info" },
    });
    await fixture.user.click(screen.getByRole("button", { name: "Extension Connected" }));
    expect(screen.queryByText("Connected")).toBeNull();
  });

  it("shows live extension statuses once, above the composer", async () => {
    using fixture = renderExtensionUi(async () => undefined, true);
    fixture.setStatus("lens", "ready");
    const status = screen.getByRole("status", { name: "Session status" });
    expect(status.textContent).toContain("lens ready");
    const composer = screen.getByRole("combobox", { name: "Message" });
    expect(status.closest('[data-slot="composer-stack"]')?.contains(composer)).toBe(true);
    expect(status.compareDocumentPosition(composer)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    fixture.setStatus("lens", undefined);
    expect(screen.queryByRole("status", { name: "Session status" })).toBeNull();
  });

  it("shows notices from the Project Session that Settings acts on while Settings covers it", async () => {
    using fixture = renderExtensionUi(async () => undefined, true);
    fixture.openSettings();
    // Settings > MCP servers > Sign in runs Pi's native command in this session; its
    // notice carries the browser sign-in URL.
    await fixture.publish({
      type: "extension-ui-intent",
      sessionId: "session-1",
      intent: { kind: "notify", id: "sign-in", message: "Sign in to MCP", tone: "info" },
    });
    await fixture.publish({
      type: "extension-ui-intent",
      sessionId: "session-2",
      intent: { kind: "notify", id: "other", message: "Other session", tone: "info" },
    });
    expect(screen.getByRole("button", { name: "Extension Sign in to MCP" })).toBeDefined();
    expect(screen.queryByText("Other session")).toBeNull();
  });

  it("keeps a focused notice while another expires, then dismisses it with Enter", async () => {
    using fixture = renderExtensionUi(async () => undefined, true);
    vi.useFakeTimers();
    const notify = (id: string, message: string, tone: "info" | "error") =>
      fixture.publish({
        type: "extension-ui-intent",
        sessionId: "session-1",
        intent: { kind: "notify", id, message, tone },
      });
    await notify("focused", "Keyboard dismissal", "info");
    const focused = screen.getByRole("button", { name: "Extension Keyboard dismissal" });
    act(() => focused.focus());
    await notify("idle", "Could not connect", "error");
    expect(screen.getByRole("button", { name: "Extension Could not connect" })).toBeDefined();
    act(() => vi.advanceTimersByTime(8_000));
    expect(screen.queryByText("Could not connect")).toBeNull();
    expect(document.activeElement).toBe(focused);
    vi.useRealTimers();
    await fixture.user.keyboard("{Enter}");
    expect(screen.queryByText("Keyboard dismissal")).toBeNull();
    expect(screen.getByRole("combobox", { name: "Message" })).toBeDefined();
  });

  it("expires extension notices, restarts matching notices, and clears them on session navigation", async () => {
    using fixture = renderExtensionUi(async () => undefined, true);
    vi.useFakeTimers();
    const notify = (message: string, sessionId = "session-1") =>
      fixture.publish({
        type: "extension-ui-intent",
        sessionId,
        intent: { kind: "notify", id: "notice", message, tone: "error" },
      });
    await notify("Old message");
    act(() => vi.advanceTimersByTime(4_000));
    await notify("Replacement");
    expect(screen.queryByText("Old message")).toBeNull();
    act(() => vi.advanceTimersByTime(7_999));
    const notice = screen.getByRole("button", { name: "Extension Replacement" });
    act(() => notice.focus());
    act(() => vi.advanceTimersByTime(8_000));
    expect(document.activeElement).toBe(notice);
    act(() => notice.blur());
    act(() => vi.advanceTimersByTime(8_000));
    expect(screen.queryByText("Replacement")).toBeNull();

    await notify("Cleared by navigation");
    act(() => vi.advanceTimersByTime(4_000));
    fixture.navigateToSession("session-2");
    expect(screen.queryByText("Cleared by navigation")).toBeNull();
    await notify("Wrong session");
    expect(screen.queryByText("Wrong session")).toBeNull();
    await notify("Same ID in the new session", "session-2");
    act(() => vi.advanceTimersByTime(4_000));
    expect(screen.getByText("Same ID in the new session")).toBeDefined();
    act(() => vi.advanceTimersByTime(4_000));
    expect(screen.queryByText("Same ID in the new session")).toBeNull();
  });
});
