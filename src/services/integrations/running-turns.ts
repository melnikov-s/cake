import type { IntegrationObservation } from "../../integration-sdk";

/** What the integration last said it is doing. It need not name its turns. */
interface Report {
  readonly ids: readonly string[];
  readonly running: boolean;
}

/**
 * Which turns are running, followed at the moment the integration reports it. Cake handles
 * the same events later, in a queue that can wait on settlement callbacks. An answer given in
 * that gap would have nobody left to read it.
 */
export function trackRunningTurns(
  /** Inputs Cake submitted that have not finished settling. */
  accepted: ReadonlyMap<string, unknown>,
  /** Called whenever turns end, with a test for whether a call's turns have all ended. */
  onEnded: (ended: (turnIds: readonly string[]) => boolean) => void,
) {
  /** Settled by the integration, but still in `accepted` until Cake has handled it. */
  const settled = new Set<string>();
  let queued: ReadonlySet<string> = new Set();
  let reported: Report = { ids: [], running: false };
  const unsettled = (id: string) =>
    (accepted.has(id) && !settled.has(id)) || reported.ids.includes(id);
  const current = () =>
    (reported.ids.length ? reported.ids : [...accepted.keys()]).filter(
      (id) => unsettled(id) && !queued.has(id),
    );
  const ended = (stopped: boolean, turnId?: string) => {
    // A call that began outside any known turn ends with the last one.
    const idle = stopped && current().length === 0;
    onEnded((turnIds) =>
      turnIds.length
        ? !turnIds.some(unsettled) ||
          // The integration says nothing runs, so its other turns here are leftovers it never
          // settled, such as one interrupted by a restart.
          (stopped && turnId !== undefined && turnIds.includes(turnId))
        : idle,
    );
  };
  const report = (streaming: boolean, activeTurnIds?: readonly string[]) => {
    const wasRunning = reported.running;
    const ids = activeTurnIds ?? (streaming ? reported.ids : []);
    reported = { ids, running: streaming || ids.length > 0 };
    ended(wasRunning && !reported.running);
  };
  const settle = (turnId: string) => {
    for (const id of settled) if (!accepted.has(id)) settled.delete(id);
    if (accepted.has(turnId)) settled.add(turnId);
    const ids = reported.ids.filter((id) => id !== turnId);
    reported = { ids, running: reported.ids.length ? ids.length > 0 : reported.running };
    ended(!reported.running, turnId);
  };
  return {
    current,
    report,
    /** Whether the integration has ended this turn, even if Cake has yet to handle that. */
    settled: (turnId: string) => settled.has(turnId),
    /** Inputs still waiting in the integration's queue have not begun. */
    queue: (ids: Iterable<string>) => {
      queued = new Set(ids);
    },
    observe(event: IntegrationObservation) {
      switch (event.type) {
        case "snapshot":
        case "snapshot-updated":
          return report(event.snapshot.streaming, event.snapshot.activeTurnIds);
        case "streaming":
          return report(event.streaming);
        case "settled":
        case "turn-settled":
          return settle(event.turnId);
        case "lifecycle":
          if (event.event._tag === "TurnSettled") settle(event.event.turnId);
      }
    },
  };
}
