import type { UiPart } from "../../contracts/conversations/session-contract";
import { parseSessionLink } from "../../contracts/conversations/message-reference";
import type { ProjectTodo } from "../../contracts/projects/project-todos";

export const focusEntryId = (part: UiPart) =>
  part.kind === "text" || part.kind === "skill" ? part.entryId : undefined;

/** Per-input ownership and exact source links, never surrounding UI rows. */
export function todoMessageMatches(part: UiPart, sessionId: string, todo: ProjectTodo): boolean {
  if (part.pendingIncoming) return false;
  if (part.kind === "context" && part.taskTodoId === todo.id) return true;
  if (
    part.kind === "text" &&
    (part.deliveryState === "queued" || part.deliveryState === "steering")
  )
    return false;
  if (part.kind === "text" && !part.originalHistory && part.taskTodoId === todo.id) return true;
  const id = focusEntryId(part);
  return (
    id !== undefined &&
    todo.associations.some((link) => {
      if (link.kind !== "source") return false;
      const target = parseSessionLink(link.ref);
      return target?.sessionId === sessionId && target.messageId === id && !target.attachmentId;
    })
  );
}
