import { isPermanentChatId } from "../contracts/cake-chats/cake-chat-identity";
import {
  sessionNotificationEntries,
  type SessionNotificationEntry,
} from "../contracts/cake-chats/session-digest-reminder";
import { describeCrossSessionMessage } from "../contracts/conversations/cross-session-message";
import { workboardDeliveryTitle } from "../contracts/conversations/internal-input";
import { parseSessionLink } from "../contracts/conversations/message-reference";
import { isPassiveNoticePartId } from "../contracts/conversations/passive-notice";
import { quietTurnCommand } from "../contracts/conversations/quiet-turn";
import type { UiPart } from "../contracts/conversations/session-contract";
import { shortId } from "../contracts/project-sessions/session-reference";
import { parseSubagentLink } from "../contracts/subagents/subagent-reference";
import { updateBatchTitle } from "../contracts/conversations/update-batch";

type TextPart = Extract<UiPart, { kind: "text" }>;

/** A message from an agent, or a turn in which the agent only handled such messages. */
export interface AgentActivityEntry {
  readonly id: string;
  readonly kind: "message" | "turn";
  readonly parts: readonly UiPart[];
}

export interface AgentActivitySplit {
  /** What the conversation shows. */
  readonly conversation: UiPart[];
  /** What it leaves to the activity pill, oldest first. */
  readonly entries: readonly AgentActivityEntry[];
}

/** An update the user may have to act on stays in the conversation. */
export function isRoutineUpdate(entry: SessionNotificationEntry) {
  if (entry.autoMergeOutcome)
    return entry.autoMergeOutcome.merged && entry.autoMergeOutcome.resolutionSucceeded;
  return (
    !entry.needsReview &&
    entry.title !== "Interrupted report" &&
    entry.status !== "blocked" &&
    entry.status !== "failed"
  );
}

/** A widget's message has an artifact link instead: the user sent it. */
const fromAgent = (href: string) =>
  parseSessionLink(href) !== undefined || parseSubagentLink(href) !== undefined;

/** Something to work on, from another chat or from a widget the user clicked; not a report. */
export function isIncomingRequest(part: TextPart) {
  if (part.agentSource) return !fromAgent(part.agentSource.href);
  if (!part.crossSession) return false;
  const { relation, outcome } = describeCrossSessionMessage(part.text, part.crossSession);
  return relation === "request" && outcome === undefined;
}

function isRoutineMessage(part: TextPart, conversationId: string) {
  if (part.subagentReport) return part.subagentReport.status !== "error";
  if (part.agentSource) return fromAgent(part.agentSource.href);
  if (!part.crossSession) return false;
  const { relation, outcome, notice } = describeCrossSessionMessage(part.text, part.crossSession);
  if (outcome === "blocked" || outcome === "failed") return false;
  if (notice?.kind === "failed" || (notice?.kind === "interrupted" && notice.reason === "failed"))
    return false;
  // A request is what a Project Session works on. A permanent chat only coordinates its workers.
  return (
    relation !== "request" ||
    isPassiveNoticePartId(part.id) ||
    (isPermanentChatId(conversationId) && part.crossSession.sender.kind === "project-session")
  );
}

type InputSource = "user" | "agent";

/** Who a turn's input is from; undefined for output and for context that comes with any input. */
function inputSource(part: UiPart): InputSource | undefined {
  // A waiting preview has started no turn.
  if (part.pendingIncoming) return undefined;
  switch (part.kind) {
    case "text":
      if (part.role !== "user") return undefined;
      return part.crossSession ||
        part.subagentReport ||
        (part.agentSource && fromAgent(part.agentSource.href))
        ? "agent"
        : "user";
    case "skill":
    case "attachment":
    case "annotation":
      return "user";
    case "context":
      if (part.taskTodoId) return "user";
      return part.subagentReport ||
        part.title === updateBatchTitle ||
        part.title === workboardDeliveryTitle ||
        sessionNotificationEntries(part.text).length > 0
        ? "agent"
        : undefined;
    default:
      return undefined;
  }
}

interface Turn {
  /** Undefined when the turn began before the loaded history. */
  source?: InputSource;
  openedTodo: boolean;
  quiet: boolean;
  parts: UiPart[];
}

