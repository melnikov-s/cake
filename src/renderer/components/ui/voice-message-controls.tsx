import { cn } from "@/lib/utils";
import { IconButton } from "./icon-button";
import { CloseIcon, SendIcon } from "./icons";
import { LoadingSpinner } from "./loading-state";

/** What the user can do with the words they have said and not sent. */
export function VoiceMessageControls({
  canClear,
  canSend,
  sending,
  subtle,
  onClear,
  onSend,
  className,
}: {
  canClear: boolean;
  canSend: boolean;
  /** Send was pressed, and the last words are not recognized yet. */
  sending: boolean;
  /** Beside another Send button, which keeps the strong color. */
  subtle?: boolean;
  onClear(): void;
  onSend(): void;
  className?: string;
}) {
  if (!canClear && !canSend) return null;
  return (
    <div
      role="group"
      aria-label="Unsent words"
      className={cn("flex shrink-0 items-center gap-1.5", className)}
    >
      {canClear && (
        <IconButton
          tooltip="Clear what you said"
          className="rounded-full"
          tooltipPlacement="above"
          onClick={onClear}
        >
          <CloseIcon size={16} />
        </IconButton>
      )}
      {canSend && (
        <IconButton
          tooltip="Send now"
          className={cn(
            "rounded-full disabled:opacity-60",
            subtle
              ? "bg-accent/10 text-accent hover:bg-accent/20 hover:text-accent active:bg-accent/25 disabled:hover:bg-accent/10 disabled:hover:text-accent"
              : "bg-accent text-accent-foreground hover:bg-accent hover:text-accent-foreground hover:brightness-110 active:bg-accent disabled:hover:bg-accent disabled:hover:text-accent-foreground",
          )}
          tooltipPlacement="above"
          aria-busy={sending || undefined}
          disabled={sending}
          onClick={onSend}
        >
          {sending ? (
            <span aria-hidden="true" className="grid">
              <LoadingSpinner />
            </span>
          ) : (
            <SendIcon />
          )}
        </IconButton>
      )}
    </div>
  );
}
