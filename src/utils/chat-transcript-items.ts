import type { UiPart } from "../contracts/conversations/session-contract";
import type { BackgroundWork, ConversationRow } from "./agent-activity";
import { systemPromptBaselineFirst } from "./system-prompt-baseline";
import { isCompactedWorkLogPart, isWorkLogPart, workLogGroupKey } from "./work-log-groups";

export type UserContentPart = Extract<UiPart, { kind: "attachment" | "annotation" }>;

/** Renderer-only composition; Pi parts and their identities remain unchanged. */
export type TranscriptContentPart = UiPart & { userContent?: readonly UserContentPart[] };

export type TranscriptItem =
  | TranscriptContentPart
  | BackgroundWork
  | { kind: "history-divider"; id: string }
  | { kind: "activity-group"; id: string; parts: UiPart[] }
  | { kind: "context-group"; id: string; parts: Extract<UiPart, { kind: "context" }>[] }
  | { kind: "loading-state"; id: string };

/** Include nested submitted parts when navigating, selecting or matching task focus. */
export function transcriptItemParts(item: TranscriptItem): UiPart[] {
  if (item.kind === "loading-state" || item.kind === "history-divider") return [];
  const parts = "parts" in item ? item.parts : [item];
  return parts.flatMap((part: TranscriptContentPart) => [part, ...(part.userContent ?? [])]);
}

/**
 * Whether a re-render rebuilt the same item: groups and user turns are new wrapper
 * objects around the same Pi parts each render; the parts themselves keep identity.
 */
export function sameTranscriptItem(previous: TranscriptItem, next: TranscriptItem): boolean {
  if (previous === next) return true;
  if (previous.kind !== next.kind || previous.id !== next.id) return false;
  if (previous.kind === "history-divider" || previous.kind === "loading-state") return true;
  if (next.kind === "history-divider" || next.kind === "loading-state") return false;
  if ("parts" in previous && "parts" in next) {
    return (
      previous.parts.length === next.parts.length &&
      previous.parts.every((part, index) => sameContentPart(part, next.parts[index]!))
    );
  }
  return !("parts" in previous) && !("parts" in next) && sameContentPart(previous, next);
}

function sameContentPart(previous: TranscriptContentPart, next: TranscriptContentPart) {
  if (previous === next) return true;
  const { userContent: previousContent, ...previousPart } = previous;
  const { userContent: nextContent, ...nextPart } = next;
  // Only a user turn carrying attachments or annotations is rebuilt around its part.
  if (!previousContent || !nextContent || previousContent.length !== nextContent.length)
    return false;
  const nextFields = new Map(Object.entries(nextPart));
  const previousFields = Object.entries(previousPart);
  return (
    previousContent.every((part, index) => part === nextContent[index]) &&
    previousFields.length === nextFields.size &&
    previousFields.every(([key, value]) => nextFields.has(key) && nextFields.get(key) === value)
  );
}

/** The original message ID that identifies a grouped or ordinary row. */
export function transcriptAnchorId(item: TranscriptItem) {
  if (item.kind === "history-divider") return undefined;
  return "parts" in item ? item.parts[0]?.id : item.id;
}

/** The message a row shows, or else the row itself. */
export const messageAnchorId = (item: TranscriptItem) =>
  (item.kind === "text" ? item.entryId : undefined) ?? transcriptAnchorId(item);

export const entryIds = (parts: readonly UiPart[]) =>
  parts.flatMap((part) =>
    part.kind === "text" && part.entryId !== undefined ? [part.entryId] : [],
  );

/** The saved messages a row shows. Background work is none of the conversation's messages. */
export const messageEntryIds = (item: TranscriptItem) =>
  item.kind === "background-work" ? [] : entryIds(transcriptItemParts(item));

/** The row that shows a part. A digest with updates for both is in background work and the chat. */
export const transcriptItemIndex = (items: readonly TranscriptItem[], partId: string) =>
  items.findLastIndex((item) => transcriptItemParts(item).some((part) => part.id === partId));

export function isTranscriptHumanTurn(
  item: TranscriptItem,
): item is Extract<TranscriptItem, { kind: "text" }> & { role: "user" } {
  return (
    item.kind === "text" &&
    item.role === "user" &&
    !item.crossSession &&
    !item.subagentReport &&
    !item.agentSource &&
    !item.scheduled
  );
}

