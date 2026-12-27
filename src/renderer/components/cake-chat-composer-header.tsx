import { useState } from "react";
import { observer } from "r-state-tree/react";
import type { CakeChatSessionStore } from "../stores/CakeChatSessionStore";
import { ConversationActivity } from "./conversation-activity";
import { ClearAttentionButton, ConversationAttention } from "./conversation-attention";
import { AttentionIcon, CloseIcon, TodoIcon } from "./ui/icons";
import { IconButton } from "./ui/icon-button";
import { Button } from "./ui/button";
import { textPreview } from "../lib/text-preview";
import { projectTodoAttentionDetail } from "../../contracts/projects/project-todos";

// Keep the baseline above the optional strip: it unmounts when the queue empties.
function useAttentionArrivals(session: CakeChatSessionStore) {
  const { todos } = session;
  const source = todos.source;
  const owner = source?.owner.revision === -1 ? undefined : source?.owner;
  const ids = new Set(todos.attentionItems.map((item) => item.id));
  const [previous, setPrevious] = useState({
    session,
    owner,
    ids,
    arrivals: new Set<string>(),
  });
  const sameList = previous.session === session && previous.owner === owner;
  const added = new Set([...ids].filter((id) => !previous.ids.has(id)));
  if (!sameList || added.size || ids.size !== previous.ids.size) {
    setPrevious({
      session,
      owner,
      ids,
      arrivals: sameList && owner ? added : new Set<string>(),
    });
  }
  return { count: ids.size, arrivals: previous.arrivals };
}

/** The owning durable chat's queue, shared by normal, Browser, VS Code and overlay surfaces. */
export const CakeChatComposerHeader = observer(function CakeChatComposerHeader({
  session,
}: {
  session: CakeChatSessionStore;
}) {
  const { count: attentionCount, arrivals } = useAttentionArrivals(session);
  // Only a live pick earns a row; no pick or a stale one leaves no placeholder.
  const recommendation =
    session.isProjectChat && !attentionCount ? session.composerRecommendation : undefined;
  const only = attentionCount === 1 ? session.todos.attentionItems[0] : undefined;
  const reason = only && projectTodoAttentionDetail(only);
  return (
    <>
      <ConversationActivity
        placement="composer"
        sessionId={session.sessionId}
        subagents={session.subagentActivityStore}
        sideChat={session.conversationSessionStore.sideChatStore}
        chat={session.conversationSessionStore.chatStore}
        composerNextAction={
          recommendation && <RecommendedNext session={session} recommendation={recommendation} />
        }
        composerSections={
          attentionCount
            ? [
                {
                  id: "attention",
                  arrivals,
                  label: "Needs attention",
                  count: attentionCount,
                  preview: session.todos.attentionItems[0]?.title,
                  icon: (
                    <span className="text-attention-ink">
                      <AttentionIcon />
                    </span>
                  ),
                  summary: "to-dos",
                  accessibleLabel: only
                    ? `Open attention: ${only.title}`
                    : `Needs attention, ${attentionCount} to-dos`,
                  regionLabel: "Needs attention",
                  busy: session.todos.busy,
                  ...(only && {
                    accessibleDescription: reason,
                    tooltip: reason ? `${only.title}: ${reason}` : only.title,
                    onActivate: () => void session.activateAttention(only),
                    actions: <ClearAttentionButton todos={session.todos} item={only} />,
                  }),
                  renderContent: (collapse) => (
                    <ConversationAttention
                      todos={session.todos}
                      activate={(item) => {
                        collapse();
                        return session.activateAttention(item);
                      }}
                    />
                  ),
                },
              ]
            : []
        }
      />
    </>
  );
});

const RecommendedNext = observer(function RecommendedNext({
  session,
  recommendation,
}: {
  session: CakeChatSessionStore;
  recommendation: NonNullable<CakeChatSessionStore["composerRecommendation"]>;
}) {
  const { item, reason } = recommendation;
  const title = textPreview(item.title);
  const description = textPreview(reason);
  return (
    <div className="flex min-w-0 items-center gap-0.5 pr-1.5">
      <Button
        variant="ghost"
        iconSize="inline"
        className="h-auto min-h-8 min-w-0 flex-1 justify-start gap-1.5 rounded-sm px-2.5 py-1 text-left"
        aria-label={`Recommended next: ${title}`}
        aria-description={description}
        title={`${title} — ${description}`}
        disabled={session.openingRecommendation}
        onClick={() => void session.openRecommendedTodo({ id: item.id, reason })}
      >
        <span aria-hidden="true" className="shrink-0">
          <TodoIcon />
        </span>
        <span className="min-w-0">
          <span className="flex min-w-0 gap-2">
            <span className="shrink-0">Recommended next</span>
            <span className="truncate text-foreground">{title}</span>
          </span>
          <span className="block truncate font-normal text-muted-foreground">{description}</span>
        </span>
      </Button>
      <IconButton
        tooltip="Dismiss recommendation"
        onClick={() => {
          session.dismissComposerRecommendation();
          session.conversationSessionStore.composerStore.draftStore.requestFocus();
        }}
      >
        <CloseIcon />
      </IconButton>
    </div>
  );
});
