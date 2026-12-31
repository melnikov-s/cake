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

/** What had merged before a stop, without a period. */
export const mergedText = (merged: ReadonlyArray<string>) =>
  merged.length ? `${sessionTitles(merged)} had already merged` : "Nothing was merged";

/** Everything Cake says about why it stopped, for whoever does not see the check itself. */
export const problemText = ({ detail, failure }: Pick<MergeQueueProblem, "detail" | "failure">) =>
  [detail, failure].filter(Boolean).join("\n\n");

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
    /** How many sessions repair the cause. Undefined if that is not known here. */
    readonly repairing?: number;
  },
) {
  const work = [
    ...(merged
      ? [`${mergedText(merged)}.${merged.length ? " Nothing else was merged." : ""}`]
      : []),
    ...(waiting.length
      ? [
          `${sessionTitles(waiting)} ${waiting.length === 1 ? "keeps its place and waits" : "keep their places and wait"}.`,
        ]
      : []),
  ].join(" ");
  const repair = repairing
    ? `${repairing === 1 ? "A session is" : `${repairing} sessions are`} repairing this.`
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
    if (repair) return "After that, Project Chat can start the queue again.";
    return `You can leave this to Project Chat. It is told about this and can ${first ? "have it solved, then start the queue again" : "start the queue again"}.`;
  };
  const start = goOn();
  return {
    work,
    next: [first, start].filter(Boolean).join(" "),
    /** Somebody else sees to `fix`, so the user only needs this. */
    ...(restart === "project-chat" && !resumes && !needsUser && !repair
      ? { handled: start }
      : null),
    /** Nothing goes on before the user does something. */
    needsUser: !resumes && !repair && (needsUser === true || restart === "user"),
  };
}
