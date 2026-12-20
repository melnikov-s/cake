import { useContext, useEffect } from "react";
import type { ProjectTodosStore } from "../stores/ProjectTodosStore";
import type { TodoResultOrigin } from "../../contracts/cake-chats/project-chat-sections";
import { TranscriptVisibilityContext } from "./transcript-visibility-context";

/** Result cards may predate task IDs. Only mounted, uncovered cards request exact link targets. */
export function useResultTodos(todos?: ProjectTodosStore, origin?: TodoResultOrigin) {
  const visible = useContext(TranscriptVisibilityContext);
  const targets =
    visible && todos && origin && todos.value?.archiveRevision
      ? JSON.stringify(todos.resultKeys(origin))
      : undefined;
  useEffect(() => {
    if (targets && todos) return todos.results.retain(JSON.parse(targets));
  }, [todos, targets]);
  return origin && todos ? todos.itemsForResult(origin) : [];
}
