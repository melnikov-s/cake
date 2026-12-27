import { spawn } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

export interface FakeCodexState {
  /** What `account/read` answers. */
  readonly account?: unknown;
  /** What `account/rateLimits/read` answers. Without it, the request fails. */
  readonly usage?: unknown;
  /** Never answers this method. */
  readonly silentOn?: string;
  /** Exits when this method arrives. */
  readonly crashesOn?: string;
  /** Is signed out from the second start on. */
  readonly signsOut?: boolean;
  /** Ignores a closed input and a polite request to stop, as does the helper it starts. */
  readonly stubborn?: boolean;
}

const record = (entry: Record<string, unknown>) =>
  appendFileSync(process.env.FAKE_CODEX_LOG!, `${JSON.stringify(entry)}\n`);
const state: FakeCodexState = JSON.parse(readFileSync(process.env.FAKE_CODEX_STATE!, "utf8"));
const again = readFileSync(process.env.FAKE_CODEX_LOG!, "utf8").includes('"start"');
const send = (message: object) => process.stdout.write(`${JSON.stringify(message)}\n`);

record({
  event: "start",
  pid: process.pid,
  args: process.argv.slice(2),
  openaiApiKey: process.env.OPENAI_API_KEY ?? null,
});
if (state.stubborn) {
  process.on("SIGTERM", () => record({ event: "asked to stop" }));
  setInterval(() => undefined, 1_000);
  const ignore = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)";
  const helper = spawn(process.execPath, ["-e", ignore], { stdio: "ignore" });
  record({ event: "start", pid: helper.pid });
}
process.stderr.write("signed in as ada@example.com\n");

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  record({ event: "request", method, params });
  if (method === state.crashesOn) process.exit(1);
  if (id === undefined || method === state.silentOn) return;
  // Codex sends notices and its own requests between its answers.
  send({ id, method: "attestation/generate", params: {} });
  send({ method: "account/updated", params: { authMode: "chatgpt" } });
  if (method === "initialize") send({ id, result: { userAgent: "fake" } });
  else if (method === "account/read")
    send({ id, result: state.signsOut && again ? { account: null } : state.account });
  else if (method === "account/rateLimits/read" && state.usage !== undefined)
    send({ id, result: state.usage });
  else send({ id, error: { code: -32000, message: "refused for ada@example.com" } });
});
