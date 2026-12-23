import { PROJECT_CHAT_TOPIC_TURNS } from "../../contracts/cake-chats/project-chat-topic";
import { quotesMessage, turnTime, untitledHistoryTitle } from "../../utils/topic-title";
import { messageTopic } from "./durable-topic-filing";
import { taskDiscussionPartId } from "../../contracts/cake-chats/cake-chat-identity";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  LiveDoc,
  type Conversation,
  type ConversationId,
  type EntryId,
  type EntryRecord,
  type Tx,
} from "@earendil-works/pi-durable";
import { Schema } from "effect";
import type { AssistantMessage, UserMessage } from "@earendil-works/pi-durable-ai";
import type { TaskFocus, UiPart } from "../../contracts/conversations/session-contract";
import { TaskAttributionDoc } from "./durable-task-attribution";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import { isAutomaticInput, isTopicHumanInput } from "../pi/runtime/internal-input-projection";
import type { InterviewEntry } from "../../contracts/interviews/interview";
import { durableToolInterview, withDurableToolInterview } from "./durable-side-chat-interviews";
import { internalInputEntryType } from "../pi/runtime/internal-input-projection";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { partsFromMessage } from "../pi/runtime/message-projection";
import { boundedProjectionKey } from "../pi/runtime/tool-projection";
import {
  projectSessionEntries,
  userMessagePresentationEntryType,
} from "../pi/runtime/session-projection";
import {
  admittedTaskDiscussion,
  durableInputPresentation,
  durableQueuedDisplayText,
  withoutDurableInputPresentation,
} from "./durable-input-presentation";

import { DURABLE_SIDE_CHAT_IMPORT, projectImportedHistory } from "./durable-side-chat-history";
import { ContextTrimEntry, contextTrimPart } from "./durable-context-trim";

/** Read only the current run's unfinished slots in the same transaction as history.
 * A missing start is authoritative: a sequential sibling is still waiting. */
import { durableAntigravityParts, isAntigravityOriginal } from "./durable-antigravity-entries";

export async function readDurableActiveTools(
  tx: Pick<Tx, "doc" | "task">,
  conversationId: ConversationId,
) {
  const live = await tx.doc(LiveDoc, conversationId);
  const active = new Map<string, number | null>();
  if (!live?.run) return active;
  for (const slot of live.tools ?? []) {
    if (slot.status === "done") continue;
    const task = slot.status === "running" && slot.taskId ? await tx.task(slot.taskId) : undefined;
    active.set(boundedProjectionKey(`tool-${slot.callId}`), task?.startedAt ?? null);
  }
  return active;
}

/** Live SDK details are persisted before an interview requests user input. */
export async function readDurableActiveInterviews(
  tx: Pick<Tx, "doc">,
  conversationId: ConversationId,
) {
  const live = await tx.doc(LiveDoc, conversationId);
  const interviews = new Map<string, InterviewEntry>();
  if (!live?.run) return interviews;
  for (const slot of live.tools ?? []) {
    if (slot.status === "done") continue;
    const entry = durableToolInterview(slot.details, slot.callId);
    if (entry) interviews.set(boundedProjectionKey(`tool-${slot.callId}`), entry);
  }
  return interviews;
}

interface DurableLiveResponse {
  readonly id: string;
  readonly message: AssistantMessage;
}

export interface DurableLiveProjection {
  readonly partIds: readonly string[];
  readonly project: (response: DurableLiveResponse) => UiPart[];
}

type ResponseIdentity = Pick<
  Extract<UiPart, { kind: "text" }>,
  "taskTodoId" | "taskAttributionPending" | "backgroundInputId" | "projectChatInput" | "topic"
>;

