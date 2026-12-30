import { useRef, useState, type ReactNode } from "react";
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

/** So many rows leave the messages and schedules below them in view. */
const SHOWN_WORKING = 3;

const JobTime = ({ job }: { job: BackgroundJob }) => backgroundJobTime(job, useNow());

function WorkingRows({ items, close }: { items: readonly WorkingItem[]; close(): void }) {
  const [all, setAll] = useState(false);
  // Never a button for a single row, which would take the same space.
  const hidden = all || items.length <= SHOWN_WORKING + 1 ? 0 : items.length - SHOWN_WORKING;
  return (
    <>
      {items.slice(0, items.length - hidden).map((item) => (
        <Button
          key={item.id}
          variant="ghost"
          iconSize="inline"
          className="h-auto min-h-7 w-full min-w-0 justify-start gap-2 rounded-[7px] px-2 py-1 text-left text-xs font-normal touch:min-h-11"
          aria-label={item.accessibleLabel}
          aria-description={`${item.iconLabel}, ${item.description}`}
          title={`${item.iconLabel}: ${item.fullText ?? item.title} — ${item.description}`}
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
      ))}
      {hidden > 0 && (
        <Button
          variant="ghost"
          className="h-7 px-2 text-xs font-normal touch:min-h-11"
          onClick={() => setAll(true)}
        >
          Show {hidden} more
        </Button>
      )}
    </>
  );
}

/**
 * Everything that goes on without the user, behind one button: what works now, messages that wait
 * for the agent, and scheduled messages. It belongs to the pane's conversation, not the window's
 * current selection. With `chat` the button is in that chat's message box; without, in a header.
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
  const working: WorkingItem[] = [
    ...sessions.map((session) => ({
      id: `session:${session.sessionId}`,
      title: session.title,
      description: ["Running", session.projectName].filter(Boolean).join(" in "),
      // Every other chat has a single project.
      detail: sessionId === CAKE_CHAT_SESSION_ID && (
        <span className="phone:hidden">{session.projectName}</span>
      ),
      icon: (
        <SessionPurposeIndicator
          purpose={root.sessionCatalogStore.sessionPurpose(session.sessionId) ?? "user"}
        />
      ),
      iconLabel: "Project Session",
      accessibleLabel: `Open session: ${textPreview(session.title)}`,
      onSelect: () => void conversationActivity.openSession(session.sessionId),
    })),
    ...runs.map((run) => ({
      id: `subagent:${run.key}`,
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
      chat={chat}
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

/** Alone for a chat without a message box, where only its schedule goes on. */
export const ActivityButton = observer(function ActivityButton({
  working = [],
  actions,
  chat,
  onOpen,
}: {
  working?: readonly WorkingItem[];
  actions?: ReactNode;
  chat?: ChatStore | undefined;
  onOpen?: (() => void) | undefined;
}) {
  // Without a message box nothing can wait for it.
  const messages = chat?.composerVisible ? chat.incomingPrompts.length : 0;
  const schedule = chat?.scheduledMessageInteraction;
  const queued = working.filter((item) => item.waiting).length;
  const summary = activitySummary({
    working: working.length - queued,
    queued,
    messages,
    scheduled: schedule?.messages.length ?? 0,
  });
  if (!summary) return null;
  const { primary, scheduled, name } = summary;
  const trigger = (
    <>
      {primary && (
        <>
          <span aria-hidden="true" className="flex shrink-0 text-muted-foreground">
            {primary.icon === "messages" ? (
              <InboxIcon />
            ) : (
              <StatusDot status={primary.icon === "working" ? "running" : "pending"} />
            )}
          </span>
          <span>{primary.count}</span>
          <span className="@max-[28rem]/context-composer:sr-only">{primary.noun}</span>
        </>
      )}
      {scheduled > 0 && (
        <span className="flex items-center gap-1 not-first:border-l not-first:border-foreground/15 not-first:pl-1.5">
          <ClockIcon />
          <span>{scheduled}</span>
          {!primary && <span className="@max-[28rem]/context-composer:sr-only">scheduled</span>}
        </span>
      )}
    </>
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
  return chat ? (
    <InsetSheet {...shared} className={className}>
      {list}
    </InsetSheet>
  ) : (
    <HeaderActivity {...shared} className={className}>
      {list}
    </HeaderActivity>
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
          title={title}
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

/** The button in a chat's message box. A side chat has no sessions, subagents or jobs of its own. */
export const ComposerActivity = observer(function ComposerActivity({ chat }: { chat: ChatStore }) {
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
    <ActivityButton chat={chat} />
  );
});
