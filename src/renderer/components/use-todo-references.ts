import { useContext, useEffect } from "react";
import type { ProjectTodosStore } from "../stores/ProjectTodosStore";
import { TranscriptVisibilityContext } from "./transcript-visibility-context";

/** Exact task IDs are UUIDs. Only the currently mounted reader owns demand. */
export function useTodoReferences(todos: ProjectTodosStore, ids: readonly string[]) {
  const visible = useContext(TranscriptVisibilityContext);
  const key = visible && todos.value?.archiveRevision ? ids.join(",") : "";
  useEffect(() => {
    if (key) return todos.references.retain(key.split(","));
  }, [todos, key]);
}
