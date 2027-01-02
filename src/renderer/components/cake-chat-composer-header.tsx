import { useEffect, useState, type ReactNode } from "react";
import { observer } from "r-state-tree/react";
import type { RecommendedNext } from "../../contracts/projects/todo-recommendations";
import type { CakeChatSessionStore } from "../stores/CakeChatSessionStore";
import { ConversationAttention } from "./conversation-attention";
import { snoozeMenuItems } from "./project-todo-snooze-picker";
import { MenuButton } from "./ui/context-menu";
import { AttentionIcon, CloseIcon, TodoIcon } from "./ui/icons";
import { IconButton } from "./ui/icon-button";
import { Button } from "./ui/button";
import { ComposerCap } from "./ui/composer-cap";
import { IconSizeProvider } from "./ui/icon-size";
import { InsetSheet, InsetSheetHeading } from "./ui/inset-sheet";
import { LoadingSpinner } from "./ui/loading-state";
import { RollingCount } from "./ui/rolling-count";
import { cn } from "../lib/utils";
import { textPreview } from "../lib/text-preview";
import {
  projectTodoAttentionDetail,
  type ProjectTodo,
} from "../../contracts/projects/project-todos";
import { describedTooltip } from "./ui/tooltip";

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

/**
 * The one to-do to act on next, shared by normal, Browser, VS Code and overlay surfaces: the first
 * that needs the user, else the recommended one. What goes on without the user is not here, but
 * behind the button of `ConversationActivity`.
 */
export const CakeChatComposerHeader = observer(function CakeChatComposerHeader({
  session,
}: {
  session: CakeChatSessionStore;
}) {
  const { todos } = session;
  const [attention] = todos.attentionItems;
  const recommendation = session.composerRecommendation;
  const ready = useNoticed(
    attention
      ? `attention ${attention.id}`
      : recommendation && `${recommendation.asksToClose} ${recommendation.id}`,
    todos.busy || session.recommendationBusy,
  );
  if (!attention && !recommendation) return null;
  return (
    // Another chat starts with its list closed and its number at rest.
    <ComposerCap key={session.sessionId}>
      <div
        role="group"
        aria-label="Next to-do"
        data-slot="next-todo"
        className="@container/next-todo min-w-0"
      >
        {attention ? (
          <NeedsYou session={session} item={attention} ready={ready} />
        ) : (
          recommendation && (
            <Suggested session={session} recommendation={recommendation} ready={ready} />
          )
        )}
      </div>
    </ComposerCap>
  );
});

/** Why the user sees this to-do, then its title over a line about it, all on one center line. */
const NextText = ({
  attention = false,
  opening = false,
  title,
  details,
  question = false,
}: {
  attention?: boolean;
  opening?: boolean;
  title: string;
  details: string | undefined;
  /** The details ask something, so they stay when there is little room. */
  question?: boolean;
}) => (
  <>
    <span
      data-slot="next-todo-label"
      className={cn(
        "relative flex shrink-0 items-center justify-center rounded-full px-2 py-0.5 font-semibold @max-[18rem]/next-todo:px-1",
        attention
          ? "bg-attention/20 text-attention-ink"
          : "bg-foreground/[0.07] text-muted-foreground",
      )}
    >
      <span className={cn("flex items-center", opening && "invisible")}>
        <span
          aria-hidden="true"
          className="hidden h-[1lh] items-center @max-[18rem]/next-todo:flex"
        >
          {attention ? <AttentionIcon /> : <TodoIcon />}
        </span>
        <span className="@max-[18rem]/next-todo:sr-only">
          {attention ? "Needs you" : "Suggested"}
        </span>
      </span>
      {opening && (
        <span className="absolute inset-0 grid place-items-center">
          <LoadingSpinner />
        </span>
      )}
    </span>
    <span data-slot="next-todo-text" className="min-w-0 flex-1">
      <span
        className={cn(
          "block truncate font-medium text-foreground",
          // Two lines of the title say more than one line each of the title and the details.
          !question &&
            "@max-[30rem]/next-todo:line-clamp-2 @max-[30rem]/next-todo:whitespace-normal @max-[30rem]/next-todo:wrap-anywhere",
        )}
      >
        {title}
      </span>
      {details && (
        <span
          className={cn(
            "block truncate font-normal text-muted-foreground",
            !question && "@max-[30rem]/next-todo:hidden",
          )}
        >
          {details}
        </span>
      )}
    </span>
  </>
);

const rowClassName =
  "flex min-h-10 min-w-0 items-center gap-1 text-xs @max-[30rem]/next-todo:gap-0.5 touch:min-h-11";
const textClassName =
  "flex min-h-10 min-w-0 flex-1 items-center justify-start gap-2 px-1.5 py-1 text-left text-xs @max-[30rem]/next-todo:py-0 touch:min-h-11";

const focusMessageBox = (session: CakeChatSessionStore) =>
  session.conversationSessionStore.composerStore.draftStore.requestFocus();

/** One to-do to open, before its controls. They keep their place above the message box from one
 * item to the next, however long the text is. */
const NextLine = ({
  item,
  name,
  text,
  description,
  ready,
  opening = false,
  onOpen,
  children,
}: {
  item: Pick<ProjectTodo, "title">;
  name: string;
  text: ReactNode;
  description: string | undefined;
  ready: boolean;
  opening?: boolean;
  onOpen(): void;
  children: ReactNode;
}) => (
  <div className={rowClassName}>
    <Button
      variant="ghost"
      iconSize="inline"
      className={cn(textClassName, "h-auto rounded-sm whitespace-normal")}
      aria-label={name}
      aria-description={description}
      aria-busy={opening || undefined}
      // Unlike disabled, this keeps keyboard focus.
      aria-disabled={!ready || undefined}
      data-tooltip={description ? `${item.title} — ${description}` : item.title}
      onClick={() => {
        if (ready) onOpen();
      }}
    >
      {text}
    </Button>
    {children}
  </div>
);

