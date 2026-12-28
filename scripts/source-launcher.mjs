/* global clearTimeout, console, process, setTimeout */
/** @import { SourceLauncherOptions } from "./source-launcher.mjs" */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

/** Cake usually starts within ten seconds. This also ends a start that waits at an error dialog. */
const START_TIMEOUT_MS = 120_000;
/** A restart that Cake asked for happens even if closing gets stuck. */
const EXIT_TIMEOUT_MS = 60_000;
const DETAILS_LIMIT = 8_000;

/**
 * Keeps one Cake running. When it asks to restart into another build, that build starts next. If
 * the new build can't start, the previous one starts again and is told why.
 *
 * Messages from Cake: `cake:restart` names the next build's directory and what to hand over to it,
 * and `cake:started` says that this build works. Neither depends on the version of either side.
 * The answer to the second is `cake:accepted`: from then on the previous build does not start again.
 * `acknowledges` tells Cake to expect it, because earlier launchers do not answer.
 * @param {SourceLauncherOptions} options
 */
export function superviseCake({
  directory: first,
  spawn,
  startTimeoutMs = START_TIMEOUT_MS,
  exitTimeoutMs = EXIT_TIMEOUT_MS,
}) {
  let child;
  let stopping = false;

  const run = (directory, launch) =>
    new Promise((resolve) => {
      let next;
      let started = false;
      let timedOut = false;
      let details = "";
      let timer;
      const finish = (exit) => {
        clearTimeout(timer);
        resolve({ next, started, timedOut, details: details.trim(), ...exit });
      };
      try {
        child = spawn(directory, { ...launch, acknowledges: true });
      } catch (error) {
        details = String(error?.stack ?? error);
        return finish({ code: 1 });
      }
      child.stderr?.on("data", (chunk) => {
        process.stderr.write(chunk);
        if (!started) details = (details + chunk).slice(-DETAILS_LIMIT);
      });
      child.on("message", (message) => {
        // After the timeout it is already being replaced.
        if (message?.type === "cake:started" && !timedOut) {
          started = true;
          clearTimeout(timer);
          // It may have ended since. Then nobody needs the answer.
          child.send?.({ type: "cake:accepted" }, () => {});
        }
        if (message?.type === "cake:restart") {
          next = { directory: message.directory, handoff: message.handoff };
          // An earlier signal did not end Cake: the user chose to keep it open.
          stopping = false;
          clearTimeout(timer);
          timer = setTimeout(() => child.kill("SIGKILL"), exitTimeoutMs);
        }
      });
      child.once("error", (error) => {
        details += String(error?.stack ?? error);
        finish({ code: 1 });
      });
      child.once("exit", (code, signal) => finish({ code: signal ? 1 : (code ?? 0) }));
      if (launch.trial)
        timer = setTimeout(() => {
          timedOut = true;
          child.kill("SIGKILL");
        }, startTimeoutMs);
    });

  const supervise = async () => {
    let current = { directory: first, launch: { trial: false } };
    let previous;
    for (;;) {
      const result = await run(current.directory, current.launch);
      if (stopping) return result.code;
      if (result.next) {
        previous = current.directory;
        const { directory, handoff } = result.next;
        current = { directory, launch: { trial: true, handoff } };
        console.error("[cake] Starting the updated build.");
        continue;
      }
      // Cake exits with 0 when the user quits it, also while it is still starting.
      if (current.launch.trial && !result.started && result.code !== 0) {
        const message = result.timedOut
          ? `The new version did not start within ${startTimeoutMs / 1_000} seconds.`
          : "The new version stopped while it was starting.";
        console.error(`[cake] ${message} Starting the previous build again.`);
        current = {
          directory: previous,
          launch: {
            trial: false,
            handoff: current.launch.handoff,
            failure: { message, details: result.details },
          },
        };
        continue;
      }
      return result.code;
    }
  };

  return {
    done: supervise(),
    /** @param {NodeJS.Signals} signal */
    stop(signal) {
      stopping = true;
      child?.kill(signal);
    },
  };
}

const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));

/** The build of the last update, unless `out/` was built from the same commit or a later one.
 * @param {{ root: string; output: string; builds: string }} options */
export async function installedUpdate({ root, output, builds }) {
  try {
    const { directory, commit } = await readJson(join(builds, "installed.json"));
    if (!existsSync(join(directory, "out", "main", "main.js"))) return undefined;
    if (!existsSync(join(output, "main", "main.js"))) return directory;
    const built = await readJson(join(output, "main", "source-build.json"));
    if (built.commit === commit) return undefined;
    execFileSync("git", ["merge-base", "--is-ancestor", built.commit, commit], {
      cwd: root,
      stdio: "ignore",
    });
    return directory;
  } catch {
    // Without both commits there is no evidence that the update is newer.
    return undefined;
  }
}
