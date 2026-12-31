import { Schema, Struct } from "effect";
import { ChatSubjectId, isChatTopicId } from "../cake-chats/project-chat-topic";
import type { SessionLanding } from "../worktrees/session-landing";
import {
  attentionTodos,
  ProjectTodo,
  projectTodoCategory,
  projectTodoSessionIds,
  type ProjectTodos,
} from "./project-todos";

const line = Schema.String.check(
  Schema.isTrimmed(),
  Schema.isMinLength(1),
  Schema.isMaxLength(240),
);

/** A to-do worth finishing next, with why and what to do about it. */
const TodoRecommendation = Schema.Struct({
  id: ProjectTodo.fields.id,
  reason: line.annotate({
    description: "Why this one is worth doing next, in one short sentence.",
  }),
  nextStep: line.annotate({
    description: "The one thing the user can do or say next. Not work for an agent.",
  }),
});
interface TodoRecommendation extends Schema.Schema.Type<typeof TodoRecommendation> {}

const uniqueIds = Schema.makeFilter(
  (items: readonly { readonly id: string }[]) =>
    new Set(items.map(({ id }) => id)).size === items.length,
  { expected: "each to-do once" },
);

export const RANKING_LIMIT = 10;
/** A brief handoff, not a copy of the exchange. Expiry follows the conversation, not the ranking. */
export const DISCUSSION_AGE_MS = 48 * 60 * 60 * 1000;
const DISCUSSION_LIMIT = 5;
const discussion = Schema.Struct({
  subjectId: ChatSubjectId,
  reason: line,
  nextStep: line,
});
const InterruptedDiscussion = Schema.Struct({
  ...discussion.fields,
  title: ProjectTodo.fields.title,
  at: Schema.Int,
  revision: Schema.optionalKey(ProjectTodo.fields.revision),
});
export interface InterruptedDiscussion extends Schema.Schema.Type<typeof InterruptedDiscussion> {}
const priority = Schema.optionalKey(Schema.Boolean).annotate({
  description: "The user explicitly put this ahead of other work.",
});
const TodoRanking = Schema.Array(
  Schema.Struct({
    ...TodoRecommendation.fields,
    priority,
    bringBack: Schema.optionalKey(Schema.Boolean).annotate({
      description:
        "Only if the user asked for this to-do again after skipping it: it leaves the end and its skips are forgotten.",
    }),
  }),
).check(Schema.isMinLength(1), Schema.isMaxLength(RANKING_LIMIT), uniqueIds);

/** What the agent of a Project Chat passes to change the order, or to read it. */
export const TodoRecommendInput = Schema.Struct({
  resume: Schema.optionalKey(discussion).annotate({
    description:
      "Recent topic or to-do interrupted by a change of subject. Give the last agreement and the next decision.",
  }),
  dismiss: Schema.optionalKey(Schema.Struct({ subjectId: ChatSubjectId })).annotate({
    description: "Withdraw a resume suggestion that no longer applies.",
  }),
  items: Schema.optionalKey(TodoRanking).annotate({
    description: "To-dos, best first. Pass {} to only read the order.",
  }),
  replace: Schema.optionalKey(Schema.Boolean).annotate({
    description: "Drop the rest of the current order instead of putting these before it.",
  }),
}).check(
  Schema.makeFilter(({ items, replace }) => !replace || items !== undefined, {
    expected: "items to replace the order with",
  }),
);
export interface TodoRecommendInput extends Schema.Schema.Type<typeof TodoRecommendInput> {}

/** What that agent reads: the subjects in the order in which the user gets them. */
export const TodoRecommendationOrder = Schema.Struct({
  shown: Schema.NullOr(ChatSubjectId),
  order: Schema.Array(
    Schema.Struct({
      ...TodoRecommendation.fields,
      id: ChatSubjectId,
      title: ProjectTodo.fields.title,
      from: Schema.Literals(["you", "outdated", "rule", "discussion"]),
      /** When Latest update was last written. */
      updatedAt: Schema.optionalKey(Schema.String),
      /** Linked sessions that did something since then, or are resolved. Left out if there are none. */
      mayBeOld: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            sessionId: Schema.String,
            lastActiveAt: Schema.String,
            resolved: Schema.Boolean,
          }),
        ),
      ),
    }),
  ),
  more: Schema.Int,
  /** Ranked, but still at the end, because the user skipped them. Left out if there are none. */
  skippedByUser: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: ChatSubjectId, title: ProjectTodo.fields.title })),
  ),
});
export interface TodoRecommendationOrder extends Schema.Schema.Type<
  typeof TodoRecommendationOrder
> {}

/**
 * What is saved about a project's recommendations. The one to show is never saved: every window
 * and the backend derive it with `recommendedNext`, so that it can't outlive the to-do.
 */
