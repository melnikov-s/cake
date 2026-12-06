import {
  defineDoc,
  LiveDoc,
  type Conversation,
  type EntryId,
  type Harness,
  type Storage,
} from "@earendil-works/pi-durable";
import type { AssistantMessage, AssistantMessageEvent } from "@earendil-works/pi-durable-ai";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Option, Schema } from "effect";
import type { ProjectTodo } from "../../contracts/projects/project-todos";
import { durableInputPresentation, type DurableTaskContext } from "./durable-input-presentation";
import { isAutomaticInput } from "../pi/runtime/internal-input-projection";
import { parseCrossSessionMessage } from "../../contracts/conversations/cross-session-message";
import { parseScheduledMessage } from "../../contracts/conversations/scheduled-message-envelope";
import { visibleTaskAttributionContent } from "../pi/runtime/task-attribution-presentation";
import { PendingTodoResponses } from "./durable-todo-responses";
import { transcriptTitle } from "../../utils/transcript-title";

/** Identity-only presentation metadata. Originals remain the only transcript. */
export const TaskAttributionDoc = defineDoc<{
  inputs: Record<
    string,
    {
      pending: boolean;
      todoId: string | null;
      turnId?: string;
      responseStarted?: boolean;
      contextEnded?: boolean;
      /** A title starts a topic; null continues it. Missing on legacy inputs. */
      topicTitle?: string | null;
    }
  >;
  topic?: { through: number; todoId: string | null };
}>({
  kind: "cake.task-attribution",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  checkpointWhen: () => false,
  initial: () => ({ inputs: {} }),
});

export const TASK_ATTRIBUTION_INSTRUCTIONS =
  "## Per-turn transcript topics and to-do attribution\n" +
  'For each current human <cake-turn id="…"/>, prefix the first meaningful response text (including commentary) with one hidden <cake-todo>{"turnId":"exact cake-turn id","todoId":null}</cake-todo>. Use an existing matching open to-do UUID instead of null when appropriate. For the first subject and any genuine subject change, add "newTopic":true and "topicTitle":"Short descriptive title" (up to 80 characters), even if both turns have no to-do. Compare with the previous human discussion, not an intervening tool, report, or automatic message. Keep refinements, follow-ups, and requests for examples under the same topic. On a return to an earlier subject after a different discussion, start a new section.\n' +
  "Use <cake-task-context> when present. Mode selected explicitly assigns the existing to-do: skip attribution inference and to-do creation/title generation; emit no metadata for that message. Mode continue keeps that task unless the human genuinely changes subject (newTopic). View-only focus is not assignment. Updating a to-do or launching a session does not replace the prefix. Create a to-do with normal tools only for durable work, never just to label a topic. Never use invented/completed IDs, label historical turns or background inputs, expose the prefix, or make extra calls or metadata-only replies.";

const Decision = Schema.Struct({
  turnId: Schema.String.check(Schema.isUUID(4)),
  todoId: Schema.NullOr(Schema.String.check(Schema.isUUID(4))),
  newTopic: Schema.optionalKey(Schema.Boolean),
  topicTitle: Schema.optionalKey(Schema.String),
});
function previousLegacyAttribution(
  inputs: Record<string, { pending: boolean; todoId: string | null }>,
  entry: number,
) {
  // Only used on the first post-upgrade decision. Never replay original messages.
  let previous: { through: number; todoId: string | null } | undefined;
  for (const [key, input] of Object.entries(inputs)) {
    const through = Number(key);
    if (!input.pending && through < entry && (!previous || through > previous.through))
      previous = { through, todoId: input.todoId };
  }
  return previous;
}

const visibleMessage = (message: AssistantMessage, streaming = false): AssistantMessage => ({
  ...message,
  content: visibleTaskAttributionContent(message.content, streaming),
});

