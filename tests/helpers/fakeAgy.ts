import { mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { join, resolve } from "node:path";
import type { FakeAgyState } from "../fixtures/fake-agy";
import { installFakeProgram } from "./fakeProgram";

const source = resolve(import.meta.dirname, "../fixtures/fake-agy.ts");

/**
 * Installs the fake `agy` under `root`. The environment names it via `CAKE_ANTIGRAVITY_EXECUTABLE`
 * and isolates `GEMINI_HOME`, so a test can never reach a real `agy` or logged-in account.
 */
export function installFakeAgy(root: string, initial: FakeAgyState = {}, program = source) {
  const directory = join(root, "agy");
  const executable = join(directory, "agy");
  const log = join(directory, "log.jsonl");
  const state = join(directory, "state.json");
  const geminiHome = join(directory, "gemini");
  mkdirSync(join(geminiHome, "antigravity-cli"), { recursive: true });
  writeFileSync(
    join(geminiHome, "google_accounts.json"),
    JSON.stringify({ active: "ada@example.com" }),
  );
  writeFileSync(log, "");
  writeFileSync(state, JSON.stringify(initial));
  installFakeProgram(executable, program);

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
    geminiHome,
    env: {
      CAKE_ANTIGRAVITY_EXECUTABLE: executable,
      GEMINI_HOME: geminiHome,
      FAKE_AGY_LOG: log,
      FAKE_AGY_STATE: state,
    },
    set: (next: FakeAgyState) => {
      writeFileSync(state + ".next", JSON.stringify(next));
      renameSync(state + ".next", state);
    },
    log: entries,
    kill: () => {
      const started = entries().findLast(({ event }) => event === "start");
      if (started?.pid) process.kill(started.pid);
    },
    async ended() {
      while (entries().some(({ event, pid }) => event === "start" && running(pid)))
        // test-time: process — The detached CLI is not our child; only the OS can report that its PID is gone.
        await new Promise((resolve) => setTimeout(resolve, 10));
    },
  };
}
