import {
  useLayoutEffect,
  useId,
  useRef,
  type DOMAttributes,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { useOptionalStore } from "r-state-tree/react";
import { DictationStore, type DictationTarget } from "../stores/DictationStore";
import { applyInputEdit, inputSelection, type TextInputElement } from "../lib/input-edit";

/** `true` listens as soon as the field has focus. `"click"` waits for a click in the field and
 * ends when focus leaves it: for a dialog that takes focus without being asked to. */
export type DictationMode = boolean | "click";

/** A menu over the field owns Escape and Enter. */
const menuOpen = (field: HTMLElement) => field.getAttribute("aria-expanded") === "true";

/** DOM-only adapter: the Store owns capture, focus generations, and inference policy. */
export function useDictationInput(
  mode: DictationMode,
  input: RefObject<TextInputElement | null>,
  submit?: () => void | Promise<void>,
  recognitionOnly = false,
) {
  const store = useOptionalStore(DictationStore);
  const id = useId();
  const enabled = mode !== false;
  const waitsForClick = mode === "click";
  // Targets outlive renders. Revoke their DOM access immediately when the field opts out,
  // including results already queued before the capture generation is cancelled.
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const submitRef = useRef(submit);
  submitRef.current = submit;
  const recognitionOnlyRef = useRef(recognitionOnly);
  recognitionOnlyRef.current = recognitionOnly;
  const inserting = useRef(false);
  const editGroup = useRef(Symbol("input edit"));
  const replaying = useRef(false);
  const insertion = useRef({
    before: "",
    after: "",
    value: "",
    original: { value: "", start: 0, end: 0 },
    start: -1,
    caret: -1,
  });
  const target = useRef<DictationTarget>({
    id,
    submissionOwner: () => input.current?.dataset.dictationSubmissionOwner,
    submitted() {
      const element = input.current;
      if (element && document.activeElement === element) {
        // Transfer directly: an intermediate body focus would cancel rapid-Enter continuation.
        if (element.parentElement?.hasAttribute("tabindex")) element.parentElement.focus();
        else element.blur();
      }
    },
    get submit() {
      if (!submitRef.current) return undefined;
      return () => {
        const element = input.current;
        if (enabledRef.current && element?.isConnected && !element.disabled && !element.readOnly)
          return submitRef.current?.();
      };
    },
    get recognitionOnly() {
      return recognitionOnlyRef.current;
    },
    begin() {
      const element = input.current;
      if (!enabledRef.current || !element) return;
      editGroup.current = Symbol("input edit");
      const original = inputSelection(element);
      insertion.current = {
        before: original.value.slice(0, original.start),
        after: original.value.slice(original.end),
        value: original.value,
        original,
        start: original.start,
        caret: original.end,
      };
    },
    replace(text, discard = false) {
      const element = input.current;
      if (
        !enabledRef.current ||
        !element ||
        !element.isConnected ||
        element.disabled ||
        element.readOnly
      )
        return;
      const range = insertion.current;
      if (element.value !== range.value) {
        store?.restart(id);
        return;
      }
      const prefix = range.before && !/\s$/.test(range.before) ? " " : "";
      const suffix = range.after && !/^\s/.test(range.after) ? " " : "";
      let words = text.trim();
      // Recognition ends every phrase like a sentence, which a name or a search is not.
      if (element instanceof HTMLInputElement)
        words = words.replace(/\s+/g, " ").replace(/(?<!\.)\.$/, "");
      // The browser applies maxLength to typing only.
      if ("maxLength" in element && element.maxLength >= 0)
        words = words.slice(
          0,
          Math.max(0, element.maxLength - (range.before + prefix + suffix + range.after).length),
        );
      const speech = words ? prefix + words + suffix : "";
      const caret = range.before.length + speech.length;
      const next = discard
        ? range.original
        : { value: range.before + speech + range.after, start: caret, end: caret };
      inserting.current = true;
      try {
        insertion.current = { ...range, value: next.value, start: next.start, caret: next.end };
        flushSync(() => applyInputEdit(element, next, editGroup.current));
        // Programmatic value/selection updates do not reveal the tail like native typing.
        // Measure after React commits so content-sized inputs have their final height.
        element.scrollTop = element.scrollHeight;
        element.scrollLeft = element.scrollWidth;
      } finally {
        inserting.current = false;
      }
      return !discard && speech
        ? { value: next.value, start: range.before.length, end: caret }
        : undefined;
    },
  });

  // Cancel before paint, not in a passive effect: final/late results must not race the menu.
  useLayoutEffect(() => {
    if (!enabled || !store) return;
    const field = target.current;
    const focused = () => {
      const element = input.current;
      if (
        enabledRef.current &&
        (!waitsForClick || store.activeTargetId === id) &&
        document.hasFocus() &&
        document.activeElement === element &&
        !element?.disabled &&
        !element?.readOnly
      )
        store.focus(field, false);
    };
    // Focus loss never ends capture: leaving Cake, Browser Mode or VS Code keeps dictating here.
    // Escape reaches this listener only while Cake's page has keyboard focus.
    const escape = (event: globalThis.KeyboardEvent) => {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        !store.enabled ||
        store.muted ||
        store.activeTargetId !== id ||
        !store.capturing
      )
        return;
      event.preventDefault();
      store.stop(id);
    };
    window.addEventListener("keydown", escape);
    window.addEventListener("focus", focused);
    focused();
    return () => {
      window.removeEventListener("keydown", escape);
      window.removeEventListener("focus", focused);
      store.releaseTarget(id);
    };
  }, [enabled, id, input, store, waitsForClick]);

  // A controlled draft reset (for example, after Send) is not a DOM input event.
  // Re-anchor now so the first subsequent recognition is not discarded as a stale edit.
  useLayoutEffect(() => {
    const element = input.current;
    if (enabled && !inserting.current && element && element.value !== insertion.current.value)
      store?.restart(id);
  });

  const start = () => {
    if (enabled && !input.current?.readOnly && !input.current?.disabled)
      store?.focus(target.current);
  };
  return {
    id,
    store: enabled ? store : null,
    submissionOwner: () => input.current?.dataset.dictationSubmissionOwner,
    insertRecording(text: string) {
      // Use the current selection and value, including edits made during transcription.
      target.current.begin();
      target.current.replace(text);
    },
    onFocus() {
      if (!waitsForClick || store?.activeTargetId === id) start();
    },
    onClick() {
      if (waitsForClick) start();
    },
    onBlur(next: EventTarget | null) {
      const owner =
        next instanceof Element
          ? next.closest("[data-dictation-target]")?.getAttribute("data-dictation-target")
          : undefined;
      if (waitsForClick && owner !== id) store?.stop(id);
      else if (enabled) store?.blur(id, owner === id);
    },
    onChange() {
      if (enabled && !inserting.current) store?.restart(id);
    },
    onSelect() {
      const element = input.current;
      if (
        enabled &&
        !inserting.current &&
        element &&
        (element.selectionStart !== insertion.current.start ||
          element.selectionEnd !== insertion.current.caret)
      )
        store?.restart(id);
    },
    onKeyDown(event: KeyboardEvent<HTMLElement>, submitHandled: boolean): boolean {
      if (
        enabled &&
        store?.enabled &&
        store.activeTargetId === id &&
        !store.muted &&
        store.capturing &&
        event.key === "Escape" &&
        !menuOpen(event.currentTarget)
      ) {
        event.preventDefault();
        event.stopPropagation();
        store.stop(id);
        return true;
      }
      // Chat owns the whole send (including the empty-before-first-word case). Replaying
      // Enter after recognition would hide that intent and race a simultaneous Send click.
      if (recognitionOnly && submitRef.current) return false;
      if (
        !enabled ||
        !store?.enabled ||
        (store.phase !== "listening" && store.phase !== "finishing") ||
        replaying.current ||
        !submitHandled ||
        event.key !== "Enter" ||
        event.shiftKey ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.nativeEvent.isComposing ||
        event.keyCode === 229 ||
        menuOpen(event.currentTarget) ||
        // Empty Enter must not stop capture. Let the field handle attachment-only submits too.
        (store.phase === "listening" &&
          !input.current?.value.trim() &&
          !store.hasSpeechToFinish(id))
      )
        return false;
      event.preventDefault();
      event.stopPropagation();
      const element = event.currentTarget;
      void store.finish(id).then((finished) => {
        if (
          !enabledRef.current ||
          !finished ||
          !element.isConnected ||
          document.activeElement !== element
        )
          return;
        replaying.current = true;
        try {
          const unhandled = element.dispatchEvent(
            new window.KeyboardEvent("keydown", {
              key: "Enter",
              code: "Enter",
              bubbles: true,
              cancelable: true,
            }),
          );
          // The browser submits a form only for a real Enter in one of its single-line fields.
          if (unhandled && element instanceof HTMLInputElement)
            element.form?.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
        } finally {
          replaying.current = false;
        }
        store.resume(id);
      });
      return true;
    },
  };
}

/** A native text field's handlers: dictation runs around the ones its caller passed. */
export function dictationFieldHandlers<Field extends HTMLInputElement | HTMLTextAreaElement>(
  voice: ReturnType<typeof useDictationInput>,
  own: Pick<
    DOMAttributes<Field>,
    "onBlur" | "onChange" | "onClick" | "onFocus" | "onKeyDown" | "onSelect"
  >,
): typeof own {
  return {
    onFocus(event) {
      own.onFocus?.(event);
      voice.onFocus();
    },
    onClick(event) {
      voice.onClick();
      own.onClick?.(event);
    },
    onBlur(event) {
      voice.onBlur(event.relatedTarget);
      own.onBlur?.(event);
    },
    onChange(event) {
      own.onChange?.(event);
      voice.onChange();
    },
    onSelect(event) {
      voice.onSelect();
      own.onSelect?.(event);
    },
    onKeyDown(event) {
      const field = event.currentTarget;
      const submits = !!own.onKeyDown || (field instanceof HTMLInputElement && !!field.form);
      if (!voice.onKeyDown(event, submits)) own.onKeyDown?.(event);
    },
  };
}
