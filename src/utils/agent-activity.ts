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
import { isConversationNotice } from "../contracts/conversations/conversation-notice";
import type { UiPart } from "../contracts/conversations/session-contract";
import { shortId } from "../contracts/project-sessions/session-reference";
import { parseSubagentLink } from "../contracts/subagents/subagent-reference";
import { updateBatchTitle } from "../contracts/conversations/update-batch";
import { isSystemPromptBaseline } from "./system-prompt-baseline";
import { isWorkLogPart } from "./work-log-groups";

type TextPart = Extract<UiPart, { kind: "text" }>;

/**
 * One minimized row of the conversation: messages from agents and the turns they started, in
 * order, with nothing from the user between them.
 */
export interface BackgroundWork {
  readonly kind: "background-work";
  readonly id: string;
  readonly parts: UiPart[];
  /** How many turns are in it. Messages that joined another turn are none. */
  readonly turns: number;
  /** How many of them ended in an error. */
  readonly failed: number;
  readonly originalHistory?: true;
}

export type ConversationRow = UiPart | BackgroundWork;

export interface ArrangedConversation {
  /** What the chat shows, in order. */
  readonly rows: readonly ConversationRow[];
  /** The row of the newest turn, if the chat shows nothing else of that turn. */
  readonly newest: BackgroundWork | undefined;
  /** The parts that start an exchange, like the entries of a table of contents. */
  readonly starts: ReadonlySet<string>;
  /** Replies that a background turn shows, each with the call that made the turn show them. */
  readonly surfaced: ReadonlyMap<string, string>;
  /**
   * Replies whose own input is not loaded, each with who the last loaded input before it is from.
   * The chat shows them, but they can be background work.
   */
  readonly unplaced: ReadonlyMap<string, InputSource | undefined>;
  /** Who the last loaded input is from. */
  readonly lastInput: InputSource | undefined;
}

/** The part id can change when a live or pending message settles into history. */
export const partKey = (part: UiPart) =>
  part.kind === "text" ? (part.crossSession?.messageId ?? part.renderKey ?? part.id) : part.id;

/**
 * Background work stays minimized in a permanent chat: what needs the user is in Needs attention.
 * A side chat or Project Session has no such list, so it shows blocked and failed work.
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

export type InputSource = "user" | "agent";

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
  /**
   * Which background turn a reply is known to be of, when its input is gone or on an earlier
   * page; null for other replies, and undefined until there is one.
   */
  quiet?: string | null;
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
    const quiet =
      part.kind !== "text" || part.role !== "assistant"
        ? undefined
        : part.quietTurn
          ? (part.responseToTurnIds?.[0] ?? part.id)
          : null;
    let turn = turns.at(-1);
    const joins = turn !== undefined && source === "agent" && working;
    const anotherTurn =
      quiet !== undefined &&
      quiet !== turn?.quiet &&
      (turn?.quiet !== undefined || (quiet !== null && turn?.source === "user"));
    if (!turn || (source && !receiving && !joins) || anotherTurn) {
      turn = { openedTodo: false, parts: [], joined: new Set() };
      turns.push(turn);
    }
    if (quiet !== undefined) turn.quiet = quiet;
    if (quiet) turn.source ??= "agent";
    // Pi adds a row of its own before a report. It is not the agent's work.
    const work =
      !source &&
      part.kind !== "context" &&
      !part.pendingIncoming &&
      !(part.kind === "tool" && part.command === "subagents.completion");
    if (joins) turn.joined.add(part);
    else if (source) {
      receiving = true;
      if (turn.source !== "user") turn.source = source;
    } else if (work) receiving = false;
    if (source === "user") working = false;
    else if (work) working = isWork(part);
    if (part.kind === "context" && part.taskTodoId) turn.openedTodo = true;
    turn.parts.push(part);
  }
  return turns;
}

/**
 * Pi's history has a tool row before a report, which says the same. The row only completes the
 * entry of the subagent's start while both are in one work log.
 */
