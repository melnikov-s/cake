import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { lastPressWasTouch } from "../lib/last-press";
import { usePhoneLayout } from "../lib/phone-layout";
import { AnnotationDraftPopover } from "./annotation-draft-popover";
import { captureMessageSelection } from "./chat-message";
import { TextSelectionPill } from "./text-selection-pill";
import { TouchSelectionActions } from "./touch-selection-actions";
import type { MessageSelectionAnchor } from "../stores/MessageCommentsStore";
import type { ProjectSessionStore } from "../stores/ProjectSessionStore";

type Capture = {
  selection: MessageSelectionAnchor;
  rect: { top: number; right: number; bottom: number; left: number };
};

/** Selection actions for library content opened from a Project Session. */
export function ArtifactSelectionSurface({
  session,
  artifactId,
  showContextMenu,
  onReturnToChat,
  children,
  className,
}: {
  session: ProjectSessionStore;
  artifactId: string;
  showContextMenu(input: {
    canChat: boolean;
    canAnnotate: boolean;
  }): Promise<"chat-about-selection" | "add-annotation" | undefined>;
  onReturnToChat(): void;
  children: ReactNode;
  className?: string;
}) {
  const surface = useRef<HTMLDivElement>(null);
  const pending = useRef<Capture | undefined>(undefined);
  const [annotationDraft, setAnnotationDraft] = useState<Capture>();
  const comments = session.messageCommentsStore;
  const sideChat = session.conversationSessionStore.sideChatStore;
  const openDraft = (capture: Capture) => {
    comments.prepareDraft(capture.selection);
    const draft = comments.draftChatStore;
    sideChat.open({
      key: `artifact-selection-draft:${session.sessionId}`,
      title: "Side chat",
      eyebrow: () => "Artifact selection",
      chatStore: draft,
      owned: () => comments.draftChatStore === draft,
    });
    onReturnToChat();
  };
  const read = (target: Node): Capture | undefined => {
    const container = surface.current;
    const browser = window.getSelection();
    if (!container || !browser || browser.isCollapsed || browser.rangeCount === 0) return;
    const range = browser.getRangeAt(0);
    if (!container.contains(target)) return;
    if (!container.contains(range.startContainer) || !container.contains(range.endContainer))
      return;
    const targetElement = target instanceof Element ? target : target.parentElement;
    if (
      targetElement?.closest(
        'input, textarea, select, [contenteditable="true"], [contenteditable=""]',
      )
    )
      return;
    const selection = captureMessageSelection(container, artifactId);
    if (!selection) return;
    const end = Array.from(range.getClientRects()).at(-1) ?? range.getBoundingClientRect();
    return {
      selection: { ...selection, artifactId },
      rect: { top: end.top, right: end.right, bottom: end.bottom, left: end.left },
    };
  };
  // Phone layout without touch, such as a narrow browser window.
  const phone = usePhoneLayout();
  const [selected, setSelected] = useState<{
    capture: Capture;
    range: Range;
    backwards: boolean;
  }>();
  const updateSelected = useEffectEvent(() => {
    const browser = window.getSelection();
    const capture =
      browser?.anchorNode && !lastPressWasTouch() ? read(browser.anchorNode) : undefined;
    setSelected(
      browser && capture
        ? {
            capture,
            range: browser.getRangeAt(0),
            backwards: browser.direction === "backward",
          }
        : undefined,
    );
  });
  useEffect(() => {
    if (!phone) return;
    const update = () => updateSelected();
    document.addEventListener("selectionchange", update);
    return () => {
      document.removeEventListener("selectionchange", update);
      setSelected(undefined);
    };
  }, [phone]);
  return (
    <div
      ref={surface}
      className={className}
      onContextMenu={(event) => {
        pending.current = undefined;
        if (lastPressWasTouch()) return;
        const capture = event.target instanceof Node && read(event.target);
        if (!capture) return;
        pending.current = capture;
        event.preventDefault();
        event.stopPropagation();
        void showContextMenu({ canChat: true, canAnnotate: true })
          .then((action) => {
            if (pending.current !== capture) return;
            pending.current = undefined;
            if (action === "chat-about-selection") openDraft(capture);
            if (action === "add-annotation") setAnnotationDraft(capture);
          })
          .catch(() => {
            if (pending.current === capture) pending.current = undefined;
          });
      }}
    >
      {children}
      <TouchSelectionActions
        read={read}
        hidden={Boolean(annotationDraft)}
        onAnnotate={setAnnotationDraft}
        onChat={openDraft}
      />
      {selected && (
        <TextSelectionPill
          range={selected.range}
          backwards={selected.backwards}
          onDismiss={() => setSelected(undefined)}
          onAnnotate={() => {
            setSelected(undefined);
            setAnnotationDraft(selected.capture);
          }}
          onChat={() => {
            setSelected(undefined);
            openDraft(selected.capture);
          }}
        />
      )}
      {annotationDraft && (
        <AnnotationDraftPopover
          anchor={annotationDraft.rect}
          selection={annotationDraft.selection}
          content={surface.current ?? undefined}
          onAdd={(annotation) => {
            if (
              !session.conversationSessionStore.composerStore.draftStore.annotationDraft.add(
                annotation,
              )
            )
              return false;
            setAnnotationDraft(undefined);
            onReturnToChat();
          }}
          onClose={() => setAnnotationDraft(undefined)}
        />
      )}
    </div>
  );
}
