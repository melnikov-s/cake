import {
  CAKE_CHAT_SESSION_ID,
  isCakeChatSessionId,
  isPermanentChatId,
} from "../../contracts/cake-chats/cake-chat-identity";
import { parseSessionLink } from "../../contracts/conversations/message-reference";
import { isCakeChatTodoScope, type ProjectTodo } from "../../contracts/projects/project-todos";
import {
  resolveSessionLinkReference,
  resolveShortId,
} from "../../contracts/project-sessions/session-reference";
import type { SubagentStatus } from "../../contracts/subagents/subagent-data";
import { sessionActivityLabel } from "../components/session-activity-indicator";
import type { RootStore } from "../stores/RootStore";
import { subagentTitle } from "./subagent-title";

const subagentStates = {
  queued: "Queued",
  running: "Running",
  complete: "Completed",
  error: "Failed",
  aborted: "Aborted",
} satisfies Record<SubagentStatus, string>;

/** Whether a to-do's conversation opens with a message that the to-do links, though none was
 * written for it. Cake Chat's own list shows those of Cake Chat, a project's those of its sessions. */
const showsLinkedMessage = (scope: string, todo: ProjectTodo) =>
  todo.associations.some((link) => {
    const target = link.kind === "source" ? parseSessionLink(link.ref) : undefined;
    if (!target?.messageId || target.attachmentId) return false;
    return isCakeChatTodoScope(scope)
      ? target.sessionId === CAKE_CHAT_SESSION_ID
      : !isPermanentChatId(target.sessionId);
  });

/** What the window knows about the items that Cake links lead to. Only `lookupLinkTitle` asks. */
export function linkedItems(root: RootStore) {
  const todos = () => root.cakeChatCollectionStore.registry.find(CAKE_CHAT_SESSION_ID)?.todos;
  return {
    sessionState(sessionId: string) {
      if (root.sessionMetadataStore.isResolved(sessionId)) return "Resolved";
      const activity = root.sessionMetadataStore.sessionWorkActivity(sessionId);
      return activity && sessionActivityLabel(activity);
    },
    todoSummary(todoId: string) {
      const found = todos()?.linked(todoId);
      if (!found) return undefined;
      const { scope, item } = found;
      return {
        title: item.title,
        state: item.state === "done" ? "Done" : item.snoozedUntil ? "Snoozed" : "Open",
        // Unknown until the window has heard which to-dos have messages.
        empty:
          root.props.projection.discussedTodos.has(item.id) === false &&
          !showsLinkedMessage(scope, item),
      };
    },
    subagentSummary(parentReference: string, handleReference: string) {
      const catalogs = root.props.projection.subagentCatalogs;
      const parent = resolveSessionLinkReference(
        parentReference,
        catalogs.map((catalog) => catalog.sessionId),
      );
      const workers =
        (parent.ok &&
          catalogs.find((catalog) => catalog.sessionId === parent.sessionId)?.metadata) ||
        [];
      const handle = resolveShortId(
        handleReference,
        workers.map((worker) => worker.handleId),
        "subagent",
      );
      const worker = handle.ok && workers.find((candidate) => candidate.handleId === handle.id);
      return worker
        ? { title: subagentTitle(worker), state: subagentStates[worker.status] }
        : undefined;
    },
    async lookupLinkTitle(href: string, signal: AbortSignal) {
      const link = await root.navigationStore.linkTarget(href);
      if (signal.aborted) return undefined;
      if (link?.type === "todo") return (await todos()?.find(link.todoId))?.item.title;
      if (link?.type === "session" && !isCakeChatSessionId(link.sessionId))
        return (await root.client.projectSessions.lookup({ sessionId: link.sessionId }, { signal }))
          .title;
      return undefined;
    },
  };
}
