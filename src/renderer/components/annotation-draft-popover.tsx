import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useOptionalStore } from "r-state-tree/react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { ChatComposer } from "@/components/chat-composer";
import { ComposerInput } from "@/components/ai-elements/composer";
import { ComposerSubmitButton } from "@/components/ui/composer-submit-button";
import { IconButton } from "@/components/ui/icon-button";
import { CloseIcon } from "@/components/ui/icons";
import { BottomDock } from "@/components/ui/bottom-dock";
import { lastPressWasTouch } from "@/lib/last-press";
import { rangeAtOffsets, useMessageHighlights } from "@/lib/message-highlights";
import { restoreFocus, useAnnotationDismissal } from "./annotation-dismissal";
import type { Annotation } from "../../contracts/conversations/session-contract";
import type { MessageSelectionAnchor } from "../stores/MessageCommentsStore";
import type { MessageCommentAnchorRect } from "./message-comment-anchor";
import { DictationStore } from "../stores/DictationStore";

function anchorRect(anchor: HTMLElement | MessageCommentAnchorRect) {
  return anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : anchor;
}

export function AnnotationDraftPopover({
  anchor,
  selection,
  onAdd,
  onSave,
  onClose,
  onCancel = onClose,
  draft,
  content,
}: {
  anchor: HTMLElement | MessageCommentAnchorRect;
  onClose(): void;
  onCancel?(): void;
  draft?: { value: string; onChange(value: string): void };
  /** The element the selection's offsets count from. On touch the text stays marked in it. */
  content?: HTMLElement;
} & (
  | {
      selection: MessageSelectionAnchor;
      onAdd(annotation: Omit<Annotation, "id">): void | boolean;
      onSave?: never;
    }
  | { selection?: never; onAdd?: never; onSave(comment: string): void }
)) {
  const [localComment, setLocalComment] = useState("");
  const comment = draft?.value ?? localComment;
  const setComment = draft?.onChange ?? setLocalComment;
  const surfaceRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const submitted = useRef(false);
  const [position, setPosition] = useState<CSSProperties>({ visibility: "hidden" });
  const [docked] = useState(lastPressWasTouch);
  const contentRef = useMemo(() => ({ current: content ?? null }), [content]);
  const marked = useMemo(() => (docked && selection ? [selection] : []), [docked, selection]);
  useMessageHighlights(contentRef, marked, "");

  const update = useCallback(() => {
    const rect = anchorRect(anchor);
    const surface = surfaceRef.current?.getBoundingClientRect();
    const width = surface?.width || 320;
    const height = surface?.height || 48;
    const padding = 12;
    const gap = 6;

    let top = rect.bottom + gap;
    if (top + height > window.innerHeight - padding) {
      top = Math.max(padding, rect.top - height - gap);
    }
    const left = Math.min(
      Math.max(padding, rect.left),
      Math.max(padding, window.innerWidth - width - padding),
    );
    setPosition({ left, top });
  }, [anchor]);

  useLayoutEffect(update, [update]);

  useEffect(() => {
    if (docked) return;
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [docked, update]);

  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      // Returning to a text field would start a new dictation session.
      if (!submitted.current) restoreFocus(previouslyFocused, docked);
    };
  }, [docked]);

  const cleanedOnSend = useOptionalStore(DictationStore)?.messagesCleanedOnSend;
  const dismissal = useAnnotationDismissal({
    surface: surfaceRef,
    input: textareaRef,
    onDismiss: onCancel,
    onSubmit(value) {
      if (selection) {
        if (onAdd({ ...selection, comment: value.trim() || undefined }) === false) return false;
      } else onSave(value.trim());
      // Only successful explicit submission bypasses dismissal protection.
      submitted.current = true;
      onClose();
    },
  });

  const surface = (
    <div
      ref={surfaceRef}
      className={cn(
        "rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl",
        !docked && "fixed z-50 w-[min(22rem,calc(100vw-24px))]",
      )}
      style={docked ? undefined : position}
      role="dialog"
      aria-label="Add annotation"
    >
      <ChatComposer
        inline
        onSubmit={(event) => {
          event.preventDefault();
          dismissal.submit();
        }}
        input={
          <ComposerInput
            dictation
            ref={textareaRef}
            data-dictation-submission-owner={dismissal.owner}
            recognitionOnly={cleanedOnSend}
            autoFocus
            aria-label="Annotation comment"
            placeholder="Add annotation..."
            value={comment}
            onChange={(event) => setComment(event.currentTarget.value)}
            onKeyDownCapture={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                dismissal.submit();
              }
            }}
          />
        }
        toolbarActions={
          <>
            {docked && (
              <IconButton
                tooltip="Cancel"
                ariaLabel="Cancel annotation"
                onClick={() => dismissal.dismiss()}
              >
                <CloseIcon />
              </IconButton>
            )}
            <ComposerSubmitButton tooltip="Add annotation" />
          </>
        }
      />
    </div>
  );
  return createPortal(
    <>
      {docked ? (
        <BottomDock
          keepVisible={() =>
            content && selection?.startOffset !== undefined && selection.endOffset !== undefined
              ? rangeAtOffsets(content, selection.startOffset, selection.endOffset)
              : undefined
          }
        >
          {surface}
        </BottomDock>
      ) : (
        surface
      )}
      {dismissal.confirmation}
    </>,
    document.body,
  );
}