function repeatsReport(
  part: UiPart,
  next: UiPart | undefined,
  rows: readonly ConversationRow[],
  conversationId: string,
) {
  if (part.kind !== "tool" || part.command !== "subagents.completion") return false;
  const report =
    next?.kind === "text" || next?.kind === "context" ? next.subagentReport : undefined;
  if (!report || (report.status === "error" && !pullsResults(conversationId))) return false;
  const names = [report.handleId, JSON.stringify(shortId(report.handleId))];
  const last = rows.at(-1);
  const before = last?.kind === "background-work" ? last.parts : rows;
  for (let index = before.length - 1; index >= 0; index--) {
    const candidate = before[index]!;
    if (candidate.kind === "background-work" || !isWorkLogPart(candidate)) return true;
    if (
      candidate.kind === "tool" &&
      candidate.command === "subagents.start" &&
      names.some((name) => candidate.input.includes(name) || candidate.output?.includes(name))
    )
      return false;
  }
  return true;
}

const isTurnFailure = (part: UiPart) =>
  part.kind === "notice" &&
  part.tone === "error" &&
  !part.itemError &&
  !part.pendingIncoming &&
  !isConversationNotice(part.id);

/** Text, work and failure of the agent. An open question stays in the chat. */
function isTurnOutput(part: UiPart) {
  switch (part.kind) {
    case "text":
      return part.role === "assistant";
    case "reasoning":
    case "command":
      return true;
    case "tool":
      return !part.interview;
    case "context":
      return !part.taskTodoId && !isSystemPromptBaseline(part);
    default:
      return isTurnFailure(part);
  }
}

const isResult = (part: UiPart) =>
  part.kind === "text"
    ? part.role === "assistant" && Boolean(part.text.trim())
    : part.kind === "tool" && Boolean(part.artifactId || part.messageReference);

/** What a turn says to the user, apart from the work behind it. */
const isAnswer = (part: UiPart) => part.kind === "text" || isTurnFailure(part) || isResult(part);

/** A message that the user or another person sent, or in a session an agent that gives it work. */
function asks(part: TextPart, conversationId: string) {
  if (part.role !== "user" || part.subagentReport) return false;
  if (!part.crossSession) return !part.agentSource || isIncomingRequest(part);
  return (
    !isPermanentChatId(conversationId) && !isPassiveNoticePartId(part.id) && isIncomingRequest(part)
  );
}

const isAttached = (part: UiPart | undefined) =>
  part?.kind === "attachment" || part?.kind === "annotation";

/** The part that an exchange starts with, if this one starts it. A message can have several rows. */
function askedAt(parts: readonly UiPart[], index: number, conversationId: string) {
  const part = parts[index]!;
  // The user opened a to-do in place of writing.
  if (part.kind === "context") return part.taskTodoId ? part : undefined;
  if (part.kind === "skill") {
    const next = parts[index + 1];
    return next?.kind === "text" && isTextOfSkill(part, next) && !asks(next, conversationId)
      ? undefined
      : part;
  }
  if (part.kind !== "text" || !asks(part, conversationId)) return undefined;
  const previous = parts[index - 1];
  if (previous?.kind === "skill" && isTextOfSkill(previous, part)) return undefined;
  if (part.text.trim() || isAttached(parts[index + 1])) return part;
  // Without words the chat shows only the attachments. Some integrations put them first.
  let first = index;
  while (isAttached(parts[first - 1])) first--;
  return first < index ? parts[first] : undefined;
}

const isTextOfSkill = (skill: Extract<UiPart, { kind: "skill" }>, text: TextPart) =>
  skill.entryId === undefined
    ? skill.renderKey !== undefined && skill.renderKey === text.renderKey
    : skill.entryId === text.entryId;

