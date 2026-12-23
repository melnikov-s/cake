import type { MessageTopic } from "../../contracts/cake-chats/project-chat-topic";
import type { ProjectTodo } from "../../contracts/projects/project-todos";
import {
  summarizedTopicTitle,
  UNKNOWN_TODO_TITLE,
  UNTITLED_TOPIC_TITLE,
} from "../../utils/topic-title";
import type { TaskAttributionDecision } from "../pi/runtime/task-attribution-presentation";

export type AttributedInput = {
  pending: boolean;
  todoId: string | null;
  turnId?: string;
  responseStarted?: boolean;
  contextEnded?: boolean;
  corrected?: true;
  /** Several explicit reply targets: this message can have a topic, never one of the to-dos. */
  topicOnly?: true;
  /** The label named this closed topic. Reopening it in the same turn still brings it here. */
  refusedTopic?: string;
  /** Receipt for retrying an explicit promotion of this initiating turn. */
  promotion?: { todoId: string; turns: number; createdTitle?: string };
  /** A title starts a section; null continues it. Missing on legacy inputs. */
  topicTitle?: string | null;
  /** The durable topic this message is remembered under. */
  recallTopic?: string;
};

export type ChatTopic = {
  title: string;
  startedAt: number;
  state: "active" | "resolved";
  createdRevision: number;
  revision: number;
  /** Newest entry when it was closed. Anything later is a new message. */
  closedAfter?: number;
  /** An untitled topic whose message turned out to belong to this topic or to-do. */
  mergedInto?: string;
};

export type TopicAttribution = {
  inputs: Record<string, AttributedInput>;
  topic?: { through: number; todoId: string | null };
  recallTopics?: Record<string, ChatTopic>;
  recallRevision?: number;
  /** Home of the newest filed message. The to-do title outlives the open list. */
  recallCurrent?: {
    id?: string;
    todoId?: string;
    title?: string;
    through: number;
    revision: number;
  };
  /** Messages whose reply has not usably said what they belong to. */
  unlabelled?: Record<string, { attempts: number; titleOnly?: true }>;
};

export interface TopicFiling {
  readonly state: TopicAttribution;
  readonly todos: readonly Pick<ProjectTodo, "id" | "title" | "state">[];
}

/** Exactly one of these holds for a message: an open to-do, an open topic, or a new topic. */
export type MessageHome =
  | { readonly kind: "todo"; readonly todoId: string; readonly heading?: string }
  | { readonly kind: "topic"; readonly topicId: string }
  | { readonly kind: "new"; readonly title: string | undefined; readonly refused?: string };

const ownTopicId = (key: string) => `topic-${key}`;
const nextRevision = (state: TopicAttribution) =>
  (state.recallRevision = (state.recallRevision ?? 0) + 1);

export const isOpenTodo = ({ todos }: TopicFiling, id: string) =>
  todos.some((todo) => todo.id === id && todo.state === "open");

/** Follows an untitled topic to the one it became, so an ID the model saw still works. */
export function findTopic(topics: TopicAttribution["recallTopics"], id: string) {
  const merged = topics?.[id]?.mergedInto;
  const target = merged ?? id;
  const topic = topics?.[target];
  return topic && !topic.mergedInto ? { id: target, ...topic } : undefined;
}

/** What a transcript heading needs to open or close the topic. A to-do heading has its own. */
export function messageTopic(
  topics: Readonly<TopicAttribution["recallTopics"]>,
  input: Pick<AttributedInput, "todoId" | "recallTopic"> | undefined,
): MessageTopic | undefined {
  const topic = !input?.todoId && input?.recallTopic ? findTopic(topics, input.recallTopic) : null;
  return topic ? { id: topic.id, state: topic.state } : undefined;
}

const openTopic = (state: TopicAttribution, id: string) => {
  const topic = findTopic(state.recallTopics, id);
  return topic?.state === "active" ? topic : undefined;
};

/** A topic that became this to-do keeps remembering the same subject while it is open. */
function topicOfTodo(state: TopicAttribution, todoId: string) {
  return Object.values(state.inputs)
    .filter((input) => input.todoId === todoId && input.recallTopic)
    .map((input) => openTopic(state, input.recallTopic!))
    .findLast((topic) => topic !== undefined);
}

/** The human message just before this one. Reports and automatic inputs are never filed. */
function neighbour({ inputs }: TopicAttribution, entry: number, side: "before" | "after") {
  let found: number | undefined;
  for (const key in inputs) {
    const id = Number(key);
    if (side === "before" ? id >= entry : id <= entry) continue;
    if (found === undefined || (side === "before" ? id > found : id < found)) found = id;
  }
  return found === undefined ? undefined : String(found);
}

