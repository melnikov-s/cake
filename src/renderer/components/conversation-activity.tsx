import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { observer, useOptionalStore, useStore } from "r-state-tree/react";
import { CAKE_CHAT_SESSION_ID } from "../../contracts/cake-chats/cake-chat-identity";
import { RootStore } from "../stores/RootStore";
import type { BackgroundJobsStore } from "../stores/BackgroundJobsStore";
import type { SubagentActivityStore } from "../stores/SubagentActivityStore";
import type { SideChatStore } from "../stores/SideChatStore";
import type { ChatStore } from "../stores/ChatStore";
import { useNow } from "../hooks/use-now";
import { activitySummary } from "../lib/activity-summary";
import { backgroundJobName, backgroundJobTime } from "../lib/background-jobs";
import { subagentTitle } from "../lib/subagent-title";
import { textPreview } from "../lib/text-preview";
import type { BackgroundJob } from "../../contracts/conversations/background-work";
import { AutoMergeToggle, canShowAutoMerge } from "./auto-merge-toggle";
import { IncomingPrompts } from "./queued-prompts";
import { ScheduledRows } from "./scheduled-prompts";
import { Button } from "./ui/button";
import { ClockIcon, InboxIcon, TerminalIcon } from "./ui/icons";
import { InsetSheet, InsetSheetSection } from "./ui/inset-sheet";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { SessionPurposeIndicator } from "./ui/session-purpose-indicator";
import { StatusDot } from "./ui/status-dot";

interface WorkingItem {
  id: string;
  kind: "session" | "subagent" | "job";
  title: string;
  /** Full source text for the hover tooltip when `title` is a summary of it. */
  fullText?: string;
  description: string;
  /** Beside the title. */
  detail?: ReactNode;
  icon: ReactNode;
  iconLabel: string;
  waiting?: boolean;
  accessibleLabel: string;
  onSelect(): void;
}

const JobTime = ({ job }: { job: BackgroundJob }) => backgroundJobTime(job, useNow());

function WorkingRow({ item, close }: { item: WorkingItem; close(): void }) {
  return (
    <Button
      variant="ghost"
      iconSize="inline"
      className="h-auto min-h-7 w-full min-w-0 justify-start gap-2 rounded-[7px] px-2 py-1 text-left text-xs font-normal touch:min-h-11"
      aria-label={item.accessibleLabel}
      aria-description={`${item.iconLabel}, ${item.description}`}
      data-tooltip={`${item.iconLabel}: ${item.fullText ?? item.title} — ${item.description}`}
      onClick={() => {
        close();
        item.onSelect();
      }}
    >
      <StatusDot status={item.waiting ? "pending" : "running"} />
      <span role="img" aria-label={item.iconLabel} className="flex shrink-0">
        {item.icon}
      </span>
      <span className="min-w-0 flex-1 truncate text-foreground">{textPreview(item.title)}</span>
      {item.detail && (
        <span className="max-w-[40%] shrink-0 truncate tabular-nums">{item.detail}</span>
      )}
    </Button>
  );
}

/**
 * All rows, in a scroll area of their own, so that the heading above and the messages and schedules
 * below stay in view. Its greatest height always ends in the middle of a row, which shows that more
 * follow. The browser's scroll anchoring holds the rows in place while others come and go.
 */
function WorkingRows({ items, close }: { items: readonly WorkingItem[]; close(): void }) {
  const list = useRef<HTMLDivElement>(null);
  const focused = useRef<{ row: HTMLElement; index: number }>(undefined);
  const indexOf = (row: HTMLElement) => [...list.current!.children].indexOf(row);
  // Without this, a row that finishes takes the focus along, and the keys of the list stop working.
  useLayoutEffect(() => {
    if (!focused.current) return;
    const { row, index } = focused.current;
    if (row.isConnected) focused.current.index = indexOf(row);
    else {
      const rows = list.current!.querySelectorAll("button");
      rows[Math.min(index, rows.length - 1)]?.focus();
    }
  }, [items]);
  return (
    <div
      ref={list}
      data-slot="working-rows"
      className="flex max-h-[calc(max(round(down,min(18rem,45dvh-4rem),var(--row)),2*var(--row))-var(--row)/2)] flex-col overflow-y-auto [--row:1.75rem] *:shrink-0 touch:[--row:2.75rem]"
      onFocus={({ target }) => {
        focused.current = { row: target, index: indexOf(target) };
      }}
      onBlur={() => {
        focused.current = undefined;
      }}
      // Tab leaves for the message box everywhere in the app.
      onKeyDown={(event) => {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
        if (!step || !focused.current) return;
        event.preventDefault();
        event.currentTarget.querySelectorAll("button")[focused.current.index + step]?.focus();
      }}
    >
      {items.map((item) => (
        <WorkingRow key={item.id} item={item} close={close} />
      ))}
    </div>
  );
}

