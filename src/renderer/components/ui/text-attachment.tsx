import { messageReplyContext, messageReplyLabel } from "../../lib/message-reply-context";
import { AttachmentTile } from "./attachment-tile";
import { IconButton } from "./icon-button";
import { CloseIcon } from "./icons";
import { MessageReplyLabel } from "./message-reply-label";
import { Popover, PopoverContent, PopoverTrigger } from "./popover";

/** Compact pasted-input preview. Presentation only; opening it never changes model access. */
export function TextAttachment({
  name,
  text,
  onRemove,
}: {
  name: string;
  text: string;
  onRemove?(): void;
}) {
  const preview = text.slice(0, 16_000);
  const reply = messageReplyContext(name, text);
  return (
    <Popover>
      {reply ? (
        <div className="flex w-fit min-w-0 max-w-full items-center rounded-md border border-border bg-card/40">
          <PopoverTrigger
            variant="ghost"
            size="sm"
            className="min-w-0 justify-start gap-1.5 px-2"
            data-tooltip={messageReplyLabel(reply.preview)}
            aria-label={`Preview quoted message: ${messageReplyLabel(reply.preview)}`}
          >
            <MessageReplyLabel preview={reply.preview} />
          </PopoverTrigger>
          {onRemove && (
            <IconButton iconSize="inline" tooltip={`Remove ${name}`} onClick={onRemove}>
              <CloseIcon size={12} />
            </IconButton>
          )}
        </div>
      ) : (
        <AttachmentTile
          name={name}
          displayName={name.replace(" · ", "\n")}
          popover
          onRemove={onRemove}
        />
      )}
      <PopoverContent className="w-[min(36rem,90vw)]" data-cake-private-preview="true">
        <p className="mb-2 text-xs text-muted-foreground">
          Opening this preview does not change what the model can read.
        </p>
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap font-mono text-xs">
          {preview}
        </pre>
        {preview.length < text.length && (
          <p className="mt-2 text-xs text-muted-foreground">
            Showing the first 16,000 characters. The complete original is attached.
          </p>
        )}
      </PopoverContent>
    </Popover>
  );
}
