import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  LiveDoc,
  type Conversation,
  type Harness,
  type InboxItem,
  type Storage,
} from "@earendil-works/pi-durable";
import type { ProjectTodo } from "../../contracts/projects/project-todos";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import { parseScheduledMessage } from "../../contracts/conversations/scheduled-message-envelope";
import { isAutomaticInput } from "../pi/runtime/internal-input-projection";
import {
  durableInputPresentation,
  openedTodo,
  type DurableTaskContext,
} from "./durable-input-presentation";
import { TaskAttributionDoc } from "./durable-task-attribution";

async function* placedInputs(conversation: Conversation, harness: Harness, storage: Storage) {
  const live = await harness.snapshot(LiveDoc, conversation.id, BACKGROUND_CONTEXT);
  for (const id of (live?.run?.inputs ?? []).toReversed()) {
    const submission = await storage.submission(id, BACKGROUND_CONTEXT);
    if (submission?.type !== "input" || submission.status !== "placed") continue;
    const entry = await storage.entry(conversation.id, submission.entry, BACKGROUND_CONTEXT);
    for (const message of (entry?.entry.model ?? []).toReversed()) {
      if (message.role !== "user") continue;
      yield durableInputPresentation(
        typeof message.content === "string"
          ? message.content
          : message.content
              .flatMap((block) => (block.type === "text" ? [block.text] : []))
              .join("\n"),
      );
    }
  }
}

/** The selected follow-up reuses a known task: reject model-requested creation
 * before it can reach any task naming/creation work. Other turns remain unchanged. */
export async function assertTaskCreationAllowed(
  conversation: Conversation,
  harness: Harness,
  storage: Storage,
): Promise<void> {
  for await (const input of placedInputs(conversation, harness, storage)) {
    if (!input.attribution) continue;
    if (input.taskContext?.first)
      throw new Error(
        `This message explicitly continues existing to-do ${input.taskContext.todoId}; do not create or title another to-do.`,
      );
    return;
  }
}

/** Only later human input can supply new authority in the same run. */
export async function assertRecommendationReadOnly(
  conversation: Conversation,
  harness: Harness,
  storage: Storage,
): Promise<void> {
  for await (const input of placedInputs(conversation, harness, storage)) {
    if (input.internal?._tag === "RecommendedTodo")
      throw new Error("Recommended next opens a read-only discussion. Ask the user before acting.");
    if (input.attribution && !parseScheduledMessage(input.text)) return;
  }
}

/** Resolve a submission against this conversation's authoritative list before enqueueing.
 * Null denotes several explicit replies and must not inherit a handoff. */
export function submittedTaskContext(
  selected: string | null,
  todos: readonly ProjectTodo[] | undefined,
): DurableTaskContext | undefined {
  if (selected === null) return;
  const item = todos?.find((todo) => todo.id === selected);
  if (!item || item.state !== "open" || item.snoozedUntil)
    throw new Error(
      "This to-do is unavailable, done or snoozed. Choose an active to-do or return to All messages.",
    );
  return { todoId: item.id, first: true };
}

/** Recover explicit context from Pi's queued inputs/originals, never window focus or
 * the last model-selected task. Each send captures its own context, so late results
 * cannot overwrite a newer attention selection. Withdrawn queued inputs disappear
 * naturally; persisted originals recover the same context after a restart. */
export async function previousDurableTaskContext(
  conversation: Conversation,
  inbox: readonly InboxItem[],
  todos: readonly ProjectTodo[],
): Promise<DurableTaskContext | undefined> {
  return conversation.commit(async (tx) => {
    const attributions = (await tx.doc(TaskAttributionDoc, conversation.id)).inputs;
    const read = (
      content: string | ReadonlyArray<{ type: string; text?: string }>,
      entryId?: string,
    ): { context: DurableTaskContext | undefined } | undefined => {
      const input = durableInputPresentation(
        typeof content === "string"
          ? content
          : content
              .flatMap((block) => (block.type === "text" ? [block.text ?? ""] : []))
              .join("\n"),
      );
      const active = (id: string) =>
        todos.some((todo) => todo.id === id && todo.state === "open" && !todo.snoozedUntil);
      // A conversation selection or reply applies only to the submitted input.
      // Neither queuing nor reloading it can re-select a task after the user leaves.
      if (
        input.internal?._tag === "UserWithReminders" &&
        input.internal.selectedTodoId !== undefined
      )
        return { context: undefined };
      const opened = openedTodo(input.internal);
      if (opened)
        return {
          context: active(opened.todoId) ? { todoId: opened.todoId, first: true } : undefined,
        };
      // Reports and other automatic inputs neither consume nor replace selection.
      if (
        !input.attribution ||
        isAutomaticInput(input.internal) ||
        input.subagentReport ||
        parseCrossSessionMessage(input.text)
      )
        return undefined;
      const selected = input.taskContext;
      const settled = entryId === undefined ? undefined : attributions[entryId];
      // A deliberate new-topic decision ends the handoff. Normal inference resumes.
      return {
        context:
          selected && active(selected.todoId) && !settled?.contextEnded
            ? { todoId: selected.todoId, first: false }
            : undefined,
      };
    };
    for (const item of inbox.toReversed()) {
      if (item.mode === "write") continue;
      const result = read(item.content);
      if (result) return result.context;
    }
    let cursor;
    do {
      const page = await tx.scanEntries(
        { conversationId: conversation.id, order: "descending" },
        64,
        cursor,
      );
      for (const entry of page.items) {
        if (entry.kind !== "pi.user") continue;
        for (const message of (entry.model ?? []).toReversed()) {
          if (message.role !== "user") continue;
          const result = read(message.content, String(entry.id));
          if (result) return result.context;
        }
      }
      cursor = page.next;
    } while (cursor !== undefined);
    return undefined;
  }, BACKGROUND_CONTEXT);
}
