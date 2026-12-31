import { spawn } from "node:child_process";
import { Context, Duration, Effect, Layer } from "effect";
import { checkTimeLimitSeconds } from "../../contracts/triggers/trigger-data";

export type CheckResult =
  | { readonly status: "output"; readonly output: string }
  | { readonly status: "quiet" }
  | { readonly status: "failed"; readonly message: string };

const maximumOutput = 8_000;
const maximumError = 500;
const stopGrace = 1_000;
const stopPoll = 20;

/** Runs one custom check. Whatever it started ends with it, however the run ends. */
export class CheckRunner extends Context.Service<
  CheckRunner,
  {
    readonly run: (check: {
      readonly script: string;
      readonly directory: string;
    }) => Effect.Effect<CheckResult>;
  }
>()("cake/services/triggers/CheckRunner") {
  static readonly layer = Layer.sync(CheckRunner, () => CheckRunner.of({ run: runCheck }));
}

const signalGroup = (pid: number, signal: NodeJS.Signals | 0) => {
  try {
    return process.kill(-pid, signal);
  } catch {
    return false;
  }
};
/** The script leads a process group, which its background commands belong to as well. */
const endGroup = async (pid: number) => {
  for (const signal of ["SIGTERM", "SIGKILL"] as const) {
    signalGroup(pid, signal);
    const deadline = Date.now() + stopGrace;
    while (signalGroup(pid, 0) && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, stopPoll));
    if (!signalGroup(pid, 0)) return;
  }
};

/** Keeps the start of a stream and reads the rest, so that a full pipe never stalls the script. */
const collect = (stream: NodeJS.ReadableStream, maximum: number) => {
  let text = "";
  let more = false;
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    if (text.length < maximum) text += chunk;
    else more = true;
  });
  return () => (more || text.length > maximum ? `${text.slice(0, maximum)}…` : text).trim();
};

const runCheck = Effect.fn("CheckRunner.run")(function* ({
  script,
  directory,
}: {
  readonly script: string;
  readonly directory: string;
}) {
  return yield* Effect.acquireUseRelease(
    Effect.sync(() => {
      const child = spawn("/bin/sh", ["-c", script], {
        cwd: directory,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const output = collect(child.stdout, maximumOutput);
      const problem = collect(child.stderr, maximumError);
      const ended = new Promise<CheckResult>((resolve) => {
        child.once("error", (error) => resolve({ status: "failed", message: error.message }));
        // Not "close", which a command left in the background would hold up.
        child.once("exit", (code, signal) =>
          setImmediate(() => {
            if (code !== 0)
              return resolve({
                status: "failed",
                message:
                  problem() || (signal ? `Stopped by ${signal}` : `Ended with exit code ${code}`),
              });
            const text = output();
            resolve(text ? { status: "output", output: text } : { status: "quiet" });
          }),
        );
      });
      return { pid: child.pid, ended };
    }),
    ({ ended }) =>
      Effect.promise(() => ended).pipe(
        Effect.timeoutOrElse({
          duration: Duration.seconds(checkTimeLimitSeconds),
          orElse: () =>
            Effect.succeed<CheckResult>({
              status: "failed",
              message: `Took longer than ${checkTimeLimitSeconds} seconds and was stopped`,
            }),
        }),
      ),
    ({ pid }) => (pid === undefined ? Effect.void : Effect.promise(() => endGroup(pid))),
  );
});