/**
 * Everything that goes on without the user, behind one button: what works now, messages that wait
 * for the agent, and scheduled messages. It belongs to the pane's conversation, not the window's
 * current selection. With `chat` the button is the pill above that chat's message box; without, it
 * is in a header.
 */
export const ConversationActivity = observer(function ConversationActivity({
  sessionId,
  subagents,
  sideChat,
  jobs,
  chat,
  onOpen,
}: {
  sessionId: string;
  subagents: SubagentActivityStore;
  sideChat: SideChatStore;
  /** What the pane's own session left running. */
  jobs?: BackgroundJobsStore;
  chat?: ChatStore;
  onOpen?(): void;
}) {
  const root = useStore(RootStore);
  const conversationActivity = root.conversationActivityStore;
  const sessions = conversationActivity
    .sessionsFor(sessionId)
    .filter((session) => session.status === "running");
  const runs = subagents.activeRuns.filter((run) => run.status === "running");
  const projectPath = root.projectForSession(sessionId);
  const showAutoMerge =
    chat !== undefined &&
    sessions.length + runs.length > 0 &&
    projectPath !== undefined &&
    projectPath === root.workspaceProjectPath &&
    canShowAutoMerge(root.projectCatalogStore.find(projectPath));
  const purposeOf = ({ sessionId }: { sessionId: string }) =>
    root.sessionCatalogStore.sessionPurpose(sessionId) ?? "user";
  const working: WorkingItem[] = [
    ...sessions.map((session) => ({
      id: `session:${session.sessionId}`,
      kind: "session" as const,
      title: session.title,
      description: ["Running", session.projectName].filter(Boolean).join(" in "),
      // Every other chat has a single project.
      detail: sessionId === CAKE_CHAT_SESSION_ID && (
        <span className="phone:hidden">{session.projectName}</span>
      ),
      icon: <SessionPurposeIndicator purpose={purposeOf(session)} />,
      iconLabel: "Project Session",
      accessibleLabel: `Open session: ${textPreview(session.title)}`,
      onSelect: () => void conversationActivity.openSession(session.sessionId),
    })),
    ...runs.map((run) => ({
      id: `subagent:${run.key}`,
      kind: "subagent" as const,
      title: subagentTitle(run),
      fullText: run.task,
      description: "Running",
      icon: <SessionPurposeIndicator purpose="subagent" />,
      iconLabel: "Temporary subagent",
      accessibleLabel: `Inspect subagent: ${subagentTitle(run)}`,
      onSelect: () => {
        const chatStore = subagents.chatStore(run.key);
        if (!chatStore || !run.handleId) return;
        sideChat.open({
          key: `subagent:${run.key}`,
          navigationTarget: {
            kind: "subagent",
            sessionId: subagents.parentSessionId,
            handleId: run.handleId,
          },
          title: "Subagent",
          eyebrow: () => {
            const current = subagents.run(run.key);
            return `${current?.status ?? run.status}${current?.released ? ", resources released" : ""}`;
          },
          model: () => subagents.model(run.key),
          chatStore,
          owned: () => subagents.chatStore(run.key) === chatStore,
        });
      },
    })),
    ...(jobs?.jobs ?? []).map((job) => ({
      id: `job:${job.id}`,
      kind: "job" as const,
      title: backgroundJobName(job),
      description: job.state === "queued" ? "Queued" : "Running",
      detail: <JobTime job={job} />,
      icon: <TerminalIcon />,
      iconLabel: "Background job",
      waiting: job.state === "queued",
      accessibleLabel: `Show background job: ${textPreview(backgroundJobName(job))}`,
      // They are listed with their output only at the end of the chat.
      onSelect: () => jobs?.showEnd(),
    })),
  ];
  return (
    <ActivityButton
      working={working}
      sessionIcon={
        <SessionPurposeIndicator
          purpose={
            sessions.every((session) => purposeOf(session) === "user") ? "user" : "delegated"
          }
        />
      }
      chat={chat}
      pill={chat !== undefined}
      onOpen={onOpen}
      actions={
        <>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => root.activityHistoryStore.open(projectPath)}
          >
            History
          </Button>
          {showAutoMerge && <AutoMergeToggle projectPath={projectPath} />}
        </>
      }
    />
  );
});

