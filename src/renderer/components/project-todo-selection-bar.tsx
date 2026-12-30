import { observer } from "r-state-tree/react";
import type { ProjectTodosStore } from "../stores/ProjectTodosStore";
import { CheckIcon, CircleIcon, NewSessionIcon } from "./ui/icons";
import { IconSizeProvider } from "./ui/icon-size";
import { IconButton } from "./ui/icon-button";
import { SelectionBar } from "./ui/selection-bar";
import { cn } from "@/lib/utils";
import { PrimaryChatActions, useChatTitle } from "./conversation-title";

export const ProjectTodoSelectionBar = observer(function ProjectTodoSelectionBar({
  todos,
}: {
  todos: ProjectTodosStore;
}) {
  const title = useChatTitle(true);
  const subject = todos.openSubject;
  if (!subject) return null;
  const continueSubject = todos.continueOpenSubject;
  const done = todos.focusedItems[0]?.state === "done";
  return (
    <SelectionBar
      leading={title && <div className="max-w-2/5 min-w-0">{title}</div>}
      action={
        <>
          {continueSubject && (
            <IconButton tooltip="Continue in a new session" onClick={continueSubject}>
              <NewSessionIcon />
            </IconButton>
          )}
          {title && <PrimaryChatActions />}
        </>
      }
      label={subject.kind === "todo" ? "To-do:" : "Topic:"}
      status={
        subject.kind === "todo" && (
          <span
            role="img"
            aria-label={done ? "Done" : "Open"}
            className={cn("flex shrink-0 text-muted-foreground", done && "text-success")}
          >
            <IconSizeProvider size="inline">
              {done ? <CheckIcon /> : <CircleIcon />}
            </IconSizeProvider>
          </span>
        )
      }
      title={subject.title}
      clearLabel="All messages"
      onClear={() => todos.clearFocus()}
    />
  );
});
