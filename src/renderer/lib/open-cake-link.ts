import type { CakeLink } from "../../contracts/conversations/cake-link";
import { resolveSessionLinkReference } from "../../contracts/project-sessions/session-reference";
import type { useMarkdownLinkActions } from "../components/ai-elements/markdown";

/** Opens a link from a diagram or widget with the navigation of the conversation that hosts it. */
export function openCakeLink(
  link: CakeLink,
  actions: NonNullable<ReturnType<typeof useMarkdownLinkActions>>,
): void {
  switch (link.type) {
    case "artifact":
      return actions.openArtifact?.(link.reference);
    case "canvas":
      return actions.openCanvas?.(link);
    case "todo":
      return actions.openTodo?.(link.todoId);
    case "subagent":
      return actions.openSubagent?.(link.parentSessionId, link.handleId, link.messageId);
    case "session": {
      const resolved = resolveSessionLinkReference(link.sessionId, actions.sessionIds?.() ?? []);
      return actions.openSession(
        resolved.ok ? resolved.sessionId : link.sessionId,
        link.messageId,
        link.attachmentId,
      );
    }
  }
}
