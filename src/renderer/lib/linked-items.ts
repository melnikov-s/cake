import {
  CAKE_CHAT_SESSION_ID,
  isCakeChatSessionId,
} from "../../contracts/cake-chats/cake-chat-identity";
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
      const item = todos()?.linked(todoId);
      return (
        item && {
          title: item.title,
          state: item.state === "done" ? "Done" : item.snoozedUntil ? "Snoozed" : "Open",
        }
      );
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
