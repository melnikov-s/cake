import type { WaitForPerson } from "../../../contracts/agent/cake-operation";

/** Caller wait budget, not a lifetime limit for work launched into a background owner. */
export const CAKE_OPERATION_DEADLINE_MS = 5 * 60 * 1_000;

/**
 * Bound the Promise boundary as well as cooperative cancellation. In particular, do not
 * await handler cleanup: a handler/finalizer that ignores abort must not pin its caller.
 * A timeout says nothing about whether a mutation committed; never retry it here.
 *
 * `waitForPerson` stops the budget while a human decides and resumes it afterwards. The
 * caller's own abort still ends the wait at once.
 */
export function withCakeOperationDeadline<A>(
  command: string,
  callerSignal: AbortSignal,
  execute: (signal: AbortSignal, waitForPerson: WaitForPerson) => Promise<A>,
): Promise<A> {
  if (callerSignal.aborted) return Promise.reject(callerSignal.reason);
  return new Promise<A>((resolve, reject) => {
    const controller = new AbortController();
    let settled = false;
    let remaining = CAKE_OPERATION_DEADLINE_MS;
    let startedAt = 0;
    let waits = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      clearTimeout(timer);
      callerSignal.removeEventListener("abort", onAbort);
    };
    const succeed = (value: A) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const cancel = (reason: unknown) => {
      // Settle first so even a synchronous abort listener cannot replace the outcome.
      fail(reason);
      controller.abort(reason);
    };
    const onAbort = () => cancel(callerSignal.reason);
    const startTimer = () => {
      startedAt = performance.now();
      timer = setTimeout(
        () =>
          cancel(
            new DOMException(
              `Cake command ${command} timed out after ${CAKE_OPERATION_DEADLINE_MS}ms (5 minutes). The operation may still have taken effect or may continue; rollback is not guaranteed. Inspect its state before deciding whether to retry.`,
              "TimeoutError",
            ),
          ),
        remaining,
      );
    };
    const waitForPerson: WaitForPerson = async (wait) => {
      if (!settled && waits === 0) {
        clearTimeout(timer);
        remaining = Math.max(0, remaining - (performance.now() - startedAt));
      }
      waits += 1;
      try {
        return await wait();
      } finally {
        waits -= 1;
        if (!settled && waits === 0) startTimer();
      }
    };
    startTimer();
    callerSignal.addEventListener("abort", onAbort, { once: true });
    try {
      // Both handlers remain attached after cancellation, consuming any late rejection.
      execute(controller.signal, waitForPerson).then(succeed, fail);
    } catch (error) {
      fail(error);
    }
  });
}
