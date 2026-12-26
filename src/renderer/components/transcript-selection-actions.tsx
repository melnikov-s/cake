import { useEffect, useRef, useState } from "react";
import type { ChatStore } from "../stores/ChatStore";
import {
  captureTranscriptSelection,
  transcriptSelectionSurface,
  type ChatTranscriptBehavior,
  type TranscriptSelectionCapture,
} from "./chat-transcript-parts";
import { TextSelectionPill } from "./text-selection-pill";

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

  if (!active || (!onChat && !onAnnotate)) return null;
  const choose = (action: SelectionAction | undefined) =>
    action &&
    (() => {
      setActive(undefined);
      if (active.surface.isConnected && isCurrent()) action(active.capture);
    });
  return (
    <TextSelectionPill
      ref={pill}
      range={active.range}
      backwards={active.backwards}
      onDismiss={() => setActive(undefined)}
      onAnnotate={choose(onAnnotate)}
      onChat={choose(onChat)}
    />
  );
}