export async function readTaskRanges(
  tx: Pick<Tx, "doc" | "submission" | "entry">,
  conversationId: ConversationId,
  includeActive = false,
  legacyInputsFor?: (answerId: string) => Promise<readonly string[]>,
) {
  const attribution = await tx.doc(TaskAttributionDoc, conversationId);
  const run = includeActive ? (await tx.doc(LiveDoc, conversationId)).run : undefined;
  const activeIds: string[] = [];
  for (const id of run?.inputs ?? []) {
    const input = await tx.submission(id);
    if (input?.conversationId !== conversationId || input.status !== "placed") continue;
    if (input.type === "input") activeIds.push(String(input.entry));
    else if (input.type === "continue" && run?.inputs.length === 1) {
      // A continue has no placed entry. Recovery can record an exact original on
      // this generation; never borrow an input from an earlier run or a mixed set.
      const owned = attribution.generations?.[String(run.taskId)];
      if (owned?.length === 1 && owned[0]) activeIds.push(owned[0]);
    }
  }
  return {
    attribution,
    ranges: {
      topics: attribution.recallTopics,
      generations: attribution.generations,
      legacyInputsFor,
      activeIds: activeIds.length === run?.inputs.length ? activeIds : [],
      entry: (id: EntryId) => tx.entry(id),
      conversationId,
    },
  };
}

function liveResponseProjector(identity: ResponseIdentity, focus?: TaskFocus) {
  return ({ id, message }: DurableLiveResponse): UiPart[] =>
    // Only this uncommitted response is streaming. A live session's branch
    // still consists of settled originals (including stop notices).
    partsFromMessage(message, `entry-${id}`, true).map((part) => {
      const visible = part.kind === "text" ? { ...part, ...identity } : part;
      return focus ? { ...visible, taskFocus: focus } : visible;
    });
}

export function isDurableTranscriptEntry(entry: EntryRecord): boolean {
  return (
    entry.kind === DURABLE_SIDE_CHAT_IMPORT ||
    isAntigravityOriginal(entry) ||
    ContextTrimEntry.is(entry) ||
    (["pi.user", "pi.assistant", "pi.tool-result"].includes(entry.kind) &&
      (entry.model?.some((message) => message.role !== "system") ?? false))
  );
}

const historyBatchSize = 200;
const sectionLookAhead = 64;
// A section can be anywhere in this index batch. Even after the lookahead,
// the normal projection includes every record from that batch.
export const projectChatIndexBatchSize = 120;
const decodeHistoryCursor = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Int.check(Schema.isGreaterThan(0))),
);

async function* scanHistory(
  root: Pick<Conversation, "entries">,
  query: Parameters<Conversation["entries"]>[0],
  batchSize = historyBatchSize,
) {
  const visited = new Set<string>();
  let cursor;
  do {
    const page = await root.entries(query, batchSize, cursor, BACKGROUND_CONTEXT);
    if (page.next !== undefined) {
      const key = JSON.stringify(page.next);
      if (visited.has(key)) {
        const direction = query.order === "ascending" ? "Newer" : "Earlier";
        throw new Error(
          `${direction} history did not advance. Retry loading ${direction.toLowerCase()} messages.`,
        );
      }
      visited.add(key);
    }
    yield page.items;
    cursor = page.next;
  } while (cursor !== undefined);
}

async function readOriginalRecords(root: Pick<Conversation, "entries">, maxEntryId?: EntryId) {
  const items: EntryRecord[] = [];
  for await (const batch of scanHistory(root, { maxEntryId })) {
    for (const entry of batch) {
      if (!isDurableTranscriptEntry(entry)) continue;
      // A batch's results belong on the page with their originating assistant. If
      // the edge lands in the results, include the rest of that batch and its call.
      if (items.length >= historyBatchSize && items.at(-1)?.kind !== "pi.tool-result")
        return { items, earlier: entry.id };
      items.push(entry);
    }
  }
  return { items, earlier: undefined };
}

/** Page over original projection inputs, not raw storage chunks or model context.
 * Keep disk reads bounded; only one GUI page (including an edge tool batch) is retained. */
