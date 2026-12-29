import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { FakeCodexState } from "../fixtures/fake-codex";

const source = resolve(import.meta.dirname, "../fixtures/fake-codex.ts");

/** Writes the fake `codex` to `executable`, with its state and log beside it. */
export function installFakeCodex(executable: string, state: FakeCodexState, program = source) {
  const log = `${executable}.log`;
  const stateFile = `${executable}.json`;
  mkdirSync(dirname(executable), { recursive: true });
  writeFileSync(log, "");
  writeFileSync(stateFile, JSON.stringify(state));
  writeFileSync(
    executable,
    `#!/bin/sh\nexport FAKE_CODEX_LOG="${log}" FAKE_CODEX_STATE="${stateFile}"\nexec "${process.execPath}" "${program}" "$@"\n`,
  );
  chmodSync(executable, 0o755);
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
    log: entries,
    /** From its next start on. */
    change: (next: Partial<FakeCodexState>) =>
      writeFileSync(stateFile, JSON.stringify({ ...state, ...next })),
    requests: () => entries().filter(({ event }) => event === "request"),
    /** Its processes that still run, helpers included. */
    left: () => entries().filter(({ event, pid }) => event === "start" && running(pid)),
  };
}

export const codexAccount = {
  account: { type: "chatgpt", email: "ada@example.com", planType: "plus", workspaceName: null },
  userId: "user-1",
  requiresOpenaiAuth: true,
};
const main = {
  limitId: "codex",
  limitName: null,
  primary: { usedPercent: 37, windowDurationMins: 300, resetsAt: 1_798_340_400 },
  secondary: { usedPercent: 64, windowDurationMins: 10_080, resetsAt: 1_798_700_400 },
  credits: { hasCredits: false, unlimited: false, balance: null },
  individualLimit: null,
  planType: "plus",
};
/** Shaped after the types that Codex 0.180.0 generates. The numbers are made up. */
export const codexUsage = {
  ordinaryUsageAllowed: true,
  rateLimits: main,
  rateLimitsByLimitId: {
    codex: main,
    codex_other: {
      limitId: "codex_other",
      limitName: "GPT-Test-Spark",
      primary: { usedPercent: 0, windowDurationMins: 43_200, resetsAt: null },
      secondary: null,
      individualLimit: { limit: "50", used: "10", remainingPercent: 80, resetsAt: 1_798_700_400 },
    },
  },
  accountId: "account-1",
};
