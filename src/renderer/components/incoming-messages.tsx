import { observer } from "r-state-tree/react";
import { labelComposerReferences } from "../../contracts/conversations/composer-references";
import type { ChatStore } from "../stores/ChatStore";
import { queuedPromptText } from "../lib/queued-prompts";
import { textPreview } from "../lib/text-preview";
import { crossSessionPresentation, sessionStatusBadge } from "../lib/cross-session-presentation";
import { meaningfulSessionTitle } from "../lib/session-source-label";
import { subagentBlockedBadge, subagentReportBadge } from "../lib/subagent-report-presentation";
import { shortId } from "../../contracts/project-sessions/session-reference";
import { sessionNotificationEntries } from "../../contracts/cake-chats/session-digest-reminder";
import { subagentTaskTitle } from "../../contracts/subagents/subagent-presentation";
import { isRoutineUpdate, type AgentActivityEntry } from "../../utils/agent-activity";
import { AgentActivityList, backgroundTurnTitle } from "./agent-activity";
import { IncomingPrompts } from "./queued-prompts";
import { ComposerCap } from "./ui/composer-cap";
import { ScheduledRows } from "./scheduled-prompts";
import { ClockIcon, InboxIcon } from "./ui/icons";
import { InsetDisclosures, type InsetDisclosureSection } from "./ui/inset-disclosures";

/** What the pill says about the newest activity while nothing waits. */
function latestActivity(entry: AgentActivityEntry, chatId: string): string {
  if (entry.kind === "turn") return backgroundTurnTitle(entry);
  const [part] = entry.parts;
  if (part?.kind === "context") {
    const update = sessionNotificationEntries(part.text).find((update) =>
      isRoutineUpdate(update, chatId),
    );
    return update
      ? [update.title, update.status && sessionStatusBadge(update.status).label]
          .filter(Boolean)
          .join(" · ")
      : part.title;
  }
  if (part?.kind !== "text") return "Background work";
  if (part.agentSource)
    return [part.agentSource.title, part.agentSource.blocked && subagentBlockedBadge.label]
      .filter(Boolean)
      .join(" · ");
  if (part.subagentReport)
    return `${subagentTaskTitle(part.subagentReport.task)} · ${subagentReportBadge(part.subagentReport).label}`;
  if (!part.crossSession) return "Message";
  const { sender } = part.crossSession;
  const [status] = crossSessionPresentation(part.text, part.crossSession).badges;
  const title =
    meaningfulSessionTitle(sender.title, sender.sessionId) ??
    `Session ${shortId(sender.sessionId)}`;
  return status ? `${title} · ${status.label}` : title;
}

/** One place for agent traffic: messages that wait for the agent, then what it already handled. */
function agentActivitySection(
  store: ChatStore,
  compact = false,
): InsetDisclosureSection | undefined {
  // Without a message box nothing can wait above it, but the history is still there to read.
  const waiting = store.composerVisible ? store.incomingPrompts : [];
  const history = store.agentActivity;
  const [next] = waiting;
  const latest = history.at(-1);
  if (!next && !latest) return undefined;
  const count = waiting.length;
  const title = next
    ? textPreview(labelComposerReferences(queuedPromptText(next))) ||
      `${next.attachments.length} attachment${next.attachments.length === 1 ? "" : "s"}`
    : textPreview(labelComposerReferences(latestActivity(latest!, store.id)));
  const label = next ? "Messages from other sessions" : "Agent activity";
  const name = next
    ? `${count} message${count === 1 ? "" : "s"} from other sessions`
    : "Agent activity";
  return {
    id: "incoming-messages",
    label,
    count,
    icon: <InboxIcon />,
    summary: null,
    tall: history.length > 0,
    arrivals: store.transcriptInteraction.activityReveal,
    ...(compact ? { compactLabel: count || "Activity" } : { preview: title, quiet: true }),
    accessibleLabel: compact ? name : `${name}: ${title}`,
    regionLabel: label,
    renderContent: () => (
      <>
        {next && <IncomingPrompts store={store} />}
        {next && latest && (
          <h3 className="mt-2 mb-1 px-2 text-xs font-medium text-muted-foreground">Earlier</h3>
        )}
        {latest && <AgentActivityList store={store} />}
      </>
    ),
  };
}

export function messageSections(store: ChatStore, compact = false): InsetDisclosureSection[] {
  const activity = agentActivitySection(store, compact);
  const sections = activity ? [activity] : [];
  const scheduled = store.scheduledMessageInteraction;
  const count = scheduled.messages.length;
  if (count) {
    sections.push({
      id: "scheduled-messages",
      label: "Scheduled messages",
      count,
      compactLabel: count,
      icon: <ClockIcon />,
      summary: null,
      accessibleLabel: `${count} scheduled message${count === 1 ? "" : "s"}`,
      regionLabel: "Scheduled messages",
      renderContent: () => (
        <div role="list" aria-label="Scheduled messages" className="flex flex-col gap-1">
          <ScheduledRows store={scheduled} />
        </div>
      ),
    });
  }
  return sections;
}

/** The bar of a chat that shows no activity or attention of its own. */
export const IncomingMessagesBar = observer(function IncomingMessagesBar({
  store,
}: {
  store: ChatStore;
}) {
  const sections = messageSections(store);
  return (
    sections.length > 0 && (
      <ComposerCap>
        <InsetDisclosures sections={sections} />
      </ComposerCap>
    )
  );
});
