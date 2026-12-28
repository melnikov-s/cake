import { messageReference } from "../../contracts/conversations/message-reference";
import { textPreview } from "../lib/text-preview";
import { useMarkdownLinkActions } from "./ai-elements/markdown";
import { Link } from "./ui/link";
import { MessageReplyLabel } from "./ui/message-reply-label";

/** The question above an answer that the user gave with a button. */
export function AnsweredQuestion({
  question,
  entryId,
  sessionId,
}: {
  question: string;
  entryId: string;
  sessionId?: string;
}) {
  const actions = useMarkdownLinkActions();
  const label = <MessageReplyLabel preview={textPreview(question, 120)} />;
  const className =
    "ml-auto flex w-fit min-w-0 max-w-full items-center gap-1.5 text-xs text-muted-foreground [&~[data-slot=message-content]]:justify-self-end";
  if (!sessionId) return <div className={className}>{label}</div>;
  return (
    <Link
      href={messageReference(sessionId, entryId)}
      title={question}
      aria-label={`Go to the question: ${question}`}
      className={`${className} no-underline hover:text-foreground hover:[&_[data-slot=message-reply-label]]:underline focus-visible:[&_[data-slot=message-reply-label]]:underline`}
      onClick={(event) => {
        event.preventDefault();
        actions?.openSession(sessionId, entryId);
      }}
    >
      {label}
    </Link>
  );
}
