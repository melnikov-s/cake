import { observer } from "r-state-tree/react";
import { useResultTodos } from "./use-result-todos";
import { Button } from "@/components/ui/button";
import { CheckIcon, CircleIcon } from "@/components/ui/icons";
import { cn } from "@/lib/utils";
import type { ProjectTodosStore } from "../stores/ProjectTodosStore";
import type { TodoResultOrigin } from "../../contracts/cake-chats/project-chat-sections";

export interface ResultTodoLink {
  origin?: TodoResultOrigin;
  todos?: ProjectTodosStore;
}

/**
 * Each linked to-do owns its title and done/reopen action in the result footer.
 * Read the same live items as the To-do pane and use its user mutation path.
 */
export const ResultTodoDone = observer(function ResultTodoDone({
  origin,
  todos,
  readOnly = false,
}: ResultTodoLink & { readOnly?: boolean }) {
  const items = useResultTodos(todos, origin);
  if (!todos || !items.length) return null;
  return (
    <div
      role="group"
      aria-label="Linked to-dos"
      data-slot="result-todo-done"
      className="flex min-w-0 flex-1 flex-col gap-2"
    >
      {todos.error && (
        <p role="alert" className="text-sm text-destructive">
          {todos.error}
        </p>
      )}
      {items.map((item) => {
        const done = item.state === "done";
        const action = done ? "Done" : "Mark done";
        return (
          <div
            key={item.id}
            data-slot="result-todo-entry"
            className="flex min-w-0 items-start gap-2"
          >
            <span className="min-w-0 flex-1 break-words">To-do · {item.title}</span>
            {readOnly ? (
              <Button
                variant="ghost"
                size="sm"
                className="shrink-0"
                aria-label={`View linked to-do: ${item.title}`}
                onClick={() => todos.reveal(item)}
              >
                {done ? "Done · View to-do" : "View to-do"}
              </Button>
            ) : (
              <Button
                variant="ghost"
                size="sm"
                aria-label={`${action}: ${item.title}`}
                title={`${action}: ${item.title}`}
                disabled={todos.busy}
                className={cn(
                  "shrink-0 gap-1.5 [&_svg]:size-3",
                  done && "bg-accent/15 text-accent hover:bg-accent/20 hover:text-accent",
                )}
                onClick={() => void todos.setDone(item)}
              >
                {done ? <CheckIcon aria-hidden="true" /> : <CircleIcon aria-hidden="true" />}
                {action}
              </Button>
            )}
          </div>
        );
      })}
    </div>
  );
});