export async function readDurableOriginalPage(
  root: Pick<Conversation, "entries">,
  cursor?: string,
  activeTools: ReadonlyMap<string, number | null> = new Map(),
  presentationOverrides: Readonly<Record<string, boolean>> = {},
  activeInterviews: ReadonlyMap<string, InterviewEntry> = new Map(),
  attributions: Readonly<
    Record<
      string,
      {
        pending: boolean;
        todoId: string | null;
        topicTitle?: string | null;
        recallTopic?: string;
      }
    >
  > = {},
  originalHistoryThrough?: number,
  liveResponse?: DurableLiveResponse,
  projectChat = false,
  indexBatch?: { records: readonly EntryRecord[]; previousInput?: EntryRecord; earlier?: EntryId },
  ranges?: Awaited<ReturnType<typeof readTaskRanges>>["ranges"],
): Promise<{
  parts: UiPart[];
  cursor?: string;
  newerCursor?: string;
  live?: DurableLiveProjection;
}> {
  const window = projectChat ? cursor?.match(/^(around|newer):([1-9]\d*)$/) : undefined;
  let newerCursor: string | undefined;
  // SAFETY: decode validates a positive safe integer; Pi enforces conversation bounds.
  let next =
    cursor === undefined ? undefined : (decodeHistoryCursor(window?.[2] ?? cursor) as EntryId);
  if (window && next !== undefined) {
    // SAFETY: validate the inclusive successor too, before using it as an entry bound.
    const minEntryId = decodeHistoryCursor(String(next + 1)) as EntryId;
    // Storage can have pages of indexing and other metadata after (or between)
    // messages. Only another original gives the transcript a newer edge.
    let through: EntryId | undefined;
    let originals = 0;
    for await (const batch of scanHistory(
      root,
      { minEntryId, order: "ascending" },
      sectionLookAhead + 1,
    )) {
      for (const entry of batch) {
        if (!isDurableTranscriptEntry(entry)) continue;
        if (originals === sectionLookAhead) {
          newerCursor = `newer:${through}`;
          break;
        }
        through = entry.id;
        originals++;
      }
      if (newerCursor) break;
    }
    if (through !== undefined) next = through;
    else if (window[1] === "newer") return { parts: [] };
    // Project backwards from the new edge with normal grouping and attribution.
    // Forward pages intentionally overlap: even a tool batch crossing a boundary
    // is projected together with its originating call as its results arrive.
  }
  let trackedFrom = Infinity;
  for (const entryId in attributions)
    if (attributions[entryId]?.topicTitle !== undefined)
      trackedFrom = Math.min(trackedFrom, Number(entryId));
  do {
    const page = indexBatch
      ? {
          items: indexBatch.records.filter(isDurableTranscriptEntry).reverse(),
          earlier: indexBatch.earlier,
        }
      : await readOriginalRecords(root, next);
    next = indexBatch ? undefined : page.earlier;
    const entries: SessionEntry[] = page.items
      .slice()
      .reverse()
      .flatMap((entry): SessionEntry[] =>
        entry.kind === DURABLE_SIDE_CHAT_IMPORT
          ? [
              {
                type: "custom" as const,
                id: String(entry.id),
                parentId: null,
                timestamp: new Date().toISOString(),
                customType: DURABLE_SIDE_CHAT_IMPORT,
                data: entry.data,
              },
            ]
          : ["pi.user", "pi.assistant", "pi.tool-result"].includes(entry.kind)
            ? (entry.model ?? []).flatMap((message) => {
                const presentation =
                  message.role === "user"
                    ? durableInputPresentation(
                        typeof message.content === "string"
                          ? message.content
                          : message.content
                              .flatMap((block) => (block.type === "text" ? [block.text] : []))
                              .join("\n"),
                      )
                    : undefined;
                return message.role === "system"
                  ? []
                  : [
                      ...(presentation?.internal
                        ? [
                            {
                              type: "custom" as const,
                              id: `internal-${entry.id}`,
                              parentId: null,
                              timestamp: new Date(message.timestamp).toISOString(),
                              customType: internalInputEntryType,
                              data: {
                                timestamp: message.timestamp,
                                origin: presentation.internal,
                              },
                            },
                          ]
                        : []),
                      {
                        type: "message" as const,
                        id: String(entry.id),
                        parentId: null,
                        timestamp: new Date(message.timestamp).toISOString(),
                        message: withoutDurableInputPresentation(message, { display: true }),
                      },
                      ...(presentation?.markdown
                        ? [
                            {
                              type: "custom" as const,
                              id: `presentation-${entry.id}`,
                              parentId: null,
                              timestamp: new Date(message.timestamp).toISOString(),
                              customType: userMessagePresentationEntryType,
                              data: { targetId: String(entry.id), renderAs: "markdown" },
                            },
                          ]
                        : []),
                    ];
              })
            : isAntigravityOriginal(entry) || ContextTrimEntry.is(entry)
              ? [
                  {
                    type: "custom",
                    id: String(entry.id),
                    parentId: null,
                    timestamp: "",
                    customType: entry.kind,
                    data: null,
                  },
                ]
              : [],
      );
    // Only original pi.user entries establish response boundaries (including automatic
    // inputs, which clear human attribution). Resets contain summary/copy user blocks,
    // not new inputs; their entry IDs cannot address the original attribution document.
    // Attribute replies from originals, not neighboring UI rows or model-context copies.
    // Look beyond a page edge without projecting or retaining the preceding history.
    const discussions = new Map<string, Extract<UiPart, { kind: "context" }>>();
    let atPageEdge = projectChat && page.earlier !== undefined;
    const userOriginal = async (id: EntryId) =>
      (await ranges?.entry(id))?.model?.find((message) => message.role === "user");
    const identityForInput = async (
      message: UserMessage,
      entryId: string,
    ): Promise<ResponseIdentity> => {
      const input = durableInputPresentation(
        typeof message.content === "string"
          ? message.content
          : message.content
              .flatMap((block) => (block.type === "text" ? [block.text] : []))
              .join("\n"),
      );
      const opened = admittedTaskDiscussion(input);
      if (opened) {
        const turnId = input.taskContext?.openedTurnId;
        discussions.set(entryId, {
          kind: "context",
          id: turnId ? taskDiscussionPartId(turnId) : `discussing-${entryId}`,
          title: "Discussing",
          text: opened.title,
          taskTodoId: opened.todoId,
        });
        return { taskTodoId: opened.todoId };
      }
      if (
        isAutomaticInput(input.internal) ||
        input.subagentReport ||
        parseCrossSessionMessage(input.text)
      )
        return input.responseMode === "voice" ? { backgroundInputId: entryId } : {};
      const attribution = attributions[entryId];
      const topic = messageTopic(ranges?.topics, attribution);
      let owner: ResponseIdentity = {};
      if (projectChat && isTopicHumanInput(input.text, input.internal)) {
        // A page can start with the reply or a follow-up. Recover the bounded
        // preceding topic from identity metadata, never by loading more originals.
        const earlierIds: string[] = [];
        let title = attribution?.topicTitle;
        let titledBy = entryId;
        if (atPageEdge && !title && attribution) {
          for (const key in attributions) {
            if (Number(key) >= Number(entryId)) break;
            const previous = attributions[key]!;
            if (previous.todoId !== attribution.todoId || previous.topicTitle) {
              earlierIds.length = 0;
              title = previous.topicTitle;
              titledBy = key;
            } else if (earlierIds.length === PROJECT_CHAT_TOPIC_TURNS) earlierIds.length = 0;
            if (previous.todoId !== attribution.todoId) title = undefined;
            else if (!previous.todoId) earlierIds.push(key);
          }
          if (earlierIds.length === PROJECT_CHAT_TOPIC_TURNS) earlierIds.length = 0;
        }
        if (atPageEdge && title) {
          // SAFETY: attribution keys are Pi entry IDs recorded at admission.
          const source =
            titledBy === entryId ? message : await userOriginal(Number(titledBy) as EntryId);
          if (source && quotesMessage(title, durableQueuedDisplayText(source.content)))
            title = untitledHistoryTitle(source.timestamp);
        }
        owner = {
          projectChatInput: {
            id: entryId,
            ...(atPageEdge
              ? {
                  ...(title ? { title } : null),
                  earlierIds,
                }
              : null),
          },
        };
        atPageEdge = false;
      }
      // The original is visible before provider preparation creates the attribution doc.
      // Settled metadata still allows explicit historical corrections.
      if (
        !attribution &&
        input.internal?._tag === "UserWithReminders" &&
        input.internal.selectedTodoId !== undefined
      )
        return { ...owner, taskTodoId: input.internal.selectedTodoId };
      return attribution?.pending || (!attribution && input.attribution)
        ? { ...owner, taskAttributionPending: true as const }
        : attribution
          ? {
              ...owner,
              taskTodoId: attribution.todoId,
              ...(topic ? { topic } : null),
            }
          : owner;
    };
    let responseIdentity: ResponseIdentity = {};
    const chronological = page.items.slice().reverse();
    const firstInputOrReply = chronological.find(
      (entry) =>
        (entry.kind === "pi.user" && entry.model?.some((message) => message.role === "user")) ||
        (entry.kind === "pi.assistant" &&
          entry.model?.some((message) => message.role === "assistant")),
    );
    if (
      page.earlier !== undefined &&
      firstInputOrReply?.kind !== "pi.user" &&
      (firstInputOrReply || liveResponse)
    ) {
      const earlierBatches = indexBatch
        ? [indexBatch.previousInput ? [indexBatch.previousInput] : []]
        : scanHistory(root, { maxEntryId: page.earlier });
      for await (const earlier of earlierBatches) {
        const input = earlier.find(
          (entry) =>
            entry.kind === "pi.user" && entry.model?.some((message) => message.role === "user"),
        );
        const message = input?.model?.findLast((message) => message.role === "user");
        if (input && message) {
          responseIdentity = await identityForInput(message, String(input.id));
          break;
        }
      }
    }
    const identities = new Map<string, ResponseIdentity & { voiceLine?: "display" }>();
    for (const entry of chronological) {
      for (const message of entry.model ?? []) {
        if (entry.kind === "pi.user" && message.role === "user")
          responseIdentity = await identityForInput(message, String(entry.id));
        // Never announce tool-round narration, even if the final request
        // fails without producing another text part.
        if (entry.kind === "pi.user" || entry.kind === "pi.assistant")
          identities.set(
            String(entry.id),
            responseIdentity.backgroundInputId &&
              message.role === "assistant" &&
              message.stopReason === "toolUse"
              ? { ...responseIdentity, voiceLine: "display" }
              : responseIdentity,
          );
      }
    }
    const origins = new Map(
      page.items.flatMap((entry) =>
        (entry.model ?? []).flatMap((message) => {
          if (entry.kind !== "pi.user" || message.role !== "user") return [];
          const input = durableInputPresentation(
            typeof message.content === "string"
              ? message.content
              : message.content
                  .flatMap((block) => (block.type === "text" ? [block.text] : []))
                  .join("\n"),
          );
          return input.subagentReport ? [[String(entry.id), input.subagentReport] as const] : [];
        }),
      ),
    );
    const interviews = new Map(activeInterviews);
    for (const entry of page.items)
      for (const message of entry.model ?? []) {
        if (message.role !== "toolResult") continue;
        const interview = durableToolInterview(Reflect.get(message, "details"), message.toolCallId);
        if (interview)
          interviews.set(boundedProjectionKey(`tool-${message.toolCallId}`), interview);
      }
    const inheritedIds = new Set(
      page.items
        .filter(
          (entry) => originalHistoryThrough !== undefined && entry.id <= originalHistoryThrough,
        )
        .flatMap((entry) => [String(entry.id), `internal-${entry.id}`, `presentation-${entry.id}`]),
    );
    // External entries use their own projector (plain literal user text;
    // a labeled assistant reply, not the user-role model transport).
    const externalById = new Map(
      page.items.filter(isAntigravityOriginal).map((entry) => [String(entry.id), entry]),
    );
    const trims = new Map(
      page.items.flatMap((entry) => {
        const part = contextTrimPart(entry);
        return part ? [[String(entry.id), part] as const] : [];
      }),
    );
    // Focus follows Pi's placed inputs and generation identity, not the previous
    // visible row (nor the topic index, which can contain unowned activity).
    const exact = new Map<string, { source: EntryRecord; focus: TaskFocus }>();
    const inputs = new Map(page.items.map((entry) => [String(entry.id), entry]));
    const ownersByInput = new Map<string, Promise<string | undefined>>();
    const resolveOwner = async (key: string) => {
      if (!inputs.has(key)) {
        // SAFETY: keys originate in Pi's placed submission receipts.
        const entry = await ranges?.entry(Number(key) as EntryId);
        if (entry?.conversationId === ranges?.conversationId && entry) inputs.set(key, entry);
      }
      const source = inputs.get(key);
      const user = source?.kind === "pi.user" && source.model?.find((m) => m.role === "user");
      if (!user) return;
      const input = durableInputPresentation(
        typeof user.content === "string"
          ? user.content
          : user.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n"),
      );
      const opened = admittedTaskDiscussion(input);
      if (opened) return opened.todoId;
      if (!isTopicHumanInput(input.text, input.internal) || input.subagentReport) return;
      const owner = attributions[key];
      if (owner) return owner.pending ? undefined : (owner.todoId ?? undefined);
      return input.internal?._tag === "UserWithReminders"
        ? (input.internal.selectedTodoId ?? undefined)
        : undefined;
    };
    const focusFor = async (inputIds: readonly string[], entryId?: string): Promise<TaskFocus> => {
      const owners = await Promise.all(
        inputIds.map((key) => {
          let owner = ownersByInput.get(key);
          if (!owner) ownersByInput.set(key, (owner = resolveOwner(key)));
          return owner;
        }),
      );
      const todoId = owners[0];
      const active =
        inputIds.length > 0 &&
        inputIds.length === ranges?.activeIds.length &&
        inputIds.every((key, i) => key === ranges.activeIds[i]);
      return {
        ...(entryId ? { entryId } : null),
        inputIds: [...inputIds],
        ...(todoId && owners.every((owner) => owner === todoId) ? { todoId } : null),
        ...(active ? { active: true } : null),
      };
    };
    if (ranges)
      for (const source of chronological) {
        const key = String(source.id);
        if (source.conversationId !== ranges.conversationId) continue;
        if (source.kind === "pi.user") {
          const focus = await focusFor([key], key);
          exact.set(key, { source, focus });
          const discussion = discussions.get(key);
          if (discussion) {
            const { entryId: _original, ...range } = focus;
            discussions.set(key, { ...discussion, taskFocus: range });
          }
        }
        if (source.kind === "pi.assistant") {
          const keys =
            (source.byTaskId === undefined
              ? undefined
              : ranges.generations?.[String(source.byTaskId)]) ??
            (await ranges.legacyInputsFor?.(key)) ??
            [];
          exact.set(key, { source, focus: await focusFor(keys, key) });
        }
      }
    const projected = [];
    let chunk: SessionEntry[] = [];
    let inherited = false;
    const mark = (parts: ReturnType<typeof projectSessionEntries>) =>
      parts.map((part) => (inherited ? { ...part, originalHistory: true } : part));
    const flush = () => {
      projected.push(
        ...mark(
          projectSessionEntries(chunk, undefined, {
            taskDiscussions: discussions,
            projectMessagePart: (id, part) => {
              const item = exact.get(id);
              if (!item) return part;
              if (item.source.kind === "pi.user") {
                if (part.kind === "text" || part.kind === "skill") {
                  if (part.entryId !== id) return part;
                } else if (part.kind !== "attachment" && part.kind !== "annotation") return part;
              }
              // An admitted discussion can be triggered by a held report. Its marker
              // ties the ensuing generation to the task, not the triggering report.
              if (discussions.has(id) && item.source.kind === "pi.user") return part;
              return { ...part, taskFocus: item.focus };
            },
          }),
        ),
      );
      chunk = [];
    };
    for (const entry of entries) {
      const nextInherited = inheritedIds.has(entry.id);
      if (inherited !== nextInherited) flush();
      inherited = nextInherited;
      const external = externalById.get(entry.id);
      const trim = trims.get(entry.id);
      if (trim) {
        flush();
        projected.push(...mark([trim]));
      } else if (external) {
        flush();
        projected.push(...mark(durableAntigravityParts(external, presentationOverrides[entry.id])));
      } else if (entry.type === "custom" && entry.customType === DURABLE_SIDE_CHAT_IMPORT) {
        flush();
        const original = page.items.find((item) => String(item.id) === entry.id);
        if (original) projected.push(...mark(projectImportedHistory(original)));
      } else chunk.push(entry);
    }
    flush();
    const parts = projected.map((part) => {
      // Settled originals remain authoritative. Do not mark all history live:
      // abandoned unmatched calls must still read as interrupted during a new run.
      if (part.kind === "tool")
        return withDurableToolInterview(
          part.state === "interrupted" && activeTools.has(part.id)
            ? { ...part, state: "running" as const, startedAt: activeTools.get(part.id) }
            : part,
          interviews.get(part.id),
        );
      if (part.kind !== "text" || !part.entryId) return part;
      // Held reports and source cards retain their own provenance, not the opened task's.
      if (discussions.has(part.entryId)) return part;
      const identity = identities.get(part.entryId);
      const tracked = Number(part.entryId) >= trackedFrom;
      if (part.role !== "user")
        return { ...part, ...identity, ...(tracked ? { topicTitle: null } : null) };
      const origin = origins.get(part.entryId);
      const markdown = presentationOverrides[part.entryId];
      const heading = attributions[part.entryId]?.topicTitle;
      return {
        ...part,
        ...identity,
        // A heading saved before titles were summarized keeps its section, not its quote.
        ...(tracked
          ? {
              topicTitle:
                heading && quotesMessage(heading, part.text)
                  ? untitledHistoryTitle(turnTime(part))
                  : (heading ?? null),
            }
          : null),
        ...(origin ? { subagentReport: origin } : null),
        renderAs:
          markdown === undefined
            ? origin
              ? ("markdown" as const)
              : part.renderAs
            : markdown
              ? ("markdown" as const)
              : undefined,
      };
    });
    let live: DurableLiveProjection | undefined;
    if (liveResponse) {
      const project = liveResponseProjector(
        responseIdentity,
        ranges && (await focusFor(ranges.activeIds)),
      );
      const responseParts = project(liveResponse);
      parts.push(...responseParts);
      live = { project, partIds: responseParts.map((part) => part.id) };
    }
    // optionalKey(String) requires absence at exhaustion, not an own undefined key.
    if (parts.length || next === undefined)
      return {
        parts,
        ...(next === undefined ? null : { cursor: String(next) }),
        ...(newerCursor === undefined ? null : { newerCursor }),
        ...(live && { live }),
      };
  } while (next !== undefined);
  return { parts: [] };
}
