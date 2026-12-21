/** @vitest-environment jsdom */
import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IntegrationPluginInfo } from "../../../src/contracts/integrations/plugins";
import type { Client } from "../../../src/renderer/client/Client";
import { projectRecord } from "./fixtures/catalog-fixtures";
import { renderSidebarNavigation } from "./sidebar-navigation-fixture";

beforeEach(() => {
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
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
  vi.unstubAllGlobals();
});

const project = projectRecord({ path: "/cake" });
const pi: IntegrationPluginInfo = { id: "pi", name: "Pi", builtin: true };
const codex: IntegrationPluginInfo = { id: "codex", name: "Codex", builtin: false };
const claude: IntegrationPluginInfo = { id: "claude", name: "Claude Code", builtin: false };
const broken: IntegrationPluginInfo = {
  id: "broken",
  name: "Broken",
  builtin: false,
  error: "Failed to load",
};

function setup(
  entries: readonly IntegrationPluginInfo[],
  attach: Client["projectSessions"]["attach"],
) {
  const menu = vi.fn<Client["electron"]["showProjectContextMenu"]>(async (input) =>
    input.canAttachSession ? "attach-session" : undefined,
  );
  const list = vi.fn<Client["integrationPlugins"]["list"]>(async () => entries);
  const fixture = renderSidebarNavigation({
    projects: [project],
    client: {
      electron: { showProjectContextMenu: menu },
      integrationPlugins: { list },
      projectSessions: { attach },
    },
  });
  const openSession = vi.spyOn(fixture.root.navigationStore, "openSession").mockResolvedValue(true);
  return {
    ...fixture,
    menu,
    list,
    openSession,
    async openMenu() {
      await fixture.user.pointer({
        target: screen.getByRole("button", { name: "Open Project Chat for cake" }),
        keys: "[MouseRight]",
      });
    },
  };
}

describe("Attach an existing integration session from the project menu", () => {
  it("validates input, reports a rejected ID inline, then attaches and opens the session", async () => {
    const attach = vi.fn<Client["projectSessions"]["attach"]>(async (input) => {
      if (input.nativeRef === "missing")
        throw new Error("Claude Code has no session missing in this project");
      return {
        sessionId: "attached-1",
        projectPath: "/cake",
        workingDirectory: "/cake",
        attached: true,
      };
    });
    using fixture = setup([pi, codex, claude, broken], attach);
    await fixture.openMenu();
    expect(fixture.menu).toHaveBeenCalledWith(
      expect.objectContaining({ path: "/cake", canAttachSession: true }),
    );
    const dialog = within(await screen.findByRole("dialog", { name: "Attach session" }));
    const integration = dialog.getByRole("combobox", { name: "Integration" });
    // Only installed, healthy custom integrations; Pi is never attached by ID.
    expect(
      within(integration)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Codex", "Claude Code"]);
    await fixture.user.selectOptions(integration, "claude");

    const id = dialog.getByRole("textbox", { name: "Session ID" });
    expect(id.getAttribute("aria-invalid")).toBeNull();
    await fixture.user.click(dialog.getByRole("button", { name: "Attach" }));
    expect(id.getAttribute("aria-invalid")).toBe("true");
    expect(dialog.getByText("Enter the external session ID.")).toBeTruthy();
    expect(attach).not.toHaveBeenCalled();

    await fixture.user.type(id, "missing");
    await fixture.user.click(dialog.getByRole("button", { name: "Attach" }));
    expect((await dialog.findByRole("alert")).textContent).toContain(
      "Claude Code has no session missing in this project",
    );
    expect(fixture.openSession).not.toHaveBeenCalled();

    await fixture.user.clear(id);
    await fixture.user.type(id, "  thread_42  ");
    // Editing clears the stale rejection.
    expect(dialog.queryByRole("alert")).toBeNull();
    await fixture.user.click(dialog.getByRole("button", { name: "Attach" }));
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Attach session" })).toBeNull(),
    );
    expect(attach).toHaveBeenLastCalledWith(
      { projectPath: "/cake", integration: "claude", nativeRef: "thread_42" },
      expect.anything(),
    );
    expect(fixture.openSession).toHaveBeenCalledExactlyOnceWith("attached-1");
    // The installed directory is read once; no external sessions are listed.
    expect(fixture.list).toHaveBeenCalledTimes(1);
  });

  it("hides the action when only Pi is installed", async () => {
    const attach = vi.fn<Client["projectSessions"]["attach"]>();
    using fixture = setup([pi, broken], attach);
    await fixture.openMenu();
    await waitFor(() =>
      expect(fixture.menu).toHaveBeenCalledWith(
        expect.objectContaining({ path: "/cake", canAttachSession: false }),
      ),
    );
    expect(screen.queryByRole("dialog", { name: "Attach session" })).toBeNull();
    expect(attach).not.toHaveBeenCalled();
  });
});