export const TodoRecommendations = Schema.Struct({
  discussions: Schema.optionalKey(
    Schema.Array(InterruptedDiscussion).check(Schema.isMaxLength(DISCUSSION_LIMIT)),
  ),
  /** While discussing a resumed to-do, don't offer it again as ordinary backlog. */
  resumed: Schema.optionalKey(ProjectTodo.fields.id),
  /** Best first, as the chat's agent chose. */
  ranked: Schema.Array(
    Schema.Struct({
      ...TodoRecommendation.fields,
      priority,
      /** The to-do's revision that the agent judged. Once it has another one, or if this is missing,
       * the entry is outdated: it keeps its place, but its reason and next step are never shown. */
      revision: Schema.optionalKey(ProjectTodo.fields.revision),
    }),
  ).check(uniqueIds),
  /** Skipped, kept or discussed, the longest ago first. These come after every other to-do. */
  later: Schema.Array(ChatSubjectId).check(Schema.isUnique()),
  /** How often the user skipped a to-do since they last kept or discussed it. */
  skips: Schema.Record(Schema.String, Schema.Int.check(Schema.isGreaterThan(0))),
});
export interface TodoRecommendations extends Schema.Schema.Type<typeof TodoRecommendations> {}
export const emptyTodoRecommendations = (): TodoRecommendations => ({
  ranked: [],
  later: [],
  skips: {},
});

/** After this many skips the user is asked whether to close the to-do, once its turn comes again. */
const SKIPS_BEFORE_ASKING = 2;

/** What the sessions and subagents that to-dos link do now. */
export interface LinkedWork {
  /** The IDs of those at work. */
  readonly working: ReadonlySet<string>;
  /** Of sessions with finished work that is not merged, by session ID. */
  readonly landings: ReadonlyMap<string, SessionLanding>;
}

/** A to-do the user could act on now. */
const canRecommend = (item: ProjectTodo, { working }: LinkedWork) =>
  projectTodoCategory(item) === "active" &&
  !item.associations.some(
    (link) =>
      (link.kind === "session" && working.has(link.sessionId)) ||
      (link.kind === "subagent" && working.has(link.handleId)),
  );

/** Cake recorded the end of all linked work, and nothing says that more is to come. */
function awaitsReview(item: ProjectTodo) {
  const sessions = projectTodoSessionIds(item);
  return (
    sessions.length > 0 &&
    sessions.every((id) => item.completionReviews?.[id] !== undefined) &&
    !item.remainingWork &&
    !item.heldOpen
  );
}

const landingsOf = (item: ProjectTodo, { landings }: LinkedWork) =>
  projectTodoSessionIds(item).flatMap((id) => landings.get(id) ?? []);

/** Finished work that does not land by itself, so it is the user's turn. */
const stuckLanding = (item: ProjectTodo, work: LinkedWork) =>
  landingsOf(item, work).find(({ state }) => state !== "underway");

function landingAdvice({ state, problem }: SessionLanding) {
  switch (state) {
    case "waits-for-start":
      return {
        reason: "Its finished work waits in the merge queue, and no batch starts by itself.",
        nextStep: "Start a batch in the merge queue.",
      };
    case "stopped":
      return {
        reason: problem
          ? `Its finished work waits, because the merge queue stopped: ${problem}.`
          : "Its finished work waits, because its merge batch was stopped.",
        nextStep: problem
          ? "Look at the merge queue, then say how to go on."
          : "Start a batch in the merge queue when it can go on.",
      };
    case "failed":
      return {
        reason: "Its finished work could not be merged.",
        nextStep: "Ask what went wrong, then say how to go on.",
      };
    case "unresolved":
      return {
        reason: "Its work is merged, but its session is still open.",
        nextStep: "Check the result, then close it or say what is missing.",
      };
    default:
      return {
        reason: "Its finished work is not merged, and Cake does not merge it by itself.",
        nextStep: "Merge it, or say what is missing.",
      };
  }
}

/** States only what Cake knows. It judges nothing. */
function byRule(item: ProjectTodo, work: LinkedWork) {
  const landing = stuckLanding(item, work);
  if (landing) {
    const { reason, nextStep } = landingAdvice(landing);
    return { reason: reason.slice(0, 240).trim(), nextStep };
  }
  if (awaitsReview(item))
    return {
      reason: "Its linked work has ended.",
      nextStep: "Check the result, then close it or say what is missing.",
    };
  const nextStep = item.remainingWork
    ? `Still to do: ${item.remainingWork}`.slice(0, 240).trim()
    : "Start it, or close it if it is no longer needed.";
  const created = Date.parse(item.createdAt ?? "");
  // Only to-dos from before Cake recorded dates have none.
  if (!Number.isFinite(created)) return { reason: "One of the oldest open to-dos.", nextStep };
  return {
    reason: `Open since ${new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(created)}.`,
    reasonVisibleAt: created + 24 * 60 * 60_000,
    nextStep,
  };
}

