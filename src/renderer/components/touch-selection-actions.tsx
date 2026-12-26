import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { lastPressWasTouch } from "../lib/last-press";
import { safeViewport } from "../lib/safe-viewport";
import { isTextField } from "../lib/text-field";
import { touchSelectionActionTop } from "../lib/touch-selection-position";
import { SelectionActions } from "./text-selection-pill";

/** Where the text around `node` stops being readable: at the composer over it, or its panel's end. */
function readableBottom(node: Node) {
  let bottom = Infinity;
  let panel: Element | undefined;
  for (let at = node.parentElement; at; at = at.parentElement) {
    const style = getComputedStyle(at);
    if (at.matches("[data-transcript-selection-owner]")) {
      const composer = Number.parseFloat(style.getPropertyValue("--composer-dock-height")) || 0;
      bottom = Math.min(bottom, at.getBoundingClientRect().bottom - composer);
    } else if (/auto|scroll/.test(style.overflowY)) panel = at;
  }
  // The outermost scroll area: a code block inside it may end anywhere.
  return bottom === Infinity ? (panel?.getBoundingClientRect().bottom ?? bottom) : bottom;
}

function place(actions: HTMLElement) {
  const selection = window.getSelection();
  // While a tap on an action deselects the text, the actions stay where they are.
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const text = range.getBoundingClientRect();
  const { width, height } = actions.getBoundingClientRect();
  const safe = safeViewport();
  const seen = window.visualViewport;
  const visible = {
    left: Math.max(safe.left, seen?.offsetLeft ?? 0),
    top: seen?.offsetTop ?? 0,
    right: Math.min(safe.right, seen ? seen.offsetLeft + seen.width : Infinity),
    // The keyboard covers the home indicator.
    bottom: Math.min(safe.bottom, seen ? seen.offsetTop + seen.height : Infinity),
  };
  const margin = 8;
  const left = Math.min((text.left + text.right - width) / 2, visible.right - margin - width);
  const top = touchSelectionActionTop({
    selection: text,
    visible,
    docked: readableBottom(range.startContainer),
    height,
    // With a text field focused, WebKit keeps its menu off controls above the selection.
    menuBelow: isTextField(document.activeElement),
  });
  actions.style.left = `${Math.max(visible.left + margin, left)}px`;
  actions.style.top = `${top}px`;
}

/**
 * Actions for text selected by touch. iOS draws its own menu and handles there and a page can't
 * turn them off, so these keep clear of both, and follow the text for as long as it is selected.
 */
export function TouchSelectionActions<Capture>({
  read,
  hidden = false,
  onAnnotate,
  onChat,
}: {
  /** What is selected now, if it can be annotated. */
  read(anchor: Node): Capture | undefined;
  hidden?: boolean;
  onAnnotate?(capture: Capture): void;
  onChat?(capture: Capture): void;
}) {
  const actions = useRef<HTMLDivElement>(null);
  const pressing = useRef(false);
  const [capture, setCapture] = useState<Capture>();
  const update = useEffectEvent(() => {
    // A tap can clear the selection before its click arrives; the click still means that text.
    if (pressing.current) return;
    const anchor = lastPressWasTouch() && window.getSelection()?.anchorNode;
    setCapture(anchor ? read(anchor) : undefined);
  });
  useEffect(() => {
    // iOS reports a long press and dragged handles only as selection changes, without a pointerup.
    const change = () => update();
    const press = (event: PointerEvent) => {
      pressing.current = event.target instanceof Node && !!actions.current?.contains(event.target);
      update();
    };
    document.addEventListener("selectionchange", change);
    document.addEventListener("pointerdown", press, true);
    return () => {
      document.removeEventListener("selectionchange", change);
      document.removeEventListener("pointerdown", press, true);
    };
  }, []);

  const shown = Boolean(capture) && !hidden && Boolean(onAnnotate || onChat);
  useLayoutEffect(() => {
    if (actions.current) place(actions.current);
  }, [capture, shown]);
  useEffect(() => {
    if (!shown) return;
    const follow = () => actions.current && place(actions.current);
    const viewport = window.visualViewport;
    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    viewport?.addEventListener("scroll", follow);
    viewport?.addEventListener("resize", follow);
    return () => {
      window.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
      viewport?.removeEventListener("scroll", follow);
      viewport?.removeEventListener("resize", follow);
    };
  }, [shown]);

  if (!shown || !capture) return null;
  const choose = (action: ((capture: Capture) => void) | undefined) =>
    action &&
    (() => {
      pressing.current = false;
      setCapture(undefined);
      // Closes the iOS menu.
      window.getSelection()?.removeAllRanges();
      // iOS opens the keyboard only for a field focused during the tap itself.
      flushSync(() => action(capture));
    });
  return (
    <SelectionActions ref={actions} touch onAnnotate={choose(onAnnotate)} onChat={choose(onChat)} />
  );
}
