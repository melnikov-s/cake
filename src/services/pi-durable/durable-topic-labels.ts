import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import {
  LiveDoc,
  type Conversation,
  type EntryId,
  type Harness,
  type Storage,
} from "@earendil-works/pi-durable";
import type { TopicLabelAnswer, TopicLabelRequest } from "../../contracts/cake-chats/topic-label";
import type { ProjectTodo } from "../../contracts/projects/project-todos";
import { summarizedTopicTitle, UNTITLED_TOPIC_TITLE } from "../../utils/topic-title";
import { textFromContent } from "../pi/runtime/tool-projection";
import { topicDialogue } from "../pi/runtime/topic-dialogue";
import { durableInputPresentation, durableQueuedDisplayText } from "./durable-input-presentation";
import { TaskAttributionDoc } from "./durable-task-attribution";
import {
  fileMessage,
  fileUnlabelled,
  findTopic,
  isFiled,
  isOpenTodo,
  type MessageHome,
  type TopicAttribution,
} from "./durable-topic-filing";

/** One small model request. Rejects when no model could answer. */
export type LabelTopic = (
  request: TopicLabelRequest,
  signal: AbortSignal,
) => Promise<TopicLabelAnswer>;

const maximumAttempts = 3;
const maximumSubjects = 80;
/** SAFETY: attribution keys are Pi entry IDs recorded at admission. */
const entryId = (key: string) => Number(key) as EntryId;

async function readMessage(root: Conversation, key: string) {
  const id = entryId(key);
  const page = await root.entries(
    { minEntryId: id, maxEntryId: id },
    1,
    undefined,
    BACKGROUND_CONTEXT,
  );
  const message = page.items[0]?.model?.find((part) => part.role === "user");
  if (!message) return;
  const input = durableInputPresentation(textFromContent(message.content));
  return {
    text: durableQueuedDisplayText(message.content),
    attachments: [
      ...input.files.flatMap((file) => ("name" in file ? [file.name] : [])),
      ...input.imageNames,
    ],
  };
}
const describe = ({ text, attachments }: NonNullable<Awaited<ReturnType<typeof readMessage>>>) => ({
  message: text,
  attachments,
});

async function readReply(root: Conversation, key: string) {
  const minEntryId = entryId(String(Number(key) + 1));
  const page = await root.entries(
    { order: "ascending", minEntryId },
    64,
    undefined,
    BACKGROUND_CONTEXT,
  );
  for (const entry of page.items) {
    if (entry.kind === "pi.user") return "";
    const message = entry.kind === "pi.assistant" ? entry.model?.[0] : undefined;
    const text = message && topicDialogue(message);
    if (text) return text;
  }
  return "";
}

/** Revalidate against what is open now. An answer naming anything else opens a new topic. */
function answeredHome(
  state: TopicAttribution,
  todos: readonly ProjectTodo[],
  { subjectId, title: proposed }: TopicLabelAnswer,
  titleOnly: boolean,
  message: string,
): MessageHome | undefined {
  if (subjectId && !titleOnly) {
    if (isOpenTodo({ state, todos }, subjectId)) return { kind: "todo", todoId: subjectId };
    const topic = findTopic(state.recallTopics, subjectId);
    if (topic?.state === "active") return { kind: "topic", topicId: topic.id };
  }
  const title = summarizedTopicTitle(proposed, message);
  return title ? { kind: "new", title } : undefined;
}

/** Make to-do on an untitled discussion: the user asked for it, so it gets a real title now. */
export async function nameDiscussion(
  root: Conversation,
  key: string,
  label: LabelTopic,
  signal: AbortSignal,
) {
  const message = await readMessage(root, key);
  if (!message) throw new Error("This discussion is no longer available.");
  const { title } = await label(
    { ...describe(message), reply: await readReply(root, key), subjects: [] },
    signal,
  );
  const named = summarizedTopicTitle(title, message.text);
  if (!named) throw new Error("Could not name this discussion. Try again.");
  return named;
}

/**
 * Names messages whose reply left out a usable label, after that reply has ended. Until then
 * each waits in its own open topic, so nothing here can delay a reply or change where a
 * follow-up went. Messages with a normal label never reach the model call.
 */