const waitingIcons = {
  queued: <StatusDot status="pending" />,
  messages: <InboxIcon />,
  scheduled: <ClockIcon />,
};
const kindIcons = {
  subagents: <SessionPurposeIndicator purpose="subagent" />,
  jobs: (
    <span data-tooltip="Background job" className="flex text-muted-foreground">
      <TerminalIcon />
    </span>
  ),
};

/** The total with its kinds, then what waits. Only the first number needs a word. */
function ActivityCounts({
  working,
  kinds,
  waiting,
  sessionIcon,
}: Pick<NonNullable<ReturnType<typeof activitySummary>>, "working" | "kinds" | "waiting"> & {
  sessionIcon: ReactNode;
}) {
  const icons = { sessions: sessionIcon, ...kindIcons };
  const word = "@max-[28rem]/composer-dock:sr-only";
  const group =
    "flex items-center gap-2 not-first:border-l not-first:border-foreground/15 not-first:pl-2";
  const [only, ...others] = kinds;
  return (
    <>
      {working > 0 && (
        <span className="flex items-center gap-1.5">
          <StatusDot status="running" />
          {/* One kind has the same number as the total. */}
          {only && !others.length && icons[only.kind]}
          <span>{working}</span>
          <span className={word}>working</span>
        </span>
      )}
      {others.length > 0 && (
        <span className={group}>
          {kinds.map(({ kind, count }) => (
            <span key={kind} data-kind={kind} className="flex items-center gap-1">
              {icons[kind]}
              <span>{count}</span>
            </span>
          ))}
        </span>
      )}
      {waiting.length > 0 && (
        <span className={group}>
          {waiting.map(({ kind, count, noun }, index) => (
            <span key={kind} data-kind={kind} className="flex items-center gap-1">
              <span aria-hidden="true" className="flex shrink-0 text-muted-foreground">
                {waitingIcons[kind]}
              </span>
              <span>{count}</span>
              {!working && index === 0 && <span className={word}>{noun}</span>}
            </span>
          ))}
        </span>
      )}
    </>
  );
}

