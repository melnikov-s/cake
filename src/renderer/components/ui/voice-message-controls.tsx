import { cn } from "@/lib/utils";
import { Button } from "./button";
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
  /** Beside other buttons: only icons, and another Send button keeps the strong color. */
  subtle?: boolean;
  onClear(): void;
  onSend(): void;
  className?: string;
}) {
  if (!canClear && !canSend) return null;
  const icon = sending ? (
    <span aria-hidden="true" className="grid">
      <LoadingSpinner />
    </span>
  ) : (
    <SendIcon />
  );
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
      {canSend &&
        (subtle ? (
          <IconButton
            tooltip="Send now"
            className="rounded-full bg-accent/10 text-accent hover:bg-accent/20 hover:text-accent active:bg-accent/25 disabled:opacity-60 disabled:hover:bg-accent/10 disabled:hover:text-accent"
            tooltipPlacement="above"
            aria-busy={sending || undefined}
            disabled={sending}
            onClick={onSend}
          >
            {icon}
          </IconButton>
        ) : (
          <Button
            size="sm"
            className="gap-1.5 rounded-full bg-accent px-3 text-accent-foreground hover:bg-accent hover:brightness-110 disabled:opacity-60 touch:min-h-11 touch:px-4"
            aria-label="Send now"
            aria-busy={sending || undefined}
            disabled={sending}
            onClick={onSend}
          >
            {icon}
            Send
          </Button>
        ))}
    </div>
  );
}
