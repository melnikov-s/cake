import { useEffect, useState, type ReactNode } from "react";
import { observer } from "r-state-tree/react";
import type { CakeChatSessionStore } from "../stores/CakeChatSessionStore";
import { ConversationActivity } from "./conversation-activity";
import { ConversationAttention } from "./conversation-attention";
import { snoozeMenuItems } from "./project-todo-snooze-picker";
import { MenuButton } from "./ui/context-menu";
import { AttentionIcon, ClockIcon, CloseIcon, TodoIcon } from "./ui/icons";
import { IconButton } from "./ui/icon-button";
import { Button } from "./ui/button";
import { CountBadge } from "./ui/count-badge";
import { IconSizeProvider } from "./ui/icon-size";
import { LoadingSpinner } from "./ui/loading-state";
import { cn } from "../lib/utils";
import { textPreview } from "../lib/text-preview";
import {
  projectTodoAttentionDetail,
  type ProjectTodo,
} from "../../contracts/projects/project-todos";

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

/** Longer than the gap between the clicks of a double-click. */
const NOTICE_MS = 400;

/**
 * Whether a click can be meant for what the line shows. One item takes the place of another under
 * the pointer, so just after a change the click was still aimed at the one before.
 */
function useNoticed(shown: string | undefined, busy: boolean) {
  const [noticed, setNoticed] = useState(shown);
  useEffect(() => {
    if (busy) {
      setNoticed(undefined);
      return;
    }
    const timer = setTimeout(() => setNoticed(shown), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [shown, busy]);
  return !busy && noticed === shown;
}

/** The owning durable chat's queue, shared by normal, Browser, VS Code and overlay surfaces. */
export const CakeChatComposerHeader = observer(function CakeChatComposerHeader({
  session,
}: {
  session: CakeChatSessionStore;
}) {
  const { todos } = session;
  const { count: attentionCount, arrivals } = useAttentionArrivals(session);
  const [attention] = todos.attentionItems;
  const recommendation = session.composerRecommendation;
  const ready = useNoticed(
    attention
      ? `attention ${attention.id}`
      : recommendation && `${recommendation.asksToClose} ${recommendation.id}`,
    todos.busy || session.recommendationBusy,
  );
  return (
    <ConversationActivity
      placement="composer"
      sessionId={session.sessionId}
      subagents={session.subagentActivityStore}
      sideChat={session.conversationSessionStore.sideChatStore}
      chat={session.conversationSessionStore.chatStore}
      composerNextAction={
        recommendation && (
          <RecommendedNext session={session} recommendation={recommendation} ready={ready} />
        )
      }
      composerSections={
        attention
          ? [
              {
                id: "attention",
                arrivals,
                label: "Needs attention",
                count: attentionCount,
                icon: (
                  <span className="text-attention-ink">
                    <AttentionIcon />
                  </span>
                ),
                summary: "to-dos",
                accessibleLabel: `Needs attention, ${attentionCount} to-dos`,
                regionLabel: "Needs attention",
                busy: todos.busy,
                renderLine: (list) => (
                  <NextAttention session={session} item={attention} list={list} ready={ready} />
                ),
                renderContent: (collapse) => (
                  <ConversationAttention
                    todos={todos}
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
  );
});

const textLayout = "flex min-h-10 min-w-0 flex-1 items-center px-2 py-1 text-left text-xs";

const LineText = ({
  icon,
  label,
  title,
  details,
  asks = false,
  titleOnlyOnTouch = false,
}: {
  icon: ReactNode;
  label: ReactNode;
  title: string;
  details: string | undefined;
  /** The label is a question, which the user needs more than the details. */
  asks?: boolean;
  /** Narrow touch screens show up to two lines of the title instead of the details. */
  titleOnlyOnTouch?: boolean;
}) => (
  <span className="flex min-w-0 flex-1 items-start gap-1.5">
    <span aria-hidden="true" className="flex h-[1lh] shrink-0 items-center">
      {icon}
    </span>
    <span className="min-w-0 flex-1">
      <span className={cn("flex min-w-0 gap-x-2", asks && "flex-wrap")}>
        <span className={cn("shrink-0", !asks && "@max-[480px]/inset-strip:hidden")}>{label}</span>
        <span
          className={cn(
            "truncate text-foreground",
            "touch:@max-[480px]/inset-strip:line-clamp-2 touch:@max-[480px]/inset-strip:whitespace-normal touch:@max-[480px]/inset-strip:wrap-anywhere",
            !titleOnlyOnTouch && "phone:@max-[480px]/inset-strip:line-clamp-1",
          )}
        >
          {title}
        </span>
      </span>
      {details && (
        <span
          className={cn(
            "line-clamp-2 font-normal text-muted-foreground",
            asks ? "@max-[480px]/inset-strip:hidden" : "@max-[480px]/inset-strip:line-clamp-3",
            titleOnlyOnTouch && "touch:@max-[480px]/inset-strip:hidden",
          )}
        >
          {details}
        </span>
      )}
    </span>
  </span>
);

/** One to-do to act on: what it is, how many there are, and how to put it aside. The controls keep
 * their place above the message box from one item to the next, however long the text is. */
const NextLine = observer(function NextLine({
  session,
  item,
  name,
  text,
  textClassName,
  description,
  count,
  dismissLabel,
  ready,
  opening = false,
  onOpen,
  onDismiss,
}: {
  session: CakeChatSessionStore;
  item: ProjectTodo;
  name: string;
  text: ReactNode;
  textClassName?: string;
  description: string | undefined;
  count: ReactNode;
  dismissLabel: string;
  ready: boolean;
  opening?: boolean;
  onOpen(): void;
  onDismiss(): void;
}) {
  const toMessageBox = () =>
    session.conversationSessionStore.composerStore.draftStore.requestFocus();
  // Unlike disabled, this keeps keyboard focus.
  const disabled = !ready || undefined;
  const control =
    "shrink-0 rounded-full text-muted-foreground hover:bg-muted hover:text-foreground";
  return (
    <>
      <Button
        variant="ghost"
        iconSize="inline"
        className={cn(
          textLayout,
          "h-auto justify-start whitespace-normal rounded-sm",
          textClassName,
        )}
        aria-label={name}
        aria-description={description}
        aria-busy={opening || undefined}
        aria-disabled={disabled}
        title={description ? `${item.title} — ${description}` : item.title}
        onClick={() => {
          if (ready) onOpen();
        }}
      >
        {text}
      </Button>
      <div className="mr-1 flex h-10 shrink-0 items-center gap-0.5 touch:h-11">
        {count}
        <MenuButton
          // Another item closes the menu of this one.
          key={item.id}
          iconSize="inline"
          tooltip="Snooze"
          menuLabel={`Snooze ${textPreview(item.title)}`}
          side="top"
          items={snoozeMenuItems(item, session.todos, {
            onLeave: toMessageBox,
            notifyOnError: true,
          })}
          aria-disabled={disabled}
          className={control}
          onClick={(event) => {
            if (!ready) event.preventDefault();
          }}
        >
          <ClockIcon />
        </MenuButton>
        <IconButton
          iconSize="inline"
          tooltip={dismissLabel}
          aria-disabled={disabled}
          className={control}
          onClick={() => {
            if (!ready) return;
            onDismiss();
            toMessageBox();
          }}
        >
          <CloseIcon size={12} />
        </IconButton>
      </div>
    </>
  );
});

const NextAttention = observer(function NextAttention({
  session,
  item,
  list,
  ready,
}: {
  session: CakeChatSessionStore;
  item: ProjectTodo;
  list: ReactNode;
  ready: boolean;
}) {
  const { todos } = session;
  const reason = projectTodoAttentionDetail(item);
  return (
    <div role="group" aria-label="Next to-do" className="flex min-w-0 items-end gap-0.5">
      <NextLine
        session={session}
        item={item}
        name={`Open attention: ${item.title}`}
        description={reason}
        text={
          <LineText
            icon={
              todos.busy ? (
                <LoadingSpinner />
              ) : (
                <span className="text-attention-ink">
                  <AttentionIcon />
                </span>
              )
            }
            label={<span className="text-attention-ink">Needs attention</span>}
            title={textPreview(item.title)}
            details={reason && textPreview(reason, 480)}
          />
        }
        count={list}
        dismissLabel={`Clear attention: ${item.title}`}
        ready={ready}
        opening={todos.busy}
        onOpen={() => void session.activateAttention(item)}
        onDismiss={() => void todos.dismissAttention(item, { notifyOnError: true })}
      />
    </div>
  );
});

const RecommendedNext = observer(function RecommendedNext({
  session,
  recommendation,
  ready,
}: {
  session: CakeChatSessionStore;
  recommendation: NonNullable<CakeChatSessionStore["composerRecommendation"]>;
  ready: boolean;
}) {
  const { todos } = session;
  const { item, reason, nextStep, asksToClose } = recommendation;
  const title = textPreview(item.title);
  const details = asksToClose ? "You skipped it twice." : textPreview(`${reason} ${nextStep}`, 480);
  const text = (
    <LineText
      icon={<TodoIcon />}
      label={asksToClose ? "Close this to-do?" : "Recommended next"}
      title={title}
      details={details}
      asks={asksToClose}
      titleOnlyOnTouch={!asksToClose}
    />
  );
  return (
    <div
      role="group"
      aria-label={asksToClose ? `Close this to-do? ${title}` : "Recommendation"}
      className={cn("flex min-w-0 gap-0.5", asksToClose ? "items-center" : "items-end")}
    >
      {asksToClose ? (
        <>
          <IconSizeProvider size="inline">
            <div className={cn(textLayout, "font-medium text-muted-foreground")}>{text}</div>
          </IconSizeProvider>
          <Button
            variant="ghost"
            size="sm"
            aria-disabled={!ready || undefined}
            onClick={() => {
              if (ready) void todos.setDone(item, { notifyOnError: true });
            }}
          >
            Close
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-disabled={!ready || undefined}
            onClick={() => {
              if (!ready) return;
              void session.answerRecommendation(recommendation, "keep");
              session.conversationSessionStore.composerStore.draftStore.requestFocus();
            }}
          >
            Keep
          </Button>
        </>
      ) : (
        <NextLine
          session={session}
          item={item}
          name={`Recommended next: ${title}`}
          description={details}
          text={text}
          // Two lines of text fit the height of the controls, so the row is as tall for every title.
          textClassName="touch:@max-[480px]/inset-strip:min-h-11 touch:@max-[480px]/inset-strip:py-0"
          count={
            <CountBadge
              count={todos.paneOpenCount}
              role="img"
              aria-label={`${todos.paneOpenCount} open to-dos left`}
              title={`${todos.paneOpenCount} open to-dos left`}
            />
          }
          dismissLabel="Skip for now"
          ready={ready}
          onOpen={() => void session.openRecommendedTodo(item.id)}
          onDismiss={() => void session.answerRecommendation(recommendation, "skip")}
        />
      )}
    </div>
  );
});
