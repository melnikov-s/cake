import { Effect } from "effect";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";

/**
 * What still uses a worktree. "background" is work without an accepted message, as the session
 * itself reports it and the project dot shows it: an agent that Claude left running, or the turn
 * in which Claude then reads that agent's report. A Pi session has no such work.
 */
export const workIn = Effect.fn("WorkingDirectories.workIn")(function* (workspacePath: string) {
  return (yield* workingDirectories()).get(workspacePath);
});
/** What goes on in each Working Directory right now. */
export const workingDirectories = Effect.fn("WorkingDirectories.workingDirectories")(function* () {
  const sessions = yield* CakeSessionRuntimes;
  const work = new Map<string, "turn" | "background">();
  for (const session of yield* sessions.liveSessions())
    if (session.working) work.set(session.workingDirectory, "background");
  for (const directory of yield* sessions.activeWorkingDirectories()) work.set(directory, "turn");
  return work;
});
