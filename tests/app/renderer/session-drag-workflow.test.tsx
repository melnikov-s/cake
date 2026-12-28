/** @vitest-environment jsdom */
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sessionLink } from "../../../src/contracts/conversations/message-reference";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { serializeModelReference } from "../../../src/contracts/model-presets/model-reference";
import type { Client } from "../../../src/renderer/client/Client";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import type { ComposerInputElement } from "../../../src/renderer/lib/composer-input-element";
import { projectRecord } from "./fixtures/catalog-fixtures";
import { renderSidebarNavigation, sidebarSummary } from "./sidebar-navigation-fixture";

const target = "019b5f00-0000-7000-8000-0000feedbeef";
const token = `[Check tests](${sessionLink(target)})`;

/** jsdom has no drag data. This keeps what the browser keeps between dragstart and drop. */
class DragData {
  effectAllowed = "uninitialized";
  dropEffect = "none";
  readonly files: File[] = [];
  private readonly data = new Map<string, string>();
  get types() {
    return [...this.data.keys()];
  }
  setData(type: string, value: string) {
    this.data.set(type, value);
  }
  getData(type: string) {
    return this.data.get(type) ?? "";
  }
}

/** The browser's answer to which text position is under the pointer; jsdom has no layout. */
let caret: { offsetNode: Node; offset: number } | null = null;

beforeEach(() => {
  caret = null;
  Object.defineProperty(document, "caretPositionFromPoint", {
    configurable: true,
    value: () => caret,
  });
  vi.stubGlobal("PointerEvent", MouseEvent);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Object.defineProperty(SVGElement.prototype, "getBBox", {
    configurable: true,
    value: () => ({ x: 0, y: 0, width: 24, height: 24 }),
  });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(document, "caretPositionFromPoint");
  Reflect.deleteProperty(SVGElement.prototype, "getBBox");
  vi.unstubAllGlobals();
});

async function openWorkspace() {
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
    TurnId.make("00000000-0000-4000-8000-000000000012"),
  );
  const fixture = renderSidebarNavigation({
    projects: [projectRecord({ path: "/cake" })],
    sessions: [sidebarSummary("current"), sidebarSummary(target, 2, { title: "Check tests" })],
    loadedIds: ["current", target],
    client: { sessionChats: { prompt } },
  });
  await fixture.selectSession("current");
  await fixture.showSessions();
  const pane = () => document.querySelector<HTMLElement>('[data-slot="session-pane"]')!;
  const composer = () =>
    within(pane()).getByRole<ComposerInputElement>("combobox", { name: /^Message/ });
  return {
    ...fixture,
    prompt,
    pane,
    composer,
    draft: () =>
      fixture.root.sessionRegistry.findSession("current")!.conversationSessionStore.chatStore.draft,
    row: () =>
      within(screen.getByRole("complementary", { name: "Workspace" }))
        .getByRole("button", { name: /^Check tests/ })
        .closest<HTMLElement>(".session-item")!,
    /** Presses on the row, leaves it and releases elsewhere, as a browser reports a drag. */
    drag() {
      const dataTransfer = new DragData();
      const source = this.row();
      fireEvent.mouseDown(within(source).getByRole("button", { name: /^Check tests/ }), {
        button: 0,
      });
      expect(source.draggable).toBe(true);
      fireEvent.dragStart(source, { dataTransfer });
      return dataTransfer;
    },
    drop(dataTransfer: DragData, over: Element = composer()) {
      const event = createEvent.drop(over, { dataTransfer });
      fireEvent(over, event);
      return event;
    },
  };
}

