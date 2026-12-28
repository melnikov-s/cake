import type { ReactNode } from "react";
import { transcriptItemErrorDetails, transcriptItemErrorTitle } from "../lib/transcript-item-error";
import { ConversationErrorBoundary } from "./conversation-error-boundary";
import { TranscriptItemError } from "./transcript-item-error";

/** Shows an error in place of one item that throws, so that the rest of the transcript stays. */
export function TranscriptItemBoundary({
  sessionId,
  part,
  children,
}: {
  sessionId: string;
  part: { readonly id: string; readonly kind: string };
  children: ReactNode;
}) {
  return (
    <ConversationErrorBoundary
      sessionId={sessionId}
      partId={part.id}
      version={part}
      fallback={(error) => (
        <TranscriptItemError
          title={transcriptItemErrorTitle(part.kind)}
          details={transcriptItemErrorDetails(
            error,
            sessionId,
            part.id,
            JSON.stringify(part, null, 2),
          )}
        />
      )}
    >
      {children}
    </ConversationErrorBoundary>
  );
}
