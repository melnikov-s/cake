/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createStore, mount } from "r-state-tree";
import { afterEach, describe, expect, it } from "vitest";
import { browserMenus } from "../../../src/renderer/client/BrowserMenus";
import { ContextActionMenu } from "../../../src/renderer/components/ui/context-action-menu";
import { BrowserMenuStore } from "../../../src/renderer/stores/BrowserMenuStore";
import { renderChatConfiguration } from "./chat-configuration-workflow-fixture";

afterEach(cleanup);

function composerWithBrowserMenu() {
  const menus = mount(createStore(BrowserMenuStore));
  const fixture = renderChatConfiguration({ client: { electron: browserMenus(menus) } });
  render(<ContextActionMenu store={menus} />);
  const composer = screen.getByRole<HTMLTextAreaElement>("combobox");
  return {
    fixture,
    composer,
    async open() {
      fireEvent.contextMenu(composer);
      const menu = within(await screen.findByRole("dialog", { name: "Composer" }));
      return (name: string) => menu.getByRole<HTMLButtonElement>("button", { name });
    },
    [Symbol.dispose]() {
      fixture[Symbol.dispose]();
      menus[Symbol.dispose]();
    },
  };
}

describe("composer menu in the browser", () => {
  it("cuts and pastes at the selection the menu opened with", async () => {
    using view = composerWithBrowserMenu();
    const { fixture, composer } = view;
    await fixture.user.type(composer, "Keep cut this");
    composer.setSelectionRange(5, 9);
    await fixture.user.click((await view.open())("Cut"));
    await waitFor(() => expect(fixture.chatStore.draft).toBe("Keep this"));
    expect(await navigator.clipboard.readText()).toBe("cut ");
    expect(document.activeElement).toBe(composer);

    composer.setSelectionRange(0, 0);
    await fixture.user.click((await view.open())("Paste"));
    await waitFor(() => expect(fixture.chatStore.draft).toBe("cut Keep this"));
    expect(composer.selectionStart).toBe(4);
  });

  it("selects the whole draft, and offers Copy and Cut only for selected text", async () => {
    using view = composerWithBrowserMenu();
    const { fixture, composer } = view;
    await fixture.user.type(composer, "Whole draft");
    let item = await view.open();
    expect(item("Copy").disabled).toBe(true);
    expect(item("Cut").disabled).toBe(true);
    await fixture.user.click(item("Select all"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(composer);
    expect([composer.selectionStart, composer.selectionEnd]).toEqual([0, 11]);
    item = await view.open();
    expect(item("Copy").disabled).toBe(false);
    expect(item("Cut").disabled).toBe(false);
  });
});
