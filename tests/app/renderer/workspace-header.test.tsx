/** @vitest-environment jsdom */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  WorkspaceChromeContext,
  WorkspaceHeader,
} from "../../../src/renderer/components/ui/workspace-header";
import { WorkspaceModeControls } from "../../../src/renderer/components/workspace-mode-controls";

afterEach(cleanup);

it.each([
  { browserHost: false, ideAvailable: true, names: ["Main", "VS Code", "Browser"] },
  { browserHost: true, ideAvailable: true, names: ["Main", "VS Code"] },
  { browserHost: false, ideAvailable: false, names: ["Main", "Browser"] },
])(
  "puts only available modes in the shell's separate mode target: $names",
  ({ browserHost, ideAvailable, names }) => {
    const mode = document.createElement("div");
    const actions = document.createElement("div");
    document.body.append(mode, actions);
    const view = render(
      <WorkspaceChromeContext value={{ mode, actions }}>
        <WorkspaceHeader title="Conversation">
          <button>Artifacts</button>
          <WorkspaceModeControls
            mode="normal"
            browserHost={browserHost}
            ideAvailable={ideAvailable}
            terminalAvailable={false}
            terminalOpen={false}
            onBackToAgent={vi.fn()}
            onOpenBrowser={vi.fn()}
            onOpenIde={vi.fn()}
            onToggleTerminal={vi.fn()}
          />
          <button>Work log</button>
        </WorkspaceHeader>
      </WorkspaceChromeContext>,
    );
    try {
      expect(screen.getByRole("banner").textContent).toBe("Conversation");
      expect(
        within(mode)
          .getAllByRole("button")
          .map((button) => button.getAttribute("aria-label")),
      ).toEqual(names);
      expect(
        within(actions)
          .getAllByRole("button")
          .map((button) => button.getAttribute("aria-label") ?? button.textContent),
      ).toEqual(["Artifacts", "Terminal", "Work log"]);
      expect(
        within(actions).getByRole("button", { name: "Terminal" }).hasAttribute("disabled"),
      ).toBe(true);
    } finally {
      view.unmount();
      mode.remove();
      actions.remove();
    }
  },
);

it("keeps the compact drop-down title and actions inline", () => {
  render(
    <WorkspaceHeader compact title="Cake Chat" titleLeading={<button>Destination</button>}>
      <button>Close</button>
    </WorkspaceHeader>,
  );
  expect(
    within(screen.getByRole("banner"))
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Destination", "Close"]);
});
