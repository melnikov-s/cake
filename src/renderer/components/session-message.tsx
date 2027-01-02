import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { observer } from "r-state-tree/react";
import { useResultTodos } from "./use-result-todos";
import { MarkdownLink, useMarkdownLinkActions } from "./ai-elements/markdown";
import { Message } from "./ai-elements/message";
import { MessageActions } from "./ai-elements/message-actions";
import { FullscreenButton } from "./ui/fullscreen-button";
import type { CrossSessionBadge } from "../lib/cross-session-presentation";
import { markdownSummary } from "../lib/message-summary";
import { reportMessagePresentation } from "../lib/report-message-presentation";
import { canFullscreenText } from "../lib/text-fullscreen";
import { cn } from "../lib/utils";
import type { MessageReferencePreviewStore } from "../stores/MessageReferencePreviewStore";
import { MessageSourceBody, MessageSourceCopy, OriginalResponse } from "./message-source-body";
import { parseSessionLink, sessionLink } from "../../contracts/conversations/message-reference";
import { widgetOfAddress } from "../../contracts/widgets/widget-address";
import { useSessionSourceLabel } from "../hooks/use-session-source-label";
import { ResultTodoDone, type ResultTodoLink } from "./result-todo-done";
import { badgeVariants } from "./ui/badge";
import { Button } from "./ui/button";
import { ChevronIcon, LinkIcon } from "./ui/icons";
import { FullscreenSurface } from "./fullscreen-surface";
import { describedTooltip } from "./ui/tooltip";

/** What a closed card shows of a longer title before its actions may take room beside it. */
const shortestTitleWidth = 40;
/** The chevron beside the title, the title's end padding, and the gap before the actions. */
const titleChromeWidth = 44;

