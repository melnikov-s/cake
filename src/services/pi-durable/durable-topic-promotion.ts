import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { LiveDoc, type Conversation, type EntryRecord } from "@earendil-works/pi-durable";
import { Schema } from "effect";
import type { CakeOperationDefinition } from "../../contracts/agent/cake-operation";
import { ProjectTodo, ProjectTodoCreate } from "../../contracts/projects/project-todos";
import { passageBoundaries } from "../../utils/project-chat-passages";
import { PENDING_TOPIC_TITLE, summarizedTopicTitle } from "../../utils/topic-title";
import { isTopicHumanInput } from "../pi/runtime/internal-input-projection";
import { durableInputPresentation, openedTodo } from "./durable-input-presentation";
import { TaskAttributionDoc } from "./durable-task-attribution";
import { assignTodo } from "./durable-topic-filing";

const COMMAND = "todos.promote-topic";
const Target = Schema.Union([
  Schema.Struct({ title: ProjectTodoCreate.fields.title }),
  Schema.Struct({ todoId: ProjectTodo.fields.id }),
]);
const Input = Schema.Struct({
  turnId: Schema.String.check(Schema.isUUID(4)),
  target: Target,
});
const Receipt = Schema.Struct({ todoId: ProjectTodo.fields.id, turns: Schema.Int });

function userInput(entry: EntryRecord | undefined) {
  if (entry?.kind !== "pi.user") return;
  const message = entry.model?.find((part) => part.role === "user");
  if (!message) return;
  return durableInputPresentation(
    typeof message.content === "string"
      ? message.content
      : message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n"),
  );
}

function explicitlySelected(input: ReturnType<typeof durableInputPresentation>) {
  return (
    input.internal?._tag === "UserWithReminders" && input.internal.selectedTodoId !== undefined
  );
}

function humanTurn(
  id: string,
  text: string,
  topicTitle: string | null | undefined,
  eligible: boolean,
) {
  // An untitled topic is still a boundary; it only has no heading to keep.
  const heading = summarizedTopicTitle(topicTitle ?? undefined, text);
  return {
    kind: "human" as const,
    anchor: id,
    title: heading ?? PENDING_TOPIC_TITLE,
    heading,
    ...(topicTitle?.trim() ? { newTopic: true as const } : null),
    eligible,
  };
}

const stale = () => new Error("Promotion requires the single current human Project Chat turn.");
const assigned = () =>
  new Error("This turn already has a to-do or an explicit grouping. Check it before retrying.");

/** Model-only. The SDK owns the calling round and the placed input; a turnId is
 * a guard, never an address for selecting an original from history. */
