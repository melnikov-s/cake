import { parseSessionLink } from "../../src/contracts/conversations/message-reference";
import type { UiPart } from "../../src/contracts/conversations/session-contract";
import type { ProjectTodo } from "../../src/contracts/projects/project-todos";
import { todoMessageMatches } from "../../src/renderer/lib/todo-message-matches";

/** Reads the ownership ranges that only Pi Durable projects onto its parts. */
export function durableTodoMatches(part: UiPart, sessionId: string, todo: ProjectTodo): boolean {
  const range = part.taskFocus;
  if (!range) {
    const pending = part.kind === "text" && part.taskAttributionPending;
    return !pending && todoMessageMatches(part, sessionId, todo);
  }
  if (part.pendingIncoming) return false;
  if (
    part.kind === "text" &&
    (part.deliveryState === "queued" || part.deliveryState === "steering")
  )
    return false;
  if (range.todoId === todo.id) return true;
  const anchors = todo.associations.flatMap((link) => {
    if (link.kind !== "source") return [];
    const target = parseSessionLink(link.ref);
    return target?.sessionId === sessionId && target.messageId && !target.attachmentId
      ? [target.messageId]
      : [];
  });
  return Boolean(
    (range.entryId && anchors.includes(range.entryId)) ||
    (range.inputIds.length && range.inputIds.every((key) => anchors.includes(key))),
  );
}
