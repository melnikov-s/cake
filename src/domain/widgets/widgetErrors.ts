import { Effect, Option } from "effect";
import { formatArtifactRef } from "../../contracts/artifacts/artifact-lineage";
import {
  addWidgetErrorsReminder,
  MAX_ERRORS_PER_MESSAGE,
  type WidgetErrorNote,
} from "../../contracts/widgets/widget-errors";
import type { CakeSessionHandle } from "../../services/integrations/CakeSessionRuntimes";
import { ArtifactStorage } from "../../services/storage/ArtifactStorage";
import { WidgetErrors } from "../../services/widgets/WidgetErrors";
import { resolveEffectiveReference } from "../artifacts/artifactWorkflows";

/** Errors that go to the agent with one message of the user. */
interface TakenWidgetErrors {
  readonly addTo: (text: string) => string;
  /** The agent accepted the message, so the next one leaves them out. */
  readonly delivered: (turnId: string) => Effect.Effect<void>;
}
const nothing: TakenWidgetErrors = { addTo: (text) => text, delivered: () => Effect.void };

/**
 * The errors that this chat's agent does not have yet: only of widgets that the chat may use, and
 * only of their newest revision. Nothing here can fail or hold back the user's message.
 */
export const take = Effect.fn("WidgetErrors.take")(function* (
  handle: CakeSessionHandle,
  sessionId: string,
) {
  const service = yield* Effect.serviceOption(WidgetErrors);
  const storage = yield* Effect.serviceOption(ArtifactStorage);
  // A review chat only discusses its snapshot.
  if (Option.isNone(service) || Option.isNone(storage) || handle.reviewChat) return nothing;
  const errors = service.value;
  yield* restoreCanceled(errors, handle, sessionId);
  const waiting = (yield* errors.list(sessionId)).filter(({ turnId }) => turnId === undefined);
  const taken: { readonly id: number; readonly note: WidgetErrorNote }[] = [];
  const stale: number[] = [];
  const widgets = new Map<string, Option.Option<{ title: string | null; latest: number }>>();
  // What the user asked to repair goes first.
  for (const error of waiting.toSorted((a, b) => Number(b.requested) - Number(a.requested))) {
    if (taken.length === MAX_ERRORS_PER_MESSAGE) break;
    const { id, lineageId, revision, kind, text, requested } = error;
    const ref = formatArtifactRef({ lineageId, revision });
    const widget =
      widgets.get(ref) ??
      (yield* resolveEffectiveReference(sessionId, ref).pipe(
        Effect.provideService(ArtifactStorage, storage.value),
        Effect.map(({ revision: { snapshot }, latestRevision }) => ({
          title: snapshot.title ?? null,
          latest: latestRevision,
        })),
        Effect.option,
      ));
    widgets.set(ref, widget);
    // This chat may not use it.
    if (Option.isNone(widget)) continue;
    const { title, latest } = widget.value;
    const replaced = latest !== revision;
    if (replaced && !requested) {
      stale.push(id);
      continue;
    }
    taken.push({
      id,
      note: { ref, title, ...(replaced && { latestRevision: latest }), kind, text, requested },
    });
  }
  if (stale.length) yield* errors.forget(sessionId, stale);
  if (!taken.length) return nothing;
  return {
    addTo: (text) =>
      addWidgetErrorsReminder(
        text,
        taken.map(({ note }) => note),
      ),
    delivered: (turnId) =>
      errors.delivered(
        sessionId,
        taken.map(({ id }) => id),
        turnId,
      ),
  } satisfies TakenWidgetErrors;
});

/** The user can take a waiting message back. What came with it then goes with the next one. */
const restoreCanceled = Effect.fn("WidgetErrors.restoreCanceled")(function* (
  errors: WidgetErrors["Service"],
  handle: CakeSessionHandle,
  sessionId: string,
) {
  const canceled = new Set<string>();
  const turnIds = new Set(
    (yield* errors.list(sessionId)).flatMap(({ turnId }) => (turnId === undefined ? [] : [turnId])),
  );
  for (const turnId of turnIds) {
    const receipt = yield* (handle.inputReceipt?.(turnId) ?? Effect.succeed(undefined)).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    if (receipt === "canceled") canceled.add(turnId);
  }
  if (canceled.size) yield* errors.undelivered(sessionId, canceled);
});

/** These messages lost their hidden context, or are no longer in the conversation. */
export const undelivered = Effect.fn("WidgetErrors.undelivered")(function* (
  sessionId: string,
  turnIds: readonly string[],
) {
  const service = yield* Effect.serviceOption(WidgetErrors);
  if (Option.isSome(service) && turnIds.length)
    yield* service.value.undelivered(sessionId, new Set(turnIds));
});
