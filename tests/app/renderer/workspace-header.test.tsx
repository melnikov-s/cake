/** @vitest-environment jsdom */
import { cleanup, render, screen, within } from "@testing-library/react";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, expect, it } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import {
  WorkspaceChromeContext,
  WorkspaceHeader,
} from "../../../src/renderer/components/ui/workspace-header";
import { WorkspaceModeControls } from "../../../src/renderer/components/workspace-mode-controls";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

afterEach(cleanup);

it.each([
  { chat: "session", browserHost: false, names: ["Main", "VS Code", "Browser"] },
  { chat: "session", browserHost: true, names: ["Main", "VS Code"] },
  { chat: "session", browserHost: true, editorAvailable: false, names: [] },
  // Cake Chat has no project folder to open in the editor.
  { chat: "Cake Chat", browserHost: false, names: ["Main", "Browser"] },
] as const)("offers only the modes that $chat has: $names", ({ chat, names, ...host }) => {
  using fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project" })],
    sessions: [sessionSummary({ sessionId: "modes", projectPath: "/project" })],
    ...host,
  });
  const { root } = fixture;
  if (chat === "session") {
    root.sessionRegistry.load("modes", "/project");
    root.navigationStore.showLoadedProjectSession("modes");
  } else {
    root.cakeChatCollectionStore.registry.load(CAKE_CHAT_SESSION_ID);
    root.navigationStore.selectCakeChat(CAKE_CHAT_SESSION_ID);
  }
  const view = render(
    <StoreProvider store={root}>
      <WorkspaceModeControls mode="normal" />
    </StoreProvider>,
  );
  expect(
    screen.queryAllByRole("button").map((button) => button.getAttribute("aria-label")),
  ).toEqual(names);
  // Chat alone is no choice, so nothing of the switcher is left.
  expect(view.container.childElementCount).toBe(names.length ? 1 : 0);
  view.unmount();
});

it("moves the title and the chat's buttons into the title bar on a low phone screen", () => {
  const title = document.createElement("div");
  const actions = document.createElement("div");
  document.body.append(title, actions);
  const view = render(
    <WorkspaceChromeContext value={{ titleBar: { title, actions } }}>
      <WorkspaceHeader title="Conversation">
        <button>Side chats</button>
      </WorkspaceHeader>
    </WorkspaceChromeContext>,
  );
  expect(screen.queryByRole("banner")).toBeNull();
  expect(title.textContent).toBe("Conversation");
  expect(within(actions).getByRole("button", { name: "Side chats" })).toBeDefined();
  view.unmount();
  title.remove();
  actions.remove();
});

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
