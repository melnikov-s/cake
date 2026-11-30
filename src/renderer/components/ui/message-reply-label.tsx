import { ReplyIcon } from "./icons";
import { messageReplyLabel } from "../../lib/message-reply-context";

export function MessageReplyLabel({ preview }: { preview?: string }) {
  return (
    <>
      <span className="grid shrink-0 place-items-center" data-slot="message-reply-icon">
        <ReplyIcon />
      </span>
      <span className="min-w-0 truncate" data-slot="message-reply-label">
        {messageReplyLabel(preview)}
      </span>
    </>
  );
}
