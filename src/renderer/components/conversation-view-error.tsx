import { describeError } from "../lib/error-details";
import { CopyErrorDetailsButton } from "./copy-error-details-button";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";

/** Replaces a transcript or a whole chat that could not be drawn. */
export function ConversationViewError({
  title,
  error,
  sessionId,
  onRetry,
}: {
  title: string;
  error: Error;
  sessionId: string;
  onRetry(): void;
}) {
  const { message, details } = describeError(error, `Conversation: ${sessionId}`);
  return (
    <div className="h-full min-h-0 overflow-y-auto px-6 pt-16 pb-[var(--composer-dock-height,2rem)] phone:px-3">
      <Callout variant="error" role="alert" className="mx-auto max-w-3xl text-sm">
        <strong>{title}</strong>
        <span className="whitespace-pre-wrap text-muted-foreground">{message}</span>
        <details>
          <summary className="w-fit cursor-pointer select-none text-muted-foreground hover:text-foreground">
            Details
          </summary>
          <pre className="mt-1.5 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md bg-background px-2.5 py-2 text-xs leading-normal">
            {details}
          </pre>
          <CopyErrorDetailsButton details={details} />
        </details>
        <Button size="sm" variant="outline" className="w-fit" onClick={onRetry}>
          Try again
        </Button>
      </Callout>
    </div>
  );
}
