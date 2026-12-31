import type { MergeQueueProblem } from "./merge-queue-history";

/** Who gets a stopped queue going again. */
export type MergeQueueRestart =
  /** It has a timer again, from work that joined later. */
  | "timer"
  | "project-chat"
  | "manager"
  | "user"
  /** Somebody stopped it on purpose, so nobody is told and nothing has to be done. */
  | "whoever-wants";

const SHOWN = 5;
/** Sessions by title. An ID says nothing to the user. */
export const sessionTitles = (titles: ReadonlyArray<string>) => {
  const shown = titles.length > SHOWN + 1 ? titles.slice(0, SHOWN) : titles;
  const more = titles.length - shown.length;
  const parts = [...shown.map((title) => `“${title}”`), ...(more ? [`${more} more sessions`] : [])];
  return [parts.slice(0, -1).join(", "), parts.at(-1)].filter(Boolean).join(" and ");
};

export const managerGoneProblem = (reason: string): MergeQueueProblem => ({
  summary: "Merge manager is gone",
  detail: `The merge manager cannot decide any more: ${reason}. Nothing merges by itself.`,
  fix: "Choose another one in Project settings.",
  needsUser: true,
  merged: [],
});

/**
 * What a stop means for the work, and what happens next. The user's view and the message to
 * Project Chat both use this, so that they say the same.
 */
export function mergeStopText(
  { fix, needsUser, resumes, merged }: MergeQueueProblem,
  {
    waiting,
    restart,
    repairing,
  }: {
    /** Titles of the sessions that wait. */
    readonly waiting: ReadonlyArray<string>;
    readonly restart: MergeQueueRestart;
    /** Titles of the sessions that repair the cause. Undefined if that is not known here. */
    readonly repairing?: ReadonlyArray<string>;
  },
) {
  const work = [
    ...(merged
      ? [
          merged.length
            ? `${sessionTitles(merged)} had already merged. Nothing else was merged.`
            : "Nothing was merged.",
        ]
      : []),
    ...(waiting.length
      ? [
          `${sessionTitles(waiting)} ${waiting.length === 1 ? "keeps its place and waits" : "keep their places and wait"}.`,
        ]
      : []),
  ].join(" ");
  const repair = repairing?.length
    ? `${sessionTitles(repairing)} ${repairing.length === 1 ? "is" : "are"} repairing this.`
    : undefined;
  const first = repair ?? fix;
  const goOn = () => {
    if (resumes)
      return first
        ? "Then the queue goes on by itself."
        : "Cake keeps trying. As soon as it works, the queue goes on by itself.";
    if (restart === "timer")
      return "The queue starts again by itself, together with work that joined later.";
    if (restart === "user")
      return `No batch starts by itself in this project, so start the queue again${first ? " after that" : ""}.`;
    if (restart === "manager")
      return `${first ? "Then the" : "The"} merge manager decides when it starts again, or you start it yourself.`;
    if (restart === "whoever-wants")
      return "It waits until you or Project Chat start the queue again.";
    if (needsUser) return "Then start the queue again, or ask Project Chat to.";
    const task = !first
      ? "can start the queue again"
      : repair
        ? "can start the queue again after that"
        : "can have that done and start the queue again";
    return `Project Chat is told about this and ${task}. You don’t have to do anything.`;
  };
  return { work, next: [first, goOn()].filter(Boolean).join(" ") };
}
