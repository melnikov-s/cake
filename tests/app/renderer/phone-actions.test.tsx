/** @vitest-environment jsdom */
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ArtifactSelectionSurface } from "../../../src/renderer/components/artifact-selection-surface";
import {
  ContextMenu,
  ContextMenuPhoneButton,
} from "../../../src/renderer/components/ui/context-menu";
import type { ProjectSessionStore } from "../../../src/renderer/stores/ProjectSessionStore";

let phone = true;

beforeEach(() => {
  phone = true;
  document.documentElement.dataset.host = "browser";
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: phone,
    addEventListener() {},
    removeEventListener() {},
  }));
  Object.defineProperty(Range.prototype, "getClientRects", {
    configurable: true,
    value: () => [new DOMRect(10, 10, 40, 20)],
  });
  Object.defineProperty(Range.prototype, "getBoundingClientRect", {
    configurable: true,
    value: () => new DOMRect(10, 10, 40, 20),
  });
});

afterEach(() => {
  cleanup();
  window.getSelection()?.removeAllRanges();
  delete document.documentElement.dataset.host;
  vi.unstubAllGlobals();
});

function row(select: () => void, open: () => void) {
  return (
    <ContextMenu label="Row menu" items={[{ label: "Snooze", onSelect: select }]}>
      <div onClick={open}>
        Row
        <ContextMenuPhoneButton label="More actions" />
      </div>
    </ContextMenu>
  );
}

it("opens a row's context menu from a visible button without activating the row", async () => {
  const user = userEvent.setup();
  const select = vi.fn();
  const open = vi.fn();
  render(row(select, open));
  await user.click(screen.getByRole("button", { name: "More actions" }));
  expect(open).not.toHaveBeenCalled();
  await user.click(screen.getByRole("menuitem", { name: "Snooze" }));
  expect(select).toHaveBeenCalledTimes(1);
});

it("adds no button outside the phone layout", () => {
  phone = false;
  render(row(vi.fn(), vi.fn()));
  expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
});

function selectArtifactText() {
  const prepareDraft = vi.fn();
  const openSideChat = vi.fn();
  // SAFETY: the surface only reaches these members before a draft opens.
  const session = {
    sessionId: "session",
    messageCommentsStore: { prepareDraft, draftChatStore: {} },
    conversationSessionStore: { sideChatStore: { open: openSideChat } },
  } as unknown as ProjectSessionStore;
  render(
    <ArtifactSelectionSurface
      session={session}
      artifactId="artifact"
      showContextMenu={vi.fn()}
      onReturnToChat={vi.fn()}
    >
      <p>Selected artifact text</p>
    </ArtifactSelectionSurface>,
  );
  const range = document.createRange();
  range.selectNodeContents(screen.getByText("Selected artifact text"));
  act(() => {
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
  });
  return { prepareDraft, openSideChat };
}

it("offers the artifact selection actions beside the selected text", async () => {
  const user = userEvent.setup();
  const { prepareDraft, openSideChat } = selectArtifactText();
  await user.click(screen.getByRole("button", { name: "Chat about this" }));
  expect(prepareDraft).toHaveBeenCalledWith(
    expect.objectContaining({ artifactId: "artifact", selectedText: "Selected artifact text" }),
  );
  expect(openSideChat).toHaveBeenCalledTimes(1);
});

it("leaves artifact selection to the context menu outside the phone layout", () => {
  phone = false;
  selectArtifactText();
  expect(screen.queryByRole("group", { name: "Text selection" })).toBeNull();
});
