import { isCakeChatSessionId, isPermanentChatId } from "../contracts/cake-chats/cake-chat-identity";
import {
  sessionNotificationEntries,
  type SessionNotificationEntry,
} from "../contracts/cake-chats/session-digest-reminder";
import { describeCrossSessionMessage } from "../contracts/conversations/cross-session-message";
import { workboardDeliveryTitle } from "../contracts/conversations/internal-input";
import { parseSessionLink } from "../contracts/conversations/message-reference";
import { isPassiveNoticePartId } from "../contracts/conversations/passive-notice";
import { showResultCommand } from "../contracts/conversations/show-result";
import type { UiPart } from "../contracts/conversations/session-contract";
import { shortId } from "../contracts/project-sessions/session-reference";
import { parseSubagentLink } from "../contracts/subagents/subagent-reference";
import { updateBatchTitle } from "../contracts/conversations/update-batch";

type TextPart = Extract<UiPart, { kind: "text" }>;

/** A message from an agent, or the work of a turn that such messages started. */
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
  /** The newest turn is background work of which the conversation shows nothing. */
  readonly inBackground: boolean;
}

/**
 * Background work never writes into a permanent chat by itself: what needs the user is in Needs
 * attention. A side chat or Project Session has no such list, so it keeps blocked and failed work.
 */
const pullsResults = isCakeChatSessionId;

