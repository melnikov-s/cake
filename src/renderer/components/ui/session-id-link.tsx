import { observer } from "r-state-tree/react";
import { sessionLink } from "../../../contracts/conversations/message-reference";
import { sessionDisplayId } from "../../lib/session-display-id";
import { useMarkdownLinkActions } from "../ai-elements/markdown";
import { Link } from "./link";
import { SessionPurposeIndicator } from "./session-purpose-indicator";

/** Compact session identity; the destination and tooltip always retain the full ID. `named` shows
 * the session's title when it is known. */
export const SessionIdLink = observer(function SessionIdLink({
  sessionId,
  knownSessionIds,
  named = false,
}: {
  sessionId: string;
  named?: boolean;
  knownSessionIds?: readonly string[];
}) {
  const actions = useMarkdownLinkActions();
  const purpose = actions?.sessionPurpose?.(sessionId);
  const ids = [...(actions?.sessionIds?.() ?? []), ...(knownSessionIds ?? [])];
  return (
    <Link
      // A name in a line of facts reads as text; an ID stands out as a link.
      className={named ? "font-normal text-inherit no-underline hover:underline" : undefined}
      href={sessionLink(sessionId)}
      onClick={
        actions
          ? (event) => {
              event.preventDefault();
              actions.openSession(sessionId);
            }
          : undefined
      }
    >
      {purpose && !named && <SessionPurposeIndicator purpose={purpose} className="mr-1" />}
      {(named && actions?.sessionTitle?.(sessionId)?.trim()) || sessionDisplayId(sessionId, ids)}
    </Link>
  );
});
