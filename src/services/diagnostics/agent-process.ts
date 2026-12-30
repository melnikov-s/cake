import { ChildProcess } from "node:child_process";
import { channel, type ChannelListener } from "node:diagnostics_channel";
import { errorMonitor } from "node:events";
import { Clock, Context, Effect, Logger, Predicate } from "effect";
import type { OpenSessionRequest } from "../../integration-sdk";
import { contextOfCall } from "../../utils/promise-operation";
import { safeError } from "../../utils/safe-error";

// Private to Cake's built-ins. The emitter is unique per open, even during a reopen;
// don't give plugins a logging capability or keep a session alive to observe its exit.
const loggers = new WeakMap<
  OpenSessionRequest["emit"],
  () => ReturnType<typeof Effect.runSyncWith<never>>
>();
export const bindProcessLog = Effect.fnUntraced(function* (emit: OpenSessionRequest["emit"]) {
  const context = Context.make(
    Logger.CurrentLoggers,
    yield* Effect.service(Logger.CurrentLoggers),
  ).pipe(Context.add(Clock.Clock, yield* Clock.Clock));
  loggers.set(emit, () => Effect.runSyncWith(contextOfCall(context)));
});

/** One observation per real child, not per turn, connection or account probe. A stop
 * request is evidence of intent, never proof that a particular signal killed it. */
export function agentProcess({
  emit,
  sessionId,
  integrationId,
}: Pick<OpenSessionRequest, "emit" | "sessionId" | "integrationId">) {
  const run = loggers.get(emit)?.();
  let requested = false;
  let ended = false;
  let pid: number | undefined;
  const write = (
    event: string,
    data: {
      error?: ReturnType<typeof safeError>;
      code?: number;
      signal?: NodeJS.Signals;
      stopRequest?: "cake" | "unknown";
      reason?: string;
    },
    warning = false,
  ) => {
    try {
      run?.(
        (warning ? Effect.logWarning : Effect.logInfo)(event, {
          sessionId,
          integration: integrationId,
          pid,
          ...data,
        }),
      );
    } catch {
      // A disposed or faulty logger must never break the agent's exit handler.
    }
  };
  return {
    observe(child: ChildProcess) {
      if (!run) return;
      pid = child.pid;
      child.once("spawn", () => write("Agent process started", {}));
      child.once(errorMonitor, (error: Error) => {
        if (pid === undefined) ended = true;
        write(
          pid === undefined ? "Agent process start failed" : "Agent process error",
          { error: safeError(error) },
          true,
        );
      });
      child.once("exit", (code, signal) => {
        ended = true;
        write(
          "Agent process exited",
          {
            ...(code === null ? null : { code }),
            ...(signal === null ? null : { signal }),
            stopRequest: requested ? "cake" : "unknown",
          },
          !requested,
        );
      });
    },
    stopping(reason: "close" | "abort" | "timeout" | "startup") {
      if (ended || requested || pid === undefined) return;
      requested = true;
      write("Agent process stop requested", { reason });
    },
  };
}
export type AgentProcess = ReturnType<typeof agentProcess>;

/** The Claude SDK owns spawn and cancellation. Observe only its synchronous query
 * construction, never replace spawn (which changes SDK argument/secret handling). */
export function observeSdkSpawn<A>(
  observer: AgentProcess | undefined,
  executable: string,
  query: () => A,
): A {
  if (!observer) return query();
  const created = channel("child_process");
  const children: ChildProcess[] = [];
  const capture: ChannelListener = (message) => {
    if (Predicate.hasProperty(message, "process") && message.process instanceof ChildProcess)
      children.push(message.process);
  };
  created.subscribe(capture);
  try {
    return query();
  } finally {
    created.unsubscribe(capture);
    const child = children.find((child) => child.spawnfile === executable);
    if (child) observer.observe(child);
  }
}
