import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { useEffect, useState } from "react";
import { IconButton } from "@/components/ui/icon-button";
import { CloseIcon } from "@/components/ui/icons";
import { CopyErrorDetailsButton } from "./copy-error-details-button";

export function ErrorNotice({
  title,
  message,
  details = message,
  onDismiss,
  onRetry,
}: {
  title: string;
  message: string;
  details?: string;
  /** Owner-held dismissal that outlives remounts; local state only lasts while mounted. */
  onDismiss?: () => void;
  onRetry?: () => void;
}) {
  const signature = `${title}\u0000${message}\u0000${details}`;
  const [dismissedSignature, setDismissedSignature] = useState<string>();
  useEffect(() => {
    console.error(`[cake] ${title}: ${message}\n${details}`);
  }, [title, message, details]);
  if (dismissedSignature === signature) return null;

  return (
    <Callout variant="error" className="relative px-4 text-sm leading-normal" role="alert">
      <strong className="pr-8">{title}</strong>
      <IconButton
        className="absolute right-2 top-2"
        tooltip="Dismiss error"
        onClick={() => (onDismiss ? onDismiss() : setDismissedSignature(signature))}
      >
        <CloseIcon size={16} />
      </IconButton>
      <span className="whitespace-pre-wrap text-muted-foreground">{message}</span>
      {details && details !== message && (
        <details>
          <summary className="cursor-pointer select-none text-muted-foreground">
            Technical details
          </summary>
          <pre className="mt-1 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md bg-background px-2.5 py-2 text-xs leading-normal">
            {details}
          </pre>
        </details>
      )}
      <CopyErrorDetailsButton details={details} />
      {onRetry && (
        <Button size="sm" variant="outline" className="w-fit" onClick={onRetry}>
          Try again
        </Button>
      )}
    </Callout>
  );
}