/** Alone for a chat without a message box, where only its schedule goes on. */
export const ActivityButton = observer(function ActivityButton({
  working = [],
  sessionIcon,
  actions,
  chat,
  pill = false,
  onOpen,
}: {
  working?: readonly WorkingItem[];
  /** For all sessions together. */
  sessionIcon?: ReactNode;
  actions?: ReactNode;
  chat?: ChatStore | undefined;
  /** Floats above the message box instead of standing in a row. */
  pill?: boolean;
  onOpen?: (() => void) | undefined;
}) {
  // Without a message box nothing can wait for it.
  const messages = chat?.composerVisible ? chat.incomingPrompts.length : 0;
  const schedule = chat?.scheduledMessageInteraction;
  const scheduled = schedule?.messages.length ?? 0;
  const running = (kind: WorkingItem["kind"]) =>
    working.filter((item) => item.kind === kind && !item.waiting).length;
  const summary = activitySummary({
    sessions: running("session"),
    subagents: running("subagent"),
    jobs: running("job"),
    queued: working.filter((item) => item.waiting).length,
    messages,
    scheduled,
  });
  if (!summary) return null;
  const { name, byKind } = summary;
  const trigger = (
    <ActivityCounts {...summary} kinds={pill ? summary.kinds : []} sessionIcon={sessionIcon} />
  );
  const list = (close: () => void) => (
    <>
      {working.length > 0 && (
        <InsetSheetSection label="Working now" count={working.length} actions={actions}>
          <WorkingRows items={working} close={close} />
        </InsetSheetSection>
      )}
      {chat && messages > 0 && (
        <InsetSheetSection label="Messages from other sessions" count={messages}>
          <IncomingPrompts store={chat} />
        </InsetSheetSection>
      )}
      {schedule && scheduled > 0 && (
        <InsetSheetSection label="Scheduled messages" count={scheduled}>
          <div role="list" aria-label="Scheduled messages" className="flex flex-col gap-1">
            <ScheduledRows store={schedule} />
          </div>
        </InsetSheetSection>
      )}
    </>
  );
  const shared = { name, title: name, label: "Background activity", trigger, onOpen };
  const className = "rounded-full bg-foreground/[0.06] px-2.5 hover:bg-foreground/[0.1]";
  if (!chat)
    return (
      <HeaderActivity {...shared} className={className}>
        {list}
      </HeaderActivity>
    );
  if (!pill)
    return (
      <InsetSheet {...shared} className={className}>
        {list}
      </InsetSheet>
    );
  return (
    // Without height, so that the pill moves neither the message box nor the transcript. In the
    // middle it stays clear of the actions under the last message, which are at the sides. A narrow
    // pane has room only beside the status of the running turn, left of the button to scroll down.
    <div data-slot="activity-pill" className="relative h-0">
      <div className="absolute inset-x-0 bottom-0 flex justify-center pb-composer-gap @max-[40rem]/composer-dock:justify-end @max-[40rem]/composer-dock:pr-12 *:pointer-events-auto">
        <InsetSheet
          {...shared}
          description={byKind || undefined}
          className="relative max-w-full gap-2 rounded-full border border-hairline bg-card/95 px-2.5 shadow-[inset_0_1px_0_var(--surface-rim),0_6px_20px_-8px_hsl(var(--shadow)/0.42)] backdrop-blur-md hover:bg-muted aria-expanded:bg-muted aria-expanded:hover:bg-muted touch:min-h-8 phone:min-h-8 touch:after:absolute touch:after:-inset-x-1 touch:after:-top-2 touch:after:-bottom-1 touch:after:content-['']"
        >
          {list}
        </InsetSheet>
      </div>
    </div>
  );
});

/** A header has no pane of its own to open a list over. */
function HeaderActivity({
  name,
  title,
  label,
  className,
  trigger,
  onOpen,
  children,
}: Parameters<typeof InsetSheet>[0]) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLDivElement>(null);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <div ref={button} className="flex shrink-0">
        <PopoverTrigger
          variant="ghost"
          size="sm"
          iconSize="inline"
          className={className}
          aria-label={name}
          data-tooltip={title}
          onClick={() => {
            if (!open) onOpen?.();
          }}
        >
          {trigger}
        </PopoverTrigger>
      </div>
      <PopoverContent
        anchorRef={button}
        align="end"
        boundary="nearest-ancestor"
        role="region"
        aria-label={label}
        className="w-96 p-1.5"
      >
        {children(() => setOpen(false))}
      </PopoverContent>
    </Popover>
  );
}

/** The pill above a chat's message box. A side chat has no sessions, subagents or jobs of its own. */
export const ActivityPill = observer(function ActivityPill({ chat }: { chat: ChatStore }) {
  const root = useOptionalStore(RootStore);
  const project = root?.sessionRegistry.peekSession(chat.id);
  const session = project ?? root?.cakeChatCollectionStore.registry.find(chat.id);
  return session?.conversationSessionStore.chatStore === chat ? (
    <ConversationActivity
      sessionId={session.sessionId}
      subagents={session.subagentActivityStore}
      sideChat={session.conversationSessionStore.sideChatStore}
      jobs={project?.backgroundJobsStore}
      chat={chat}
    />
  ) : (
    <ActivityButton chat={chat} pill />
  );
});
