import { Effect } from "effect";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";

/**
 * What still uses a worktree. "background" is work without an accepted message, as the session
 * itself reports it and the project dot shows it: an agent that Claude left running, or the turn
 * in which Claude then reads that agent's report. A Pi session has no such work. "held" is only
 * messages in a paused queue, as after a turn that failed: nothing runs until somebody resumes it.
 */
export const workIn = Effect.fn("WorkingDirectories.workIn")(function* (workspacePath: string) {
  return (yield* workingDirectories()).get(workspacePath);
});
/** What goes on in each Working Directory right now. */
export const workingDirectories = Effect.fn("WorkingDirectories.workingDirectories")(function* () {
  const sessions = yield* CakeSessionRuntimes;
  const work = new Map<string, "turn" | "background" | "held">();
  for (const { workingDirectory, working, onlyHolds } of yield* sessions.liveSessions())
    if (working) work.set(workingDirectory, "background");
    else if (onlyHolds && !work.has(workingDirectory)) work.set(workingDirectory, "held");
  for (const directory of yield* sessions.activeWorkingDirectories()) work.set(directory, "turn");
  return work;
});