/** One normal provider request, no scheduler, model call, history replay or tool round. */
export async function prepareTaskAttribution(options: {
  conversation: Conversation;
  harness: Harness;
  storage: Storage;
  signal: AbortSignal;
  todos(): readonly ProjectTodo[];
  linkResponses?: boolean;
}) {
  const { conversation, harness, storage } = options;
  const live = await harness.snapshot(LiveDoc, conversation.id, BACKGROUND_CONTEXT);
  const bound = new Map<string, { entry: EntryId; text: string; context?: DurableTaskContext }>();
  for (const id of live?.run?.inputs ?? []) {
    const submission = await storage.submission(id, BACKGROUND_CONTEXT);
    if (submission?.type !== "input" || submission.status !== "placed") continue;
    const entry = await storage.entry(conversation.id, submission.entry, BACKGROUND_CONTEXT);
    const user = entry?.entry.model?.find((message) => message.role === "user");
    if (!user || user.role !== "user") continue;
    const text =
      typeof user.content === "string"
        ? user.content
        : user.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
    const input = durableInputPresentation(text);
    if (
      !input.attribution ||
      input.attribution.conversationId !== conversation.id ||
      isAutomaticInput(input.internal) ||
      input.subagentReport ||
      parseCrossSessionMessage(input.text) ||
      parseScheduledMessage(input.text)
    )
      continue;
    bound.set(input.attribution.turnId, {
      entry: submission.entry,
      text: input.text,
      ...(input.taskContext &&
      options
        .todos()
        .some(
          (todo) =>
            todo.id === input.taskContext?.todoId && todo.state === "open" && !todo.snoozedUntil,
        )
        ? { context: input.taskContext }
        : null),
    });
  }
  if (bound.size)
    await conversation.commit(async (tx) => {
      const doc = await tx.doc(TaskAttributionDoc, conversation.id);
      for (const [turnId, { entry, context }] of bound)
        doc.inputs[String(entry)] ??= context?.first
          ? { pending: false, todoId: context.todoId, turnId }
          : { pending: true, todoId: null, turnId };
    }, BACKGROUND_CONTEXT);
  const lengths = new Map<number, number>();
  let responseStarted = false;
  return async (event: AssistantMessageEvent): Promise<AssistantMessageEvent> => {
    const message =
      event.type === "done" ? event.message : event.type === "error" ? event.error : event.partial;
    if (message && bound.size && !responseStarted && !options.signal.aborted) {
      // Only the structured prefix can assign a turn. Missing/invalid metadata never
      // delays prose, and a late trailer must not move an already-streaming header.
      const text = message.content
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("");
      const prefix =
        event.type === "error"
          ? ""
          : (text.match(/^(?:\s*<cake-todo>[\s\S]*?<\/cake-todo>)*/)?.[0] ?? "");
      responseStarted = visibleMessage(message, true).content.some(
        (block) => block.type === "text" && block.text.trim().length > 0,
      );
      const decisions = new Map<string, Array<Schema.Schema.Type<typeof Decision>>>();
      for (const match of prefix.matchAll(/<cake-todo>([\s\S]*?)<\/cake-todo>/g)) {
        const decoded = Schema.decodeUnknownOption(Schema.fromJsonString(Decision))(match[1]);
        if (Option.isNone(decoded)) continue;
        const list = decisions.get(decoded.value.turnId) ?? [];
        list.push(decoded.value);
        decisions.set(decoded.value.turnId, list);
      }
      if (decisions.size || responseStarted)
        await conversation.commit(async (tx) => {
          // A stopped/replaced run cannot settle metadata, even if its provider finishes late.
          const run = (await tx.doc(LiveDoc, conversation.id)).run;
          if (options.signal.aborted || !run || run.taskId !== live?.run?.taskId) return;
          const doc = await tx.doc(TaskAttributionDoc, conversation.id);
          // Publish a complete prefix immediately for task attribution, but settle topics
          // together when prose starts, in original input order (including steered turns).
          for (const [turnId, { entry, context, text: inputText }] of [...bound].sort(
            ([, a], [, b]) => a.entry - b.entry,
          )) {
            const candidates = decisions.get(turnId);
            const decision =
              candidates?.length === 1 && !context?.first ? candidates[0] : undefined;
            const current = doc.inputs[String(entry)];
            if (!current || current.turnId !== turnId || current.topicTitle !== undefined) continue;
            const validTodo =
              decision &&
              (decision.todoId === null ||
                options
                  .todos()
                  .some((todo) => todo.id === decision.todoId && todo.state === "open"));
            const settled = !current.pending
              ? current
              : validTodo && decision
                ? {
                    pending: false,
                    todoId: context && !decision.newTopic ? context.todoId : decision.todoId,
                    turnId,
                    ...(context && decision.newTopic ? { contextEnded: true } : null),
                  }
                : responseStarted
                  ? {
                      pending: false,
                      todoId: context?.todoId ?? null,
                      turnId,
                      ...(!context ? { responseStarted: true } : null),
                    }
                  : current;
            if (!responseStarted) {
              if (settled !== current) doc.inputs[String(entry)] = settled;
              continue;
            }
            const previous = doc.topic ?? previousLegacyAttribution(doc.inputs, entry);
            const forward = !previous || previous.through < entry;
            // The existing explicit discussion marker already owns the heading.
            const newTopic =
              forward &&
              !context?.first &&
              (!previous ||
                decision?.newTopic ||
                (settled.todoId && previous.todoId && settled.todoId !== previous.todoId));
            const title = newTopic
              ? transcriptTitle(decision?.topicTitle ?? "") ||
                options.todos().find((todo) => todo.id === settled.todoId)?.title ||
                transcriptTitle(inputText) ||
                "Conversation"
              : null;
            doc.inputs[String(entry)] = { ...settled, topicTitle: title };
            if (forward)
              doc.topic = {
                through: entry,
                todoId:
                  newTopic || context?.first
                    ? settled.todoId
                    : (previous?.todoId ?? settled.todoId),
              };
          }
          // A generation can answer several steered inputs. Claim it only when
          // every owned input is attributable and all agree on one task.
          if (options.linkResponses && responseStarted && bound.size === run.inputs.length) {
            const ids = [...bound.values()].map(({ entry }) => doc.inputs[String(entry)]?.todoId);
            const todoId = ids[0];
            if (todoId && ids.every((id) => id === todoId)) {
              const pending = await tx.doc(PendingTodoResponses);
              pending.generations[String(run.taskId)] ??= {
                taskId: run.taskId,
                conversationId: conversation.id,
                todoId,
              };
            }
          }
        }, BACKGROUND_CONTEXT);
    }
    if (event.type === "done") return { ...event, message: visibleMessage(event.message) };
    if (event.type === "error") return { ...event, error: visibleMessage(event.error, true) };
    const partial = visibleMessage(event.partial, true);
    if (event.type === "text_delta") {
      const block = partial.content[event.contentIndex];
      const text = block?.type === "text" ? block.text : "";
      const delta = text.slice(lengths.get(event.contentIndex) ?? 0);
      lengths.set(event.contentIndex, text.length);
      return { ...event, partial, delta };
    }
    if (event.type === "text_end") {
      const block = partial.content[event.contentIndex];
      return { ...event, partial, content: block?.type === "text" ? block.text : "" };
    }
    return { ...event, partial };
  };
}
