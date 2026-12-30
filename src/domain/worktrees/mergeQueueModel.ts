import { Effect, Equal } from "effect";
import type {
  ApplicationState as ApplicationStateValue,
  ProjectRecord,
  ProjectSettings,
} from "../../contracts/application/application-data";
import type { MergeQueueModelChoice } from "../../contracts/model-presets/cake-model-selection";
import { ModelCatalogError } from "../../contracts/models/model-errors";
import { ApplicationState } from "../../services/storage/ApplicationState";
import {
  cakeModelCatalog,
  modelChoiceProblem,
  resolveCakeModelChoice,
} from "../model-presets/cake-model-selection";
import { requireLaunchModel } from "../model-presets/launch-model";

/** Why this choice cannot be saved, for all projects or for one. */
export const mergeQueueModelProblem = (
  choice: MergeQueueModelChoice,
  state: Parameters<typeof modelChoiceProblem>[1],
) =>
  choice.source === "utility" && !state.utilityModel
    ? "No utility model is configured. Choose one in Settings → Models first, or choose another model."
    : modelChoiceProblem(choice, state);

/** Asks only about a new choice: a saved one that broke since must not block other settings. */
export const projectMergeModelProblem = (
  project: ProjectRecord | undefined,
  { mergeQueueModel: next }: Pick<ProjectSettings, "mergeQueueModel">,
  state: ApplicationStateValue,
) =>
  next && !Equal.equals(next, project?.settings?.mergeQueueModel)
    ? mergeQueueModelProblem(next, state)
    : undefined;

/**
 * What the next session that the queue starts for this project runs on: the project's choice, or
 * the one for all projects. Undefined if neither is set, and it then starts like any new session.
 * A choice that cannot run fails and is never replaced: another model can change who gets billed.
 */
export const requireMergeQueueModel = Effect.fn("MergeQueueModel.require")(function* (
  projectPath: string,
) {
  const state = (yield* ApplicationState).snapshot();
  const own = state.projects.find(({ path }) => path === projectPath)?.settings?.mergeQueueModel;
  const choice = own ?? state.mergeQueueModel;
  if (!choice) return undefined;
  const place = own
    ? "Project settings → Merge queue → Agent model"
    : "Settings → Models → Merge queue model";
  const catalog = cakeModelCatalog(state);
  const selection = yield* Effect.try({
    try: () => resolveCakeModelChoice(choice, catalog, undefined, place),
    catch: (cause) =>
      new ModelCatalogError({
        operation: "load",
        message: cause instanceof Error ? cause.message : String(cause),
      }),
  });
  return yield* requireLaunchModel(selection, catalog).pipe(
    Effect.mapError(
      ({ operation, message }) =>
        new ModelCatalogError({ operation, message: `${message} It is set in ${place}.` }),
    ),
  );
});
