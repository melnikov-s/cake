import { observer } from "r-state-tree/react";
import { sessionLink } from "../../contracts/conversations/message-reference";
import { splitComposerReferences } from "../../contracts/conversations/composer-references";
import { MarkdownLink, useMarkdownLinkActions } from "./ai-elements/markdown";
import { ModelReferenceChip } from "./ui/model-reference-chip";

/** Read-only projection of the exact text delivered to the agent. No configuration actions. */
export const MessageReferenceText = observer(function MessageReferenceText({
  text,
}: {
  text: string;
}) {
  const links = useMarkdownLinkActions();
  return (
    <span className="whitespace-pre-wrap">
      {splitComposerReferences(text).map((part) =>
        part.model ? (
          <ModelReferenceChip key={part.start} model={part.model} />
        ) : part.sessionId ? (
          <span key={part.start} data-message-reference={part.text}>
            <MarkdownLink href={sessionLink(part.sessionId)} presentation="prose">
              {links?.sessionTitle?.(part.sessionId)?.trim() || part.sessionTitle || "Session"}
            </MarkdownLink>
          </span>
        ) : (
          part.text
        ),
      )}
    </span>
  );
});
