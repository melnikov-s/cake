import { CopyErrorDetailsButton } from "./copy-error-details-button";
import { Callout } from "./ui/callout";

/** Stands in the transcript for one item that Cake could not show. */
export function TranscriptItemError({ title, details }: { title: string; details: string }) {
  return (
    <Callout variant="error" role="alert" data-slot="transcript-item-error">
      <strong className="text-xs font-semibold">{title}</strong>
      <details>
        <summary className="w-fit cursor-pointer select-none text-muted-foreground hover:text-foreground">
          Details
        </summary>
        <pre className="mt-1.5 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md bg-background px-2.5 py-2 text-xs leading-normal">
          {details}
        </pre>
        <CopyErrorDetailsButton details={details} />
      </details>
    </Callout>
  );
}