/** Work that ended and waits for the user, then the oldest. Items without a date are older than any
 * with one, and the list keeps the order in which they were added. */
const orderByRule = (items: readonly ProjectTodo[], work: LinkedWork) =>
  items
    .map((item) => ({
      item,
      review: stuckLanding(item, work) || awaitsReview(item) ? 0 : 1,
      created: item.createdAt ?? "",
    }))
    .toSorted(
      (left, right) =>
        left.review - right.review ||
        (left.created < right.created ? -1 : left.created > right.created ? 1 : 0),
    )
    .map(({ item }) => item);

export interface RecommendedTodo extends TodoRecommendation {
  readonly item: ProjectTodo;
  readonly skips: number;
  /** The composer waits until this time to show the automatic opening date. */
  readonly reasonVisibleAt?: number;
  /** Whose reason and next step these are. Those of an outdated entry are the rule's. */
  readonly from: Exclude<TodoRecommendationOrder["order"][number]["from"], "discussion">;
}

/**
 * Every to-do the user could act on, the one to show first: the ranked ones, then those that only
 * the rule knows, then those put off. While Cake lands finished work of a to-do, only the reason of
 * the chat's agent can recommend it.
 */
export function recommendTodos(
  items: readonly ProjectTodo[],
  saved: TodoRecommendations,
  work: LinkedWork,
): readonly RecommendedTodo[] {
  const ranked = new Map(saved.ranked.map((entry, index) => [entry.id, { entry, index }]));
  const later = new Map(saved.later.map((id, index) => [id, index]));
  const judged = (item: ProjectTodo) => ranked.get(item.id)?.entry.revision === item.revision;
  return orderByRule(
    items.filter(
      (item) =>
        canRecommend(item, work) &&
        (judged(item) || !landingsOf(item, work).some(({ state }) => state === "underway")),
    ),
    work,
  )
    .map((item) => {
      const entry = ranked.get(item.id)?.entry;
      const current = judged(item);
      const advice =
        entry && current ? { reason: entry.reason, nextStep: entry.nextStep } : byRule(item, work);
      const from: RecommendedTodo["from"] = !entry ? "rule" : current ? "you" : "outdated";
      return { id: item.id, ...advice, item, skips: saved.skips[item.id] ?? 0, from };
    })
    .toSorted(
      (left, right) =>
        (later.get(left.id) ?? -1) - (later.get(right.id) ?? -1) ||
        (ranked.get(left.id)?.index ?? items.length) -
          (ranked.get(right.id)?.index ?? items.length),
    );
}

export type Suggestion =
  | RecommendedTodo
  | (TodoRecommendation & {
      readonly item: ProjectTodo | Pick<ProjectTodo, "title" | "id">;
      readonly from: "discussion";
      readonly skips: number;
    });

/** A discussion and its underlying to-do occupy one place. A user skip always wins. */
export function suggestions(
  items: readonly ProjectTodo[],
  saved: TodoRecommendations,
  work: LinkedWork,
  now: number,
): readonly Suggestion[] {
  const todos = recommendTodos(items, saved, work).filter(({ id }) => id !== saved.resumed);
  if (!saved.discussions?.length) return todos;
  const byId = new Map(todos.map((todo) => [todo.id, todo]));
  const discussions = saved.discussions.flatMap(
    ({ subjectId: id, at, revision, title, reason, nextStep }): Suggestion[] => {
      if (now - at >= DISCUSSION_AGE_MS || now < at) return [];
      const todo = byId.get(id);
      if (!isChatTopicId(id) && (!todo || todo.item.revision !== revision)) return [];
      return [
        {
          id,
          item: todo?.item ?? { id, title },
          reason,
          nextStep,
          from: "discussion",
          skips: saved.skips[id] ?? 0,
        },
      ];
    },
  );
  if (!discussions.length) return todos;
  const ids = new Set(discussions.map(({ id }) => id));
  const priorities = new Set(
    saved.ranked.filter((entry) => entry.priority).map((entry) => entry.id),
  );
  const later = new Map(saved.later.map((id, i) => [id, i]));
  return [...discussions, ...todos.filter(({ id }) => !ids.has(id))].toSorted(
    (a, b) =>
      (later.get(a.id) ?? -1) - (later.get(b.id) ?? -1) ||
      Number(priorities.has(b.id)) - Number(priorities.has(a.id)),
  );
}