/** The placeholder is not a title to carry over. The new topic still needs a real one. */
const carriedTitle = ({ title }: Pick<ChatTopic, "title">) =>
  title === UNTITLED_TOPIC_TITLE ? undefined : title;

function previousHome(filing: TopicFiling, entry: number): MessageHome | undefined {
  const { state, todos } = filing;
  const key = neighbour(state, entry, "before");
  const previous = key === undefined ? undefined : state.inputs[key];
  if (!previous) return;
  if (previous.todoId) {
    const tracked = topicOfTodo(state, previous.todoId);
    if (tracked) return { kind: "topic", topicId: tracked.id };
    // "Same subject, but no to-do": a finished to-do's discussion goes on as a topic.
    const title =
      todos.find((todo) => todo.id === previous.todoId)?.title ??
      (state.recallCurrent?.todoId === previous.todoId ? state.recallCurrent.title : undefined);
    const existing = Object.entries(state.recallTopics ?? {}).findLast(
      ([, topic]) => title && topic.state === "active" && topic.title === title,
    );
    return existing ? { kind: "topic", topicId: existing[0] } : { kind: "new", title };
  }
  const topic = previous.recallTopic
    ? findTopic(state.recallTopics, previous.recallTopic)
    : undefined;
  if (!topic) return;
  return topic.state === "active"
    ? { kind: "topic", topicId: topic.id }
    : { kind: "new", title: carriedTitle(topic) };
}

/** Reads the reply's label. Undefined means it does not say where the message belongs;
 * the caller must then open a separate topic rather than reuse the previous one. */
export function labelledHome(
  filing: TopicFiling,
  key: string,
  label: TaskAttributionDecision | undefined,
  message: string,
): MessageHome | undefined {
  if (!label) return;
  const { state } = filing;
  const title = summarizedTopicTitle(label.topicTitle, message);
  if (label.todoId && !state.inputs[key]?.topicOnly && isOpenTodo(filing, label.todoId))
    return {
      kind: "todo",
      todoId: label.todoId,
      ...(label.newTopic && title ? { heading: title } : null),
    };
  if (label.recallTopicId !== undefined) {
    const known =
      typeof label.recallTopicId === "string"
        ? findTopic(state.recallTopics, label.recallTopicId)
        : undefined;
    if (known?.state === "active") return { kind: "topic", topicId: known.id };
    // A closed topic never takes new messages. Its subject starts again as a new topic.
    if (known) return { kind: "new", title: title ?? carriedTitle(known), refused: known.id };
  }
  if (label.newTopic) return { kind: "new", title };
  // An unusable to-do or topic says nothing about continuing the previous message.
  if (label.todoId || label.recallTopicId !== undefined) return;
  // Already known to be a new subject; only its title can still arrive.
  if (state.unlabelled?.[key]?.titleOnly) return title ? { kind: "new", title } : undefined;
  return previousHome(filing, Number(key));
}

const sameHome = (a: AttributedInput | undefined, b: AttributedInput) =>
  a !== undefined &&
  (b.todoId ? a.todoId === b.todoId : !a.todoId && a.recallTopic === b.recallTopic);

const homeTitle = ({ state, todos }: TopicFiling, { todoId, recallTopic }: AttributedInput) =>
  (todoId
    ? todos.find((todo) => todo.id === todoId)?.title
    : recallTopic && state.recallTopics?.[recallTopic]?.title) || null;

/** A section heading only where the home changes from the previous human message. */
function setHeading(filing: TopicFiling, key: string, heading?: string) {
  const { inputs } = filing.state;
  const input = inputs[key];
  if (!input) return;
  const before = neighbour(filing.state, Number(key), "before");
  const continues = sameHome(before === undefined ? undefined : inputs[before], input);
  input.topicTitle = heading ?? (continues ? null : homeTitle(filing, input));
}

function setCurrent({ state, todos }: TopicFiling, key: string) {
  const through = Number(key);
  const previous = state.recallCurrent;
  if (previous && previous.through > through) return;
  const { todoId, recallTopic: id } = state.inputs[key]!;
  const changed = previous?.id !== id || (previous?.todoId ?? null) !== todoId;
  const title = todoId ? todos.find((todo) => todo.id === todoId)?.title : undefined;
  state.recallCurrent = {
    ...(id ? { id } : null),
    ...(todoId ? { todoId } : null),
    ...(title ? { title } : null),
    through,
    revision: changed ? nextRevision(state) : previous!.revision,
  };
  state.topic = { through, todoId };
}

