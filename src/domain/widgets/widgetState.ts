import { Effect } from "effect";
import {
  ArtifactStateError,
  type ArtifactStateReplacement,
  type ArtifactStateViewUpdate,
} from "../../contracts/artifacts/artifact-state";
import type { ArtifactLineageId } from "../../contracts/artifacts/artifact-lineage";
import { ApplicationState } from "../../services/storage/ApplicationState";
import { ArtifactStorage } from "../../services/storage/ArtifactStorage";
import { ClientEvents } from "../../services/clients/ClientEvents";

interface AttachmentScope {
  readonly attachmentId: string;
  readonly lineageId: ArtifactLineageId;
}

/** Explicit view scope, never a change to generic artifact/link access or global retention. */
const requireAttachment = Effect.fn("WidgetState.requireAttachment")(function* (
  input: AttachmentScope,
) {
  const attachment = (yield* ApplicationState)
    .snapshot()
    .widgetAttachments.find(
      (entry) => entry.id === input.attachmentId && entry.lineageId === input.lineageId,
    );
  if (!attachment)
    return yield* new ArtifactStateError({
      message: "This widget attachment is no longer available",
    });
  const widget = yield* (yield* ArtifactStorage).read(input.lineageId);
  if (widget?.snapshot.kind !== "widget")
    return yield* new ArtifactStateError({ message: "Only widget instances own saved state" });
});

export const read = Effect.fn("WidgetState.read")(function* (input: AttachmentScope) {
  yield* requireAttachment(input);
  return yield* (yield* ArtifactStorage).readState(input.lineageId);
});

/** For an open copy that says which version it has. */
export const readSince = Effect.fn("WidgetState.readSince")(function* ({
  knownVersion,
  ...input
}: AttachmentScope & { knownVersion?: number }) {
  return yield* (yield* ArtifactStorage).stateSince(yield* read(input), knownVersion);
});

export const replace = Effect.fn("WidgetState.replace")(function* (
  input: ArtifactStateReplacement & AttachmentScope,
) {
  yield* requireAttachment(input);
  const state = yield* (yield* ArtifactStorage).replaceState(input);
  (yield* ClientEvents).broadcast({
    type: "artifact-state-invalidated",
    lineageId: input.lineageId,
  });
  return state;
});

export const update = Effect.fn("WidgetState.update")(function* ({
  knownVersion,
  ...input
}: ArtifactStateViewUpdate & AttachmentScope & { knownVersion?: number }) {
  yield* requireAttachment(input);
  const storage = yield* ArtifactStorage;
  const { state } = yield* storage.updateState(input);
  (yield* ClientEvents).broadcast({
    type: "artifact-state-invalidated",
    lineageId: input.lineageId,
  });
  return yield* storage.stateSince(state, knownVersion);
});