export function observeUnlabelledTopics(options: {
  harness: Harness;
  root: Conversation;
  storage: Storage;
  todos(): readonly ProjectTodo[];
  label?: LabelTopic;
  onReport(error: unknown): void;
}) {
  const { harness, root, storage } = options;
  const closing = new AbortController();
  const context = withAbortSignal(closing.signal, BACKGROUND_CONTEXT);
  // Closing the chat never waits for a model.
  const closed = new Promise<never>((_, reject) => {
    closing.signal.addEventListener("abort", () => reject(closing.signal.reason), { once: true });
  });
  closed.catch(() => undefined);
  let work = Promise.resolve();
  let scheduled = false;

  const answering = async () => {
    const live = await harness.snapshot(LiveDoc, root.id, context);
    const submissions = await Promise.all(
      (live?.run?.inputs ?? []).map((id) => storage.submission(id, context)),
    );
    return new Set(
      submissions.flatMap((item) =>
        item?.type === "input" && item.entry ? [String(item.entry)] : [],
      ),
    );
  };

  const nameMessage = async (key: string, label: LabelTopic) => {
    const message = await readMessage(root, key);
    const doc = await harness.snapshot(TaskAttributionDoc, root.id, context);
    const waiting = doc?.unlabelled?.[key];
    if (!message || !doc || !waiting) return;
    const own = `topic-${key}`;
    const previousKey = Object.keys(doc.inputs).findLast((id) => Number(id) < Number(key));
    const previous = previousKey && (await readMessage(root, previousKey));
    const before = previousKey ? doc.inputs[previousKey] : undefined;
    const topics = Object.entries(doc.recallTopics ?? {})
      .filter(
        ([id, topic]) =>
          id !== own &&
          topic.state === "active" &&
          (topic.title !== UNTITLED_TOPIC_TITLE || id === before?.recallTopic),
      )
      .sort(([, a], [, b]) => b.revision - a.revision);
    const subjects = waiting.titleOnly
      ? []
      : [
          ...topics
            .slice(0, maximumSubjects)
            .map(([id, { title }]) => ({ id, kind: "topic" as const, title })),
          ...(doc.inputs[key]?.topicOnly ? [] : options.todos())
            .filter((todo) => todo.state === "open" && !todo.snoozedUntil)
            .slice(0, maximumSubjects)
            .map(({ id, title }) => ({ id, kind: "to-do" as const, title })),
        ];
    const subjectId = before?.todoId ?? before?.recallTopic;
    const request = {
      ...describe(message),
      reply: await readReply(root, key),
      ...(previous && !waiting.titleOnly
        ? { previous: { message: previous.text, ...(subjectId ? { subjectId } : null) } }
        : null),
      subjects,
    };
    const answer = await Promise.race([label(request, closing.signal), closed]).catch(() => {
      closing.signal.throwIfAborted();
      // The call logs its own failure. An untitled topic is not a problem to show in the chat.
      return undefined;
    });
    await root.commit(async (tx) => {
      const state = await tx.doc(TaskAttributionDoc, root.id);
      const current = state.unlabelled?.[key];
      // A later label, an explicit to-do or a correction got there first.
      if (!current || state.inputs[key]?.corrected) return;
      const todos = options.todos();
      const home =
        answer && answeredHome(state, todos, answer, Boolean(current.titleOnly), message.text);
      if (home) fileMessage({ state, todos }, key, home);
      else if (current.attempts + 1 < maximumAttempts) current.attempts += 1;
      // It stays an open, untitled topic. A follow-up's label can still name it.
      else delete state.unlabelled![key];
    }, context);
  };

  const drain = async () => {
    const doc = await harness.snapshot(TaskAttributionDoc, root.id, context);
    if (!Object.keys(doc?.unlabelled ?? {}).length) return;
    const active = await answering();
    const ended = (state: Pick<TopicAttribution, "unlabelled">) =>
      Object.keys(state.unlabelled ?? {}).filter((key) => !active.has(key));
    // A reply stopped before any text has not placed its message yet.
    const waiting = await root.commit(async (tx) => {
      const state = await tx.doc(TaskAttributionDoc, root.id);
      const keys = ended(state);
      for (const key of keys)
        if (!isFiled(state.inputs[key])) fileUnlabelled({ state, todos: options.todos() }, key);
      return keys;
    }, context);
    if (!options.label) return;
    // In order: a message may continue the one before it, which needs its title first.
    for (const key of waiting) await nameMessage(key, options.label);
  };

  const schedule = () => {
    if (scheduled || closing.signal.aborted) return;
    scheduled = true;
    work = work
      .then(() => {
        scheduled = false;
        return drain();
      })
      .catch((error: unknown) => {
        if (!closing.signal.aborted) options.onReport(error);
      });
  };
  let running = false;
  const commits = harness.observeCommits({
    advance({ changes }) {
      for (const change of changes) {
        if (
          change.type !== "document" ||
          change.kind !== "change" ||
          change.record.kind !== "pi.live" ||
          change.conversationId !== root.id
        )
          continue;
        for (const op of change.ops) {
          // Streamed text changes other fields. A run can end by giving way to the next one.
          if (op[0] !== "r" && (op[1][0] !== "run" || op[1].length !== 1)) continue;
          const started = op[0] === "s";
          if (running || !started) schedule();
          running = started;
        }
      }
    },
    end() {},
  });
  // Finish what an earlier process could not.
  schedule();
  return {
    async close() {
      commits.detach();
      closing.abort();
      await work;
    },
  };
}