function nameTopic(state: TopicAttribution, id: string, title: string) {
  const topic = state.recallTopics?.[id];
  if (!topic) return;
  // The directory announces it (again) as created, now with its title.
  topic.title = title;
  topic.createdRevision = topic.revision = nextRevision(state);
}

/** The untitled topic was only a safe place to wait. Nothing stays behind in it. */
function mergeTopic(state: TopicAttribution, id: string, mergedInto: string) {
  const topic = state.recallTopics?.[id];
  if (!topic) return;
  topic.state = "resolved";
  topic.mergedInto = mergedInto;
  topic.revision = nextRevision(state);
}

/** Remember a message whose reply has not usably said where it belongs. Two statements: a
 * Durable draft only records writes made through the object it returns. */
export function awaitLabel(
  state: TopicAttribution,
  key: string,
  waiting: NonNullable<TopicAttribution["unlabelled"]>[string],
) {
  state.unlabelled ??= {};
  state.unlabelled[key] = waiting;
}

/** Files one message. Moves it, with its follow-ups, if it was waiting in its own topic. */
export function fileMessage(filing: TopicFiling, key: string, destination: MessageHome) {
  const { state } = filing;
  const input = state.inputs[key];
  if (!input) return;
  const own = ownTopicId(key);
  const waiting = input.recallTopic === own && state.recallTopics?.[own] !== undefined;
  // Naming the topic it already waits in adds nothing: it still needs a title.
  const home: MessageHome =
    waiting && destination.kind === "topic" && destination.topicId === own
      ? { kind: "new", title: undefined }
      : destination;
  const followers = waiting
    ? Object.keys(state.inputs).filter(
        (id) => id !== key && state.inputs[id]!.recallTopic === own && !state.inputs[id]!.todoId,
      )
    : [];
  input.pending = false;
  input.todoId = home.kind === "todo" ? home.todoId : null;
  if (home.kind === "new" && home.refused) input.refusedTopic = home.refused;
  else delete input.refusedTopic;
  if (home.kind === "new") {
    if (waiting) {
      if (home.title) nameTopic(state, own, home.title);
    } else {
      const revision = nextRevision(state);
      state.recallTopics ??= {};
      state.recallTopics[own] = {
        title: home.title ?? UNTITLED_TOPIC_TITLE,
        startedAt: Number(key),
        state: "active",
        createdRevision: revision,
        revision,
      };
      input.recallTopic = own;
    }
  } else {
    const title =
      home.kind === "todo"
        ? filing.todos.find((todo) => todo.id === home.todoId)?.title
        : undefined;
    delete input.recallTopic;
    const target = home.kind === "topic" ? home.topicId : topicOfTodo(state, home.todoId)?.id;
    if (target && target !== own) input.recallTopic = target;
    if (waiting) {
      // Follow-ups said "same subject, no to-do", so they keep the topic under its title.
      if (home.kind === "todo" && followers.length)
        nameTopic(state, own, title ?? UNKNOWN_TODO_TITLE);
      else {
        const into = home.kind === "topic" ? home.topicId : home.todoId;
        for (const id of followers) state.inputs[id]!.recallTopic = into;
        mergeTopic(state, own, into);
      }
    }
  }
  if (home.kind === "new" && !home.title) {
    const attempts = state.unlabelled?.[key]?.attempts ?? 0;
    awaitLabel(state, key, { attempts, titleOnly: true });
  } else if (state.unlabelled) delete state.unlabelled[key];
  setHeading(filing, key, home.kind === "todo" ? home.heading : undefined);
  // Moving a waiting message can join it to, or part it from, the one after it.
  const next = waiting ? neighbour(state, Number(key), "after") : undefined;
  const following = next === undefined ? undefined : state.inputs[next];
  // A heading of its own ("Toolbar height" inside a to-do) is not derived from its home.
  const derived = following?.topicTitle === null || following?.topicTitle === UNTITLED_TOPIC_TITLE;
  if (next && following && (derived || following.topicTitle === homeTitle(filing, following)))
    setHeading(filing, next);
  const current = state.recallCurrent;
  setCurrent(
    filing,
    waiting && current && current.through > Number(key) ? String(current.through) : key,
  );
}

/** A follow-up's label can supply the title its topic was still missing. */
export function nameFromFollowUp(
  filing: TopicFiling,
  key: string,
  label: TaskAttributionDecision,
  message: string,
) {
  const { recallTopic } = filing.state.inputs[key]!;
  const title = summarizedTopicTitle(label.topicTitle, message);
  if (!recallTopic || !title || recallTopic === ownTopicId(key)) return;
  if (filing.state.recallTopics?.[recallTopic]?.title !== UNTITLED_TOPIC_TITLE) return;
  fileMessage(filing, recallTopic.slice("topic-".length), { kind: "new", title });
}

