import { Context, Effect, Layer } from "effect";
import { Git } from "../git/Git";
import { ProjectError } from "../../contracts/projects/project-error";
import {
  applyPendingProjectRepoint,
  readProjectRepointJournal,
  requestProjectRepoint,
  type ProjectRepointOutcome,
  type ProjectRepointPaths,
} from "./project-repoint-migration";

export interface PendingProjectRepoint {
  readonly oldPath: string;
  readonly newPath: string;
}

/** The durable journal behind `projects.repoint`; the next backend start applies it. */
export class ProjectRepoints extends Context.Service<
  ProjectRepoints,
  {
    readonly request: (
      repoint: PendingProjectRepoint,
    ) => Effect.Effect<PendingProjectRepoint, ProjectError>;
    readonly pending: () => Effect.Effect<PendingProjectRepoint | undefined, ProjectError>;
    /** The shared Git directory of the repository containing `directory`. */
    readonly repository: (directory: string) => Effect.Effect<string, ProjectError>;
  }
>()("cake/services/projects/ProjectRepoints") {}

const failure = (operation: string) => (cause: unknown) =>
  new ProjectError({
    operation,
    message: cause instanceof Error ? cause.message : String(cause),
  });

export const makeProjectRepointsLive = (paths: ProjectRepointPaths) =>
  Layer.effect(
    ProjectRepoints,
    Effect.gen(function* () {
      const git = yield* Git;
      return ProjectRepoints.of({
        repository: Effect.fn("ProjectRepoints.repository")((directory) =>
          git.run(directory, ["rev-parse", "--path-format=absolute", "--git-common-dir"]).pipe(
            Effect.map((output) => output.trim()),
            Effect.mapError(
              () =>
                new ProjectError({
                  operation: "repointProject",
                  message: `${directory} is not a Git repository or worktree.`,
                }),
            ),
          ),
        ),
        request: Effect.fn("ProjectRepoints.request")((repoint) =>
          Effect.tryPromise({
            try: async () => {
              const journal = await requestProjectRepoint(paths, repoint);
              return { oldPath: journal.oldPath, newPath: journal.newPath };
            },
            catch: failure("repointProject"),
          }),
        ),
        pending: Effect.fn("ProjectRepoints.pending")(() =>
          Effect.tryPromise({
            try: async () => {
              const journal = await readProjectRepointJournal(paths);
              return journal ? { oldPath: journal.oldPath, newPath: journal.newPath } : undefined;
            },
            catch: failure("repointProject"),
          }),
        ),
      });
    }),
  );

/** Startup step: finish or roll back a pending repoint before any service loads state.
 * A failed migration is logged and leaves the Project at its previous folder. If even the
 * rollback cannot run, startup stops rather than serve half-moved state; the journal stays
 * and the next start retries the (idempotent) rollback. */
export const applyPendingProjectRepointAtStartup = (paths: ProjectRepointPaths) =>
  Effect.tryPromise(() => applyPendingProjectRepoint(paths)).pipe(
    Effect.tap((outcome: ProjectRepointOutcome) =>
      outcome.status === "none"
        ? Effect.void
        : outcome.status === "applied"
          ? Effect.logInfo(`Moved Project ${outcome.oldPath} to ${outcome.newPath}`)
          : Effect.logError(
              `Project folder change ${outcome.oldPath} → ${outcome.newPath} did not apply: ${outcome.message ?? outcome.status}`,
            ),
    ),
    Effect.tapError((cause) => Effect.logError("Project folder change could not recover", cause)),
    Effect.orDie,
  );
