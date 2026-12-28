import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { createPortal } from "react-dom";
import { observer, useOptionalStore } from "r-state-tree/react";
import { IconButton } from "@/components/ui/icon-button";
import { CheckIcon, CloseIcon, EditIcon, TrashIcon } from "@/components/ui/icons";
import { Textarea } from "@/components/ui/textarea";
import { BottomDock } from "@/components/ui/bottom-dock";
import { lastPressWasTouch } from "@/lib/last-press";
import { cn } from "@/lib/utils";
import { restoreFocus, useAnnotationDismissal } from "./annotation-dismissal";
import type { Annotation } from "../../contracts/conversations/session-contract";
import type { MessageCommentAnchorRect } from "./message-comment-anchor";
import { DictationStore } from "../stores/DictationStore";

function anchorRect(anchor: HTMLElement | MessageCommentAnchorRect) {
  return anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : anchor;
}

export const AnnotationItemPopover = observer(function AnnotationItemPopover({
  anchor,
  annotation,
  onSave,
  onRemove,
  onClose,
}: {
  anchor: HTMLElement | MessageCommentAnchorRect;
  annotation: Pick<Annotation, "comment" | "selectedText">;
  onSave(comment: string): void;
  onRemove(): void;
  onClose(): void;
}) {
  const [isEditing, setIsEditing] = useState(false);
  const [draftComment, setDraftComment] = useState(annotation.comment ?? "");
  const surfaceRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [position, setPosition] = useState<CSSProperties>({ visibility: "hidden" });
  const [docked] = useState(lastPressWasTouch);
  const saved = useRef(false);
  const dismissalState = useRef({ isEditing, onClose });
  dismissalState.current = { isEditing, onClose };

  useEffect(() => {
    if (!isEditing) {
      setDraftComment(annotation.comment ?? "");
    }
  }, [annotation.comment, isEditing]);

  const update = useCallback(() => {
    const rect = anchorRect(anchor);
    const surface = surfaceRef.current?.getBoundingClientRect();
    const width = surface?.width || 280;
    const height = surface?.height || 80;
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

  useLayoutEffect(update, [update, isEditing]);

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
    if (isEditing && textareaRef.current) {
      textareaRef.current.focus();
      textareaRef.current.select();
    }
  }, [isEditing]);

  // Restoration belongs to the popover lifetime, not inline callbacks refreshed by streaming.
  useEffect(() => {
    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dismiss = (event: PointerEvent) => {
      if (
        !dismissalState.current.isEditing &&
        (!(event.target instanceof Node) || !surfaceRef.current?.contains(event.target))
      ) {
        dismissalState.current.onClose();
      }
    };
    const keydown = (event: KeyboardEvent) => {
      if (
        !dismissalState.current.isEditing &&
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !event.isComposing
      ) {
        event.preventDefault();
        event.stopPropagation();
        dismissalState.current.onClose();
      }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", keydown);
      if (!saved.current) restoreFocus(previouslyFocused, docked);
    };
  }, [docked]);

  const cleanedOnSend = useOptionalStore(DictationStore)?.messagesCleanedOnSend;
  const dismissal = useAnnotationDismissal({
    surface: surfaceRef,
    input: textareaRef,
    enabled: isEditing,
    changed: draftComment !== (annotation.comment ?? ""),
    onDismiss() {
      setDraftComment(annotation.comment ?? "");
      setIsEditing(false);
    },
    onSubmit(value) {
      onSave(value.trim());
      saved.current = true;
      setIsEditing(false);
    },
  });

  const surface = (
    <div
      ref={surfaceRef}
      className={cn(
        "flex max-h-72 flex-col gap-2 rounded-xl border border-border bg-popover p-2.5 text-popover-foreground shadow-2xl",
        !docked && "fixed z-50 w-[min(22rem,calc(100vw-24px))]",
      )}
      style={docked ? undefined : position}
      role="dialog"
      aria-label="Annotation details"
    >
      {isEditing ? (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            dismissal.submit();
          }}
        >
          <Textarea
            dictation
            ref={textareaRef}
            data-dictation-submission-owner={dismissal.owner}
            recognitionOnly={cleanedOnSend}
            rows={2}
            aria-label="Edit annotation comment"
            className="max-h-40 min-h-12 resize-none rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring/30"
            placeholder="Add annotation..."
            value={draftComment}
            onChange={(event) => {
              setDraftComment(event.currentTarget.value);
              const el = event.currentTarget;
              el.style.height = "auto";
              el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
            }}
            onKeyDownCapture={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                dismissal.submit();
              }
            }}
          />
          <div className="flex items-center justify-end gap-1">
            <IconButton
              iconSize="inline"
              type="button"
              className="size-7"
              tooltip="Cancel"
              ariaLabel="Cancel editing"
              onClick={() => dismissal.dismiss()}
            >
              <CloseIcon size={14} />
            </IconButton>
            <IconButton
              iconSize="inline"
              type="submit"
              className="size-7 bg-primary text-primary-foreground hover:bg-primary/90"
              tooltip="Save annotation"
              ariaLabel="Save annotation"
            >
              <CheckIcon />
            </IconButton>
          </div>
        </form>
      ) : (
        <div className="flex flex-col gap-2">
          <div className="max-h-48 overflow-y-auto px-1 py-0.5 text-xs leading-relaxed text-foreground whitespace-pre-wrap">
            {annotation.comment || (
              <span className="italic text-muted-foreground">{annotation.selectedText}</span>
            )}
          </div>
          <div className="flex items-center justify-end gap-1 border-t border-border/60 pt-1.5">
            <IconButton
              iconSize="inline"
              className="size-7"
              tooltip="Edit annotation"
              ariaLabel="Edit annotation"
              onClick={() => setIsEditing(true)}
            >
              <EditIcon />
            </IconButton>
            <IconButton
              iconSize="inline"
              className="size-7"
              tooltip="Delete annotation"
              ariaLabel="Delete annotation"
              onClick={() => {
                onRemove();
                onClose();
              }}
            >
              <TrashIcon size={14} />
            </IconButton>
          </div>
        </div>
      )}
    </div>
  );
  return createPortal(
    <>
      {docked ? (
        <BottomDock keepVisible={() => (anchor instanceof HTMLElement ? anchor : undefined)}>
          {surface}
        </BottomDock>
      ) : (
        surface
      )}
      {dismissal.confirmation}
    </>,
    document.body,
  );
});
