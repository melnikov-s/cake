import { observer } from "r-state-tree/react";
import type { CakeChatSessionStore } from "../stores/CakeChatSessionStore";
import { ConversationActivity } from "./conversation-activity";
import { ConversationAttention } from "./conversation-attention";
import { AttentionIcon, TodoIcon } from "./ui/icons";
import { Button } from "./ui/button";
import { textPreview } from "../lib/text-preview";

/** The owning durable chat's queue, shared by normal, Browser, VS Code and overlay surfaces. */
export const CakeChatComposerHeader = observer(function CakeChatComposerHeader({
  session,
}: {
  session: CakeChatSessionStore;
}) {
  const attentionCount = session.todos.attentionItems.length;
  return (
    <ConversationActivity
      placement="composer"
      sessionId={session.sessionId}
      subagents={session.subagentActivityStore}
      sideChat={session.conversationSessionStore.sideChatStore}
      composerNextAction={
        session.isProjectChat && !attentionCount ? <RecommendedNext session={session} /> : undefined
      }
      composerSections={
        attentionCount
          ? [
              {
                id: "attention",
                label: "Needs attention",
                count: attentionCount,
                icon: (
                  <span className="text-attention">
                    <AttentionIcon />
                  </span>
                ),
                summary: "to-dos",
                accessibleLabel: `Needs attention · ${attentionCount} to-dos`,
                regionLabel: "Needs attention",
                busy: session.todos.busy,
                renderContent: () => (
                  <ConversationAttention
                    todos={session.todos}
                    activate={(item) => session.activateAttention(item)}
                  />
                ),
              },
            ]
          : []
      }
    />
  );
});

const RecommendedNext = observer(function RecommendedNext({
  session,
}: {
  session: CakeChatSessionStore;
}) {
  const recommendation = session.composerRecommendation;
  if (!recommendation)
    return (
      <div className="flex min-h-8 min-w-0 flex-wrap items-center gap-x-1.5 px-2.5 text-xs">
        <span className="shrink-0 text-muted-foreground" aria-hidden="true">
          <TodoIcon size={12} />
        </span>
        <span className="font-medium">Recommended next</span>
        <span className="text-muted-foreground">
          {session.todos.openItems.length ? "No to-do picked yet" : "No eligible to-dos"}
        </span>
      </div>
    );
  const { item, reason } = recommendation;
  const title = textPreview(item.title);
  const description = textPreview(reason);
  return (
    <Button
      variant="ghost"
      iconSize="inline"
      className="h-auto min-h-8 w-full min-w-0 justify-start gap-1.5 rounded-sm px-2.5 py-1 text-left"
      aria-label={`Recommended next: ${title}`}
      aria-description={description}
      title={`${title} — ${description}`}
      onClick={() => session.openRecommendedTodo(item.id)}
    >
      <span aria-hidden="true" className="shrink-0">
        <TodoIcon />
      </span>
      <span className="min-w-0">
        <span className="flex min-w-0 gap-1.5">
          <span className="shrink-0">Recommended next</span>
          <span aria-hidden="true">·</span>
          <span className="truncate text-foreground">{title}</span>
        </span>
        <span className="block truncate font-normal text-muted-foreground">{description}</span>
      </span>
    </Button>
  );
});
