import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatStore } from "../stores/ChatStore";
import {
  captureTranscriptSelection,
  transcriptSelectionSurface,
  type ChatTranscriptBehavior,
  type TranscriptSelectionCapture,
} from "./chat-transcript-parts";
import { lastPressWasTouch } from "../lib/last-press";
import { TextSelectionPill } from "./text-selection-pill";
import { TouchSelectionActions } from "./touch-selection-actions";

type SelectionAction = (capture: TranscriptSelectionCapture) => void;

interface Props {
  store: ChatStore;
  ownerId: string;
  isCurrent(): boolean;
  /** An annotation's comment is being written. */
  annotating: boolean;
  showContextMenu: NonNullable<ChatTranscriptBehavior["showSelectionContextMenu"]>;
  onChat?: SelectionAction;
  onAnnotate?: SelectionAction;
}

export function TranscriptSelectionActions({
  store,
  ownerId,
  isCurrent,
  annotating,
  showContextMenu,
  onChat,
  onAnnotate,
}: Props) {
  const pill = useRef<HTMLDivElement>(null);
  const selecting = useRef(false);
  const dragStart = useRef<{ node: Node; offset: number } | undefined>(undefined);
  const pendingMenu = useRef<TranscriptSelectionCapture | undefined>(undefined);
  const [active, setActive] = useState<{
    capture: TranscriptSelectionCapture;
    surface: HTMLElement;
    range: Range;
    backwards: boolean;
  }>();

  const read = useCallback(
    (target: Node) => {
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
    },
    [store, ownerId, isCurrent],
  );
  useEffect(() => {
    if (!onChat && !onAnnotate) return;
    function dismiss() {
      setActive(undefined);
    }
    function contextMenu(event: MouseEvent) {
      if (lastPressWasTouch() || event.defaultPrevented || !(event.target instanceof Node)) return;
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
      dragStart.current = undefined;
      selecting.current =
        !lastPressWasTouch() &&
        event.button === 0 &&
        event.target instanceof Node &&
        transcriptSelectionSurface(event.target)?.dataset.transcriptSelectionOwner === ownerId;
      dismiss();
    }
    // Chromium may move just the caret if a stream update landed between
    // pointerdown and the first movement. Keep that gesture's starting endpoint.
    function trackDrag() {
      const selection = window.getSelection();
      if (
        !store.streaming ||
        !selection?.isCollapsed ||
        !(selection.anchorNode instanceof Text) ||
        transcriptSelectionSurface(selection.anchorNode)?.dataset.transcriptSelectionOwner !==
          ownerId
      ) {
        dragStart.current = undefined;
        return;
      }
      const { anchorNode: node, anchorOffset: offset } = selection;
      const start = dragStart.current;
      if (!start) dragStart.current = { node, offset };
      else if (node === start.node && start.offset <= node.length && offset !== start.offset) {
        selection.setBaseAndExtent(node, start.offset, node, offset);
        dragStart.current = undefined;
      }
    }
    function update() {
      if (selecting.current) return trackDrag();
      if (pendingMenu.current) return;
      if (lastPressWasTouch()) return dismiss();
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
      trackDrag();
      dragStart.current = undefined;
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
  }, [store, ownerId, isCurrent, read, showContextMenu, onChat, onAnnotate]);

  const act =
    (action: SelectionAction) =>
    ({ capture, surface }: NonNullable<ReturnType<typeof read>>) => {
      if (surface.isConnected && isCurrent()) action(capture);
    };
  const choose = (action: SelectionAction | undefined) =>
    action &&
    active &&
    (() => {
      setActive(undefined);
      act(action)(active);
    });
  return (
    <>
      <TouchSelectionActions
        read={read}
        hidden={annotating}
        onAnnotate={onAnnotate && act(onAnnotate)}
        onChat={onChat && act(onChat)}
      />
      {active && (onChat || onAnnotate) && (
        <TextSelectionPill
          ref={pill}
          range={active.range}
          backwards={active.backwards}
          onDismiss={() => setActive(undefined)}
          onAnnotate={choose(onAnnotate)}
          onChat={choose(onChat)}
        />
      )}
    </>
  );
}
