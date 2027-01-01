import { useState } from "react";
import type { WidgetRepairReceipt } from "../../contracts/widgets/widget-errors";
import { Callout } from "./ui/callout";
import { Button } from "./ui/button";

export function WidgetFailure({
  diagnostic,
  loading = false,
  retry,
  repair,
}: {
  diagnostic: string;
  /** Its files did not arrive, so nothing is wrong with the widget itself. */
  loading?: boolean;
  retry(): void;
  repair?: () => Promise<WidgetRepairReceipt>;
}) {
  const [pending, setPending] = useState(false);
  const [sentTo, setSentTo] = useState<string>();
  const [error, setError] = useState<string>();
  return (
    <Callout variant="error" role="alert">
      <strong>{loading ? "Widget not loaded" : "Widget stopped"}</strong>
      <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-words text-xs">
        {diagnostic}
      </pre>
      <div className="mt-2 flex items-center gap-2">
        <Button size="sm" variant="outline" onClick={retry}>
          Retry
        </Button>
        {sentTo !== undefined && <span role="status">Repair request sent to “{sentTo}”</span>}
        {repair && sentTo === undefined && (
          <Button
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={() => {
              setPending(true);
              setError(undefined);
              void repair()
                .then(
                  ({ title }) => setSentTo(title),
                  (cause: unknown) =>
                    setError(cause instanceof Error ? cause.message : String(cause)),
                )
                .finally(() => setPending(false));
            }}
          >
            {pending ? "Sending…" : "Repair"}
          </Button>
        )}
      </div>
      {error && <p className="mt-2 text-xs">{error}</p>}
    </Callout>
  );
}
