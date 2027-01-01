import { Effect } from "effect";
import { keepModelUnavailable } from "../../contracts/conversations/model-unavailable";
import { SessionRuntimeError } from "../integrations/CakeSessionRuntimes";
import { carryOperation } from "../../utils/promise-operation";

export const messageOf = (cause: unknown): string =>
  cause instanceof Error ? cause.message : String(cause);

export const stoppedSubagentParent = () =>
  new SessionRuntimeError({
    operation: "notifySubagentCompletion",
    reason: "stopped-subagent-parent",
    message:
      "The Project Session is stopped and needs user input before accepting a worker continuation",
  });

export const sessionErrorValue = (operation: string) => (cause: unknown) =>
  new SessionRuntimeError({
    operation,
    message: messageOf(cause),
    ...keepModelUnavailable(cause),
  });

/** Keeps the one failure that callers must recognize, whatever operation reports it. */
export const sessionErrorFrom = (operation: string) => (cause: unknown) =>
  cause instanceof SessionRuntimeError && cause.reason === "stopped-subagent-parent"
    ? cause
    : sessionErrorValue(operation)(cause);

export const sessionError = (operation: string) => Effect.mapError(sessionErrorFrom(operation));

export const runtimeOperation = <A>(operation: string, evaluate: () => Promise<A>) =>
  cancellableRuntimeOperation(operation, evaluate);

export const cancellableRuntimeOperation = <A>(
  operation: string,
  evaluate: (signal: AbortSignal) => Promise<A>,
) =>
  Effect.flatMap(carryOperation, (carry) =>
    Effect.tryPromise({
      try: (signal) => carry(() => evaluate(signal)),
      catch: sessionErrorFrom(operation),
    }),
  );