export function projectChatTopicPromotion(options: {
  conversation(): Conversation;
  todos(): readonly ProjectTodo[];
  create(title: string, turnId: string): Promise<string>;
}): CakeOperationDefinition {
  return {
    command: COMMAND,
    topic: "todos",
    summary: "Promote the current Project Chat Topic to a new or existing open to-do",
    guidance: [
      "When the same discussion turns into durable work, pass the exact current cake-turn id and either target: {todoId} (prefer a matching open item) or target: {title} (create once). This explicitly claims the eligible discussion, including the current turn. Normal creation never claims earlier turns.",
      "Promote before delegation and pass the returned todoId to the launch. Don't also create a to-do or let sessions.create create one. Don't promote for an unrelated request, a background input or to relabel history.",
    ],
    inputSchema: Input,
    outputSchema: Receipt,
    examples: [
      {
        input: {
          turnId: "00000000-0000-4000-8000-000000000001",
          target: { title: "Restore keyboard focus after closing Workspace" },
        },
      },
    ],
    result: "The project todoId to reuse and the number of linked human turns.",
    async execute(input, { signal, runtime, toolCallId }) {
      const { turnId, target } = await Schema.decodeUnknownPromise(Input, {
        onExcessProperty: "error",
      })(input);
      if (!runtime.assistantEntryId) throw stale();
      const conversation = options.conversation();
      let created: string | undefined;
      try {
        return await conversation.commit(async (tx) => {
          signal.throwIfAborted();
          const live = await tx.doc(LiveDoc, conversation.id);
          const run = live.run;
          const slot = live.tools?.find((tool) => tool.callId === toolCallId);
          if (run?.inputs.length !== 1 || slot?.status !== "running" || !slot.taskId) throw stale();
          const call = await tx.task(slot.taskId);
          const generation = await tx.task(run.taskId);
          const origin = call?.input;
          if (
            call?.owner !== run.taskId ||
            call.abortRequested ||
            !generation ||
            generation.abortRequested ||
            !origin ||
            typeof origin !== "object" ||
            !("kind" in origin) ||
            origin.kind !== "model" ||
            !("assistant" in origin) ||
            String(origin.assistant) !== runtime.assistantEntryId
          )
            throw stale();
          const submission = await tx.submission(run.inputs[0]!);
          if (submission?.type !== "input" || submission.status !== "placed") throw stale();
          const entry = await tx.entry(submission.entry);
          const source = userInput(entry);
          if (
            entry?.conversationId !== conversation.id ||
            !source ||
            source.attribution?.conversationId !== conversation.id ||
            source.attribution.turnId !== turnId ||
            source.subagentReport ||
            !isTopicHumanInput(source.text, source.internal)
          )
            throw stale();
          const doc = await tx.doc(TaskAttributionDoc, conversation.id);
          const key = String(submission.entry);
          const current = doc.inputs[key];
          if (!current || current.turnId !== turnId || (doc.topic?.through ?? 0) > submission.entry)
            throw stale();
          if (
            current.corrected ||
            explicitlySelected(source) ||
            (source.taskContext && !current.contextEnded)
          )
            throw assigned();
          const active = (id: string) =>
            options.todos().some((item) => item.id === id && item.state === "open");
          const previous = current.promotion;
          if (previous) {
            if (
              current.todoId !== previous.todoId ||
              ("todoId" in target
                ? target.todoId !== previous.todoId
                : target.title !== previous.createdTitle)
            )
              throw assigned();
            if (!active(previous.todoId))
              throw new Error("The linked project to-do is no longer open.");
            return { todoId: previous.todoId, turns: previous.turns };
          }
          if (current.todoId && !("todoId" in target && target.todoId === current.todoId))
            throw assigned();

          // Find the beginning of the unassigned human run, then replay its
          // boundaries forward. Counting backward from this turn would move the
          // transcript's 12-turn splits. Reports don't advance the human count.
          const turns = [humanTurn(key, source.text, current.topicTitle, true)];
          if (!turns[0]!.newTopic) {
            let cursor;
            scan: do {
              const page = await tx.scanEntries(
                {
                  conversationId: conversation.id,
                  maxEntryId: submission.entry,
                  order: "descending",
                },
                64,
                cursor,
              );
              for (const prior of page.items) {
                if (prior.id === submission.entry) continue;
                const earlier = userInput(prior);
                if (!earlier) continue;
                if (openedTodo(earlier.internal)) break scan;
                if (earlier.subagentReport || !isTopicHumanInput(earlier.text, earlier.internal))
                  continue;
                const id = String(prior.id);
                const attribution = doc.inputs[id];
                if (attribution?.todoId) {
                  // A concurrent manual conversion or earlier round may have
                  // already tracked this discussion. Never create a second item.
                  if (!("todoId" in target && target.todoId === attribution.todoId))
                    throw new Error(
                      `This discussion reaches existing to-do ${attribution.todoId}. Keep that grouping or link to that item if it is open.`,
                    );
                  break scan;
                }
                // A protected unassigned turn still counts toward the visible
                // split, but neither it nor anything before it can be promoted.
                const eligible =
                  !!attribution &&
                  !attribution.pending &&
                  !attribution.corrected &&
                  attribution.topicTitle !== undefined &&
                  !explicitlySelected(earlier) &&
                  (!earlier.taskContext || !!attribution.contextEnded);
                const turn = humanTurn(id, earlier.text, attribution?.topicTitle, eligible);
                turns.push(turn);
                if (turn.newTopic) break scan;
              }
              signal.throwIfAborted();
              cursor = page.next;
            } while (cursor !== undefined);
          }

          turns.reverse();
          const topic = passageBoundaries(turns).at(-1)!;
          const promoted = turns.slice(
            Math.max(topic.index, turns.findLastIndex((turn) => !turn.eligible) + 1),
          );

          signal.throwIfAborted();
          // The create callback is only a local to-do list write (same lock order
          // as manual Make to-do). Once that write starts, finish this serialized
          // display commit. A retry of the create uses the original turn identity.
          const todoId =
            "todoId" in target
              ? target.todoId
              : (created = await options.create(target.title, turnId));
          if (!active(todoId)) throw new Error("Choose an open to-do from this project.");
          const todos = options.todos();
          assignTodo(
            { state: doc, todos },
            promoted.map((turn) => turn.anchor),
            todoId,
          );
          const title = todos.find((item) => item.id === todoId)!.title;
          for (const [index, turn] of promoted.entries())
            doc.inputs[turn.anchor]!.topicTitle = index === 0 ? (turn.heading ?? title) : null;
          doc.inputs[key]!.promotion = {
            todoId,
            turns: promoted.length,
            ...("title" in target ? { createdTitle: target.title } : null),
          };
          doc.topic = { through: submission.entry, todoId };
          return { todoId, turns: promoted.length };
        }, BACKGROUND_CONTEXT);
      } catch (error) {
        if (created)
          throw new Error(
            `To-do ${created} exists, but the topic link could not be confirmed. Check To-dos before retrying; reuse that to-do.`,
            { cause: error },
          );
        throw error;
      }
    },
  };
}
