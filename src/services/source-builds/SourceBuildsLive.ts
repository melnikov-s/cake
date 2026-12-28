import { randomUUID } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import { Effect, FileSystem, Layer, Path, Schedule, Stream } from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { Git } from "../git/Git";
import { atomicWriteFile } from "../storage/internal/atomicFile";
import { SourceBuildError, SourceBuilds } from "./SourceBuilds";

const DETAILS_CHARACTERS = 8_000;
/** The reflog tells about new commits. This only covers a file event that never came. */
const RECHECK_INTERVAL = "5 minutes";

export interface SourceBuildsOptions {
  readonly root: string;
  readonly builds: string;
  /** The running build. A first start runs from a temporary copy outside `builds`. */
  readonly directory: string;
  readonly build: { readonly commit: string; readonly mode: "full" | "slim" };
}

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export const makeSourceBuildsLive = (options: SourceBuildsOptions) =>
  Layer.effect(
    SourceBuilds,
    Effect.gen(function* () {
      const git = yield* Git;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const { root, builds, directory: running } = options;
      /** The output of the current step. */
      const logPath = path.join(builds, "update.log");

      /** Not with `fs`: Electron takes the archives in `node_modules/electron` for directories, so it
       * can't delete them. */
      const removeBuild = Effect.fn("SourceBuilds.removeBuild")(function* (directory: string) {
        const exitCode = yield* spawner.exitCode(
          ChildProcess.make("/bin/rm", ["-rf", directory], {
            stdin: "ignore",
            stdout: "ignore",
            stderr: "ignore",
          }),
        );
        if (exitCode !== 0)
          return yield* new SourceBuildError({
            message: "An earlier build could not be deleted.",
            details: directory,
          });
      });

      const newerCommits = Effect.fn("SourceBuilds.newerCommits")(function* () {
        const range = `${options.build.commit}..HEAD`;
        return yield* git
          .run(root, ["merge-base", "--is-ancestor", options.build.commit, "HEAD"])
          .pipe(
            Effect.andThen(git.run(root, ["rev-list", "--count", range])),
            Effect.map((count) => Number(count.trim())),
            // Another branch, or a commit that no longer exists: nothing is newer.
            Effect.orElseSucceed(() => 0),
          );
      });

      const checkoutChanges = () =>
        Stream.unwrap(
          Effect.gen(function* () {
            // Git appends to this file whenever the checkout moves to another commit.
            const log = yield* git.run(root, ["rev-parse", "--git-path", "logs/HEAD"]);
            return fileSystem.watch(path.dirname(path.resolve(root, log.trim())));
          }),
        ).pipe(
          Stream.catch((error) =>
            Stream.fromEffect(
              Effect.logWarning("Cake cannot watch its checkout for new commits", error),
            ).pipe(Stream.drain),
          ),
          Stream.debounce("500 millis"),
          Stream.map(() => undefined),
          Stream.merge(
            Stream.fromSchedule(Schedule.spaced(RECHECK_INTERVAL)).pipe(
              Stream.map(() => undefined),
            ),
          ),
        );

      const logTail = fileSystem.readFileString(logPath).pipe(
        Effect.map((text) => stripVTControlCharacters(text).trim().slice(-DETAILS_CHARACTERS)),
        Effect.orElseSucceed(() => ""),
      );

      const run = Effect.fn("SourceBuilds.run")(function* (
        failure: string,
        workingDirectory: string,
        script: string,
        env: Readonly<Record<string, string | undefined>> = {},
      ) {
        const fail = (reason: string) =>
          Effect.gen(function* () {
            const details = [yield* logTail, reason].filter(Boolean).join("\n");
            return yield* new SourceBuildError({ message: failure, details });
          });
        const exitCode = yield* Effect.scoped(
          Effect.gen(function* () {
            const handle = yield* spawner.spawn(
              // The shell redirects the output, so that no full pipe can stall a build.
              ChildProcess.make("/bin/sh", ["-c", `exec >"$CAKE_UPDATE_LOG" 2>&1\n${script}`], {
                cwd: workingDirectory,
                // NODE_ENV=production would leave out the build tools.
                env: { NODE_ENV: undefined, CI: "1", ...env, CAKE_UPDATE_LOG: logPath },
                extendEnv: true,
                stdin: "ignore",
                stdout: "ignore",
                stderr: "ignore",
                forceKillAfter: "5 seconds",
              }),
            );
            return yield* handle.exitCode;
          }),
        ).pipe(Effect.catch((cause) => fail(messageOf(cause))));
        if (exitCode !== 0) return yield* fail(`Exit code ${exitCode}`);
      });

      const build: SourceBuilds["Service"]["build"] = Effect.fn("SourceBuilds.build")(
        function* (onStep) {
          const prepareFailed = (cause: unknown) =>
            new SourceBuildError({
              message: "The new version could not be prepared.",
              details: messageOf(cause),
            });
          yield* onStep("dependencies");
          const commit = (yield* git
            .run(root, ["rev-parse", "HEAD"])
            .pipe(Effect.mapError(prepareFailed))).trim();
          const directory = path.join(builds, `${commit.slice(0, 12)}-${randomUUID().slice(0, 8)}`);
          return yield* Effect.gen(function* () {
            yield* fileSystem
              .makeDirectory(directory, { recursive: true })
              .pipe(Effect.mapError(prepareFailed));
            const archive = path.join(directory, "source.tar");
            yield* git
              .run(root, ["archive", "--format=tar", `--output=${archive}`, commit])
              .pipe(Effect.mapError(prepareFailed));
            yield* run(
              "The new version could not be prepared.",
              directory,
              "tar -xf source.tar && rm source.tar",
            );
            yield* run(
              "The new version's dependencies could not be installed.",
              directory,
              "exec pnpm install --frozen-lockfile --prefer-offline",
            );
            yield* onStep("build");
            yield* run(
              "The new version could not be built.",
              directory,
              `exec node scripts/build.mjs ${options.build.mode}`,
              { CAKE_BUILD_COMMIT: commit },
            );
            return directory;
          }).pipe(
            Effect.onError(() =>
              removeBuild(directory).pipe(
                Effect.catch((error) =>
                  Effect.logWarning("Cake could not delete a failed build", error),
                ),
              ),
            ),
          );
        },
      );

      const selectRunning = Effect.fn("SourceBuilds.selectRunning")(
        function* () {
          if (!(yield* fileSystem.exists(builds))) return;
          const installed = path.join(builds, "installed.json");
          if (path.dirname(running) === builds) {
            const selection = JSON.stringify({ directory: running, commit: options.build.commit });
            const saved = yield* fileSystem
              .readFileString(installed)
              .pipe(Effect.orElseSucceed(() => undefined));
            // Only this build names itself, and only after its files were synced.
            if (saved !== selection) {
              // It is only minutes old, and naming it is no use if its files get lost.
              const exitCode = yield* spawner.exitCode(ChildProcess.make("/bin/sync"));
              if (exitCode !== 0) return yield* Effect.fail(`/bin/sync: exit code ${exitCode}`);
              yield* atomicWriteFile(
                fileSystem,
                path,
                installed,
                selection,
                (_stage, cause) => cause,
                { sync: true },
              );
            }
          } else yield* fileSystem.remove(installed, { force: true });
          // Every time: an earlier attempt may have failed here.
          yield* Effect.scoped(
            Effect.flatMap(fileSystem.open(builds, { flag: "r" }), (handle) => handle.sync),
          );
        },
        Effect.mapError(
          (cause) =>
            new SourceBuildError({
              message: "Cake could not keep this version for its next start.",
              details: messageOf(cause),
            }),
        ),
      );

      const deleteOthers = Effect.fn("SourceBuilds.deleteOthers")(
        function* () {
          if (!(yield* fileSystem.exists(builds))) return;
          for (const name of yield* fileSystem.readDirectory(builds)) {
            const entry = path.join(builds, name);
            if (entry === running || (yield* fileSystem.stat(entry)).type !== "Directory") continue;
            yield* removeBuild(entry);
          }
        },
        Effect.mapError(
          (cause) =>
            new SourceBuildError({
              message: "Cake could not clean up its earlier builds.",
              details: messageOf(cause),
            }),
        ),
      );

      return SourceBuilds.of({ newerCommits, checkoutChanges, build, selectRunning, deleteOthers });
    }),
  );
