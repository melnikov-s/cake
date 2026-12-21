import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import {
  ROOT_CONVERSATION_ID,
  type Cursor,
  type EntryRecord,
  type Session,
  type Storage,
} from "@earendil-works/pi-durable";
import {
  messageReference,
  parseSessionLink,
} from "../../contracts/conversations/message-reference";
import type { ProjectTodo } from "../../contracts/projects/project-todos";
import {
  compareSharedTodoPosition,
  type SharedTodoPosition,
  type SharedTodoRange,
} from "../../contracts/projects/shared-todo-conversation";
import { isTopicHumanInput } from "../pi/runtime/internal-input-projection";
import { topicDialogue } from "../pi/runtime/topic-dialogue";
import { textFromContent } from "../pi/runtime/tool-projection";
import { readDurableAnswerReceipts } from "./durable-answer-receipts";
import { readDurableOriginalPage } from "./durable-chat-history";
import { admittedTaskDiscussion, durableInputPresentation } from "./durable-input-presentation";
import { TaskAttributionDoc } from "./durable-task-attribution";

export interface SharedTodoRead<A> {
  readonly items: readonly A[];
  readonly correctionRevision: number;
}

interface OriginalRange {
  position: SharedTodoPosition;
  entries: EntryRecord[];
}

export interface SharedTodoEvidence {
  position: SharedTodoPosition;
  ref: string;
  role: "user" | "assistant";
  text: string;
}

/** Only the already-authorized root. Reconstruct membership from current attribution,
 * exact original links, and complete Pi generation/terminal receipts. No transcript copy. */