/** The user's and other people's messages, an agent's work for a session, and shown results. */
function exchangeStarts(turns: readonly Turn[], conversationId: string) {
  const starts = new Set<string>();
  for (const { source, joined, parts } of turns) {
    // A result needs a stop of its own only if no question of the user leads to it.
    let unasked = source !== "user";
    let showing = false;
    parts.forEach((part, index) => {
      const start = askedAt(parts, index, conversationId);
      if (start) starts.add(start.id);
      if (joined.has(part)) unasked = true;
      if (showsResult(part)) showing = unasked;
      else if (showing && isResult(part)) {
        starts.add(part.id);
        showing = false;
      }
    });
  }
  return starts;
}

/**
 * Puts agent traffic into minimized rows at its place in the conversation. It reads only
 * provenance Cake recorded and the agent's own calls, never prose. Whatever is uncertain is shown.
 */
export function arrangeConversation(
  parts: readonly UiPart[],
  conversationId: string,
): ArrangedConversation {
  const rows: ConversationRow[] = [];
  const surfaced = new Map<string, string>();
  const unplaced = new Map<string, InputSource | undefined>();
  let lastInput: InputSource | undefined;
  let newest: BackgroundWork | undefined;
  let position = 0;
  const userTurnIds = new Set(
    parts.flatMap((part) =>
      part.kind === "text" && part.turnId !== undefined && inputSource(part) === "user"
        ? [part.turnId]
        : [],
    ),
  );
  const turns = turnsOf(parts);
  for (const turn of turns) {
    // A reply can also cover a message the user sent while the agent was working.
    const answersUser = turn.parts.some(
      (part) => part.kind === "text" && part.responseToTurnIds?.some((id) => userTurnIds.has(id)),
    );
    const background = pullsResults(conversationId) && turn.source === "agent" && !answersUser;
    const known = turn.source !== undefined || answersUser;
    if (known) lastInput = background ? "agent" : "user";
    let shownBy: string | undefined;
    let counted = false;
    let ending: UiPart | undefined;
    const last = rows.at(-1);
    // Turns directly after each other share a row, and a turn has one row for all of its work.
    let row: { -readonly [Key in keyof BackgroundWork]: BackgroundWork[Key] } | undefined =
      last?.kind === "background-work" ? last : undefined;
    const minimize = (part: UiPart) => {
      if (!row || Boolean(row.originalHistory) !== Boolean(part.originalHistory)) {
        row = {
          kind: "background-work",
          id: `background-${partKey(part)}`,
          parts: [],
          turns: 0,
          failed: 0,
          ...(part.originalHistory ? { originalHistory: true } : null),
        };
        rows.push(row);
      }
      row.parts.push(part);
      if (!background || counted) return;
      counted = true;
      row.turns++;
    };
    const show = (part: UiPart) => {
      rows.push(part);
      // What the agent does after the user answered it comes after that answer.
      if (!background || (part.kind === "tool" && part.interview)) row = undefined;
    };
    for (const part of turn.parts) {
      if (repeatsReport(part, parts[++position], rows, conversationId)) continue;
      if (background && part.kind !== "context" && !part.pendingIncoming) ending = part;
      if (background && isTurnOutput(part) && !(shownBy !== undefined && isAnswer(part))) {
        minimize(part);
        if (showsResult(part)) shownBy ??= part.id;
        continue;
      }
      if (part.kind === "text" && part.role === "assistant") {
        if (shownBy !== undefined) surfaced.set(part.id, shownBy);
        else if (!known && pullsResults(conversationId)) unplaced.set(part.id, lastInput);
      }
      if (part.kind === "text" && isRoutineMessage(part, conversationId)) {
        // Reports held for a to-do are what the user opened.
        if (turn.openedTodo && !part.pendingIncoming && !turn.joined.has(part)) show(part);
        else minimize(part);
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
        if (routine) minimize(part);
        // Each side shows only its own updates of a mixed digest.
        if (!routine || !updates.every(isRoutine)) show(part);
        continue;
      }
      show(part);
    }
    if (row && counted && shownBy === undefined && ending && isTurnFailure(ending)) row.failed++;
    newest = background && shownBy === undefined ? row : undefined;
  }
  return {
    rows,
    newest,
    starts: exchangeStarts(turns, conversationId),
    surfaced,
    unplaced,
    lastInput,
  };
}