/** No usable label: a separate topic, so neither this message nor a follow-up can fall into
 * the previous one. It stays listed for naming, and a later label can still move it. */
export function fileUnlabelled(filing: TopicFiling, key: string) {
  const attempts = filing.state.unlabelled?.[key]?.attempts ?? 0;
  fileMessage(filing, key, { kind: "new", title: undefined });
  awaitLabel(filing.state, key, { attempts });
}

export const isFiled = (input: AttributedInput | undefined) =>
  Boolean(input && (input.todoId || input.recallTopic));

/** An explicit action linked these messages to a to-do. */
export function assignTodo(filing: TopicFiling, keys: readonly string[], todoId: string) {
  const { state, todos } = filing;
  for (const key of keys) {
    const input = state.inputs[key];
    if (!input) continue;
    input.pending = false;
    input.todoId = todoId;
    if (state.unlabelled) delete state.unlabelled[key];
  }
  for (const own of keys.map(ownTopicId)) {
    if (findTopic(state.recallTopics, own)?.title !== UNTITLED_TOPIC_TITLE) continue;
    const members = Object.values(state.inputs).filter((input) => input.recallTopic === own);
    if (members.some((input) => !input.todoId))
      nameTopic(state, own, todos.find((todo) => todo.id === todoId)?.title ?? UNKNOWN_TODO_TITLE);
    else {
      for (const input of members) delete input.recallTopic;
      mergeTopic(state, own, todoId);
    }
  }
  for (const key of keys) {
    const heading = state.inputs[key]?.topicTitle;
    if (heading === undefined || heading === UNTITLED_TOPIC_TITLE) setHeading(filing, key);
  }
  // A tool can link the newest message before its reply says anything.
  const newest = Math.max(...keys.map(Number));
  if (newest >= Math.max(state.recallCurrent?.through ?? 0, state.topic?.through ?? 0))
    setCurrent(filing, String(newest));
}

/** The to-do grouping was removed by hand. The message keeps its topic, if it has one. */
export function unassignTodo(filing: TopicFiling, key: string) {
  const input = filing.state.inputs[key];
  if (!input) return;
  input.todoId = null;
  if (filing.state.recallCurrent?.through === Number(key)) setCurrent(filing, key);
}

/** A message about to close the topic it continues belongs there. Its label comes too late:
 * by then "same subject" would name a closed topic and open a new one. */
export function fileBeforeClosing(filing: TopicFiling, key: string, topicId: string) {
  if (!filing.state.unlabelled?.[key]) return;
  const home = previousHome(filing, Number(key));
  if (home?.kind === "topic" && home.topicId === topicId) fileMessage(filing, key, home);
}

/** The user reopened the topic this message's label had named while it was closed. */
export function fileAfterReopening(filing: TopicFiling, key: string, topicId: string) {
  if (filing.state.inputs[key]?.refusedTopic === topicId)
    fileMessage(filing, key, { kind: "topic", topicId });
}

/** An explicit link may still add an older original to a closed topic, never a message sent
 * since. Topics closed before that was recorded count from their last message. */
export function sentAfterClosing(
  {
    inputs,
    recallTopics,
  }: Pick<TopicAttribution, "recallTopics"> & {
    readonly inputs: Readonly<Record<string, Pick<AttributedInput, "recallTopic">>>;
  },
  topicId: string,
  entry: number,
) {
  const topic = recallTopics?.[topicId];
  if (topic?.state !== "resolved") return false;
  const members = Object.keys(inputs).filter((key) => inputs[key]?.recallTopic === topicId);
  return entry > (topic.closedAfter ?? Math.max(topic.startedAt, ...members.map(Number)));
}

export function setTopicState(
  state: TopicAttribution,
  id: string,
  next: ChatTopic["state"],
  latestEntry: number,
) {
  const known = findTopic(state.recallTopics, id);
  const topic = known && state.recallTopics?.[known.id];
  if (!known || !topic) throw new Error("Unknown chat topic; use topics_list.");
  if (topic.state !== next) {
    topic.state = next;
    topic.revision = nextRevision(state);
    if (next === "resolved") topic.closedAfter = latestEntry;
    else delete topic.closedAfter;
  }
  return { id: known.id, title: topic.title, startedAt: topic.startedAt, state: topic.state };
}
