import { existsSync, readFileSync, watch, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, URL } from "node:url";
import process from "node:process";
import { writeWholeFile } from "../helpers/write-whole-file.ts";
const [root, name, mode = "wait"] = process.argv.slice(2);
if (["detached", "parallel", "alongside", "workers", "ended-launch"].includes(mode)) {
  const executable = fileURLToPath(
    new URL("../../scripts/electron-queue-executable.sh", import.meta.url),
  );
  const shim = fileURLToPath(
    new URL("../../scripts/electron-queue-executable.mjs", import.meta.url),
  );
  const launch = (jobName, { alongside = false, worker = "" } = {}) =>
    new Promise((resolve, reject) => {
      const child = spawn(executable, [fileURLToPath(import.meta.url), root, jobName], {
        detached: true,
        stdio: "inherit",
        env: {
          ...process.env,
          CAKE_QUEUED_ELECTRON_NODE: process.execPath,
          CAKE_QUEUED_ELECTRON_SHIM: shim,
          CAKE_QUEUED_ELECTRON_EXECUTABLE: process.execPath,
          CAKE_ELECTRON_QUEUE_ALONGSIDE: alongside ? "1" : "",
          CAKE_ELECTRON_QUEUE_WORKER: worker,
        },
      });
      child.once("error", reject);
      child.once("exit", resolve);
    });
  if (mode === "alongside") {
    const first = launch(name);
    await new Promise((resolve, reject) => {
      const check = () => {
        if (existsSync(join(root, `${name}.started`))) {
          watcher.close();
          resolve();
        }
      };
      const watcher = watch(root, check);
      watcher.once("error", reject);
      check();
    });
    await Promise.all([first, launch(`${name}-second`, { alongside: true })]);
  } else if (mode === "ended-launch") {
    // The launch is over before the supervisor looks at it.
    const { pid } = spawnSync(process.execPath, ["-e", ""]);
    const socket = connect(process.env.CAKE_ELECTRON_QUEUE_SOCKET);
    await new Promise((resolve) => socket.write(`${JSON.stringify({ pid })}\n`, resolve));
    await launch(name);
    socket.destroy();
  } else if (mode === "workers") {
    // Two workers of one run, each with its own application.
    await Promise.all(["0", "1"].map((worker) => launch(`${name}-${worker}`, { worker })));
  } else
    await Promise.all([launch(name), ...(mode === "parallel" ? [launch(`${name}-second`)] : [])]);
} else if (mode === "boundary") {
  // A run step (nested harness) versus a shell command started by the Cake application.
  const { leaveLaunchingRun } = await import("../../src/main/electron-run-boundary.ts");
  const appEnv = { ...process.env };
  leaveLaunchingRun(appEnv);
  const queue = fileURLToPath(new URL("../../scripts/electron-run-queue.mjs", import.meta.url));
  const probe = (env) =>
    JSON.parse(
      spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { isElectronRun } from ${JSON.stringify(queue)};
          console.log(JSON.stringify({ nested: isElectronRun(),
            socket: Boolean(process.env.CAKE_ELECTRON_QUEUE_SOCKET) }));`,
        ],
        { env, encoding: "utf8" },
      ).stdout,
    );
  writeFileSync(
    join(root, `${name}.json`),
    JSON.stringify({ runStep: probe(process.env), startedByApp: probe(appEnv) }),
  );
} else {
  writeWholeFile(
    join(root, `${name}.started`),
    JSON.stringify({
      pid: process.pid,
      cwd: process.cwd(),
      workers: process.env.CAKE_ELECTRON_WORKERS,
      state: {
        CAKE_ELECTRON_USER_DATA: process.env.CAKE_ELECTRON_USER_DATA,
        CAKE_HOME: process.env.CAKE_HOME,
        PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
      },
    }),
  );
  const release = join(root, `${name}.release`);
  const finish = () => {
    if (existsSync(release)) process.exit(Number(readFileSync(release, "utf8")));
  };
  watch(dirname(release), finish);
  finish();
}
