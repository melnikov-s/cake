import {
  defineDoc,
  LiveDoc,
  type Conversation,
  type EntryId,
  type Harness,
  type Storage,
  type SubmissionId,
} from "@earendil-works/pi-durable";
import type { AssistantMessage, AssistantMessageEvent } from "@earendil-works/pi-durable-ai";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { projectTodoSessionIds, type ProjectTodo } from "../../contracts/projects/project-todos";
import { durableInputPresentation, type DurableTaskContext } from "./durable-input-presentation";
import { isTopicHumanInput } from "../pi/runtime/internal-input-projection";
import {
  taskAttributionDecisions,
  visibleTaskAttributionContent,
} from "../pi/runtime/task-attribution-presentation";
import { PendingTodoResponses } from "./durable-todo-responses";
import type { JsonObject } from "../../contracts/serialization/json-contract";
import type { ProjectChatTopic } from "../../contracts/cake-chats/project-chat-topic";
import { transcriptTitle } from "../../utils/transcript-title";
import { topicDialogue } from "../pi/runtime/topic-dialogue";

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
      corrected?: true;
      /** Receipt for retrying an explicit promotion of this initiating turn. */
      promotion?: { todoId: string; turns: number; createdTitle?: string };
      /** A title starts a topic; null continues it. Missing on legacy inputs. */
      topicTitle?: string | null;
      /** Durable memory membership, independent of the transcript heading and to-do. */
      recallTopic?: string;
    }
  >;
  /** Changes independently of the to-do record. Fences in-flight shared history reads. */
  correctionRevision?: number;
  topic?: { through: number; todoId: string | null };
  recallTopics?: Record<
    string,
    {
      title: string;
      startedAt: number;
      state: "active" | "resolved";
      createdRevision: number;
      revision: number;
    }
  >;
  recallRevision?: number;
  recallCurrent?: { id: string; through: number; revision: number };
  /** Pi hands each request (including each tool round) to a distinct generation
   * task. Save its exact placed originals before provider output can arrive. */
  generations?: Record<string, string[]>;
}>({
  kind: "cake.task-attribution",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  checkpointWhen: () => false,
  initial: () => ({ inputs: {} }),
});

/** A user action, not inference or a model-facing operation. Serialize with other
 * attribution changes and validate the complete set before creating any work. */
export async function convertProjectChatTopic(
  conversation: Conversation,
  topic: ProjectChatTopic,
  create: (title: string) => Promise<string>,
) {
  let created: string | undefined;
  try {
    return await conversation.commit(async (tx) => {
      const doc = await tx.doc(TaskAttributionDoc, conversation.id);
      for (const key of topic.inputIds) {
        const id = Number(key);
        if (!Number.isSafeInteger(id)) throw new Error("Invalid Project Chat entry");
        // SAFETY: Durable entry IDs are positive safe integers validated above and at admission.
        const entry = await tx.entry(id as EntryId);
        const message = entry?.model?.find((part) => part.role === "user");
        if (entry?.conversationId !== conversation.id || entry.kind !== "pi.user" || !message)
          throw new Error("This discussion is no longer available.");
        const input = durableInputPresentation(
          typeof message.content === "string"
            ? message.content
            : message.content
                .flatMap((part) => (part.type === "text" ? [part.text] : []))
                .join("\n"),
        );
        const previous = doc.inputs[key];
        if (
          !isTopicHumanInput(input.text, input.internal) ||
          input.subagentReport ||
          previous?.todoId ||
          previous?.pending ||
          (!previous &&
            (input.attribution ||
              (input.internal?._tag === "UserWithReminders" && input.internal.selectedTodoId)))
        )
          throw new Error("This discussion changed. Check its current to-do before trying again.");
      }
      // Only the local project list write runs here. No model, tool dispatch or transcript edits.
      const todoId = await create(topic.title);
      created = todoId;
      for (const key of topic.inputIds) {
        const previous = doc.inputs[key];
        doc.inputs[key] = {
          ...previous,
          pending: false,
          todoId,
          ...(key === topic.inputIds[0]
            ? { topicTitle: previous?.topicTitle || topic.title }
            : null),
        };
        if (doc.topic?.through === Number(key)) doc.topic.todoId = todoId;
      }
      return todoId;
    }, BACKGROUND_CONTEXT);
  } catch (error) {
    if (created)
      throw new Error(
        "The to-do was created, but its discussion could not be linked. Check To-dos before retrying.",
        { cause: error },
      );
    throw error;
  }
}

