import { observer } from "r-state-tree/react";
import type { ProjectTodosStore } from "../stores/ProjectTodosStore";
import { CheckIcon, CircleIcon } from "./ui/icons";
import { IconSizeProvider } from "./ui/icon-size";
import { Button } from "./ui/button";
import { SelectionBar } from "./ui/selection-bar";
import { cn } from "@/lib/utils";
import { useChatTitle } from "./conversation-title";

export const ProjectTodoSelectionBar = observer(function ProjectTodoSelectionBar({
  todos,
}: {
  todos: ProjectTodosStore;
}) {
  const title = useChatTitle(true);
  const item = todos.focusedItems[0];
  if (!item) return null;
  const openSubject = todos.focusedProjectSubject;
  const done = item.state === "done";
  return (
    <SelectionBar
      leading={title && <div className="max-w-2/5 min-w-0">{title}</div>}
      action={
        openSubject && (
          <Button
            size="sm"
            variant="outline"
            className="text-xs"
            onClick={() => openSubject("continue")}
          >
            Continue in My Sessions
          </Button>
        )
      }
      label="To-do:"
      status={
        <span
          role="img"
          aria-label={done ? "Done" : "Open"}
          className={cn("flex shrink-0 text-muted-foreground", done && "text-success")}
        >
          <IconSizeProvider size="inline">{done ? <CheckIcon /> : <CircleIcon />}</IconSizeProvider>
        </span>
      }
      title={item.title}
      clearLabel="All messages"
      onClear={() => todos.clearFocus()}
    />
  );
});
