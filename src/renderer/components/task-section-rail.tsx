import type { ReactNode } from "react";
import { observer } from "r-state-tree/react";
import { ProjectTodoLabelPicker } from "./project-todo-label-picker";
import { useTodoReferences } from "./use-todo-references";
import { MarginRail } from "./ui/margin-rail";
import { ProjectTodoStateAction } from "./project-todo-state-action";
import type { ProjectTodosStore } from "../stores/ProjectTodosStore";

export const TaskSectionRail = observer(function TaskSectionRail({
  todoId,
  start,
  todos,
  expanded,
  onToggle,
  headingOnly = false,
  fallback = null,
  topicTitle,
  editable = false,
  onFocusTodo,
}: {
  todoId: string;
  start: boolean;
  todos: ProjectTodosStore;
  expanded: boolean;
  onToggle?(): void;
  headingOnly?: boolean;
  fallback?: ReactNode;
  topicTitle?: string;
  editable?: boolean;
  onFocusTodo?(id: string): void;
}) {
  useTodoReferences(todos, [todoId]);
  const item = todos.transcriptTodos.get(todoId);
  if (!item) return fallback;
  return (
    <MarginRail
      showRail={!headingOnly}
      title={item.title}
      topicTitle={topicTitle}
      label={
        start && (
          <ProjectTodoLabelPicker
            item={item}
            store={todos}
            disabled={!editable}
            className="-ml-0.5 size-6"
            notifyOnError
          />
        )
      }
      completion={
        start &&
        editable && (
          <ProjectTodoStateAction
            item={item}
            title={item.title}
            done={item.state === "done"}
            store={todos}
            notifyOnError
            className="opacity-0 disabled:opacity-0 group-hover/task-heading:opacity-100 group-hover/task-heading:disabled:opacity-30 group-has-[:focus-visible]/task-heading:opacity-100 group-has-[:focus-visible]/task-heading:disabled:opacity-30 [@media(pointer:coarse)]:opacity-100 [@media(pointer:coarse)]:disabled:opacity-30"
          />
        )
      }
      start={start}
      onOpen={onFocusTodo ? () => onFocusTodo(item.id) : () => todos.reveal(item)}
      openLabel={onFocusTodo ? `Focus to-do: ${item.title}` : undefined}
      expanded={expanded}
      onToggle={onToggle}
    />
  );
});