export function errorNoticeFollowsUser(items: TranscriptItem[], index: number) {
  const item = items[index];
  const previous = items[index - 1];
  return (
    item?.kind === "notice" &&
    item.tone === "error" &&
    ((previous?.kind === "text" && previous.role === "user") || previous?.kind === "skill")
  );
}

/**
 * React keys for transcript items. Assistant text prefers its render key so the
 * live streamed message stays mounted when the settled snapshot replaces its
 * stream id with an entry id; duplicate render keys fall back to item ids.
 */
export function transcriptItemKeys(items: readonly TranscriptItem[]): string[] {
  const used = new Set<string>();
  return items.map((item) => {
    const renderKey = item.kind === "text" ? item.renderKey : undefined;
    const key = renderKey && !used.has(renderKey) ? renderKey : item.id;
    used.add(key);
    return key;
  });
}

/** Compose human turns as header, attachments, annotations, then optional body.
 * Keep agent-authored transport messages and standalone tool images separate. */
export function groupUserMessageContent(
  parts: readonly ConversationRow[],
): (TranscriptContentPart | BackgroundWork)[] {
  const ordered: (TranscriptContentPart | BackgroundWork)[] = [];
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index]!;
    if (
      part.kind !== "text" ||
      part.role !== "user" ||
      part.crossSession ||
      part.subagentReport ||
      part.agentSource
    ) {
      ordered.push(part);
      continue;
    }
    const content: UserContentPart[] = [];
    while (index + 1 < parts.length) {
      const next = parts[index + 1]!;
      if (
        (next.kind !== "attachment" && next.kind !== "annotation") ||
        next.originalHistory !== part.originalHistory
      )
        break;
      content.push(next);
      index++;
    }
    if (content.length)
      ordered.push({
        ...part,
        userContent: [
          ...content.filter((item) => item.kind === "attachment"),
          ...content.filter((item) => item.kind === "annotation"),
        ],
      });
    else if (part.text.trim()) ordered.push(part);
  }
  return ordered;
}

/** `row` names the background work that the parts are in. */
export function groupTranscriptParts(
  parts: readonly ConversationRow[],
  row?: string,
): TranscriptItem[] {
  // Empty live/older projected text must not leave a bubble, actions or a spacer.
  // Filter parts, not turns: tools, reasoning, attachments and notices remain.
  parts = parts.filter(
    (part) =>
      part.kind !== "text" ||
      part.role !== "assistant" ||
      part.crossSession ||
      part.subagentReport ||
      part.agentSource ||
      Boolean(part.text.trim()),
  );
  const inherited = parts.filter((part) => part.originalHistory);
  if (inherited.length) {
    const own = parts.filter((part) => !part.originalHistory);
    return [
      ...groupTranscriptDialogue(inherited, row),
      ...(own.length ? [{ kind: "history-divider" as const, id: "history-divider" }] : []),
      ...groupTranscriptDialogue(own, row),
    ];
  }
  return groupTranscriptDialogue(parts, row);
}

function groupTranscriptDialogue(
  parts: readonly ConversationRow[],
  row: string | undefined,
): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  let activity: UiPart[] = [];
  let activityCompacted: boolean | undefined;
  let activityGroupIndex = 0;
  let context: Extract<UiPart, { kind: "context" }>[] = [];
  const flushContext = () => {
    if (context.length === 0) return;
    items.push({ kind: "context-group", id: `context-${context[0]!.id}`, parts: context });
    context = [];
  };
  const flushActivity = () => {
    if (activity.length === 0) return;
    items.push({
      kind: "activity-group",
      id: workLogGroupKey(activityGroupIndex++, row),
      parts: activity,
    });
    activity = [];
    activityCompacted = undefined;
  };
  // History paging and restored projections can prepend dialogue to a current baseline.
  // Keep the same invariant for every shared Chat consumer, not just live reduction.
  for (const part of groupUserMessageContent(systemPromptBaselineFirst(parts))) {
    if (part.kind === "context" && !part.taskTodoId) {
      flushActivity();
      context.push(part);
      continue;
    }
    flushContext();
    if (part.kind !== "background-work" && isWorkLogPart(part)) {
      const compacted = isCompactedWorkLogPart(part);
      if (activity.length > 0 && compacted !== activityCompacted) flushActivity();
      activityCompacted = compacted;
      activity.push(part);
    } else {
      flushActivity();
      items.push(part);
    }
  }
  flushActivity();
  flushContext();
  return items;
}
