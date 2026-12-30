import { Effect, type Schema } from "effect";
import type { ArtifactLineageId } from "../../contracts/artifacts/artifact-lineage";
import { ArtifactRuntimeError } from "../../contracts/artifacts/artifact-runtime";
import type { ArtifactOpenView } from "../../contracts/artifacts/artifact-viewing";
import {
  compileArtifactTools,
  validateArtifactToolValue,
} from "../../services/artifact-runtime/artifact-tool-schemas";
import { ArtifactViews } from "../../services/artifacts/ArtifactViews";
import { RendererRequestCoordinator } from "../../services/renderer-requests/RendererRequestCoordinator";

const failure = (message: string) => new ArtifactRuntimeError({ operation: "view", message });

const nameOf = ({ view, surface, revision, sessionId }: ArtifactOpenView) =>
  `${view} (${surface}, revision ${revision}${sessionId ? `, chat ${sessionId}` : ""})`;

/** The view that a call means: the chosen one, or the only one with this tool. */
export const findViewTool = Effect.fn("ArtifactViewTools.find")(function* (
  lineageId: ArtifactLineageId,
  name: string,
  chosen?: string,
) {
  const open = yield* (yield* ArtifactViews).withTools(lineageId);
  if (chosen !== undefined) {
    const view = open.find((candidate) => candidate.view === chosen);
    if (!view)
      return yield* failure(
        `View ${chosen} of ${lineageId} is closed or offers no tools. artifacts.tools lists the open views.`,
      );
    if (!view.tools.some((tool) => tool.name === name))
      return yield* failure(
        `View ${chosen} has no tool ${name}. It offers: ${view.tools.map((tool) => tool.name).join(", ")}.`,
      );
    return view;
  }
  const offering = open.filter(({ tools }) => tools.some((tool) => tool.name === name));
  if (offering.length > 1)
    return yield* failure(
      `${offering.length} open views offer ${name}. Repeat the call with \`view\`: ${offering.map(nameOf).join("; ")}.`,
    );
  return offering[0];
});

/** Runs a tool in the document of an open view. What comes back is data that the widget wrote. */
export const callViewTool = Effect.fn("ArtifactViewTools.call")(function* (
  view: ArtifactOpenView,
  name: string,
  input: Schema.Json,
) {
  const definition = view.tools.filter((tool) => tool.name === name);
  const [tool] = yield* compileArtifactTools(definition);
  if (!tool) return yield* failure(`View ${view.view} has no tool ${name}.`);
  yield* validateArtifactToolValue(tool.input, input, "input");
  const result = yield* (yield* RendererRequestCoordinator)
    .requestViewTool(view.connectionId, { view: view.view, name, input })
    .pipe(Effect.mapError((cause) => failure(cause.message)));
  if (!result.ok) return yield* failure(result.error);
  yield* validateArtifactToolValue(tool.output, result.value, "output");
  return result.value;
});
