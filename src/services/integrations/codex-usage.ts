import { spawn, type ChildProcess } from "node:child_process";
import { access, constants, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { Option, Schema } from "effect";
import type { PlanAccount, PlanLimit } from "../../contracts/models/plan-usage";
import type { JsonObject } from "../../contracts/serialization/json-contract";

/** Pi's provider for Codex. */
export const codexId = "openai-codex";

/** A reason Codex can't tell its usage, written for the user. It never repeats Codex's own words,
 * which can name the account. */
class CodexUnavailable extends Error {}

const answerTimeout = 30_000;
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

const Response = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.Int,
    result: Schema.optionalKey(Schema.Unknown),
    error: Schema.optionalKey(Schema.Unknown),
  }),
);
const decodeResponse = Schema.decodeUnknownOption(Response);

const maybe = <S extends Schema.Constraint>(schema: S) => Schema.optional(Schema.NullOr(schema));
const Account = Schema.Struct({
  account: Schema.NullOr(
    Schema.Struct({
      type: Schema.String,
      email: maybe(Schema.String),
      workspaceName: maybe(Schema.String),
      planType: maybe(Schema.String),
    }),
  ),
});
const Percent = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0));
/** In seconds. Within what a date can hold. */
const ResetTime = Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 8.64e12 }));
const Window = Schema.Struct({
  usedPercent: Percent,
  windowDurationMins: maybe(Schema.Finite),
  resetsAt: maybe(ResetTime),
});
const Limits = Schema.Struct({
  limitId: maybe(Schema.String),
  limitName: maybe(Schema.String),
  primary: maybe(Window),
  secondary: maybe(Window),
  individualLimit: maybe(
    Schema.Struct({
      limit: Schema.String,
      remainingPercent: Schema.Finite.check(Schema.isLessThanOrEqualTo(100)),
      resetsAt: maybe(ResetTime),
    }),
  ),
});
const Usage = Schema.Struct({
  rateLimits: Limits,
  /** Every limit, the one in `rateLimits` included. Absent in older versions. */
  rateLimitsByLimitId: maybe(Schema.Record(Schema.String, Limits)),
});

