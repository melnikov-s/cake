import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineDoc, type Conversation, type EntryId } from "@earendil-works/pi-durable";
import {
  PassageFact,
  type ProjectChatSectionIndex,
} from "../../contracts/cake-chats/project-chat-sections";
import { Schema } from "effect";
import { groupTranscriptParts, transcriptItemParts } from "../../utils/chat-transcript-items";
import { passageFact } from "../../utils/project-chat-passages";
import { resultTodoOrigin, referenceTodoOrigin } from "../../utils/result-todo-origin";
import { quotesMessage, UNKNOWN_TODO_TITLE } from "../../utils/topic-title";
import { projectChatIndexBatchSize, readDurableOriginalPage } from "./durable-chat-history";
import { TaskAttributionDoc } from "./durable-task-attribution";
import { messageTopic } from "./durable-topic-filing";

const pageFacts = Schema.fromJsonString(Schema.Array(PassageFact));
const encodeFacts = Schema.encodeSync(pageFacts);
const decodeFacts = Schema.decodeUnknownSync(pageFacts);
function entryBound(id: number) {
  // SAFETY: scanned positive entry IDs, or their inclusive successor.
  return id as EntryId;
}

/** A rebuildable presentation index, not another transcript. Attributions stay
 * authoritative in TaskAttributionDoc; titles and source IDs are the only content. */
const SectionIndexDoc = defineDoc<{
  through: number;
  lastInput?: number;
  discussion: boolean;
  pages: { cursor: string; facts: string }[];
}>({
  kind: "cake.project-chat-sections",
  version: 2,
  // Version 1 saved message text as titles. Rebuild from originals in the same bounded steps.
  migrate: () => ({ through: 0, discussion: false, pages: [] }),
  scope: "conversation",
  history: "latest",
  fork: "initial",
  checkpointWhen: () => false,
  initial: () => ({ through: 0, discussion: false, pages: [] }),
});

/** One transaction per bounded backfill/catch-up step, on demand from the visible
 * navigator. A restart resumes from the committed watermark, not the originals. */
export function readProjectChatSections(
  root: Conversation,
  sessionId: string,
): Promise<ProjectChatSectionIndex> {
  return root.commit(async (tx) => {
    const index = await tx.doc(SectionIndexDoc, root.id);
    const latest = await tx.latestEntryId(root.id);
    if (latest !== undefined && latest > index.through) {
      const minEntryId = entryBound(index.through + 1);
      const { items, next } = await tx.scanEntries(
        { conversationId: root.id, minEntryId, order: "ascending" },
        projectChatIndexBatchSize,
      );
      const through = items.at(-1)?.id;
      if (through === undefined) throw new Error("Project Chat section indexing did not advance");
      const { parts } = await readDurableOriginalPage(
        {
          entries: (query, limit, cursor) =>
            tx.scanEntries({ ...query, conversationId: root.id }, limit, cursor),
        },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        true,
        // The normal projector recovers the preceding reply owner; the batch itself is already read.
        {
          records: items,
          ...(index.through ? { earlier: entryBound(index.through) } : null),
          ...(index.lastInput
            ? { previousInput: await tx.entry(entryBound(index.lastInput)) }
            : null),
        },
      );
      const saved = (await tx.doc(TaskAttributionDoc, root.id)).inputs;
      const facts: PassageFact[] = [];
      const previousPage = index.pages.at(-1);
      let previousFact = previousPage && decodeFacts(previousPage.facts).at(-1);
      for (const item of groupTranscriptParts(parts)) {
        const anchor = transcriptItemParts(item)[0]?.id;
        if (!anchor) continue;
        const heading =
          item.kind === "text" && item.role === "user" && item.entryId
            ? saved[item.entryId]?.topicTitle
            : undefined;
        const quoted = heading && item.kind === "text" && quotesMessage(heading, item.text);
        const fact: PassageFact = {
          ...passageFact(item, anchor),
          ...(quoted ? { quoted: true as const } : null),
        };
        const source = index.discussion
          ? undefined
          : item.kind === "text"
            ? resultTodoOrigin(item, sessionId)
            : item.kind === "tool" && item.messageReference
              ? referenceTodoOrigin(item.messageReference)
              : undefined;
        if (fact.kind === "human" || fact.kind === "reply" || fact.kind === "marker")
          index.discussion = true;
        // A normal reply with the preceding turn's identity cannot add a
        // boundary. Keep replies that recover a different or otherwise hidden owner.
        if (
          fact.kind === "reply" &&
          fact.inputId &&
          fact.inputId === previousFact?.inputId &&
          (previousFact.kind === "human" || previousFact.kind === "reply") &&
          fact.todoId === previousFact.todoId &&
          fact.pending === previousFact.pending
        )
          continue;
        if (
          fact.kind !== "activity" ||
          source ||
          (!index.discussion && previousFact?.source) ||
          !previousFact
        ) {
          previousFact = source ? { ...fact, source } : fact;
          facts.push(previousFact);
        }
      }
      if (facts.length) index.pages.push({ cursor: String(through), facts: encodeFacts(facts) });
      const lastInput = items.findLast(
        (entry) =>
          entry.kind === "pi.user" && entry.model?.some((message) => message.role === "user"),
      );
      if (lastInput) index.lastInput = lastInput.id;
      index.through = through;
      if (next !== undefined) return {};
    }
    const { inputs, recallTopics } = await tx.doc(TaskAttributionDoc, root.id);
    return {
      facts: index.pages.flatMap(({ cursor, facts }) =>
        decodeFacts(facts).map((fact) => {
          const attribution = fact.inputId ? inputs[fact.inputId] : undefined;
          const around = `around:${cursor}`;
          if (!attribution) return { ...fact, cursor: around };
          const { todoId: _originalTodo, pending: _originalPending, ...original } = fact;
          const heading = fact.kind === "human" && attribution.topicTitle?.trim();
          const topic = messageTopic(recallTopics, attribution);
          return {
            ...original,
            cursor: around,
            ...(heading ? { newTopic: true as const } : null),
            ...(heading && !fact.quoted
              ? { title: heading }
              : attribution.todoId
                ? { title: UNKNOWN_TODO_TITLE }
                : null),
            ...(topic ? { topic } : null),
            ...(attribution.pending
              ? { pending: true as const }
              : attribution.todoId
                ? { todoId: attribution.todoId }
                : null),
          };
        }),
      ),
    };
  }, BACKGROUND_CONTEXT);
}
