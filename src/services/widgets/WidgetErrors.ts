import { Context, Effect, Layer } from "effect";
import type { WidgetErrorReport } from "../../contracts/widgets/widget-errors";

export interface WidgetErrorRecord extends Omit<WidgetErrorReport, "sessionId"> {
  readonly id: number;
  /** The user clicked Repair for it. */
  readonly requested: boolean;
  /** The message that took it to the agent. */
  readonly turnId?: string;
}

const MAX_PER_REVISION = 5;
const MAX_PER_CHAT = 50;
const MAX_CHATS = 200;

/** Stack traces differ between openings and browsers, and their first line does not. */
const headline = (text: string) => text.trimStart().split("\n", 1)[0]!.trim();
const isSame = (left: Omit<WidgetErrorReport, "sessionId">, right: typeof left) =>
  left.lineageId === right.lineageId &&
  left.revision === right.revision &&
  headline(left.text) === headline(right.text);

/**
 * What went wrong in the widgets of each chat since Cake started. It waits here for the user's next
 * message and never causes one. What was delivered stays, so that it is not delivered again.
 */
export class WidgetErrors extends Context.Service<
  WidgetErrors,
  {
    readonly report: (error: WidgetErrorReport) => Effect.Effect<void>;
    /** As `report`, but for a click on Repair, which also sends again what the agent already has. */
    readonly request: (error: WidgetErrorReport) => Effect.Effect<void>;
    readonly list: (sessionId: string) => Effect.Effect<readonly WidgetErrorRecord[]>;
    readonly delivered: (
      sessionId: string,
      ids: readonly number[],
      turnId: string,
    ) => Effect.Effect<void>;
    /** The agent never read these messages, or no longer has them. */
    readonly undelivered: (sessionId: string, turnIds: ReadonlySet<string>) => Effect.Effect<void>;
    readonly forget: (sessionId: string, ids: readonly number[]) => Effect.Effect<void>;
  }
>()("cake/services/widgets/WidgetErrors") {}

export const WidgetErrorsLive = Layer.sync(WidgetErrors, () => {
  const chats = new Map<string, readonly WidgetErrorRecord[]>();
  let lastId = 0;
  const of = (sessionId: string) => chats.get(sessionId) ?? [];
  const save = (sessionId: string, records: readonly WidgetErrorRecord[]) => {
    chats.delete(sessionId);
    if (records.length) chats.set(sessionId, records.slice(-MAX_PER_CHAT));
    if (chats.size > MAX_CHATS) chats.delete(chats.keys().next().value!);
  };
  const report = ({ sessionId, ...error }: WidgetErrorReport) => {
    const records = of(sessionId);
    const stopped = error.kind === "stopped";
    const same = records.find((record) => isSame(record, error));
    // A widget can log an error and then stop with it. That is one error, and it stopped.
    if (same && (!stopped || same.kind === "stopped" || same.turnId !== undefined)) return;
    const revision = records.filter(
      (record) => record.lineageId === error.lineageId && record.revision === error.revision,
    );
    const full = revision.length >= MAX_PER_REVISION;
    // What stopped the widget matters more than what it survived.
    const replaced =
      same ?? (full && stopped ? revision.find(({ kind }) => kind !== "stopped") : undefined);
    if (full && !replaced) return;
    save(sessionId, [
      ...records.filter((record) => record !== replaced),
      { ...error, id: ++lastId, requested: false },
    ]);
  };
  return WidgetErrors.of({
    report: (error) => Effect.sync(() => report(error)),
    request: ({ sessionId, ...error }) =>
      Effect.sync(() =>
        save(sessionId, [
          ...of(sessionId).filter((record) => !isSame(record, error)),
          { ...error, id: ++lastId, requested: true },
        ]),
      ),
    list: (sessionId) => Effect.sync(() => of(sessionId)),
    delivered: (sessionId, ids, turnId) =>
      Effect.sync(() =>
        save(
          sessionId,
          of(sessionId).map((record) =>
            ids.includes(record.id) ? { ...record, requested: false, turnId } : record,
          ),
        ),
      ),
    undelivered: (sessionId, turnIds) =>
      Effect.sync(() =>
        save(
          sessionId,
          of(sessionId).map(({ turnId, ...record }) =>
            turnId === undefined || turnIds.has(turnId) ? record : { ...record, turnId },
          ),
        ),
      ),
    forget: (sessionId, ids) =>
      Effect.sync(() =>
        save(
          sessionId,
          of(sessionId).filter(({ id }) => !ids.includes(id)),
        ),
      ),
  });
});