/** OpenAI names a period only by its length. */
function periodName(minutes: number | null | undefined) {
  if (!minutes || minutes < 0) return "Limit";
  const [count, unit] =
    minutes >= 1440
      ? [Math.round(minutes / 1440), "day"]
      : minutes >= 60
        ? [Math.round(minutes / 60), "hour"]
        : [Math.round(minutes), "minute"];
  if (unit === "day" && count === 7) return "Week";
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

function planLimits({ rateLimits, rateLimitsByLimitId }: typeof Usage.Type): readonly PlanLimit[] {
  const all = Object.values(rateLimitsByLimitId ?? {});
  const limits = (all.length ? all : [rateLimits]).flatMap((limit) => {
    // The plan's main limit has no name of its own.
    const scope = limit.limitName || (limit.limitId === "codex" ? undefined : limit.limitId);
    const row = (name: string, usedPercent: number, resetsAt: number | null | undefined) => ({
      name,
      ...(scope ? { scope } : null),
      usedPercent,
      ...(resetsAt ? { resetsAt: new Date(resetsAt * 1000).toISOString() } : null),
    });
    const spend = limit.individualLimit;
    return [
      ...[limit.primary, limit.secondary].flatMap((window) =>
        window
          ? [row(periodName(window.windowDurationMins), window.usedPercent, window.resetsAt)]
          : [],
      ),
      ...(spend && spend.limit !== "unlimited"
        ? [row("Spending limit", 100 - spend.remainingPercent, spend.resetsAt)]
        : []),
    ];
  });
  if (!limits.length) throw new CodexUnavailable("OpenAI reported no limits for this plan.");
  return limits;
}

function planAccount({ account }: typeof Account.Type): PlanAccount {
  if (!account) throw new CodexUnavailable("Codex is signed out.");
  if (account.type === "apiKey")
    throw new CodexUnavailable("Codex uses an API key, which has no plan limits.");
  if (account.type !== "chatgpt") throw new CodexUnavailable("Codex isn’t signed in with ChatGPT.");
  const plan = account.planType === "unknown" ? "" : (account.planType ?? "").replaceAll("_", " ");
  const name = [account.email, account.workspaceName, plan.charAt(0).toUpperCase() + plan.slice(1)]
    .filter(Boolean)
    .join(" · ");
  return {
    ...(name ? { name } : null),
    // Pi gives out its account only together with the sign-in token, which Cake must not read. So
    // Cake can't tell whether both are the same.
    note: "Codex’s own sign-in. GPT models in Cake may use another account.",
  };
}

/** Requests to one running `codex app-server`: https://developers.openai.com/codex/app-server */
function connect(child: ChildProcess, signal: AbortSignal) {
  let last = 0;
  const waiting = new Map<number, (answer: typeof Response.Type) => void>();
  const failed = new Promise<never>((_, reject) => {
    child.once("error", () => reject(new CodexUnavailable("Codex couldn’t start.")));
    child.once("close", () =>
      reject(new CodexUnavailable("Codex stopped before it reported plan usage.")),
    );
    const stop = () =>
      reject(
        signal.reason instanceof DOMException && signal.reason.name === "TimeoutError"
          ? new CodexUnavailable("Codex took too long to answer.")
          : signal.reason,
      );
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });
  // It can fail while no request waits.
  failed.catch(() => undefined);
  // Writing to a program that has just stopped. Its `close` says so.
  child.stdin?.on("error", () => undefined);
  if (child.stdout)
    createInterface({ input: child.stdout }).on("line", (line) => {
      // Codex also sends notices, and requests that it numbers itself. Neither carries an answer.
      const answer = Option.getOrUndefined(decodeResponse(line));
      if (answer && ("result" in answer || "error" in answer)) waiting.get(answer.id)?.(answer);
    });
  const send = (message: JsonObject) => child.stdin?.write(`${JSON.stringify(message)}\n`);
  return {
    notify: (method: string) => send({ method }),
    async request<A>(method: string, schema: Schema.Codec<A, unknown>, params?: JsonObject) {
      const id = ++last;
      const answer = new Promise<typeof Response.Type>((resolve) => waiting.set(id, resolve));
      send({ id, method, ...(params ? { params } : null) });
      const { error, result } = await Promise.race([answer, failed]);
      if (error !== undefined)
        throw new CodexUnavailable("Codex couldn’t get plan usage from OpenAI.");
      return Option.getOrThrowWith(
        Schema.decodeUnknownOption(schema)(result),
        () => new CodexUnavailable("Codex’s answer has an unknown format."),
      );
    },
  };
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

/**
 * How much of the ChatGPT plan is used, from OpenAI's own program with its own sign-in. It starts
 * no conversation and no model turn, and Cake never sees the sign-in.
 */
export async function readCodexUsage(
  signal: AbortSignal,
  env: NodeJS.ProcessEnv = process.env,
  timeout = answerTimeout,
): Promise<{ readonly limits: readonly PlanLimit[]; readonly account: PlanAccount }> {
  const program = await locate(env);
  signal.throwIfAborted();
  const inherited = { ...env };
  for (const name of removedVariables) delete inherited[name];
  const child = spawn(program, ["app-server"], {
    cwd: env.HOME ?? homedir(),
    env: inherited,
    detached: true,
    // What it logs can name the account.
    stdio: ["pipe", "pipe", "ignore"],
  });
  const exited = new Promise((resolve) => child.once("exit", resolve));
  const limit = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
  try {
    const codex = connect(child, limit);
    await codex.request("initialize", Schema.Unknown, {
      clientInfo: { name: "cake", title: "Cake", version: "0.1.0" },
    });
    codex.notify("initialized");
    const account = planAccount(
      await codex.request("account/read", Account, { refreshToken: false }),
    );
    const limits = planLimits(await codex.request("account/rateLimits/read", Usage));
    return { limits, account };
  } finally {
    await stop(child, exited, !limit.aborted);
  }
}
