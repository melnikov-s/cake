import { observer } from "r-state-tree/react";
import { projectTodoAttentionDetail } from "../../contracts/projects/project-todos";
import type { ProjectTodosStore } from "../stores/ProjectTodosStore";
import { Button } from "./ui/button";
import { IconButton } from "./ui/icon-button";
import { CloseIcon } from "./ui/icons";
import { cn } from "@/lib/utils";

type AttentionItem = Parameters<ProjectTodosStore["activateAttention"]>[0];

/** Clears the request without opening its report. */
export const ClearAttentionButton = observer(function ClearAttentionButton({
  todos,
  item,
  className,
}: {
  todos: ProjectTodosStore;
  item: AttentionItem;
  className?: string;
}) {
  return (
    <IconButton
      iconSize="inline"
      tooltip={`Clear attention: ${item.title}`}
      disabled={todos.busy}
      className={cn(
        "mr-1 shrink-0 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground",
        className,
      )}
      onClick={() => void todos.dismissAttention(item, { notifyOnError: true })}
    >
      <CloseIcon size={12} />
    </IconButton>
  );
});

export const ConversationAttention = observer(function ConversationAttention({
  todos,
  activate,
}: {
  todos: ProjectTodosStore;
  activate(item: AttentionItem): Promise<void>;
}) {
  const items = todos.attentionItems;

  return (
    <div aria-busy={todos.busy} className="flex min-w-0 flex-col">
      <div role="list" aria-label="Needs attention items" className="flex min-w-0 flex-col gap-0.5">
        {items.map((item) => {
          const detail = projectTodoAttentionDetail(item);
          return (
            <div
              key={item.id}
              role="listitem"
              data-inset-item={item.id}
              className="group/attention flex min-w-0 shrink-0 items-center rounded-[7px] hover:bg-muted/70"
            >
              <Button
                variant="ghost"
                disabled={todos.busy}
                aria-label={`Open attention: ${item.title}`}
                title={item.title}
                className="h-auto min-h-9 min-w-0 flex-1 justify-start rounded-[7px] px-2 py-1.5 text-left text-xs font-medium text-foreground"
                onClick={() => void activate(item)}
              >
                <span className="flex min-w-0 flex-col whitespace-normal break-words">
                  <span>{item.title}</span>
                  {detail && <span className="text-xs text-muted-foreground">{detail}</span>}
                </span>
              </Button>
              <ClearAttentionButton
                todos={todos}
                item={item}
                className="[@media(hover:hover)_and_(not_(any-pointer:coarse))]:opacity-0 [@media(hover:hover)_and_(not_(any-pointer:coarse))]:group-hover/attention:opacity-100 group-focus-within/attention:opacity-100"
              />
            </div>
          );
        })}
      </div>
    </div>
  );
});
