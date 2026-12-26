import { observer } from "r-state-tree/react";
import type { MessageOutboxStore } from "../stores/MessageOutboxStore";
import { Button } from "./ui/button";
import { CopyButton } from "./ui/copy-button";
import { StatusDot } from "./ui/status-dot";

/** Text that was not sent while its chat was not on screen. Opening the chat puts it in its composer. */
export const ReturnedMessages = observer(function ReturnedMessages({
  outbox,
}: {
  outbox: MessageOutboxStore;
}) {
  return outbox.returned.map(({ id, text, refusal }) => (
    <div
      key={id}
      className="flex items-start gap-3 border-b border-border/65 bg-sidebar/60 px-4 py-1.5 text-xs text-muted-foreground"
      role="status"
    >
      <StatusDot status="attention" size="sm" className="mt-1.5" />
      <div className="min-w-0 flex-1">
        <p>A message was not sent: {refusal}</p>
        <p className="max-h-24 overflow-y-auto whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
          {text}
        </p>
      </div>
      <CopyButton getText={async () => text} />
      <Button variant="ghost" size="sm" onClick={() => outbox.discard(id)}>
        Discard
      </Button>
    </div>
  ));
});