/** Discard topic skip history with its suggestion, never the skip history of a to-do. */
export function withDiscussions(
  saved: TodoRecommendations,
  discussions: readonly InterruptedDiscussion[],
): TodoRecommendations {
  const kept = discussions.slice(0, DISCUSSION_LIMIT);
  const ids = new Set(kept.map((entry) => entry.subjectId));
  const gone = saved.later.filter((id) => isChatTopicId(id) && !ids.has(id));
  return {
    ...Struct.omit(saved, ["discussions"]),
    ...(kept.length ? { discussions: kept } : null),
    later: saved.later.filter((id) => !gone.includes(id)),
    skips: Struct.omit(saved.skips, gone),
  };
}

export type RecommendedNext = Suggestion & {
  /** Its turn came again after enough skips, so the user is asked whether to close it. */
  readonly asksToClose: boolean;
  /** Another suggestion would take its place. */
  readonly canSkip: boolean;
};

/**
 * The one suggestion to show above the message box. The user gets one path to take, so there is none
 * while a to-do needs attention. `inChat` has what the chat is about already: its current subject,
 * those whose discussion is queued or running and those a reply is creating. They keep their place,
 * without changing the saved order.
 */
export const recommendedNext = (
  items: readonly ProjectTodo[],
  saved: TodoRecommendations,
  work: LinkedWork,
  inChat: ReadonlySet<string>,
  now = Date.now(),
): RecommendedNext | undefined => {
  if (attentionTodos(items).length) return undefined;
  const [next, ...others] = suggestions(items, saved, work, now).filter(
    ({ id }) => !inChat.has(id),
  );
  return (
    next && {
      ...next,
      asksToClose: !isChatTopicId(next.id) && next.skips >= SKIPS_BEFORE_ASKING,
      canSkip: others.length > 0,
    }
  );
};

/** Moves a to-do behind all others. */
const putOff = (saved: TodoRecommendations, id: string): TodoRecommendations => ({
  ...saved,
  later: [...saved.later.filter((other) => other !== id), id],
});

export function skipTodo(saved: TodoRecommendations, id: string): TodoRecommendations {
  return { ...putOff(saved, id), skips: { ...saved.skips, [id]: (saved.skips[id] ?? 0) + 1 } };
}

/** The user chose to keep it or discussed it. It goes last, but no longer counts as skipped: the
 * chat's agent can rank it first, and it takes as many skips again before the user is asked. */
export function keepTodo(saved: TodoRecommendations, id: string): TodoRecommendations {
  return { ...putOff(saved, id), skips: Struct.omit(saved.skips, [id]) };
}

/** The user put it off by a skip, so only they can bring it forward. */
export const isSkipped = ({ later, skips }: TodoRecommendations, id: string) =>
  later.includes(id) && skips[id] !== undefined;

/** What the chat's agent puts first is shown again, also if the user had kept or discussed it. A
 * skipped one stays at the end with its new reason, unless the user asked to bring it back. */
export function putFirst(
  saved: TodoRecommendations,
  items: TodoRecommendations["ranked"],
  {
    replace = false,
    bringBack = [],
  }: { readonly replace?: boolean | undefined; readonly bringBack?: readonly string[] } = {},
): TodoRecommendations {
  const ids = new Set(items.map(({ id }) => id));
  const kept = { ...saved, skips: Struct.omit(saved.skips, bringBack) };
  return {
    ...kept,
    ranked: [...items, ...(replace ? [] : saved.ranked.filter(({ id }) => !ids.has(id)))],
    later: saved.later.filter((id) => !ids.has(id) || isSkipped(kept, id)),
  };
}

/** Drops what is saved about to-dos that are done or gone, so that a reopened one starts anew. A
 * snoozed one keeps its skips, but not a reason from before the snooze. */
export function forgetClosed(
  saved: TodoRecommendations,
  { items }: Pick<ProjectTodos, "items">,
): TodoRecommendations {
  const open = new Map(
    items.flatMap((item) => (item.state === "open" ? [[item.id, item] as const] : [])),
  );
  const ranked = saved.ranked.filter(({ id }) => open.has(id) && !open.get(id)?.snoozedUntil);
  const remains = (id: string) => isChatTopicId(id) || open.has(id);
  const later = saved.later.filter(remains);
  const skips = Object.entries(saved.skips).filter(([id]) => remains(id));
  const discussions = saved.discussions?.filter(({ subjectId, revision }) => {
    const todo = open.get(subjectId);
    return isChatTopicId(subjectId) || (todo && !todo.snoozedUntil && todo.revision === revision);
  });
  if (
    discussions?.length === saved.discussions?.length &&
    ranked.length === saved.ranked.length &&
    later.length === saved.later.length &&
    skips.length === Object.keys(saved.skips).length
  )
    return saved;
  return {
    ...saved,
    ...(discussions ? { discussions } : null),
    ranked,
    later,
    skips: Object.fromEntries(skips),
  };
}