describe("dragging a session into the composer", () => {
  it("adds a pill at the drop position, keeps the open session and sends its ID", async () => {
    const workspace = await openWorkspace();
    await workspace.user.type(workspace.composer(), "Compare with the plan");
    const dataTransfer = workspace.drag();
    // Any other text field gets the same reference from the browser itself.
    expect(dataTransfer.getData("text/plain")).toBe(token);
    caret = { offsetNode: workspace.composer(), offset: "Compare ".length };
    expect(workspace.drop(dataTransfer).defaultPrevented).toBe(true);

    expect(workspace.pane().dataset.sessionId).toBe("current");
    const text = `Compare ${token} with the plan`;
    expect(workspace.draft()).toBe(text);
    expect(workspace.composer().value).toBe(text);
    const pill = within(workspace.composer()).getByRole("button", {
      name: "Edit session reference: Check tests",
    });
    expect(pill.textContent).toBe("Check tests");
    expect(workspace.composer().textContent).toBe("Compare Check tests with the plan");
    // Writing continues after the pill.
    expect(document.activeElement).toBe(workspace.composer());
    expect(workspace.composer().selectionStart).toBe(`Compare ${token} `.length);

    await workspace.user.click(within(workspace.pane()).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(workspace.prompt).toHaveBeenCalledOnce());
    expect(workspace.prompt.mock.calls[0]![0]).toMatchObject({ sessionId: "current", text });
  });

  it("drops beside existing pills, never inside them, and undoes as one edit", async () => {
    const workspace = await openWorkspace();
    const model = serializeModelReference({
      provider: "fixture",
      modelId: "sol",
      thinkingLevel: "high",
      fastMode: false,
    });
    act(() =>
      workspace.root.sessionRegistry
        .findSession("current")!
        .conversationSessionStore.chatStore.setDraft(`Ask ${model} now`),
    );
    const pill = within(workspace.composer()).getByRole("button", {
      name: "Edit model reference: sol · high",
    });
    // jsdom's empty bounds put the pointer in the right half.
    const overPill = workspace.drag();
    // Not editable, so the browser would refuse the drop.
    expect(fireEvent.dragOver(pill, { dataTransfer: overPill })).toBe(false);
    workspace.drop(overPill, pill);
    expect(workspace.draft()).toBe(`Ask ${model} ${token} now`);

    caret = { offsetNode: workspace.composer().firstChild!, offset: 0 };
    workspace.drop(workspace.drag());
    expect(workspace.draft()).toBe(`${token} Ask ${model} ${token} now`);
    await workspace.user.keyboard("{Meta>}z{/Meta}");
    expect(workspace.draft()).toBe(`Ask ${model} ${token} now`);
  });

  it("leaves dropped text and files to the browser", async () => {
    const workspace = await openWorkspace();
    await workspace.user.type(workspace.composer(), "Draft");
    caret = { offsetNode: workspace.composer(), offset: 0 };
    const text = new DragData();
    text.setData("text/plain", "ordinary text");
    expect(workspace.drop(text).defaultPrevented).toBe(false);
    const files = new DragData();
    files.files.push(new File(["x"], "x.png", { type: "image/png" }));
    expect(workspace.drop(files).defaultPrevented).toBe(false);
    expect(workspace.draft()).toBe("Draft");
  });

  it("leaves the insertion to a browser that cannot find the drop position", async () => {
    const workspace = await openWorkspace();
    await workspace.user.type(workspace.composer(), "Draft");
    expect(workspace.drop(workspace.drag()).defaultPrevented).toBe(false);
    expect(workspace.draft()).toBe("Draft");
  });

  it("keeps the row in place while its name is edited", async () => {
    const workspace = await openWorkspace();
    vi.spyOn(workspace.root.sidebarStore, "showSessionContextMenu").mockResolvedValue({
      action: "rename",
    });
    const row = workspace.row();
    fireEvent.contextMenu(within(row).getByRole("button", { name: /^Check tests/ }));
    await screen.findByRole("textbox", { name: "Session name" });
    expect(row.draggable).toBe(false);
  });

  it("shows a sent reference as a pill that opens the session and copies as the reference", async () => {
    const workspace = await openWorkspace();
    const sent: UiPart = {
      id: "sent",
      kind: "text",
      role: "user",
      entryId: "sent",
      text: `Compare ${token} and [Old name](${sessionLink("gone")}) please`,
      status: "complete",
    };
    act(() =>
      applyConversationUpdate(workspace.models.projectConversation("current", "/cake"), {
        _tag: "Event",
        revision: 2,
        event: { _tag: "PartUpdated", sessionId: "current", part: sent },
      }),
    );
    const link = await within(workspace.pane()).findByRole("link", { name: /Check tests$/ });
    const message = link.closest<HTMLElement>('[data-slot="message"]')!;
    expect(message.textContent).toContain("Compare Check tests and Old name please");
    expect(message.textContent).not.toContain("cake://");
    expect(link.getAttribute("href")).toBe(sessionLink(target));

    getSelection()!.selectAllChildren(link.parentElement!.parentElement!);
    const clipboardData = new DragData();
    fireEvent.copy(link, { clipboardData });
    expect(clipboardData.getData("text/plain")).toBe(sent.text);
    expect(link.textContent).toBe("Check tests");
  });
});