export const TASK_ATTRIBUTION_INSTRUCTIONS =
  "## Per-turn transcript topics and to-do attribution\n" +
  'For each current human <cake-turn id="…"/>, prefix the first meaningful response text (including commentary) with one hidden <cake-todo>{"turnId":"exact cake-turn id","todoId":null}</cake-todo>. Use an existing matching open to-do UUID instead of null when appropriate. For the first subject and any genuine subject change, add "newTopic":true and "topicTitle":"Short descriptive title" (up to 80 characters), even if both turns have no to-do. Compare with the previous human discussion, not an intervening tool, report, or automatic message. Keep refinements, follow-ups, and requests for examples under the same topic. On a return to an earlier subject after a different discussion, start a new section.\n' +
  "Use <cake-task-context> when present. Mode selected explicitly assigns the existing to-do: skip attribution inference and to-do creation/title generation; emit no metadata for that message. Mode continue keeps that task unless the human genuinely changes subject (newTopic). An explicit selection holds even when the subject changes. Updating a to-do or launching a session does not replace the prefix. Create a to-do with normal tools only for durable work, never just to label a topic. Never use invented/completed IDs, label historical turns or background inputs, expose the prefix, or make extra calls or metadata-only replies.";

export const PROJECT_VOICE_INSTRUCTIONS = `Project Chat in voice mode only: answer quick questions and lookups here. For substantial work, acknowledge the specific task briefly before launch. Use existing authorized asynchronous delegation: sessions.fork for read-only investigations, sessions.create for project changes. Give each job a distinct name and keep its returned handle or session ID. Delegated launches default to resultDelivery: reply on a human voice turn; set notification for background review. Verify launch, then end the turn. Don't wait or poll. Take unrelated questions immediately.
For explicit changes target the matching worker: subagents.follow-up or subagents.abort by handleId; sessions.send (delivery: steer) or sessions.abort by sessionId. Clarify ambiguous targets. Cutting off speech alone never stops work. When a result arrives, verify it and give the useful finding once with [[cake:result]]; leave evidence in chat. Don't announce FYIs, duplicate results or routine progress.`;

export const PROJECT_WORK_INSTRUCTIONS =
  "When the current Project Chat topic turns into durable work, use todos.promote-topic with the current cake-turn id. Check todos.list if needed: link a matching open to-do or create one through promotion. Use null in early attribution until promotion decides; reuse its returned todoId in delegation (including sessions.create or sessions.fork) instead of creating another task. For unrelated new work, use normal creation or let sessions.create track it, not both; neither claims earlier turns. Leave one-offs unassigned.";

/** Capture the single originating human input before dispatch. A tool receipt
 * may fill an empty attribution, never replace selection or another task. */
export async function prepareProjectWork(
  conversation: Conversation,
  harness: Harness,
  storage: Storage,
  todos: () => readonly ProjectTodo[],
  command: string,
) {
  const live = await harness.snapshot(LiveDoc, conversation.id, BACKGROUND_CONTEXT);
  const run = live?.run;
  if (!run || run.inputs.length !== 1) return;
  const submission = await storage.submission(run.inputs[0]!, BACKGROUND_CONTEXT);
  if (submission?.type !== "input" || submission.status !== "placed") return;
  const key = String(submission.entry);
  const doc = await harness.snapshot(TaskAttributionDoc, conversation.id, BACKGROUND_CONTEXT);
  const input = doc?.inputs[key];
  if (!input?.turnId) return;
  const todoId = input.todoId;
  // Read the placed input, never a newer queued question or inherited chat mode.
  const launch = command === "sessions.create" || command === "sessions.fork";
  const original = launch
    ? await storage.entry(conversation.id, submission.entry, BACKGROUND_CONTEXT)
    : undefined;
  const user = original?.entry.model?.find((message) => message.role === "user");
  const source =
    user &&
    durableInputPresentation(
      typeof user.content === "string"
        ? user.content
        : user.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"),
    );
  const voice =
    source?.responseMode === "voice" &&
    !source.subagentReport &&
    isTopicHumanInput(source.text, source.internal);
  return {
    todoId,
    launchInput(args: JsonObject) {
      return {
        ...(voice && args.purpose !== "user" ? { resultDelivery: "reply" } : null),
        ...args,
        ...(todoId && command === "sessions.create" && !args.todoId ? { todoId } : null),
      };
    },
    async bind(
      result: unknown,
      requestedId?: unknown,
      resolveCreated?: (id: string) => Promise<readonly ProjectTodo[]>,
    ) {
      if (todoId || !result || typeof result !== "object" || ("ok" in result && !result.ok)) return;
      const id =
        command === "todos.create" && "id" in result
          ? result.id
          : "todoId" in result
            ? result.todoId
            : requestedId;
      const sessionId =
        command === "sessions.create" && "sessionId" in result ? result.sessionId : undefined;
      const items =
        command === "todos.create" && typeof id === "string" && resolveCreated
          ? await resolveCreated(id)
          : todos();
      const matching = items.filter(
        (todo) =>
          todo.state === "open" &&
          (id
            ? todo.id === id
            : typeof sessionId === "string" && projectTodoSessionIds(todo).includes(sessionId)),
      );
      const owner = matching.length === 1 ? matching[0] : undefined;
      if (!owner) return;
      await conversation.commit(async (tx) => {
        const active = (await tx.doc(LiveDoc, conversation.id)).run;
        if (active?.taskId !== run.taskId) return;
        const attribution = await tx.doc(TaskAttributionDoc, conversation.id);
        const current = attribution.inputs[key];
        if (!current || current.turnId !== input.turnId || current.todoId || current.corrected)
          return;
        attribution.inputs[key] = { ...current, pending: false, todoId: owner.id };
        if (attribution.topic?.through === submission.entry) attribution.topic.todoId = owner.id;
      }, BACKGROUND_CONTEXT);
    },
  };
}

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

