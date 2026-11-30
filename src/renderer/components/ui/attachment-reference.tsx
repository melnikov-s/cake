import { useEffect, useState } from "react";
import {
  messageReplyAttachmentName,
  type TaskInputReference,
} from "../../../contracts/conversations/task-input";
import {
  attachmentLink,
  messageReference,
} from "../../../contracts/conversations/message-reference";
import { messageReplyLabel } from "../../lib/message-reply-context";
import type { ChatStore } from "../../stores/ChatStore";
import { useMarkdownLinkActions } from "../ai-elements/markdown";
import { CopyReferenceButton } from "./copy-reference-button";
import { Link } from "./link";
import { MessageReplyLabel } from "./message-reply-label";

/** Ordinary input links remain lazy; message replies summarize the vaulted quote. */
export function AttachmentReference({
  sessionId,
  reference,
  store,
}: {
  sessionId: string;
  reference: TaskInputReference;
  store?: ChatStore;
}) {
  const actions = useMarkdownLinkActions();
  const { id, mimeType, name } = reference;
  const [reply, setReply] = useState<Awaited<ReturnType<ChatStore["readMessageReply"]>>>();
  useEffect(() => {
    if (!store || name !== messageReplyAttachmentName || mimeType !== "text/plain") return;
    const controller = new AbortController();
    void store.readMessageReply(sessionId, id, controller.signal).then(
      (context) => {
        if (!controller.signal.aborted) setReply(context);
      },
      () => {
        // Missing or unreadable quotes retain the ordinary attachment link.
      },
    );
    return () => controller.abort();
  }, [id, mimeType, name, sessionId, store]);

  const href = attachmentLink(sessionId, id);
  if (reply) {
    const label = messageReplyLabel(reply.preview);
    return (
      <div className="flex w-fit min-w-0 max-w-full items-center gap-1 text-xs">
        <Link
          href={messageReference(reply.sessionId, reply.entryId)}
          title={label}
          aria-label={reply.preview ? `Go to original message: ${label}` : "Go to original message"}
          className="inline-flex min-w-0 items-center gap-1.5 text-muted-foreground no-underline hover:text-foreground hover:[&_[data-slot=message-reply-label]]:underline focus-visible:[&_[data-slot=message-reply-label]]:underline"
          onClick={(event) => {
            event.preventDefault();
            actions?.openSession(reply.sessionId, reply.entryId);
          }}
        >
          <MessageReplyLabel preview={reply.preview} />
        </Link>
        <CopyReferenceButton reference={href} label="attachment link" />
      </div>
    );
  }
  return (
    <div className="flex w-fit items-center gap-2 text-xs">
      <Link
        href={href}
        title={href}
        onClick={(event) => {
          event.preventDefault();
          actions?.openSession(sessionId, undefined, reference.id);
        }}
      >
        {reference.name}
      </Link>
      <CopyReferenceButton reference={href} label="attachment link" />
    </div>
  );
}
