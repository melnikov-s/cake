import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ChatStore } from "../stores/ChatStore";
import { selectionActionPosition } from "../lib/selection-action-position";
import { Button } from "./ui/button";
import {
  captureTranscriptSelection,
  transcriptSelectionSurface,
  type ChatTranscriptBehavior,
  type TranscriptSelectionCapture,
} from "./chat-transcript-parts";

type SelectionAction = (capture: TranscriptSelectionCapture) => void;

interface Props {
  store: ChatStore;
  ownerId: string;
  isCurrent(): boolean;
  showContextMenu: NonNullable<ChatTranscriptBehavior["showSelectionContextMenu"]>;
  onChat?: SelectionAction;
  onAnnotate?: SelectionAction;
}

export function TranscriptSelectionActions({
  store,
  ownerId,
  isCurrent,
  showContextMenu,
  onChat,
  onAnnotate,
}: Props) {
  const pill = useRef<HTMLDivElement>(null);
  const selecting = useRef(false);
  const pendingMenu = useRef<TranscriptSelectionCapture | undefined>(undefined);
  const [active, setActive] = useState<{
    capture: TranscriptSelectionCapture;
    surface: HTMLElement;
    range: Range;
    backwards: boolean;
  }>();

  useEffect(() => {
    if (!onChat && !onAnnotate) return;
    function read(target: Node) {
      if (!isCurrent()) return;
      const surface = transcriptSelectionSurface(target);
      if (surface?.dataset.transcriptSelectionOwner !== ownerId || surface.closest("[inert]"))
        return;
      const element = target instanceof Element ? target : target.parentElement;
      if (
        element?.closest(
          'input, textarea, select, [contenteditable]:not([contenteditable="false"])',
        )
      )
        return;
      const capture = captureTranscriptSelection(store.parts, surface);
      if (capture) return { capture, surface };
    }
    function dismiss() {
      setActive(undefined);
    }
    function contextMenu(event: MouseEvent) {
      if (event.defaultPrevented || !(event.target instanceof Node)) return;
      const result = read(event.target);
      if (!result) return;
      event.preventDefault();
      dismiss();
      const { capture, surface } = result;
      pendingMenu.current = capture;
      void showContextMenu({ canChat: Boolean(onChat), canAnnotate: Boolean(onAnnotate) })
        .then((action) => {
          if (pendingMenu.current !== capture || !isCurrent() || !surface.isConnected) return;
          if (action === "chat-about-selection") onChat?.(capture);
          if (action === "add-annotation") onAnnotate?.(capture);
        })
        .catch(() => undefined)
        .finally(() => {
          if (pendingMenu.current === capture) pendingMenu.current = undefined;
        });
    }
    // Don't compute offsets or cover the drag target while the user is selecting.
    function start(event: PointerEvent) {
      if (event.target instanceof Node && pill.current?.contains(event.target)) return;
      pendingMenu.current = undefined;
      selecting.current =
        event.button === 0 &&
        event.target instanceof Node &&
        transcriptSelectionSurface(event.target)?.dataset.transcriptSelectionOwner === ownerId;
      dismiss();
    }
    function update() {
      if (selecting.current || pendingMenu.current) return;
      const selection = window.getSelection();
      if (!selection?.anchorNode || selection.isCollapsed) return dismiss();
      const result = read(selection.anchorNode);
      if (!result) return dismiss();
      setActive({
        ...result,
        range: selection.getRangeAt(0),
        backwards: selection.direction === "backward",
      });
    }
    function finish() {
      if (!selecting.current) return;
      selecting.current = false;
      update();
    }
    document.addEventListener("contextmenu", contextMenu);
    document.addEventListener("pointerdown", start, true);
    document.addEventListener("pointerup", finish, true);
    document.addEventListener("pointercancel", finish, true);
    document.addEventListener("selectionchange", update);
    return () => {
      document.removeEventListener("contextmenu", contextMenu);
      document.removeEventListener("pointerdown", start, true);
      document.removeEventListener("pointerup", finish, true);
      document.removeEventListener("pointercancel", finish, true);
      document.removeEventListener("selectionchange", update);
    };
  }, [store, ownerId, isCurrent, showContextMenu, onChat, onAnnotate]);

  useLayoutEffect(() => {
    if (!active || !pill.current) return;
    const { range, backwards } = active;
    const lines = range.getClientRects();
    const bounds = range.getBoundingClientRect();
    const end = lines[backwards ? 0 : lines.length - 1] ?? bounds;
    const { left, top } = selectionActionPosition(
      bounds,
      end,
      backwards,
      pill.current.getBoundingClientRect(),
      { width: window.innerWidth, height: window.innerHeight },
    );
    pill.current.style.left = `${left}px`;
    pill.current.style.top = `${top}px`;
    function dismiss() {
      setActive(undefined);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
    }
    window.addEventListener("keydown", escape, true);
    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
    };
  }, [active]);

  if (!active || (!onChat && !onAnnotate)) return null;
  function button(label: string, action: SelectionAction) {
    return (
      <Button
        variant="ghost"
        size="sm"
        className="rounded-full px-3 text-popover-foreground"
        onClick={() => {
          setActive(undefined);
          if (active?.surface.isConnected && isCurrent()) action(active.capture);
        }}
      >
        {label}
      </Button>
    );
  }
  return createPortal(
    <div
      ref={pill}
      role="group"
      aria-label="Text selection"
      onMouseDown={(event) => event.preventDefault()}
      className="fixed z-50 flex w-max items-center rounded-full border border-border bg-popover/95 p-0.5 shadow-lg backdrop-blur-md select-none [-webkit-app-region:no-drag]"
    >
      {onAnnotate && button("Add annotation", onAnnotate)}
      {onAnnotate && onChat && <span className="h-4 w-px bg-border" />}
      {onChat && button("Chat about this", onChat)}
    </div>,
    document.body,
  );
}
