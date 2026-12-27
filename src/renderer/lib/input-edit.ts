import type { ComposerInputElement } from "./composer-input-element";
import type { InputSelection } from "./input-edit-history";

/** Every element Cake edits as text: the composer inputs and single-line text fields. */
export type TextInputElement = ComposerInputElement | HTMLInputElement;

const edits = new WeakMap<Event, { before: InputSelection; group?: symbol }>();

export function inputSelection(element: TextInputElement): InputSelection {
  return {
    value: element.value,
    // An input's selection is nullable only for types that hold no text.
    start: element.selectionStart ?? 0,
    end: element.selectionEnd ?? 0,
    direction: element.selectionDirection ?? "none",
  };
}

export function inputEditDetails(event: Event) {
  return edits.get(event);
}

/** Publish an application edit through the same input boundary as typing/cut/paste. */
export function applyInputEdit(element: TextInputElement, next: InputSelection, group?: symbol) {
  const before = inputSelection(element);
  // Bypass React's value tracker so the input event reaches its controlled onChange.
  const native = [HTMLTextAreaElement, HTMLInputElement].find((type) => element instanceof type);
  if (native)
    Object.getOwnPropertyDescriptor(native.prototype, "value")?.set?.call(element, next.value);
  else element.value = next.value;
  element.setSelectionRange(next.start, next.end, next.direction);
  const event = new InputEvent("input", { bubbles: true, inputType: "insertReplacementText" });
  edits.set(event, { before, group });
  element.dispatchEvent(event);
}