/** Whether a closed card's header has room for its title beside its actions. */
function useActionsFit(open: boolean, title: string) {
  const room = useRef<HTMLDivElement>(null);
  const titleText = useRef<HTMLSpanElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(true);
  useLayoutEffect(() => {
    if (open || !room.current || !titleText.current || !actions.current) return;
    const [header, text, toolbar] = [room.current, titleText.current, actions.current];
    // None of these widths depends on whether the actions show, so the result cannot flip back.
    const measure = () =>
      setFit(
        header.clientWidth === 0 ||
          header.clientWidth - toolbar.offsetWidth - titleChromeWidth >=
            Math.min(text.scrollWidth, shortestTitleWidth),
      );
    measure();
    if (!("ResizeObserver" in globalThis)) return;
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, [open, title]);
  return { room, titleText, actions, fit };
}

/**
 * An assistant message from another session that can be minimized. It shares the
 * assistant action bar, adding an Open source link beside Copy.
 */
export const SessionMessage = observer(function SessionMessage({
  source,
  title: explicitTitle,
  label,
  relation = "request",
  badges = [],
  preview,
  sources = [],
  originals = [],
  open: controlledOpen,
  onToggle,
  todo,
  messageActions,
  replyAction,
  children,
}: {
  source?: { sessionId?: string; title?: string; href?: string };
  /** Overrides the title resolved from the source session. */
  title?: string;
  /** Names the region when the message is not from another session. */
  label?: string;
  relation?: "request" | "reply" | "notice";
  badges?: readonly CrossSessionBadge[];
  /** Markdown whose opening text previews the collapsed message. */
  preview?: string;
  /** Exact originals shown in the body; they own expansion and load when first opened. */
  sources?: readonly MessageReferencePreviewStore[];
  /** Exact originals behind a message that has its own text, each behind a nested disclosure. */
  originals?: readonly MessageReferencePreviewStore[];
  /** Controlled disclosure; without it the card starts collapsed and keeps its own state. */
  open?: boolean;
  onToggle?(): void;
  todo?: ResultTodoLink;
  messageActions?: ReactNode;
  replyAction?: ReactNode;
  children?: ReactNode;
}) {
  const actions = useMarkdownLinkActions();
  const contentId = useId();
  const actionsHeader = useRef<HTMLDivElement>(null);
  const [localOpen, setLocalOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const linkedSession = source?.href ? parseSessionLink(source.href) : undefined;
  const id = source?.sessionId?.trim() || linkedSession?.sessionId;
  const linkedTodos = useResultTodos(todo?.todos, todo?.origin);
  const title = useSessionSourceLabel({
    sessionId: id,
    recordedTitle: source?.title,
    explicitTitle,
    taskTitle: linkedTodos.length === 1 ? linkedTodos[0]?.title : undefined,
  });
  const open = sources.length
    ? sources.some((store) => store.expanded)
    : (controlledOpen ?? localOpen);
  const toggle = () => {
    if (sources.length) {
      for (const store of sources) if (store.expanded === open) store.toggle();
    } else if (onToggle) onToggle();
    else setLocalOpen(!localOpen);
  };
  const closedActions = useActionsFit(open, title);
  // Source pages carry the full length, even when the current page is short.
  // Unopened sources stay lazy; eligibility becomes known when they are read.
  const canOpenFullscreen = canFullscreenText(
    (preview?.length ?? 0) +
      [...sources, ...originals].reduce(
        (length, store) => length + (store.page?.totalChars ?? 0),
        0,
      ),
  );
  const opening = markdownSummary(
    reportMessagePresentation(preview || sources.find((store) => store.page)?.page?.text || "")
      .body,
  );
  // A preview that restates the title adds nothing; show what follows it.
  const summary = opening?.startsWith(title)
    ? opening.slice(title.length).replace(/^[\s:·—–-]+/, "")
    : opening;
  const reference = (sources[0] ?? originals[0])?.props.reference;
  const href = reference ?? source?.href ?? (id ? sessionLink(id) : "");
  const fromWidget = widgetOfAddress(id) !== undefined;
  const sourceLabel = fromWidget
    ? "Open widget"
    : reference || source?.href
      ? "Open source"
      : "Open session";
  const messageToolbar = (
    <>
      {messageActions}
      {sources[0] && <MessageSourceCopy store={sources[0]} />}
      {href && actions && (
        <MarkdownLink href={href} presentation="icon" aria-label={sourceLabel} title={sourceLabel}>
          <LinkIcon />
        </MarkdownLink>
      )}
      {replyAction}
      {canOpenFullscreen && (
        <FullscreenButton
          label={`View message fullscreen: ${title}`}
          onClick={() => {
            for (const store of [...sources, ...originals]) store.openFullscreen();
            setFullscreen(true);
          }}
        />
      )}
    </>
  );
  const renderTodos = () =>
    linkedTodos.length > 0 && (
      <footer className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-hairline-subtle px-5 py-2 text-xs text-muted-foreground">
        {/* Reports are evidence, not a task-completion authority. Explicit human completion
            remains available in the To-do pane, using its existing lifecycle checks. */}
        <ResultTodoDone {...todo} readOnly />
      </footer>
    );
  return (
    <Message
      role="region"
      data-slot="session-message"
      aria-label={
        label ??
        (fromWidget
          ? "Message from a widget"
          : relation === "notice"
            ? "Notice about another session"
            : "Message from another session")
      }
      data-state={open ? "open" : "closed"}
      className={!open ? "gap-0" : undefined}
      actions={open ? messageToolbar : undefined}
      actionsHeader={actionsHeader}
    >
      <div
        data-slot="session-message-card"
        className="min-w-0 rounded-[10px] border border-hairline bg-card text-card-foreground"
      >
        <div className="flex min-h-10 min-w-0 items-center gap-1 p-1">
          {/* A row with no space left for the title wraps the actions' room out of the header. */}
          <div
            ref={closedActions.room}
            className={cn(
              "relative flex h-8 flex-1 gap-x-1 phone:h-11",
              // Badges that leave a closed card no title give way to it.
              open ? "min-w-0 flex-wrap" : "min-w-24 items-center",
            )}
          >
            <div
              data-slot="response-header"
              data-tooltip={title}
              className="relative flex h-full min-w-0 grow basis-12 items-center"
            >
              <Button
                variant="ghost"
                data-slot="response-disclosure"
                data-cake-hint="off"
                aria-expanded={open}
                aria-controls={open ? contentId : undefined}
                aria-label={title}
                className="absolute inset-0 h-full w-full justify-start px-2 hover:bg-muted/60"
                onClick={toggle}
              >
                <ChevronIcon
                  className={cn(
                    "shrink-0 text-muted-foreground transition-transform duration-150",
                    !open && "-rotate-90",
                  )}
                />
              </Button>
              <div className="pointer-events-none relative flex min-w-0 flex-1 items-center gap-2 pr-2 pl-8">
                <span
                  className={cn(
                    "min-w-0 shrink text-sm font-medium",
                    !open && summary && "max-w-[max(45%,6rem)] phone:max-w-none",
                  )}
                >
                  <span ref={closedActions.titleText} className="block truncate">
                    {title}
                  </span>
                </span>
                {!open && summary && (
                  <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground phone:hidden">
                    {summary}
                  </span>
                )}
              </div>
            </div>
            {open ? (
              <div
                ref={actionsHeader}
                aria-hidden
                data-slot="session-message-actions-room"
                className="pointer-events-none h-full w-32 shrink-0 phone:hidden"
              />
            ) : (
              // Opening the card shows the same actions, so a title without room for both,
              // and any title on a phone, takes theirs.
              <div
                ref={closedActions.actions}
                className={cn(
                  "w-max shrink-0 phone:hidden",
                  !closedActions.fit && "invisible absolute right-0",
                )}
              >
                <MessageActions inline>{messageToolbar}</MessageActions>
              </div>
            )}
          </div>
          {badges.length > 0 && (
            <div
              data-slot="session-message-badges"
              className={cn("ml-auto flex justify-end gap-1", open ? "shrink-0" : "min-w-0")}
            >
              {badges.map((badge, index) => (
                <span
                  key={badge.label}
                  {...describedTooltip(badge.description)}
                  className={cn(
                    badge.tone === "plain"
                      ? "px-2 text-xs text-muted-foreground"
                      : badgeVariants({ variant: badge.tone }),
                    "whitespace-nowrap",
                    // What the sender expects comes last and is the least urgent to read whole.
                    !open && index === badges.length - 1 ? "block min-w-0 truncate" : "shrink-0",
                  )}
                >
                  {badge.label}
                </span>
              ))}
            </div>
          )}
        </div>
        {open && (
          <>
            <div
              id={contentId}
              className="flex min-w-0 flex-col gap-3 border-t border-hairline-subtle px-5 pt-3.5 pb-4 phone:px-3.5"
            >
              {children}
              {sources.map((store) => (
                <MessageSourceBody key={store.props.reference} store={store} />
              ))}
              {originals.map((store) => (
                <OriginalResponse key={store.props.reference} store={store} />
              ))}
            </div>
            {renderTodos()}
          </>
        )}
      </div>
      {fullscreen && (
        <FullscreenSurface eyebrow="Message" title={title} onClose={() => setFullscreen(false)}>
          <div className="flex min-w-0 flex-col gap-3">
            {children}
            {[...sources, ...originals].map((store) => (
              <MessageSourceBody key={store.props.reference} store={store.fullscreenReader} />
            ))}
            {renderTodos()}
            {(sources[0] ?? originals[0]) && (
              <MessageSourceCopy store={(sources[0] ?? originals[0])!.fullscreenReader} />
            )}
          </div>
        </FullscreenSurface>
      )}
    </Message>
  );
});
