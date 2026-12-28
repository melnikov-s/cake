import { useState } from "react";
import { observer } from "r-state-tree/react";
import type { CakeChatSessionStore } from "../stores/CakeChatSessionStore";
import { ConversationActivity } from "./conversation-activity";
import { ClearAttentionButton, ConversationAttention } from "./conversation-attention";
import { AttentionIcon, CloseIcon, TodoIcon } from "./ui/icons";
import { IconButton } from "./ui/icon-button";
import { Button } from "./ui/button";
import { CountBadge } from "./ui/count-badge";
import { IconSizeProvider } from "./ui/icon-size";
import { cn } from "../lib/utils";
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
  const recommendation = session.composerRecommendation;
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
  const { todos } = session;
  const { item, reason, nextStep, asksToClose } = recommendation;
  const title = textPreview(item.title);
  const details = asksToClose ? "You skipped it twice." : textPreview(`${reason} ${nextStep}`, 480);
  const busy = session.recommendationBusy || todos.busy;
  const answer = (choice: "skip" | "keep") => {
    void session.answerRecommendation(recommendation, choice);
    session.conversationSessionStore.composerStore.draftStore.requestFocus();
  };
  const text = (
    <>
      <span aria-hidden="true" className="shrink-0 self-start pt-1">
        <TodoIcon />
      </span>
      <span className="min-w-0 flex-1">
        <span className={cn("flex min-w-0 gap-x-2", asksToClose && "flex-wrap")}>
          <span className={cn("shrink-0", !asksToClose && "@max-[480px]/inset-strip:hidden")}>
            {asksToClose ? "Close this to-do?" : "Recommended next"}
          </span>
          <span className="truncate text-foreground">{title}</span>
        </span>
        <span
          className={cn(
            "line-clamp-2 font-normal text-muted-foreground",
            asksToClose
              ? "@max-[480px]/inset-strip:hidden"
              : "@max-[480px]/inset-strip:line-clamp-3",
          )}
        >
          {details}
        </span>
      </span>
    </>
  );
  const layout = "flex min-h-8 min-w-0 flex-1 items-center gap-1.5 px-2 py-1 text-left text-xs";
  return (
    <div
      role="group"
      aria-label={asksToClose ? `Close this to-do? ${title}` : "Recommendation"}
      className="flex min-w-0 items-center gap-0.5"
    >
      {asksToClose ? (
        <>
          <IconSizeProvider size="inline">
            <div className={cn(layout, "font-medium text-muted-foreground")}>{text}</div>
          </IconSizeProvider>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => void todos.setDone(item, { notifyOnError: true })}
          >
            Close
          </Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => answer("keep")}>
            Keep
          </Button>
        </>
      ) : (
        <>
          <Button
            variant="ghost"
            iconSize="inline"
            className={cn(layout, "h-auto justify-start whitespace-normal rounded-sm")}
            aria-label={`Recommended next: ${title}`}
            aria-description={details}
            title={`${title} — ${details}`}
            disabled={busy}
            onClick={() => void session.openRecommendedTodo(item.id)}
          >
            {text}
          </Button>
          <CountBadge
            count={todos.paneOpenCount}
            role="img"
            aria-label={`${todos.paneOpenCount} open to-dos left`}
            title={`${todos.paneOpenCount} open to-dos left`}
          />
          <IconButton
            iconSize="inline"
            tooltip="Skip for now"
            disabled={busy}
            className="mr-1 shrink-0 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
            onClick={() => answer("skip")}
          >
            <CloseIcon size={12} />
          </IconButton>
        </>
      )}
    </div>
  );
});
