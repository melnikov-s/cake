import { Schema, Struct } from "effect";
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
export const TodoRecommendation = Schema.Struct({
  id: ProjectTodo.fields.id,
  reason: line.annotate({
    description: "Why this one is worth doing next, in one short sentence.",
  }),
  nextStep: line.annotate({ description: "The one concrete action to take next." }),
});
export interface TodoRecommendation extends Schema.Schema.Type<typeof TodoRecommendation> {}

const uniqueIds = Schema.makeFilter(
  (items: readonly { readonly id: string }[]) =>
    new Set(items.map(({ id }) => id)).size === items.length,
  { expected: "each to-do once" },
);

export const RANKING_LIMIT = 10;
const TodoRanking = Schema.Array(TodoRecommendation).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(RANKING_LIMIT),
  uniqueIds,
);

/** What the agent of a Project Chat passes to change the order. */
export const TodoRecommendInput = Schema.Struct({
  items: TodoRanking.annotate({ description: "Best first." }),
  replace: Schema.optionalKey(Schema.Boolean).annotate({
    description: "Drop the rest of the current order instead of putting these before it.",
  }),
});
export interface TodoRecommendInput extends Schema.Schema.Type<typeof TodoRecommendInput> {}

/**
 * What is saved about a project's recommendations. The one to show is never saved: every window
 * and the backend derive it with `recommendedNext`, so that it can't outlive the to-do.
 */
export const TodoRecommendations = Schema.Struct({
  /** Best first. What the chat's agent chose stays before what the ranking agent found. */
  ranked: Schema.Array(
    Schema.Struct({
      ...TodoRecommendation.fields,
      byChat: Schema.optionalKey(Schema.Boolean),
    }),
  ).check(uniqueIds),
  /** Skipped, kept or opened, the longest ago first. These come after every other to-do. */
  later: Schema.Array(ProjectTodo.fields.id).check(Schema.isUnique()),
  /** How often the user skipped a to-do since they last chose to keep it. */
  skips: Schema.Record(Schema.String, Schema.Int.check(Schema.isGreaterThan(0))),
  /** The ranking agent's last run, successful or not: when it started, and how many ranked to-dos
   * there were to show after it. */
  ranking: Schema.optionalKey(
    Schema.Struct({ at: Schema.String, left: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) }),
  ),
});
export interface TodoRecommendations extends Schema.Schema.Type<typeof TodoRecommendations> {}
export const emptyTodoRecommendations = (): TodoRecommendations => ({
  ranked: [],
  later: [],
  skips: {},
});

/** After this many skips the user is asked whether to close the to-do. */
export const SKIPS_BEFORE_ASKING = 2;

/** A to-do the user could act on now. `working` has the IDs of sessions and subagents at work. */
export const canRecommend = (item: ProjectTodo, working: ReadonlySet<string>) =>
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

function byRule(item: ProjectTodo): TodoRecommendation {
  if (awaitsReview(item))
    return {
      id: item.id,
      reason: "Its linked work has ended.",
      nextStep: "Check the result, then close it or say what is missing.",
    };
  const created = Date.parse(item.createdAt ?? "");
  return {
    id: item.id,
    // Only to-dos from before Cake recorded dates have none.
    reason: Number.isFinite(created)
      ? `Open since ${new Intl.DateTimeFormat("en-US", { dateStyle: "medium" }).format(created)}.`
      : "One of the oldest open to-dos.",
    nextStep:
      item.remainingWork?.slice(0, 240).trim() ||
      "Decide whether to start it, keep it for later or close it.",
  };
}

/** Work that ended and waits for a check, then the oldest. Items without a date are older than any
 * with one, and the list keeps the order in which they were added. */
export const orderByRule = (items: readonly ProjectTodo[]) =>
  items
    .map((item) => ({ item, review: awaitsReview(item) ? 0 : 1, created: item.createdAt ?? "" }))
    .toSorted(
      (left, right) =>
        left.review - right.review ||
        (left.created < right.created ? -1 : left.created > right.created ? 1 : 0),
    )
    .map(({ item }) => item);

export interface RecommendedTodo extends TodoRecommendation {
  readonly item: ProjectTodo;
  readonly skips: number;
}

/**
 * Every to-do the user could act on, the one to show first: one they skipped too often, then the
 * ranked ones, then those that only the rule knows, then those put off.
 */
export function recommendTodos(
  items: readonly ProjectTodo[],
  saved: TodoRecommendations,
  working: ReadonlySet<string>,
): readonly RecommendedTodo[] {
  const ranked = new Map(saved.ranked.map((entry, index) => [entry.id, { entry, index }]));
  const later = new Map(saved.later.map((id, index) => [id, index]));
  return orderByRule(items.filter((item) => canRecommend(item, working)))
    .map((item) => {
      const { reason, nextStep } = ranked.get(item.id)?.entry ?? byRule(item);
      return { id: item.id, reason, nextStep, item, skips: saved.skips[item.id] ?? 0 };
    })
    .toSorted((left, right) => {
      const asks = (entry: RecommendedTodo) => (entry.skips >= SKIPS_BEFORE_ASKING ? 0 : 1);
      return (
        asks(left) - asks(right) ||
        (later.get(left.id) ?? -1) - (later.get(right.id) ?? -1) ||
        (ranked.get(left.id)?.index ?? items.length) - (ranked.get(right.id)?.index ?? items.length)
      );
    });
}

/**
 * The one to-do to show above the message box. The user gets one path to take, so there is none
 * while Needs attention lists something. `openedId` is one they are just opening.
 */
export const recommendedNext = (
  items: readonly ProjectTodo[],
  saved: TodoRecommendations,
  working: ReadonlySet<string>,
  openedId?: string,
): RecommendedTodo | undefined =>
  attentionTodos(items).length
    ? undefined
    : recommendTodos(items, saved, working).find(({ id }) => id !== openedId);

/** Moves a to-do behind all others. */
export const putOff = (saved: TodoRecommendations, id: string): TodoRecommendations => ({
  ...saved,
  later: [...saved.later.filter((other) => other !== id), id],
});

export function skipTodo(saved: TodoRecommendations, id: string): TodoRecommendations {
  return { ...putOff(saved, id), skips: { ...saved.skips, [id]: (saved.skips[id] ?? 0) + 1 } };
}

/** The user wants it to stay open. It takes as many skips again before they are asked. */
export function keepTodo(saved: TodoRecommendations, id: string): TodoRecommendations {
  return { ...putOff(saved, id), skips: Struct.omit(saved.skips, [id]) };
}

/** What the chat's agent puts first is shown again, also if the user had put it off. */
export function putFirst(
  saved: TodoRecommendations,
  { items, replace }: TodoRecommendInput,
): TodoRecommendations {
  const ids = new Set(items.map(({ id }) => id));
  return {
    ...saved,
    ranked: [
      ...items.map((item) => ({ ...item, byChat: true })),
      ...(replace ? [] : saved.ranked.filter(({ id }) => !ids.has(id))),
    ],
    later: saved.later.filter((id) => !ids.has(id)),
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
  const later = saved.later.filter((id) => open.has(id));
  const skips = Object.entries(saved.skips).filter(([id]) => open.has(id));
  if (
    ranked.length === saved.ranked.length &&
    later.length === saved.later.length &&
    skips.length === Object.keys(saved.skips).length
  )
    return saved;
  return { ...saved, ranked, later, skips: Object.fromEntries(skips) };
}
