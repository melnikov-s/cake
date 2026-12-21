import type { UiPart } from "../../contracts/conversations/session-contract";
import { parseSessionLink } from "../../contracts/conversations/message-reference";
import type { ProjectTodo } from "../../contracts/projects/project-todos";

export function focusEntryId(part: UiPart) {
  return (
    part.taskFocus?.entryId ??
    (part.kind === "text" || part.kind === "skill" ? part.entryId : undefined)
  );
}

/** Per-input ownership and exact source links, never surrounding UI rows. */
export function todoMessageMatches(part: UiPart, sessionId: string, todo: ProjectTodo): boolean {
  if (part.pendingIncoming) return false;
  if (part.kind === "context" && part.taskTodoId === todo.id) return true;
  if (
    part.kind === "text" &&
    (part.deliveryState === "queued" || part.deliveryState === "steering")
  )
    return false;
  const range = part.taskFocus;
  if (range?.todoId === todo.id) return true;
  // Non-durable presentation facts can only match the exact message, and do
  // not extend ownership to adjacent activity or attachments.
  if (
    !range &&
    !part.originalHistory &&
    part.kind === "text" &&
    !part.taskAttributionPending &&
    part.taskTodoId === todo.id
  )
    return true;
  const id = focusEntryId(part);
  if (!id && !range?.inputIds.length) return false;
  const anchors = todo.associations.flatMap((link) => {
    if (link.kind !== "source") return [];
    const target = parseSessionLink(link.ref);
    return target?.sessionId === sessionId && target.messageId && !target.attachmentId
      ? [target.messageId]
      : [];
  });
  return Boolean(
    (id && anchors.includes(id)) ||
    (range?.inputIds.length && range.inputIds.every((key) => anchors.includes(key))),
  );
}
