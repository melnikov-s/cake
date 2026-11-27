import type { UiPart } from "../../contracts/conversations/session-contract";
import { systemPromptBaselineFirst } from "../../utils/system-prompt-baseline";
import {
  isCompactedWorkLogPart,
  isWorkLogPart,
  workLogGroupKey,
} from "../../utils/work-log-groups";

export type UserContentPart = Extract<UiPart, { kind: "attachment" | "annotation" }>;
type ContextPart = Extract<UiPart, { kind: "context" }>;
export type TutorCitationPart = ContextPart & {
  tutorCitation: NonNullable<ContextPart["tutorCitation"]>;
};
const isTutorCitation = (part: ContextPart): part is TutorCitationPart =>
  Boolean(part.tutorCitation);

/** Renderer-only composition; Pi parts and their identities remain unchanged. */
export type TranscriptContentPart = UiPart & {
  userContent?: readonly UserContentPart[];
  tutorCitations?: readonly TutorCitationPart[];
};

export type TranscriptItem =
  | TranscriptContentPart
  | { kind: "history-divider"; id: string }
  | { kind: "activity-group"; id: string; parts: UiPart[] }
  | {
      kind: "side-chat-import";
      id: string;
      parts: TranscriptContentPart[];
      source: NonNullable<UiPart["sideChatImport"]>;
    }
  | { kind: "context-group"; id: string; parts: Extract<UiPart, { kind: "context" }>[] }
  | { kind: "loading-state"; id: string };

/** Include nested submitted parts when navigating, selecting or matching task focus. */
export function transcriptItemParts(item: TranscriptItem): UiPart[] {
  if (item.kind === "loading-state" || item.kind === "history-divider") return [];
  const parts = "parts" in item ? item.parts : [item];
  return parts.flatMap((part: TranscriptContentPart) => [
    part,
    ...(part.userContent ?? []),
    ...(part.tutorCitations ?? []),
  ]);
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
    if (previous.kind === "side-chat-import" && next.kind === "side-chat-import")
      if (previous.source !== next.source) return false;
    return (
      previous.parts.length === next.parts.length &&
      previous.parts.every((part, index) => sameContentPart(part, next.parts[index]!))
    );
  }
  return !("parts" in previous) && !("parts" in next) && sameContentPart(previous, next);
}

function sameContentPart(previous: TranscriptContentPart, next: TranscriptContentPart) {
  if (previous === next) return true;
  const {
    userContent: previousContent,
    tutorCitations: previousCitations,
    ...previousPart
  } = previous;
  const { userContent: nextContent, tutorCitations: nextCitations, ...nextPart } = next;
  const sameParts = (a: readonly UiPart[] | undefined, b: readonly UiPart[] | undefined) =>
    a === b ||
    (a !== undefined &&
      b !== undefined &&
      a.length === b.length &&
      a.every((part, i) => part === b[i]));
  if (
    (!previousContent && !previousCitations) ||
    !sameParts(previousContent, nextContent) ||
    !sameParts(previousCitations, nextCitations)
  )
    return false;
  const nextFields = new Map(Object.entries(nextPart));
  const previousFields = Object.entries(previousPart);
  return (
    previousFields.length === nextFields.size &&
    previousFields.every(([key, value]) => nextFields.has(key) && nextFields.get(key) === value)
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
export function groupUserMessageContent(parts: readonly UiPart[]): TranscriptContentPart[] {
  const ordered: TranscriptContentPart[] = [];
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
        next.originalHistory !== part.originalHistory ||
        next.sideChatImport?.groupId !== part.sideChatImport?.groupId ||
        next.sideChatImport?.sourceEntryId !== part.sideChatImport?.sourceEntryId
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

export function groupTranscriptParts(parts: UiPart[]): TranscriptItem[] {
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
      ...groupTranscriptDialogue(inherited),
      ...(own.length ? [{ kind: "history-divider" as const, id: "history-divider" }] : []),
      ...groupTranscriptDialogue(own),
    ];
  }
  return groupTranscriptDialogue(parts);
}

function groupTranscriptDialogue(parts: UiPart[]): TranscriptItem[] {
  const items: TranscriptItem[] = [];
  let imported: Extract<TranscriptItem, { kind: "side-chat-import" }> | undefined;
  const flushImported = () => {
    if (imported) items.push(imported);
    imported = undefined;
  };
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
      id: workLogGroupKey(activityGroupIndex++),
      parts: activity,
    });
    activity = [];
    activityCompacted = undefined;
  };
  // History paging and restored projections can prepend dialogue to a current baseline.
  // Keep the same invariant for every shared Chat consumer, not just live reduction.
  for (const part of groupUserMessageContent(systemPromptBaselineFirst(parts))) {
    if (part.sideChatImport) {
      flushActivity();
      flushContext();
      if (imported?.source.groupId !== part.sideChatImport.groupId) {
        flushImported();
        imported = {
          kind: "side-chat-import",
          id: `side-chat-import:${part.sideChatImport.groupId}`,
          parts: [],
          source: part.sideChatImport,
        };
      }
      imported!.parts.push(part);
      continue;
    }
    flushImported();
    if (part.kind === "context") {
      flushActivity();
      context.push(part);
      continue;
    }
    // Book Tutor cites before answering. Keep contiguous verified source chips on the
    // immediately following prose, without crossing a lesson/learner/activity boundary.
    if (
      part.kind === "text" &&
      part.role === "assistant" &&
      !part.crossSession &&
      !part.subagentReport &&
      !part.agentSource &&
      context.length > 0 &&
      context.every(isTutorCitation)
    ) {
      items.push({ ...part, tutorCitations: context });
      context = [];
      continue;
    }
    flushContext();
    if (isWorkLogPart(part)) {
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
  flushImported();
  return items;
}
