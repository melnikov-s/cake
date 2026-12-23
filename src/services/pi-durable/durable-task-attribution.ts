import {
  defineDoc,
  LiveDoc,
  type Conversation,
  type EntryId,
  type Harness,
  type Storage,
  type SubmissionId,
  type Tx,
} from "@earendil-works/pi-durable";
import type { AssistantMessage, AssistantMessageEvent } from "@earendil-works/pi-durable-ai";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { projectTodoSessionIds, type ProjectTodo } from "../../contracts/projects/project-todos";
import {
  durableInputPresentation,
  durableQueuedDisplayText,
  type DurableTaskContext,
} from "./durable-input-presentation";
import { isTopicHumanInput } from "../pi/runtime/internal-input-projection";
import {
  taskAttributionDecisions,
  visibleTaskAttributionContent,
} from "../pi/runtime/task-attribution-presentation";
import { PendingTodoResponses } from "./durable-todo-responses";
import type { JsonObject } from "../../contracts/serialization/json-contract";
import type { ProjectChatTopic } from "../../contracts/cake-chats/project-chat-topic";
import { summarizedTopicTitle } from "../../utils/topic-title";
import {
  assignTodo,
  awaitLabel,
  fileMessage,
  fileUnlabelled,
  isFiled,
  isOpenTodo,
  labelledHome,
  nameFromFollowUp,
  type TopicAttribution,
} from "./durable-topic-filing";

/** Identity-only presentation metadata. Originals remain the only transcript. */
export const TaskAttributionDoc = defineDoc<
  TopicAttribution & {
    /** Changes independently of the to-do record. Fences in-flight shared history reads. */
    correctionRevision?: number;
    /** Pi hands each request (including each tool round) to a distinct generation
     * task. Save its exact placed originals before provider output can arrive. */
    generations?: Record<string, string[]>;
  }
