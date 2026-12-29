import { spawn } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeLimitShell } from "../../../../src/services/cake-chats/limitedShell";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "cake limited shell "));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const limited = (options?: { terminalOnly?: boolean }, shell = "/bin/bash") =>
  makeLimitShell(join(root, "shells"), 1)(shell, options);
/** Runs it as agents do: in a process group of its own. */
const run = ([program, ...args]: readonly [string, ...string[]], input = "") =>
  new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(program, args, { cwd: root, detached: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.stdin.end(input);
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, stdout, stderr }));
  });
const startedProcesses = async () =>
  (await readFile(join(root, "pids"), "utf8")).trim().split("\n").map(Number);
const isRunning = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
const slow = "sh -c 'echo $$ >> pids; exec sleep 600'";

// Linux often has dash as /bin/sh, and macOS has bash. A Mac has both, so it can test both.
const shells: readonly (readonly [name: string, by: readonly [] | readonly [string]])[] = [
  ["the system's sh", []],
  ...(existsSync("/bin/dash") && realpathSync("/bin/dash") !== realpathSync("/bin/sh")
    ? [["dash", ["/bin/dash"]] as const]
    : []),
];

describe.each(shells)("run by %s", (_name, by) => {
  it("passes on arguments, input, both outputs and the exit code", async () => {
    const program = await limited();
    expect(basename(program)).toBe("bash");
    expect(
      await run(
        [...by, program, "-c", 'cat; echo "$0 $1"; echo bad >&2; exit 7', "zero", "one two"],
        "in ",
      ),
    ).toEqual({ code: 7, stdout: "in zero one two\n", stderr: "bad\n" });
  });

  it("gives the command no descriptors of its own", async () => {
    const command =
      "for fd in 3 4 5 6 7 8 9; do { true <&$fd; } 2>/dev/null && echo $fd; done; echo end";
    expect((await run([...by, await limited(), "-c", command])).stdout).toBe("end\n");
  });

  it("runs a command without an open input", async () => {
    const closed = ["/bin/bash", "-c", 'exec "$@" <&-', "bash"] as const;
    expect(
      await run([...closed, ...by, await limited(), "-c", "echo quick; exit 3"]),
    ).toMatchObject({
      code: 3,
      stdout: "quick\n",
    });
  });

  it("runs a shell whose path needs quotes", async () => {
    const shell = join(root, "it's $HOME");
    await symlink("/bin/bash", shell);
    const { stdout } = await run([...by, await limited({}, shell), "-c", "echo quick"]);
    expect(stdout).toBe("quick\n");
  });

  it.each([
    [
      "a command that ignores the request to end",
      `trap '' TERM; ${slow} & while :; do sleep 0.1; done`,
    ],
    ["a command that takes over the signals", `trap : ALRM TERM HUP USR1; ${slow}; ${slow}`],
    [
      "a child in a process group of its own",
      `${slow} & "${process.execPath}" -e 'const { pid } = require("child_process").spawn("sleep", ["600"], { detached: true }); require("fs").appendFileSync("pids", pid + "\\n"); setTimeout(() => {}, 600_000)'`,
    ],
  ])("stops %s", async (_, command) => {
    const { code, stdout } = await run([...by, await limited(), "-c", command]);
    expect(code).toBe(124);
    expect(stdout).toMatch(/^\nCake stopped this command .* longer than 1 seconds\..*\n$/);
    expect((await startedProcesses()).filter(isRunning)).toEqual([]);
  });

  it("still stops the command if the program itself was killed", async () => {
    await run([...by, await limited(), "-c", `kill -KILL $PPID; ${slow}`]);
    expect(await startedProcesses()).toHaveLength(1);
    await expect
      .poll(async () => (await startedProcesses()).filter(isRunning), { timeout: 4_000 })
      .toEqual([]);
  });

  // Claude Code's sandbox forbids ps, as every sandbox on macOS does.
  it.runIf(existsSync("/usr/bin/sandbox-exec"))("stops commands in a sandbox", async () => {
    const program = await limited();
    const inSandbox = (command: string) =>
      run([
        "/usr/bin/sandbox-exec",
        "-p",
        "(version 1)(allow default)",
        ...by,
        program,
        "-c",
        command,
      ]);
    expect(await inSandbox("echo quick; exit 3")).toMatchObject({ code: 3, stdout: "quick\n" });
    expect((await inSandbox(`echo begun; ${slow}`)).stdout).toMatch(/^begun\n\nCake stopped/);
    // It can't see what is left behind, so it doesn't wait for that, but still ends it.
    await inSandbox(`${slow} >/dev/null 2>&1 &`);
    await expect.poll(startedProcesses).toHaveLength(2);
    await expect
      .poll(async () => (await startedProcesses()).filter(isRunning), { timeout: 4_000 })
      .toEqual([]);
  });

  it("limits only what writes to a terminal, if asked", async () => {
    const program = await limited({ terminalOnly: true });
    expect(await run([...by, program, "-c", "sleep 1.5; echo finished"])).toMatchObject({
      code: 0,
      stdout: "finished\n",
    });
  });
});