export function isRoutineUpdate(entry: SessionNotificationEntry, conversationId: string) {
  if (pullsResults(conversationId)) return true;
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

/** From Cake Chat or another Project Chat, which asks on behalf of the user. */
function isChatRequest(part: TextPart) {
  if (!part.crossSession || isPassiveNoticePartId(part.id)) return false;
  return isIncomingRequest(part) && part.crossSession.sender.kind !== "project-session";
}

function isRoutineMessage(part: TextPart, conversationId: string) {
  const pulled = pullsResults(conversationId);
  if (part.subagentReport) return pulled || part.subagentReport.status !== "error";
  if (part.agentSource) return fromAgent(part.agentSource.href);
  if (!part.crossSession) return false;
  if (pulled) return !isChatRequest(part);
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
      if (isChatRequest(part)) return "user";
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
  /** Set for saved replies, which have no input before them that says where their turn starts. */
  savedQuiet?: string;
  parts: UiPart[];
  /** Messages that reached the agent while it was already working in this turn. */
  joined: Set<UiPart>;
}

const showsResult = (part: UiPart) =>
  part.kind === "tool" &&
  [part, ...(part.nestedCalls?.calls ?? [])].some(
    ({ command, state }) => command === showResultCommand && state === "success",
  );

/** Work without an answer after it: the turn goes on, so what an agent sends now joins it. */
const isWork = (part: UiPart | undefined) =>
  part?.kind === "tool" || part?.kind === "command" || part?.kind === "reasoning";

function turnsOf(parts: readonly UiPart[]) {
  const turns: Turn[] = [];
  let receiving = false;
  let working = false;
  for (const part of parts) {
    const source = inputSource(part);
    const savedQuiet =
      part.kind === "text" && part.quietTurn ? (part.responseToTurnIds?.[0] ?? part.id) : undefined;
    let turn = turns.at(-1);
    const joins = turn !== undefined && source === "agent" && working;
    if (!turn || (source && !receiving && !joins) || savedQuiet !== turn.savedQuiet) {
      turn = {
        openedTodo: false,
        parts: [],
        joined: new Set(),
        ...(savedQuiet ? { source: "agent", savedQuiet } : null),
      };
      turns.push(turn);
    }
    if (joins) turn.joined.add(part);
    else if (source) {
      receiving = true;
      if (turn.source !== "user") turn.source = source;
    } else if (part.kind !== "context" && !part.pendingIncoming) receiving = false;
    // Pi adds a row of its own before a report. It is not the agent's work.
    if (source === "user") working = false;
    else if (!source && part.kind !== "context" && !part.pendingIncoming)
      if (part.kind !== "tool" || part.command !== "subagents.completion") working = isWork(part);
    if (part.kind === "context" && part.taskTodoId) turn.openedTodo = true;
    turn.parts.push(part);
  }
  return turns;
}

/**
 * Pi's history has a tool row before a report whose start it does not contain. The report says the
 * same. With the start on another loaded page, the row completes that start's work log instead.
 */
function repeatsReport(
  part: UiPart,
  next: UiPart | undefined,
  parts: readonly UiPart[],
  conversationId: string,
) {
  if (part.kind !== "tool" || part.command !== "subagents.completion") return false;
  const report =
    next?.kind === "text" || next?.kind === "context" ? next.subagentReport : undefined;
  if (!report || (report.status === "error" && !pullsResults(conversationId))) return false;
  const names = [report.handleId, JSON.stringify(shortId(report.handleId))];
  return !parts.some(
    (candidate) =>
      candidate.kind === "tool" &&
      candidate.command === "subagents.start" &&
      names.some((name) => candidate.input.includes(name) || candidate.output?.includes(name)),
  );
}

/** Text and work of the agent. An open question or an error stays in the chat. */
function isTurnOutput(part: UiPart) {
  switch (part.kind) {
    case "text":
      return part.role === "assistant";
    case "reasoning":
    case "command":
      return true;
    case "tool":
      return !part.interview;
    default:
      return false;
  }
}

/** What a turn says to the user, apart from the work behind it. */
const isAnswer = (part: UiPart) =>
  part.kind === "text" ||
  (part.kind === "tool" && Boolean(part.artifactId || part.messageReference));

/**
 * Separates agent traffic from the conversation. It reads only provenance Cake recorded and the
 * agent's own calls, never prose. Whatever is uncertain stays in the chat.
 */
export function splitAgentActivity(
  parts: readonly UiPart[],
  conversationId: string,
): AgentActivitySplit {
  const conversation: UiPart[] = [];
  const entries: AgentActivityEntry[] = [];
  let inBackground = false;
  const userTurnIds = new Set(
    parts.flatMap((part) =>
      part.kind === "text" && part.turnId !== undefined && inputSource(part) === "user"
        ? [part.turnId]
        : [],
    ),
  );
  const rows = parts.filter(
    (part, index) => !repeatsReport(part, parts[index + 1], parts, conversationId),
  );
  for (const turn of turnsOf(rows)) {
    // A reply can also cover a message the user sent while the agent was working.
    const answersUser = turn.parts.some(
      (part) => part.kind === "text" && part.responseToTurnIds?.some((id) => userTurnIds.has(id)),
    );
    const background = pullsResults(conversationId) && turn.source === "agent" && !answersUser;
    const output: UiPart[] = [];
    let shown = false;
    for (const part of turn.parts) {
      if (background && isTurnOutput(part) && !(shown && isAnswer(part))) {
        output.push(part);
        shown ||= showsResult(part);
        continue;
      }
      if (part.kind === "text" && isRoutineMessage(part, conversationId)) {
        // Reports held for a to-do are what the user opened.
        if (turn.openedTodo && !part.pendingIncoming && !turn.joined.has(part))
          conversation.push(part);
        else entries.push({ id: part.id, kind: "message", parts: [part] });
        continue;
      }
      if (part.kind === "context" && !part.taskTodoId) {
        const updates = sessionNotificationEntries(part.text);
        const isRoutine = (update: SessionNotificationEntry) =>
          isRoutineUpdate(update, conversationId);
        const routine = updates.length
          ? updates.some(isRoutine)
          : inputSource({ ...part, pendingIncoming: false }) === "agent" &&
            (pullsResults(conversationId) || part.subagentReport?.status !== "error");
        if (routine) entries.push({ id: part.id, kind: "message", parts: [part] });
        // Each side shows only its own updates of a mixed digest.
        if (!routine || !updates.every(isRoutine)) conversation.push(part);
        continue;
      }
      conversation.push(part);
    }
    // The call that shows a result is no work to read about.
    if (output.some((part) => part.kind !== "tool" || part.command !== showResultCommand))
      entries.push({ id: `turn-${output[0]!.id}`, kind: "turn", parts: output });
    inBackground = background && !shown;
  }
  return { conversation, entries, inBackground };
}
