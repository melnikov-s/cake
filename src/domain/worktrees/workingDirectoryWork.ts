import { Effect } from "effect";
import { CakeSessionRuntimes } from "../../services/integrations/CakeSessionRuntimes";

/**
 * What still uses a worktree. "background" is work without an accepted message, as the session
 * itself reports it and the project dot shows it: an agent that Claude left running, or the turn
 * in which Claude then reads that agent's report. A Pi session has no such work.
 */
export const workIn = Effect.fn("WorkingDirectories.workIn")(function* (workspacePath: string) {
  const sessions = yield* CakeSessionRuntimes;
  if ((yield* sessions.activeWorkingDirectories()).includes(workspacePath)) return "turn";
  return (yield* sessions.liveSessions()).some(
    (session) => session.working && session.workingDirectory === workspacePath,
  )
    ? "background"
    : undefined;
});