/** Exact original input and replacement receipt proven by Project Chat recovery. */
export interface RecoveredTaskInput {
  continuation: number;
  original: SubmissionId;
}

/** One normal provider request, no scheduler, model call, history replay or tool round. */
export async function prepareTaskAttribution(options: {
  conversation: Conversation;
  harness: Harness;
  storage: Storage;
  signal: AbortSignal;
  todos?(): readonly ProjectTodo[];
  linkResponses?: boolean;
  projectChat?: boolean;
  topicMemory?: boolean;
  recoveredInput?: RecoveredTaskInput;
}) {
  const { conversation, harness, storage } = options;
  const todos = () => options.todos?.() ?? [];
  const live = await harness.snapshot(LiveDoc, conversation.id, BACKGROUND_CONTEXT);
  const bound = new Map<
    string,
    { entry: EntryId; text: string; indexable: boolean; context?: DurableTaskContext }
  >();
  const originals: string[] = [];
  for (const id of live?.run?.inputs ?? []) {
    const recovered =
      options.recoveredInput?.continuation === id ? options.recoveredInput.original : undefined;
    const submission = await storage.submission(recovered ?? id, BACKGROUND_CONTEXT);
    if (
      submission?.type !== "input" ||
      submission.conversationId !== conversation.id ||
      (submission.status !== "placed" &&
        !(recovered !== undefined && submission.status === "unanswered")) ||
      submission.entry === undefined
    )
      continue;
    originals.push(String(submission.entry));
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
      input.subagentReport ||
      !isTopicHumanInput(input.text, input.internal)
    )
      continue;
    bound.set(input.attribution.turnId, {
      entry: submission.entry,
      text: input.text,
      indexable:
        options.topicMemory === true &&
        topicDialogue({ ...user, content: input.body }, input.internal) !== undefined,
      ...(input.taskContext &&
      ((input.internal?._tag === "UserWithReminders" &&
        input.internal.selectedTodoId === input.taskContext.todoId) ||
        todos().some(
          (todo) =>
            todo.id === input.taskContext?.todoId && todo.state === "open" && !todo.snoozedUntil,
        ))
        ? { context: input.taskContext }
        : null),
    });
  }
  if (live?.run && originals.length && originals.length === live.run.inputs.length)
    await conversation.commit(async (tx) => {
      const run = (await tx.doc(LiveDoc, conversation.id)).run;
      if (!run || run.taskId !== live.run?.taskId || options.signal.aborted) return;
      const doc = await tx.doc(TaskAttributionDoc, conversation.id);
      doc.generations ??= {};
      doc.generations[String(run.taskId)] ??= originals;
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
      // Only a structured prefix can assign a turn from prose. Missing/invalid metadata never
      // delays prose, and a late trailer must not move an already-streaming header.
      responseStarted = visibleMessage(message, true).content.some(
        (block) => block.type === "text" && block.text.trim().length > 0,
      );
      const decisions = taskAttributionDecisions(event.type === "error" ? [] : message.content);
      if (decisions.size || responseStarted)
        await conversation.commit(async (tx) => {
          // A stopped/replaced run cannot settle metadata, even if its provider finishes late.
          const run = (await tx.doc(LiveDoc, conversation.id)).run;
          if (options.signal.aborted || !run || run.taskId !== live?.run?.taskId) return;
          const doc = await tx.doc(TaskAttributionDoc, conversation.id);
          // Publish a complete prefix immediately for task attribution, but settle topics
          // together when prose starts, in original input order (including steered turns).
          for (const [turnId, { entry, context, text: inputText, indexable }] of [...bound].sort(
            ([, a], [, b]) => a.entry - b.entry,
          )) {
            const candidates = decisions.get(turnId);
            const candidate = candidates?.length === 1 ? candidates[0] : undefined;
            const decision = context?.first ? undefined : candidate;
            const current = doc.inputs[String(entry)];
            if (!current || current.turnId !== turnId) continue;
            if (
              indexable &&
              candidate &&
              !current.recallTopic &&
              (!doc.recallCurrent || entry > doc.recallCurrent.through) &&
              (responseStarted || (event.type === "done" && event.message.stopReason === "toolUse"))
            ) {
              const title = candidate.newTopic && transcriptTitle(candidate.topicTitle ?? "");
              const known = candidate.recallTopicId;
              const previous = doc.recallCurrent?.id;
              const id =
                known !== undefined
                  ? typeof known === "string" &&
                    /^topic-[1-9][0-9]*$/.test(known) &&
                    doc.recallTopics?.[known]
                    ? known
                    : undefined
                  : candidate.newTopic
                    ? title
                      ? `topic-${entry}`
                      : undefined
                    : previous;
              if (id) {
                doc.recallTopics ??= {};
                let revision = doc.recallCurrent?.revision ?? 0;
                if (id !== previous) revision = doc.recallRevision = (doc.recallRevision ?? 0) + 1;
                if (!known && title)
                  doc.recallTopics[id] ??= {
                    title,
                    startedAt: entry,
                    state: "active",
                    createdRevision: revision,
                    revision,
                  };
                current.recallTopic = id;
                doc.recallCurrent = { id, through: entry, revision };
              }
            }
            const validTodo =
              decision &&
              (decision.todoId === null ||
                todos().some((todo) => todo.id === decision.todoId && todo.state === "open"));
            if (current.topicTitle !== undefined) {
              // Only a fresh prefix on a later provider round can fill the gap
              // after discovery. Never accept trailers or replace an assignment.
              if (
                options.projectChat &&
                !current.todoId &&
                !current.corrected &&
                validTodo &&
                decision?.todoId
              ) {
                current.todoId = decision.todoId;
                if (doc.topic?.through === entry) doc.topic.todoId = decision.todoId;
              }
              continue;
            }
            const settled = !current.pending
              ? current
              : validTodo && decision
                ? {
                    pending: false,
                    todoId: context && !decision.newTopic ? context.todoId : decision.todoId,
                    turnId,
                    ...(current.recallTopic ? { recallTopic: current.recallTopic } : null),
                    ...(context && decision.newTopic ? { contextEnded: true } : null),
                  }
                : responseStarted
                  ? {
                      pending: false,
                      todoId: context?.todoId ?? null,
                      turnId,
                      ...(current.recallTopic ? { recallTopic: current.recallTopic } : null),
                      ...(!context ? { responseStarted: true } : null),
                    }
                  : current;
            // A promotion tool can run before any prose. Preserve an explicit
            // new-topic boundary from that tool-calling round as well.
            const toolTopic =
              options.projectChat &&
              event.type === "done" &&
              event.message.stopReason === "toolUse" &&
              validTodo &&
              decision?.newTopic;
            if (!responseStarted && !toolTopic) {
              if (settled !== current) doc.inputs[String(entry)] = settled;
              continue;
            }
            const previous = doc.topic ?? previousLegacyAttribution(doc.inputs, entry);
            const forward = !previous || previous.through < entry;
            // The existing explicit discussion marker already owns the heading.
            const newTopic =
              forward &&
              !context?.first &&
              (decision?.newTopic ||
                (!previous && options.todos !== undefined) ||
                (settled.todoId && previous?.todoId && settled.todoId !== previous.todoId));
            const title = newTopic
              ? transcriptTitle(decision?.topicTitle ?? "") ||
                todos().find((todo) => todo.id === settled.todoId)?.title ||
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