>({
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
  topic: ProjectChatTopic & { readonly title: string },
  create: (title: string) => Promise<string>,
) {
  let created: string | undefined;
  try {
    return await conversation.commit(async (tx) => {
      const doc = await tx.doc(TaskAttributionDoc, conversation.id);
      let heading = topic.title;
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
        if (key === topic.inputIds[0])
          heading =
            summarizedTopicTitle(previous?.topicTitle ?? undefined, input.text) ?? topic.title;
      }
      // Only the local project list write runs here. No model, tool dispatch or transcript edits.
      const todoId = await create(topic.title);
      created = todoId;
      for (const key of topic.inputIds) doc.inputs[key] ??= { pending: false, todoId: null };
      assignTodo(
        { state: doc, todos: [{ id: todoId, title: topic.title, state: "open" }] },
        topic.inputIds,
        todoId,
      );
      doc.inputs[topic.inputIds[0]!]!.topicTitle = heading;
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

export const TASK_ATTRIBUTION_INSTRUCTIONS = `## Label every human message
Each current human <cake-turn id="…"/> belongs to exactly one open to-do, open topic or new topic. Begin your first text for it with one hidden label, even when that text is only a line before tool calls:
<cake-todo>{"turnId":"exact cake-turn id","todoId":null}</cake-todo>
- Open to-do: put its UUID in todoId.
- Same subject as the previous human message, no to-do: exactly as above.
- New subject: add "newTopic":true and "topicTitle":"Short summary of the subject". Use 3-8 words, never the user's opening words.
Compare with the previous human message, not a tool, report or automatic message. Refinements, follow-ups and requests for examples keep the subject.
Cake removes labels from history, so your earlier replies look unlabelled; label every turn anyway. If this turn's text already went out without one, begin your next text after a tool call with it.
<cake-task-context> mode selected: the to-do is already assigned; write no label and create or title no to-do. Mode continue: that to-do stays unless the human changes subject (newTopic).
Create a to-do with normal tools only for durable work, never to label a subject. Never use invented or completed IDs, label past turns or background inputs, show the label, or make extra calls or label-only replies.`;

export const PROJECT_VOICE_INSTRUCTIONS = `Project Chat in voice mode only: answer quick questions and lookups here. For substantial work, acknowledge the specific task briefly before launch. Use existing authorized asynchronous delegation: sessions.fork for read-only investigations, sessions.create for project changes. Give each job a distinct name and keep its returned handle or session ID. Delegated launches default to resultDelivery: reply on a human voice turn; set notification for background review. Verify launch, then end the turn. Don't wait or poll. Take unrelated questions immediately.
For explicit changes target the matching worker: subagents.follow-up or subagents.abort by handleId; sessions.send (delivery: steer) or sessions.abort by sessionId. Clarify ambiguous targets. Cutting off speech alone never stops work. When a result arrives, verify it and give the useful finding once with [[cake:result]]; leave evidence in chat. Don't announce FYIs, duplicate results or routine progress.`;

export const PROJECT_WORK_INSTRUCTIONS =
  "When the current Project Chat topic turns into durable work, use todos.promote-topic with the current cake-turn id. Check todos.list if needed: link a matching open to-do or create one through promotion. Keep todoId null in the label until promotion decides; reuse its returned todoId in delegation (including sessions.create or sessions.fork) instead of creating another task. For unrelated new work, use normal creation or let sessions.create track it, not both; neither claims earlier turns. Leave one-offs unassigned.";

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
        if (
          !current ||
          current.turnId !== input.turnId ||
          current.todoId ||
          current.corrected ||
          current.topicOnly
        )
          return;
        assignTodo({ state: attribution, todos: items }, [key], owner.id);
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

const readAttribution = (tx: Tx, conversation: Conversation) =>
  tx.doc(TaskAttributionDoc, conversation.id);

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
    { entry: EntryId; text: string; topicOnly: boolean; context?: DurableTaskContext }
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
      text: durableQueuedDisplayText(user.content),
      topicOnly:
        input.internal?._tag === "UserWithReminders" && input.internal.selectedTodoId === null,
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
      const filing = { state: doc, todos: todos() };
      // An earlier reply can stop before any text. File its message before this one compares
      // itself with "the previous message".
      if (options.topicMemory)
        for (const key of Object.keys(doc.unlabelled ?? {}))
          if (!isFiled(doc.inputs[key]) && !originals.includes(key)) fileUnlabelled(filing, key);
      for (const [turnId, { entry, context, topicOnly }] of bound) {
        const key = String(entry);
        if (doc.inputs[key]) continue;
        doc.inputs[key] = {
          pending: !context?.first,
          todoId: context?.first ? context.todoId : null,
          turnId,
          ...(topicOnly ? { topicOnly: true as const } : null),
        };
        if (!options.topicMemory) continue;
        if (context?.first) {
          fileMessage(filing, key, { kind: "todo", todoId: context.todoId });
          // The explicit discussion marker already owns the heading.
          doc.inputs[key]!.topicTitle = null;
        } else awaitLabel(doc, key, { attempts: 0 });
      }
    }, BACKGROUND_CONTEXT);
  const inOrder = [...bound].sort(([, a], [, b]) => a.entry - b.entry);
  type Attribution = Awaited<ReturnType<typeof readAttribution>>;
  type Labels = ReturnType<typeof taskAttributionDecisions>;
  const only = (labels: Labels, turnId: string) => {
    const found = labels.get(turnId);
    return found?.length === 1 ? found[0] : undefined;
  };
  /** Permanent chats: every message gets exactly one home, in original order. */
  const fileLabelled = (doc: Attribution, labels: Labels, started: boolean) => {
    const filing = { state: doc, todos: todos() };
    for (const [turnId, { entry, context, text }] of inOrder) {
      const key = String(entry);
      const input = doc.inputs[key];
      if (!input || input.turnId !== turnId || input.corrected) continue;
      const label = only(labels, turnId);
      if (!doc.unlabelled?.[key]) {
        // A later round can still add the to-do it found, never replace one.
        if (
          options.projectChat &&
          !input.todoId &&
          !input.topicOnly &&
          label?.todoId &&
          isOpenTodo(filing, label.todoId)
        )
          assignTodo(filing, [key], label.todoId);
        continue;
      }
      const home =
        context && !label?.newTopic
          ? label || started
            ? ({ kind: "todo", todoId: context.todoId } as const)
            : undefined
          : labelledHome(filing, key, label, text);
      if (home) {
        fileMessage(filing, key, home);
        if (label) nameFromFollowUp(filing, key, label, text);
        if (context && label?.newTopic) input.contextEnded = true;
      } else if (!isFiled(input)) {
        // Nothing usable yet. Later messages wait: they may continue this one.
        if (!started) return;
        // The reply is never delayed, and its message never falls into the previous topic.
        fileUnlabelled(filing, key);
        input.responseStarted = true;
      }
    }
  };
  /** Side chats have headings and to-dos, but no topics of their own. */
  const settleSideChat = (doc: Attribution, labels: Labels, started: boolean) => {
    for (const [turnId, { entry, context, text }] of inOrder) {
      const key = String(entry);
      const current = doc.inputs[key];
      if (!current || current.turnId !== turnId || current.topicTitle !== undefined) continue;
      const decision = context?.first ? undefined : only(labels, turnId);
      const validTodo =
        decision &&
        (decision.todoId === null ||
          todos().some((todo) => todo.id === decision.todoId && todo.state === "open"));
      const settled = !current.pending
        ? current
        : validTodo && decision
          ? {
              pending: false,
              todoId: context && !decision.newTopic ? context.todoId : decision.todoId,
              turnId,
              ...(context && decision.newTopic ? { contextEnded: true } : null),
            }
          : started
            ? {
                pending: false,
                todoId: context?.todoId ?? null,
                turnId,
                ...(!context ? { responseStarted: true } : null),
              }
            : current;
      if (!started) {
        if (settled !== current) doc.inputs[key] = settled;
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
      // No heading beats quoting the message as one.
      const title = newTopic
        ? (summarizedTopicTitle(decision?.topicTitle, text) ??
          todos().find((todo) => todo.id === settled.todoId)?.title ??
          null)
        : null;
      doc.inputs[key] = { ...settled, topicTitle: title };
      if (forward)
        doc.topic = {
          through: entry,
          todoId:
            newTopic || context?.first ? settled.todoId : (previous?.todoId ?? settled.todoId),
        };
    }
  };
  const lengths = new Map<number, number>();
  let responseStarted = false;
  return async (event: AssistantMessageEvent): Promise<AssistantMessageEvent> => {
    const message =
      event.type === "done" ? event.message : event.type === "error" ? event.error : event.partial;
    if (message && bound.size && !responseStarted && !options.signal.aborted) {
      // Only a structured prefix can label a message from prose. A missing or invalid one never
      // delays the text, and a trailer never moves a heading that is already on screen.
      responseStarted = visibleMessage(message, true).content.some(
        (block) => block.type === "text" && block.text.trim().length > 0,
      );
      const decisions = taskAttributionDecisions(event.type === "error" ? [] : message.content);
      if (decisions.size || responseStarted)
        await conversation.commit(async (tx) => {
          // A stopped/replaced run cannot settle metadata, even if its provider finishes late.
          const run = (await tx.doc(LiveDoc, conversation.id)).run;
          if (options.signal.aborted || !run || run.taskId !== live?.run?.taskId) return;
          const doc = await readAttribution(tx, conversation);
          (options.topicMemory ? fileLabelled : settleSideChat)(doc, decisions, responseStarted);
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
