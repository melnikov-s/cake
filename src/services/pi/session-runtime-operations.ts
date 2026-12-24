import { Effect } from "effect";
import { SessionRuntimeError } from "../integrations/CakeSessionRuntimes";

export const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

export const stoppedSubagentParent = () =>
  new SessionRuntimeError({
    operation: "notifySubagentCompletion",
    reason: "stopped-subagent-parent",
    message:
      "The Project Session is stopped and needs user input before accepting a worker continuation",
  });

export const sessionError = (operation: string) =>
  Effect.mapError((cause: unknown) => {
    if (cause instanceof SessionRuntimeError && cause.reason === "stopped-subagent-parent")
      return cause;
    return new SessionRuntimeError({ operation, message: messageOf(cause) });
  });

export const sessionErrorValue = (operation: string) => (cause: unknown) =>
  new SessionRuntimeError({ operation, message: messageOf(cause) });

export const runtimeOperation = <A>(operation: string, evaluate: () => Promise<A>) =>
  Effect.tryPromise({ try: evaluate, catch: (cause) => cause }).pipe(sessionError(operation));

export const cancellableRuntimeOperation = <A>(
  operation: string,
  evaluate: (signal: AbortSignal) => Promise<A>,
) => Effect.tryPromise({ try: evaluate, catch: (cause) => cause }).pipe(sessionError(operation));
