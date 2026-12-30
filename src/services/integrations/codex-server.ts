import { spawn, type ChildProcess } from "node:child_process";
import { access, constants, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { Option, Schema } from "effect";
import type { Json, Options } from "../../integration-sdk";
import type { AgentProcess } from "../diagnostics/agent-process";
import { trackHostedHelper } from "../diagnostics/native-helpers";
/** A failure written for the user. It never repeats a raw RPC error,
 * which can name the account. */
export class CodexUnavailable extends Error {}

export const answerTimeout = 30_000;
const exitGrace = 2_000;

/** What would replace the user's ChatGPT sign-in, or turn a program of Electron's into Node. */
const removedVariables = [
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "CODEX_ACCESS_TOKEN",
  "ELECTRON_RUN_AS_NODE",
];

/**
 * The user's own `codex`, or else the one in the ChatGPT app. OpenAI doesn't document that place,
 * so an update can move it. `CAKE_CODEX_EXECUTABLE` names one exact program, and nothing else is
 * then tried.
 */
async function locate(env: NodeJS.ProcessEnv): Promise<string> {
  const home = env.HOME ?? homedir();
  const chosen = env.CAKE_CODEX_EXECUTABLE;
  const inApp = "Applications/ChatGPT.app/Contents/Resources/codex-cli/bin";
  const directories = [
    ...(env.PATH ?? "").split(delimiter).filter(Boolean),
    // Where OpenAI's installer puts it, in case the shell's PATH was not read.
    join(home, ".local/bin"),
    join(home, inApp),
    join("/", inApp),
  ];
  for (const candidate of chosen
    ? [chosen]
    : directories.map((directory) => join(directory, "codex")))
    try {
      await access(candidate, constants.X_OK);
      if ((await stat(candidate)).isFile()) return candidate;
    } catch {
      // Try the next place.
    }
  throw new CodexUnavailable("Codex isn’t installed.");
}

/** Ends the program and whatever it started, which share a process group. */
async function stop(child: ChildProcess, exited: Promise<unknown>, answers: boolean) {
  const { pid } = child;
  if (pid === undefined) return;
  const kill = (signal: NodeJS.Signals) => {
    try {
      process.kill(-pid, signal);
    } catch {
      // Nothing is left.
    }
  };
  const gone = () => Promise.race([exited, delay(exitGrace, undefined, { ref: false })]);
  child.stdin?.destroy();
  // It exits by itself once its input closes, and can then finish writing its own files.
  if (answers) await gone();
  kill("SIGTERM");
  await gone();
  kill("SIGKILL");
  await exited;
}

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.optionalKey(Schema.Union([Schema.Int, Schema.String])),
      method: Schema.optionalKey(Schema.String),
      params: Schema.optionalKey(Schema.Json),
      result: Schema.optionalKey(Schema.Json),
      error: Schema.optionalKey(Schema.Unknown),
    }),
  ),
);

export interface Handlers {
  notice?(method: string, params: Json): void;
  call?(method: string, params: Json): Promise<Json>;
  exited?(error: Error): void;
}
type Pending = {
  method: string;
  resolve: (value: Json) => void;
  reject: (err: Error) => void;
};

export type CodexServer = Awaited<ReturnType<typeof startCodex>>;

/** One stdio connection per owner. A deadline bounds each RPC, not the model turn. Never
 * request credentials, forward stderr, or put arbitrary protocol errors in diagnostics. */
export async function startCodex(
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  {
    cwd = env.HOME ?? homedir(),
    timeout = answerTimeout,
    session,
    observer,
  }: {
    observer?: AgentProcess;
    cwd?: string;
    timeout?: number;
    session?: Handlers;
  } = {},
) {
  const program = await locate(env);
  signal.throwIfAborted();
  const inherited = { ...env };
  for (const name of removedVariables) delete inherited[name];
  const child = spawn(program, ["app-server"], {
    cwd,
    env: inherited,
    detached: true,
    stdio: ["pipe", "pipe", "ignore"],
  });
  observer?.observe(child);
  const tracked = trackHostedHelper(child, "Codex");
  const exited = new Promise((resolve) => child.once("close", resolve));
  const pending = new Map<number, Pending>();
  let next = 0;
  let closing: Promise<void> | undefined;
  const send = (message: Options) => {
    if (!closing) child.stdin.write(JSON.stringify(message) + "\n");
  };
  const close = (reason?: Error, request: "abort" | "timeout" | "close" | "startup" = "close") => {
    if (closing) return closing;
    signal.removeEventListener("abort", abort);
    observer?.stopping(request);
    tracked.stopping();
    closing = stop(child, exited, !reason);
    for (const p of pending.values()) p.reject(reason ?? new CodexUnavailable("Codex was closed."));
    pending.clear();
    if (reason) session?.exited?.(reason);
    return closing;
  };
  const abort = () =>
    void close(
      signal.reason instanceof DOMException && signal.reason.name === "TimeoutError"
        ? new CodexUnavailable("Codex took too long to answer.")
        : new CodexUnavailable("Codex was canceled."),
      signal.reason instanceof DOMException && signal.reason.name === "TimeoutError"
        ? "timeout"
        : "abort",
    );
  signal.addEventListener("abort", abort, { once: true });
  child.once("error", () => void close(new CodexUnavailable("Codex couldn’t start.")));
  child.once(
    "close",
    () =>
      void close(
        new CodexUnavailable(
          session ? "Codex stopped unexpectedly." : "Codex stopped before it reported plan usage.",
        ),
      ),
  );
  child.stdin.on("error", () => undefined);
  createInterface({ input: child.stdout }).on("line", (line) => {
    if (closing) return;
    const msg = Option.getOrUndefined(decode(line));
    if (!msg) return;
    const { id, method, params = null, error, result } = msg;
    if (method) {
      if (id === undefined) session?.notice?.(method, params);
      else if (session) {
        const unsupported = () =>
          send({ id, error: { code: -32601, message: "Unsupported Codex request" } });
        if (session.call)
          void session.call(method, params).then((result) => send({ id, result }), unsupported);
        else unsupported();
      }
    } else if (Schema.is(Schema.Int)(id)) {
      const p = pending.get(id);
      if (error !== undefined)
        p?.reject(
          new CodexUnavailable(
            session ? `Codex refused ${p.method}.` : "Codex couldn’t get plan usage from OpenAI.",
          ),
        );
      else if (result !== undefined) p?.resolve(result);
    }
  });
  async function request<A>(
    method: string,
    schema: Schema.Codec<A, unknown>,
    params?: Options,
    limit = timeout,
  ) {
    if (closing) throw new CodexUnavailable("Codex is no longer running.");
    const id = ++next;
    const answer = Promise.withResolvers<Json>();
    pending.set(id, { ...answer, method });
    const timer = setTimeout(
      () => void close(new CodexUnavailable("Codex took too long to answer."), "timeout"),
      limit,
    );
    try {
      send({ id, method, ...(params ? { params } : null) });
      return Option.getOrThrowWith(
        Schema.decodeUnknownOption(schema)(await answer.promise),
        () => new CodexUnavailable("Codex’s answer has an unknown format."),
      );
    } finally {
      clearTimeout(timer);
      pending.delete(id);
    }
  }
  try {
    const { userAgent } = await request("initialize", Schema.Struct({ userAgent: Schema.String }), {
      clientInfo: { name: "cake", title: "Cake", version: "0.1.0" },
      ...(session ? { capabilities: { experimentalApi: true } } : null),
    });
    send({ method: "initialized" });
    return { request, userAgent, close };
  } catch (error) {
    await close(undefined, "startup");
    throw error;
  }
}
