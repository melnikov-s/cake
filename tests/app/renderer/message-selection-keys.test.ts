/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import {
  messageSelectionKeyAction,
  recentStepDirection,
  recentStepKeyAction,
} from "../../../src/renderer/lib/message-selection-keys";

afterEach(() => document.body.replaceChildren());

function pane() {
  document.body.innerHTML = `
    <div data-slot="chat" id="pane">
      <div id="transcript"><p id="prose">Answer</p>
        <div role="radiogroup"><button id="radio">A</button></div>
        <input id="search" />
        <div role="separator" tabindex="0" id="resize-handle"></div>
        <div data-slot="chat" id="nested"><p id="nested-prose">Side</p></div>
      </div>
      <textarea id="composer"></textarea>
    </div>
    <div data-slot="chat" id="other"><p id="other-prose">Other</p></div>`;
  const get = <T extends Element>(id: string) => document.getElementById(id) as unknown as T;
  return { pane: get<HTMLElement>("pane"), composer: get<HTMLTextAreaElement>("composer"), get };
}

function key(target: Element, key: string, modifiers: Partial<KeyboardEvent> = {}) {
  return {
    key,
    target,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    isComposing: false,
    defaultPrevented: false,
    ...modifiers,
  };
}

describe("messageSelectionKeyAction", () => {
  it("maps the keys in transcript content", () => {
    const { pane: root, composer, get } = pane();
    const context = { pane: root, composerInput: composer, hasSelection: false };
    const prose = get("prose");
    expect(messageSelectionKeyAction(key(prose, "ArrowUp"), context)).toBe("select-previous");
    expect(messageSelectionKeyAction(key(prose, "ArrowDown"), context)).toBeUndefined();
    expect(messageSelectionKeyAction(key(prose, "Escape"), context)).toBeUndefined();
    const selected = { ...context, hasSelection: true };
    expect(messageSelectionKeyAction(key(prose, "ArrowDown"), selected)).toBe("select-next");
    expect(messageSelectionKeyAction(key(prose, "Escape"), selected)).toBe("clear");
  });

  it("takes composer arrows only while it is empty, but Escape whenever selected", () => {
    const { pane: root, composer } = pane();
    const context = { pane: root, composerInput: composer, hasSelection: true };
    expect(messageSelectionKeyAction(key(composer, "ArrowUp"), context)).toBe("select-previous");
    composer.value = "draft";
    expect(messageSelectionKeyAction(key(composer, "ArrowUp"), context)).toBeUndefined();
    expect(messageSelectionKeyAction(key(composer, "ArrowDown"), context)).toBeUndefined();
    expect(messageSelectionKeyAction(key(composer, "Escape"), context)).toBe("clear");
  });

  it("leaves keys to other fields, arrow widgets, nested chats, and other panes", () => {
    const { pane: root, composer, get } = pane();
    const context = { pane: root, composerInput: composer, hasSelection: true };
    for (const id of ["search", "radio", "resize-handle", "nested-prose", "other-prose"])
      expect(messageSelectionKeyAction(key(get(id), "ArrowUp"), context)).toBeUndefined();
  });

  it("leaves the keys to an open inset sheet and its button, even with a transcript selection", () => {
    const { pane: root, composer } = pane();
    const stack = document.createElement("div");
    stack.innerHTML =
      '<div data-slot="inset-sheet"><button>Open work</button></div><button data-slot="inset-sheet-trigger" aria-expanded="true">1 working</button>';
    root.append(stack);
    for (const hasSelection of [false, true]) {
      const context = { pane: root, composerInput: composer, hasSelection };
      for (const target of stack.querySelectorAll("button"))
        for (const name of ["ArrowUp", "ArrowDown", "Escape"])
          expect(messageSelectionKeyAction(key(target, name), context)).toBeUndefined();
    }
  });

  it("never takes modified, composing, or already handled keys", () => {
    const { pane: root, composer, get } = pane();
    const context = { pane: root, composerInput: composer, hasSelection: true };
    const prose = get("prose");
    for (const modifiers of [
      { altKey: true },
      { ctrlKey: true },
      { metaKey: true },
      { shiftKey: true },
      { isComposing: true },
      { defaultPrevented: true },
    ])
      expect(messageSelectionKeyAction(key(prose, "ArrowUp", modifiers), context)).toBeUndefined();
  });
});

describe("recentStepKeyAction", () => {
  const shift = { shiftKey: true };

  it("steps wherever plain arrows select messages, and nowhere else", () => {
    const { pane: root, composer, get } = pane();
    const context = { pane: root, composerInput: composer };
    for (const target of [get("prose"), composer]) {
      expect(recentStepKeyAction(key(target, "ArrowUp", shift), context)).toBe(-1);
      expect(recentStepKeyAction(key(target, "ArrowDown", shift), context)).toBe(1);
    }
    for (const id of ["search", "radio", "resize-handle", "nested-prose", "other-prose"])
      expect(recentStepKeyAction(key(get(id), "ArrowDown", shift), context)).toBeUndefined();
    composer.value = "draft";
    expect(recentStepKeyAction(key(composer, "ArrowUp", shift), context)).toBeUndefined();
  });

  it("takes only Shift with an arrow, and leaves composing or already handled keys", () => {
    const { get } = pane();
    const prose = get("prose");
    expect(recentStepDirection(key(prose, "ArrowUp"))).toBeUndefined();
    expect(recentStepDirection(key(prose, "PageUp", shift))).toBeUndefined();
    for (const modifiers of [
      { altKey: true },
      { ctrlKey: true },
      { metaKey: true },
      { isComposing: true },
      { defaultPrevented: true },
    ])
      expect(
        recentStepDirection(key(prose, "ArrowUp", { ...shift, ...modifiers })),
      ).toBeUndefined();
  });
});
