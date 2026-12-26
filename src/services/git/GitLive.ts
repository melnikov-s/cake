import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Effect, Layer } from "effect";
import { Git, GitError, type GitRunner } from "./Git";
import { shutdownDiagnostics, shutdownResource } from "../diagnostics/shutdown-diagnostics";

const execFileAsync = promisify(execFile);
const maxBuffer = 4_000_000;

export const makeGitLive = (runner?: GitRunner): Layer.Layer<Git> => {
  const runUnsafe: GitRunner =
    runner ??
    (async (workingDirectory, arguments_, options) => {
      const pending = execFileAsync("git", [...arguments_], {
        cwd: workingDirectory,
        maxBuffer,
        env: options?.env ? { ...process.env, ...options.env } : undefined,
      });
      // Git may exit before draining stdin. The resulting EPIPE has no other listener and
      // would crash the process instead of failing this command.
      let stdinError: unknown;
      if (options?.stdin !== undefined)
        pending.child.stdin
          ?.on("error", (error) => {
            stdinError = error;
          })
          .end(options.stdin);
      const { stdout } = await pending;
      if (stdinError !== undefined) throw stdinError;
      return stdout;
    });

  const service = Git.of({
    run: Effect.fn("Git.run")((workingDirectory, arguments_, options) =>
      Effect.annotateCurrentSpan("git", arguments_[0]).pipe(
        Effect.andThen(
          Effect.tryPromise({
            try: () =>
              shutdownDiagnostics.promise("git.run", shutdownResource(workingDirectory), () =>
                runUnsafe(workingDirectory, arguments_, options),
              ),
            catch: (cause) =>
              new GitError({
                operation: `git ${arguments_.join(" ")}`,
                workingDirectory,
                message: cause instanceof Error ? cause.message : String(cause),
              }),
          }),
        ),
      ),
    ),
  });

  return Layer.succeed(Git, service);
};