const saysQuiet = (part: UiPart) =>
  part.kind === "tool" &&
  [part, ...(part.nestedCalls?.calls ?? [])].some(
    ({ command, state }) => command === quietTurnCommand && state === "success",
  );

function turnsOf(parts: readonly UiPart[]) {
  const turns: Turn[] = [];
  let receiving = false;
  for (const part of parts) {
    const source = inputSource(part);
    let turn = turns.at(-1);
    if (!turn || (source && !receiving)) {
      turn = { openedTodo: false, quiet: false, parts: [] };
      turns.push(turn);
    }
    if (source) {
      receiving = true;
      if (turn.source !== "user") turn.source = source;
    } else if (part.kind !== "context" && !part.pendingIncoming) receiving = false;
    if (part.kind === "context" && part.taskTodoId) turn.openedTodo = true;
    if (saysQuiet(part)) turn.quiet = true;
    turn.parts.push(part);
  }
  return turns;
}

/**
 * Pi's history has a tool row before a report whose start it does not contain. The report says the
 * same. With the start on another loaded page, the row completes that start's work log instead.
 */
function repeatsReport(part: UiPart, next: UiPart | undefined, parts: readonly UiPart[]) {
  if (part.kind !== "tool" || part.command !== "subagents.completion") return false;
  const report =
    next?.kind === "text" || next?.kind === "context" ? next.subagentReport : undefined;
  if (!report || report.status === "error") return false;
  const names = [report.handleId, JSON.stringify(shortId(report.handleId))];
  return !parts.some(
    (candidate) =>
      candidate.kind === "tool" &&
      candidate.command === "subagents.start" &&
      names.some((name) => candidate.input.includes(name) || candidate.output?.includes(name)),
  );
}

/** Text and work of the agent itself; what it published for the user stays in the chat. */
function isTurnOutput(part: UiPart) {
  switch (part.kind) {
    case "text":
      return part.role === "assistant";
    case "reasoning":
    case "command":
      return true;
    case "tool":
      return !part.interview && !part.artifactId && !part.messageReference;
    default:
      return false;
  }
}

/**
 * Separates routine agent traffic from the conversation. It reads only provenance Cake recorded
 * and the agent's own quiet-turn call, never prose. Whatever is uncertain stays in the chat.
 */
export function splitAgentActivity(
  parts: readonly UiPart[],
  conversationId: string,
): AgentActivitySplit {
  const conversation: UiPart[] = [];
  const entries: AgentActivityEntry[] = [];
  const userTurnIds = new Set(
    parts.flatMap((part) =>
      part.kind === "text" && part.turnId !== undefined && inputSource(part) === "user"
        ? [part.turnId]
        : [],
    ),
  );
  const rows = parts.filter((part, index) => !repeatsReport(part, parts[index + 1], parts));
  for (const turn of turnsOf(rows)) {
    // A reply can also cover a message the user sent while the agent was working.
    const answersUser = turn.parts.some(
      (part) => part.kind === "text" && part.responseToTurnIds?.some((id) => userTurnIds.has(id)),
    );
    const quiet = turn.quiet && turn.source === "agent" && !answersUser;
    const output: UiPart[] = [];
    for (const part of turn.parts) {
      if (quiet && isTurnOutput(part)) {
        output.push(part);
        continue;
      }
      if (part.kind === "text" && isRoutineMessage(part, conversationId)) {
        // Reports held for a to-do are what the user opened.
        if (turn.openedTodo && !part.pendingIncoming) conversation.push(part);
        else entries.push({ id: part.id, kind: "message", parts: [part] });
        continue;
      }
      if (part.kind === "context" && !part.taskTodoId) {
        const updates = sessionNotificationEntries(part.text);
        const routine = updates.length
          ? updates.some(isRoutineUpdate)
          : inputSource({ ...part, pendingIncoming: false }) === "agent" &&
            part.subagentReport?.status !== "error";
        if (routine) entries.push({ id: part.id, kind: "message", parts: [part] });
        // Each side shows only its own updates of a mixed digest.
        if (!routine || !updates.every(isRoutineUpdate)) conversation.push(part);
        continue;
      }
      conversation.push(part);
    }
    if (output.length) entries.push({ id: `turn-${output[0]!.id}`, kind: "turn", parts: output });
  }
  return { conversation, entries };
}