async function scanOwnedRanges(
  session: Pick<Session, "snapshot">,
  storage: Storage,
  sessionId: string,
  todo: ProjectTodo,
  signal: AbortSignal,
) {
  const context = withAbortSignal(signal, BACKGROUND_CONTEXT);
  const doc = await session.snapshot(TaskAttributionDoc, ROOT_CONVERSATION_ID, context);
  const correctionRevision = doc?.correctionRevision ?? 0;
  const links = new Set(
    todo.associations.flatMap((link) => {
      const ref = link.kind === "source" ? parseSessionLink(link.ref) : undefined;
      return ref?.sessionId === sessionId && ref.messageId && !ref.attachmentId
        ? [ref.messageId]
        : [];
    }),
  );
  // Legacy receipts are needed only when a generation lacks its exact attribution record.
  let receipts: Awaited<ReturnType<typeof readDurableAnswerReceipts>> | undefined;
  const humans = new Map<
    string,
    { owner?: string; corrected: boolean; position: SharedTodoPosition }
  >();
  const ranges = new Map<number, OriginalRange>();
  const append = (position: SharedTodoPosition, original: EntryRecord) => {
    let range = ranges.get(position.entryId);
    if (!range) ranges.set(position.entryId, (range = { position, entries: [] }));
    range.entries.push(original);
    return range;
  };
  let tools: { range: OriginalRange; calls: Set<string> } | undefined;
  let throughTime = 0;
  let cursor: Cursor | undefined;
  do {
    signal.throwIfAborted();
    const page = await storage.scanEntries(
      { conversationId: ROOT_CONVERSATION_ID, order: "ascending" },
      200,
      cursor,
      context,
    );
    for (const original of page.items) {
      if (original.conversationId !== ROOT_CONVERSATION_ID) continue;
      const key = String(original.id);
      const message = original.model?.[0];
      if (!message) continue;
      // Clock regressions and old imported dates cannot reorder originals inside a chat.
      // This watermark is independent of ownership, so removing a link does not move a page edge.
      if (Number.isFinite(message.timestamp))
        throughTime = Math.max(throughTime, message.timestamp);
      const position = { sessionId, entryId: original.id, timestamp: throughTime };
      if (original.kind === "pi.user" && message.role === "user") {
        tools = undefined;
        const input = durableInputPresentation(textFromContent(message.content));
        const opened = admittedTaskDiscussion(input);
        if (!opened && (input.subagentReport || !isTopicHumanInput(input.text, input.internal)))
          continue;
        const attribution = doc?.inputs[key];
        const corrected = attribution?.corrected === true;
        const selected =
          input.internal?._tag === "UserWithReminders" ? input.internal.selectedTodoId : undefined;
        const attributed = attribution
          ? attribution.pending
            ? null
            : attribution.todoId
          : selected;
        const owner = corrected
          ? (attribution?.todoId ?? undefined)
          : (opened?.todoId ?? attributed ?? (links.has(key) ? todo.id : undefined));
        humans.set(key, { owner, corrected, position });
        if (owner === todo.id) append(position, original);
      } else if (original.kind === "pi.assistant" && message.role === "assistant") {
        tools = undefined;
        // No result can inherit worklog ownership from a neighboring input or run.
        const ownedInputs =
          original.byTaskId === undefined
            ? undefined
            : doc?.generations?.[String(original.byTaskId)];
        if (!ownedInputs && !receipts)
          receipts = await readDurableAnswerReceipts(ROOT_CONVERSATION_ID, storage, context);
        const inputs = ownedInputs ?? receipts?.get(key);
        const owners = inputs?.map((id) => humans.get(id));
        const allOwned = owners?.length && owners.every((human) => human?.owner === todo.id);
        // A legacy exact answer link can prove that original, not any surrounding dialogue.
        // A contradictory correction, another owner, or a nonhuman input defeats the link.
        const exact =
          links.has(key) &&
          inputs !== null &&
          (!owners?.length || owners.every((human) => human && !human.corrected && !human.owner));
        if (!allOwned && !exact) continue;
        const anchor = allOwned ? (owners?.at(-1)?.position ?? position) : position;
        const range = append(anchor, original);
        tools = {
          range,
          calls: new Set(
            message.content.flatMap((part) => (part.type === "toolCall" ? [part.id] : [])),
          ),
        };
      } else if (
        original.kind === "pi.tool-result" &&
        message.role === "toolResult" &&
        tools?.calls.delete(message.toolCallId)
      ) {
        tools.range.entries.push(original);
      }
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return { ranges: [...ranges.values()], attributions: doc?.inputs, correctionRevision };
}

export async function readSharedTodoRanges(
  session: Pick<Session, "snapshot">,
  storage: Storage,
  sessionId: string,
  todo: ProjectTodo,
  signal: AbortSignal,
  before: SharedTodoPosition | undefined,
  limit: number,
): Promise<SharedTodoRead<SharedTodoRange>> {
  const { ranges, attributions, correctionRevision } = await scanOwnedRanges(
    session,
    storage,
    sessionId,
    todo,
    signal,
  );
  const selected = ranges
    .filter(({ position }) => !before || compareSharedTodoPosition(position, before) < 0)
    .sort((a, b) => compareSharedTodoPosition(b.position, a.position))
    .slice(0, limit);
  const items = await Promise.all(
    selected.map(async ({ position, entries }) => {
      const { parts } = await readDurableOriginalPage(
        { entries: async () => ({ items: [] }) },
        undefined,
        undefined,
        undefined,
        undefined,
        attributions,
        undefined,
        undefined,
        false,
        { records: entries },
      );
      return {
        position,
        // Input context/reference attachments are not grants. Do not instantiate content readers
        // or app notices addressed to the source chat in the other chat.
        parts: parts.filter(
          (part) =>
            part.kind !== "attachment" &&
            part.kind !== "annotation" &&
            (part.kind !== "context" || part.title === "Discussing") &&
            (part.kind !== "text" ||
              (!part.subagentReport && !part.crossSession && !part.agentSource)),
        ),
      };
    }),
  );
  return { items, correctionRevision };
}

export async function readSharedTodoEvidence(
  session: Pick<Session, "snapshot">,
  storage: Storage,
  sessionId: string,
  todo: ProjectTodo,
  signal: AbortSignal,
): Promise<SharedTodoRead<SharedTodoEvidence>> {
  const { ranges, correctionRevision } = await scanOwnedRanges(
    session,
    storage,
    sessionId,
    todo,
    signal,
  );
  const items = ranges.flatMap(({ entries }) =>
    entries.flatMap((entry): SharedTodoEvidence[] => {
      const message = entry.model?.[0];
      if (!message) return [];
      const input =
        message.role === "user" && durableInputPresentation(textFromContent(message.content));
      if (input && (input.subagentReport || !isTopicHumanInput(input.text, input.internal)))
        return [];
      const text =
        input && message.role === "user"
          ? topicDialogue({ ...message, content: input.body }, input.internal)
          : topicDialogue(message);
      return text && (message.role === "user" || message.role === "assistant")
        ? [
            {
              position: { sessionId, entryId: entry.id, timestamp: message.timestamp },
              ref: messageReference(sessionId, String(entry.id)),
              role: message.role,
              text,
            },
          ]
        : [];
    }),
  );
  return { items, correctionRevision };
}
