import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { FakeClaudeState } from "../fixtures/fake-claude";
import { installFakeProgram, node } from "./fakeProgram";

const source = resolve(import.meta.dirname, "../fixtures/fake-claude.ts");

/**
 * Installs the fake `claude` under `root`. The environment names it exactly, so a test cannot
 * reach a real one that happens to be installed on this computer.
 */
export function installFakeClaude(
  root: string,
  initial: FakeClaudeState = {},
  /** Its source, for a caller that was bundled into another directory. */
  program = source,
) {
  const directory = join(root, "claude");
  const executable = join(directory, "claude");
  const log = join(directory, "log.jsonl");
  const state = join(directory, "state.json");
  const config = join(directory, "config");
  mkdirSync(config, { recursive: true });
  writeFileSync(log, "");
  writeFileSync(state, JSON.stringify(initial));
  const script = installFakeProgram(executable, program);
  const entries = (): Record<string, any>[] =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  const running = (pid: number) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  return {
    executable,
    /**
     * Puts a company's launcher in front, which adds settings of its own to every start, unless
     * the caller passes some. Modeled on a real one.
     */
    wrap(settings: Record<string, unknown>) {
      const added = join(directory, "company-settings.json");
      writeFileSync(added, JSON.stringify(settings));
      writeFileSync(
        executable,
        `#!/bin/sh
for arg in "$@"; do case "$arg" in --settings|--settings=*|--version) own=1;; esac; done
[ -n "$own" ] || set -- --settings "${added}" "$@"
exec "${node}" "${script}" "$@"
`,
      );
    },
    config,
    env: {
      CAKE_CLAUDE_EXECUTABLE: executable,
      CLAUDE_CONFIG_DIR: config,
      FAKE_CLAUDE_LOG: log,
      FAKE_CLAUDE_STATE: state,
    },
    set: (next: FakeClaudeState) => writeFileSync(state, JSON.stringify(next)),
    /** Everything the fake was started with and told, oldest first. */
    log: entries,
    /** Lets a fake that waits for `name` go on. */
    signal: (name: string, says: string) => writeFileSync(join(config, `signal-${name}`), says),
    /** Ends the newest session's program from outside, as a crash or the system would. */
    kill: () => {
      const session = entries().findLast(({ args }) =>
        args?.some((arg: string) => /^--(?:session-id|resume)=/.test(arg)),
      );
      process.kill(session?.pid);
    },
    /** Resolves once every fake that was started has exited. */
    async ended() {
      while (entries().some(({ event, pid }) => event === "start" && running(pid)))
        // test-time: process — The detached CLI is not our child; only the OS can report that its PID is gone.
        await new Promise((resolve) => setTimeout(resolve, 10));
    },
  };
}
