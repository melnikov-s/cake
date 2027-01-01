/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Client } from "../../../src/renderer/client/Client";
import { renderAppShellNavigation } from "./app-shell-navigation-fixture";

beforeEach(() => {
  vi.stubGlobal("PointerEvent", MouseEvent);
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
  Reflect.deleteProperty(SVGElement.prototype, "getBBox");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function expectPane(sessionId: string) {
  await waitFor(() =>
    expect(
      document.querySelector('[data-slot="session-pane"]')?.getAttribute("data-session-id"),
    ).toBe(sessionId),
  );
  expect(screen.getByRole("navigation", { name: "Conversation identity" }).textContent).toContain(
    `${sessionId} conversation`,
  );
}
async function expectSession(sessionId: string, draft?: string) {
  await expectPane(sessionId);
  const composer = await screen.findByPlaceholderText(`Ask Cake to work in ${sessionId}…`);
  if (draft !== undefined) expect(composer).toHaveProperty("value", draft);
}

it("hides history buttons while preserving boundaries, drafts and shortcuts", async () => {
  using fixture = renderAppShellNavigation({}, { history: ["alpha"] });
  expect(screen.queryByRole("group", { name: "Conversation history" })).toBeNull();
  expect(fixture.root.navigationStore.canGoBack).toBe(false);
  expect(fixture.root.navigationStore.canGoForward).toBe(false);
  await fixture.user.type(screen.getByRole("combobox", { name: "Message" }), "Alpha draft");
  await fixture.selectSession("beta");
  await fixture.user.type(screen.getByRole("combobox", { name: "Message" }), "Beta draft");
  expect(fixture.root.navigationStore.canGoBack).toBe(true);
  expect(fixture.root.navigationStore.canGoForward).toBe(false);
  await fixture.pressHistory("back");
  await expectSession("alpha", "Alpha draft");
  expect(fixture.root.navigationStore.canGoBack).toBe(false);
  expect(fixture.root.navigationStore.canGoForward).toBe(true);
  await fixture.pressHistory("forward");
  await expectSession("beta", "Beta draft");
  fireEvent.mouseUp(screen.getByRole("main"), { button: 3 });
  await expectSession("alpha", "Alpha draft");
  fireEvent.mouseUp(screen.getByRole("main"), { button: 4 });
  await expectSession("beta", "Beta draft");
  expect(fixture.root.sessionLayoutStore.history).toEqual(["alpha", "beta"]);
  await fixture.pressHistory("back");
  await expectSession("alpha");
  await fixture.selectSession("gamma");
  expect(fixture.root.navigationStore.canGoForward).toBe(false);
  expect(fixture.root.sessionLayoutStore.history).toEqual(["alpha", "gamma"]);
});

it("preserves pane-local traversal before returning through window history", async () => {
  using fixture = renderAppShellNavigation({}, { history: ["alpha", "beta"] });
  await fixture.user.click(screen.getByRole("button", { name: "Open Cake Chat" }));
  expect(screen.getByRole("combobox", { name: "Message Cake Chat" })).toBeDefined();
  await fixture.pressHistory("back");
  await expectSession("beta");
  await fixture.pressHistory("back");
  await expectSession("alpha");
  await fixture.pressHistory("forward");
  await expectSession("beta");
  await fixture.pressHistory("forward");
  expect(await screen.findByRole("combobox", { name: "Message Cake Chat" })).toBeDefined();
  expect(fixture.root.navigationStore.canGoForward).toBe(false);
});

it("keeps an unavailable local history target from changing the header, composer or either cursor", async () => {
  const lookup = vi.fn<Client["projectSessions"]["lookup"]>(async () => {
    throw new Error("History target no longer exists");
  });
  using fixture = renderAppShellNavigation(
    { projectSessions: { lookup } },
    { history: ["alpha", "beta", "gamma"], unhydratedIds: ["beta"] },
  );
  await fixture.user.type(screen.getByRole("combobox", { name: "Message" }), "Gamma draft");
  await fixture.pressHistory("back");
  await screen.findByText("History target no longer exists");
  await expectSession("gamma", "Gamma draft");
  expect(fixture.root.sessionLayoutStore.historyCursor).toBe(2);
  expect(fixture.root.appShellStore.canGoForward).toBe(false);
  expect(fixture.root.navigationStore.canGoForward).toBe(false);
  expect(screen.queryByRole("combobox", { name: "Message Cake Chat" })).toBeNull();
  await fixture.pressHistory("back");
  await waitFor(() => expect(lookup).toHaveBeenCalledTimes(2));
  await expectSession("gamma", "Gamma draft");
});

it("does not let a deferred history visit hijack a newer selection or corrupt its forward branch", async () => {
  const pending = Promise.withResolvers<void>();
  const open = vi.fn<Client["projectSessions"]["open"]>(({ sessionId }) =>
    sessionId === "beta" ? pending.promise : Promise.resolve(),
  );
  using fixture = renderAppShellNavigation(
    { projectSessions: { open } },
    { history: ["alpha", "beta", "gamma"], unhydratedIds: ["beta"] },
  );
  await fixture.pressHistory("back");
  await waitFor(() => expect(open).toHaveBeenCalled());
  await expectPane("gamma");
  expect(fixture.root.navigationStore.canGoForward).toBe(false);
  await fixture.selectSession("alpha");
  await act(async () => pending.resolve());
  await fixture.publishHydrated("beta");
  await expectSession("alpha");
  expect(fixture.root.sessionLayoutStore.history).toEqual(["alpha", "beta", "gamma", "alpha"]);
  expect(fixture.root.navigationStore.canGoForward).toBe(false);
});
