import { Effect } from "effect";
import { findSessionFile, forkWorkspaceSession } from "./runtime/session-discovery";

const asError = (cause: unknown) => (cause instanceof Error ? cause : new Error(String(cause)));

export const locateSessionFile = Effect.fn("PiWorkflows.locateSessionFile")(
  (cwd: string, sessionId: string, sessionDirectory: string, direct = false) =>
    Effect.tryPromise({
      try: () => findSessionFile(cwd, sessionId, sessionDirectory, direct),
      catch: asError,
    }),
);

export const forkSessionToWorkingDirectory = Effect.fn("PiWorkflows.forkSessionToWorkingDirectory")(
  (input: {
    readonly sourceFile: string;
    readonly sourceWorkingDirectory: string;
    readonly entryId: string;
    readonly destinationWorkingDirectory: string;
    readonly sessionDirectory: string;
    readonly title: string;
  }) =>
    Effect.try({
      try: () =>
        forkWorkspaceSession(
          input.sourceFile,
          input.sourceWorkingDirectory,
          input.entryId,
          input.destinationWorkingDirectory,
          input.sessionDirectory,
          input.title,
        ),
      catch: asError,
    }),
);
