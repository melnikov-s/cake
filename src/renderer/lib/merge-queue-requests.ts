import type { MergeQueue } from "../../contracts/worktrees/auto-merge";

/** What the user asked of a queue, until the queue itself shows it. */
export type MergeQueueRequest = { readonly sessionIds: readonly string[] } & (
  | {
      readonly kind: "start";
      readonly askedAt: number;
      /** A batch ran, so this work waits for it to end. */
      readonly next: boolean;
      /** Why the queue stood still when the user asked. */
      readonly stopped: string | undefined;
    }
  | { readonly kind: "add" }
  | { readonly kind: "stop" }
  | { readonly kind: "hold"; readonly held: boolean }
);

/** A queue with what the user asked of it. */
export interface RequestedMergeQueue extends MergeQueue {
  /** The user started the batch at this time, and Cake has not begun it yet. */
  readonly starting?: number;
}

/** Tells one stop of a queue from the next one. */
export const standstillOf = ({ activity, problem, paused, stopped }: MergeQueue) =>
  !activity && (problem || paused || stopped)
    ? JSON.stringify([problem, paused, stopped])
    : undefined;

/** Whether the backend's own queue already shows what came of a request. */
export function isRequestShown(queue: MergeQueue, request: MergeQueueRequest) {
  const sessions = queue.sessions.filter(({ sessionId }) => request.sessionIds.includes(sessionId));
  switch (request.kind) {
    case "start": {
      const stopped = standstillOf(queue);
      return (
        !sessions.length ||
        (stopped !== undefined && stopped !== request.stopped) ||
        // Cake takes only what is ready, so it can be less than what the user saw.
        (queue.activity !== undefined &&
          (!request.next || sessions.some((session) => session.inBatch || session.chosen)))
      );
    }
    case "add":
      return sessions.every((session) => session.inBatch || session.adding || session.held);
    case "stop":
      return !queue.activity || queue.stopping === true;
    case "hold":
      return sessions.every((session) => (session.held ?? false) === request.held);
  }
}

type QueuedSession = MergeQueue["sessions"][number];

/** The queue as it will look once Cake did what the user asked. */
export function withRequest(
  queue: RequestedMergeQueue,
  request: MergeQueueRequest,
): RequestedMergeQueue {
  const sessionsWith = (change: (session: QueuedSession) => QueuedSession) =>
    queue.sessions.map((session) =>
      request.sessionIds.includes(session.sessionId) ? change(session) : session,
    );
  switch (request.kind) {
    case "start": {
      if (queue.activity)
        return { ...queue, sessions: sessionsWith((session) => ({ ...session, chosen: true })) };
      // A batch that runs has no countdown, and no stop of the one before it.
      const {
        startsAt: _startsAt,
        triggerSessions: _triggerSessions,
        workingSessions: _workingSessions,
        readySessions: _readySessions,
        problem: _problem,
        paused: _paused,
        stopped: _stopped,
        ...rest
      } = queue;
      return {
        ...rest,
        activity: "combining",
        starting: request.askedAt,
        sessions: sessionsWith(({ chosen: _chosen, ...session }) => ({
          ...session,
          inBatch: true,
        })),
      };
    }
    case "add":
      return {
        ...queue,
        sessions: sessionsWith(({ chosen: _chosen, notAdded: _notAdded, ...session }) => ({
          ...session,
          adding: true,
        })),
      };
    case "stop":
      return { ...queue, stopping: true };
    case "hold":
      return {
        ...queue,
        sessions: sessionsWith(({ held: _held, holdReason: _holdReason, ...session }) =>
          request.held ? { ...session, held: true } : session,
        ),
      };
  }
}
