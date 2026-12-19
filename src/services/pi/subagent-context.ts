import { SessionManager } from "@earendil-works/pi-coding-agent";
import { Effect } from "effect";
import { SubagentEnvironmentError } from "../subagents/SubagentEnvironment";
import { workingDirectorySessionPath } from "../storage/session-files";
import { appendAgentContextFork } from "./runtime/agent-context-fork";
import type { PiContextFork } from "./context-fork";

export const seedWorkerContext = Effect.fn("SubagentEnvironment.seedContext")(function* (
  sessionDirectory: string,
  workingDirectory: string,
  sessionId: string,
  context: PiContextFork,
) {
  yield* Effect.try({
    try: () => {
      const session = SessionManager.create(
        workingDirectory,
        workingDirectorySessionPath(workingDirectory, sessionDirectory),
        { id: sessionId },
      );
      appendAgentContextFork(session, context);
    },
    catch: (error) =>
      new SubagentEnvironmentError({
        operation: "seedContext",
        message: error instanceof Error ? error.message : String(error),
      }),
  });
});
