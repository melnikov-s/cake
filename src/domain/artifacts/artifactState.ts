import { Effect, Schema } from "effect";
import {
  ArtifactStateConflict,
  ArtifactStateError,
  artifactStateReceipt,
  compareArtifactState,
  editArtifactState,
  type ArtifactStateReplacement,
  type ArtifactStateUpdate,
} from "../../contracts/artifacts/artifact-state";
import { ArtifactLineageId } from "../../contracts/artifacts/artifact-lineage";
import { ArtifactStorage } from "../../services/storage/ArtifactStorage";
import { ClientEvents } from "../../services/clients/ClientEvents";
import { describeWidgetCommands } from "../../services/pi/live/WidgetCommandSandbox";
import { resolveEffectiveReference } from "./artifactWorkflows";

/** The widget as the session may use it. Fails without access. */
export const requireWidget = Effect.fn("ArtifactState.requireWidget")(function* (
  sessionId: string | undefined,
  lineageId: ArtifactLineageId,
) {
  const storage = yield* ArtifactStorage;
  const lineage = (yield* storage.catalog()).lineages.find((item) => item.id === lineageId);
  const revision = lineage?.global
    ? yield* storage.read(lineageId)
    : sessionId === undefined
      ? undefined
      : (yield* resolveEffectiveReference(sessionId, `cake://artifact/${lineageId}`)).revision;
  if (revision?.snapshot.kind !== "widget")
    return yield* new ArtifactStateError({
      message: "Only linked widget artifacts own mutable state",
    });
  return revision.snapshot;
});
export const read = Effect.fn("ArtifactState.read")(function* (input: {
  sessionId?: string;
  lineageId: ArtifactLineageId;
}) {
  yield* requireWidget(input.sessionId, input.lineageId);
  return yield* (yield* ArtifactStorage).readState(input.lineageId);
});

/** The guide and commands of the widget's revision, for whoever may read the widget's state. */
export const readGuide = Effect.fn("ArtifactState.readGuide")(
  function* (input: { sessionId: string; lineageId: string }) {
    const lineageId = yield* Schema.decodeUnknownEffect(ArtifactLineageId)(input.lineageId);
    const { payload, revision } = yield* requireWidget(input.sessionId, lineageId);
    const { guide, commands } = payload;
    if (guide === undefined && commands === undefined) return undefined;
    return {
      exactRef: `cake://artifact/${lineageId}@r${revision}`,
      ...(guide === undefined ? null : { text: guide }),
      ...(commands === undefined ? null : { commands: describeWidgetCommands(commands) }),
    };
  },
  Effect.catchTags({
    ArtifactNotLinked: () => Effect.succeed(undefined),
    ArtifactNotFound: () => Effect.succeed(undefined),
    ArtifactStateError: () => Effect.succeed(undefined),
  }),
);
export const replace = Effect.fn("ArtifactState.replace")(function* (
  input: ArtifactStateReplacement & { sessionId?: string },
) {
  yield* requireWidget(input.sessionId, input.lineageId);
  const state = yield* (yield* ArtifactStorage).replaceState(input);
  (yield* ClientEvents).broadcast({
    type: "artifact-state-invalidated",
    lineageId: input.lineageId,
  });
  return state;
});
/** An edit needs the state that it was written for. */
const readForSave = Effect.fn("ArtifactState.readForSave")(function* (
  input: Pick<ArtifactStateReplacement, "lineageId" | "expectedVersion"> & { sessionId?: string },
) {
  const current = yield* read(input);
  if (current.version !== input.expectedVersion)
    return yield* new ArtifactStateConflict({
      lineageId: input.lineageId,
      expectedVersion: input.expectedVersion,
      actualVersion: current.version,
    });
  return current;
});
const edit = Effect.fn("ArtifactState.edit")(function* (
  input: ArtifactStateUpdate & { sessionId?: string },
) {
  const current = yield* readForSave(input);
  const { value, changes } = yield* Effect.try({
    try: () => editArtifactState(current.value, input.edits),
    catch: (cause) =>
      new ArtifactStateError({ message: cause instanceof Error ? cause.message : String(cause) }),
  });
  return { state: yield* replace({ ...input, value }), changes };
});
export const update = Effect.fn("ArtifactState.update")(function* (
  input: ArtifactStateUpdate & { sessionId?: string },
) {
  return (yield* edit(input)).state;
});

/** For agents: what changed. They must not pay for the whole state again after each save. */
export const updateWithReceipt = Effect.fn("ArtifactState.updateWithReceipt")(function* (
  input: ArtifactStateUpdate & { sessionId?: string },
) {
  const { state, changes } = yield* edit(input);
  return artifactStateReceipt(state, changes);
});
export const replaceWithReceipt = Effect.fn("ArtifactState.replaceWithReceipt")(function* (
  input: ArtifactStateReplacement & { sessionId?: string },
) {
  const current = yield* readForSave(input);
  const state = yield* replace(input);
  return artifactStateReceipt(state, compareArtifactState(current.value, state.value));
});
