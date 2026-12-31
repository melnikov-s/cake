import { Effect, type Schema } from "effect";
import type { ArtifactLineageId } from "../../contracts/artifacts/artifact-lineage";
import {
  ArtifactStateConflict,
  compareArtifactState,
  editArtifactState,
  type ArtifactStateChange,
} from "../../contracts/artifacts/artifact-state";
import { WidgetCommandError } from "../../contracts/widgets/widget-commands";
import {
  compileArtifactTools,
  validateArtifactToolValue,
} from "../../services/artifact-runtime/artifact-tool-schemas";
import { runWidgetCommand } from "../../services/pi/live/WidgetCommandSandbox";
import { ArtifactStorage } from "../../services/storage/ArtifactStorage";
import * as artifactState from "./artifactState";

/** Somebody who draws saves several times a second. Later runs start from the newer state. */
const attempts = 5;

/** Commands that the caller may run. Without access to the widget's data there are none. */
export const list = Effect.fn("WidgetCommands.list")(
  function* (sessionId: string | undefined, lineageId: ArtifactLineageId) {
    const { payload } = yield* artifactState.requireWidget(sessionId, lineageId);
    return payload.commands?.list ?? [];
  },
  Effect.catchTags({
    ArtifactNotLinked: () => Effect.succeed([]),
    ArtifactNotFound: () => Effect.succeed([]),
    ArtifactStateError: () => Effect.succeed([]),
  }),
);

/**
 * Whether a name means a command of the widget. Also true without access, so that such a call is
 * refused instead of being taken for an unknown name.
 */
export const has = Effect.fn("WidgetCommands.has")(function* (
  sessionId: string | undefined,
  lineageId: ArtifactLineageId,
  name: string,
) {
  const latest = (yield* (yield* ArtifactStorage).read(lineageId))?.snapshot;
  const published = latest?.kind === "widget" ? (latest.payload.commands?.list ?? []) : [];
  return [...published, ...(yield* list(sessionId, lineageId))].some(
    (command) => command.name === name,
  );
});

const inside = (path: string, parent: string) => path === parent || path.startsWith(`${parent}/`);
/** A place that both changed, or that one changed inside a part that the other one changed. */
const commonPlace = (
  theirs: readonly ArtifactStateChange[],
  ours: readonly ArtifactStateChange[],
) =>
  ours.find(({ path }) =>
    theirs.some((their) => inside(path, their.path) || inside(their.path, path)),
  );

/**
 * Runs a command on the saved state and saves its edits together, with the access check and the
 * version check of any other save. If somebody saved in between, it runs again on what they saved.
 * It never replaces what they changed: then the call fails and nothing is saved.
 */
export const call = Effect.fn("WidgetCommands.call")(function* (request: {
  readonly sessionId: string | undefined;
  readonly lineageId: ArtifactLineageId;
  readonly name: string;
  readonly input: Schema.Json;
  /** Refuse to run on any other version. */
  readonly expectedVersion?: number;
}) {
  const { lineageId, name, input, expectedVersion } = request;
  const target = {
    lineageId,
    ...(request.sessionId === undefined ? null : { sessionId: request.sessionId }),
  };
  const { commands } = (yield* artifactState.requireWidget(request.sessionId, lineageId)).payload;
  const command = commands?.list.find((candidate) => candidate.name === name);
  if (!commands || !command)
    return yield* new WidgetCommandError({
      message: `This session's revision of ${lineageId} has no command ${name}.`,
    });
  const [tool] = yield* compileArtifactTools([{ ...command, outputSchema: true }]);
  yield* validateArtifactToolValue(tool!.input, input, "input");

  const first = yield* artifactState.read(target);
  if (expectedVersion !== undefined && first.version !== expectedVersion)
    return yield* new ArtifactStateConflict({
      lineageId,
      expectedVersion,
      actualVersion: first.version,
    });
  let current = first;
  for (let attempt = 1; ; attempt += 1) {
    const { edits, result } = yield* runWidgetCommand(commands, name, current.value, input);
    if (!edits.length) return { version: current.version, saved: false, result };
    const { value } = yield* Effect.try({
      try: () => editArtifactState(current.value, edits),
      catch: (cause) =>
        new WidgetCommandError({
          message: `${name}: Its edits don't fit the saved data: ${cause instanceof Error ? cause.message : String(cause)}. Nothing was saved.`,
        }),
    });
    if (current !== first) {
      const place = commonPlace(
        compareArtifactState(first.value, current.value),
        compareArtifactState(current.value, value),
      );
      if (place)
        return yield* new WidgetCommandError({
          message: `${name}: Somebody else changed ${place.path} at the same moment. Nothing was saved. Read that part again before you decide whether to repeat it.`,
        });
    }
    const saved = yield* artifactState
      .replace({ ...target, expectedVersion: current.version, value })
      .pipe(
        Effect.catchTag("ArtifactStateConflict", (conflict) =>
          expectedVersion === undefined && attempt < attempts
            ? Effect.succeed(undefined)
            : Effect.fail(conflict),
        ),
      );
    if (saved) return { version: saved.version, saved: true, result };
    current = yield* artifactState.read(target);
  }
});