const NeedsYou = observer(function NeedsYou({
  session,
  item,
  ready,
}: {
  session: CakeChatSessionStore;
  item: ProjectTodo;
  ready: boolean;
}) {
  const { todos } = session;
  const { attentionItems, busy } = todos;
  const count = attentionItems.length;
  const reason = projectTodoAttentionDetail(item);
  const label = "Needs you";
  const disabled = !ready || undefined;
  const toMessageBox = () => focusMessageBox(session);
  const clear = () => {
    void todos.dismissAttention(item, { notifyOnError: true });
    toMessageBox();
  };
  return (
    <NextLine
      item={item}
      name={`Open attention: ${item.title}`}
      description={reason}
      text={
        <NextText
          attention
          opening={busy}
          title={textPreview(item.title)}
          details={reason && textPreview(reason, 480)}
        />
      }
      ready={ready}
      opening={busy}
      onOpen={() => void session.activateAttention(item)}
    >
      {count > 1 && (
        <InsetSheet
          name={`1 of ${count} to-dos that need you`}
          className="border border-hairline @max-[30rem]/next-todo:px-1.5"
          label={label}
          busy={busy}
          trigger={
            <span className="flex whitespace-pre">
              <span className="@max-[18rem]/next-todo:hidden">1 of </span>
              <RollingCount
                count={count}
                changeKey={JSON.stringify(
                  attentionItems.map((todo) => [
                    todo.id,
                    todo.title,
                    projectTodoAttentionDetail(todo),
                  ]),
                )}
              />
            </span>
          }
        >
          {(close) => (
            <>
              <InsetSheetHeading label={label} count={count} />
              <ConversationAttention
                todos={todos}
                activate={(todo) => {
                  close();
                  return session.activateAttention(todo);
                }}
              />
            </>
          )}
        </InsetSheet>
      )}
      <MenuButton
        // Another item closes the menu of this one.
        key={item.id}
        tooltip="Show it again later"
        ariaLabel="Later"
        menuLabel={`Show later: ${textPreview(item.title)}`}
        side="top"
        items={[
          ...snoozeMenuItems(item, todos, { onLeave: toMessageBox, notifyOnError: true }),
          // Where there is no room for the button.
          { label: "Clear attention", onSelect: clear },
        ]}
        aria-disabled={disabled}
        className="w-auto px-2 text-xs font-medium @max-[30rem]/next-todo:px-1.5"
        onClick={(event) => {
          if (!ready) event.preventDefault();
        }}
      >
        Later
      </MenuButton>
      <IconButton
        iconSize="inline"
        tooltip={`Clear attention: ${item.title}`}
        aria-disabled={disabled}
        className="@max-[30rem]/next-todo:hidden"
        onClick={() => {
          if (ready) clear();
        }}
      >
        <CloseIcon size={12} />
      </IconButton>
    </NextLine>
  );
});

/** Refresh a suggestion that stays on screen through its first day. */
function useSuggestionDetails(suggestion: RecommendedNext) {
  const { reason, nextStep } = suggestion;
  const reasonVisibleAt = suggestion.from === "discussion" ? undefined : suggestion.reasonVisibleAt;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (reasonVisibleAt === undefined || now >= reasonVisibleAt) return;
    const delay = Math.min(reasonVisibleAt - Date.now(), 24 * 60 * 60_000);
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [reasonVisibleAt, now]);
  return textPreview(
    reasonVisibleAt !== undefined && now < reasonVisibleAt ? nextStep : `${reason} ${nextStep}`,
    480,
  );
}

const Suggested = observer(function Suggested({
  session,
  recommendation,
  ready,
}: {
  session: CakeChatSessionStore;
  recommendation: RecommendedNext;
  ready: boolean;
}) {
  const { todos } = session;
  const { item, asksToClose, canSkip } = recommendation;
  const details = useSuggestionDetails(recommendation);
  const title = textPreview(item.title);
  const discussion = recommendation.from === "discussion";
  if (asksToClose && "revision" in item)
    return (
      <div className={rowClassName}>
        <IconSizeProvider size="inline">
          <div className={textClassName} {...describedTooltip(item.title)}>
            <NextText title={title} details="Close it? You skipped it twice." question />
          </div>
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
            focusMessageBox(session);
          }}
        >
          Keep
        </Button>
      </div>
    );
  return (
    <NextLine
      item={item}
      name={discussion ? `Resume discussion: ${title}` : `Suggested: ${title}`}
      description={details}
      text={
        <NextText
          title={discussion ? `Resume discussion: ${title}` : title}
          details={details}
          question={discussion}
        />
      }
      ready={ready}
      onOpen={() => void session.openRecommendedTodo(item.id)}
    >
      <Button
        variant="ghost"
        size="sm"
        className={cn("shrink-0 px-2 @max-[30rem]/next-todo:px-1.5", !canSkip && "opacity-45")}
        aria-disabled={!ready || !canSkip || undefined}
        {...describedTooltip(
          canSkip
            ? "Show it again after all others"
            : discussion
              ? "There is no other suggestion"
              : "There is no other to-do to suggest",
        )}
        onClick={() => {
          if (!ready || !canSkip) return;
          void session.answerRecommendation(recommendation, "skip");
          focusMessageBox(session);
        }}
      >
        Skip
      </Button>
    </NextLine>
  );
});
