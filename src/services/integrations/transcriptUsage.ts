import { spawn } from "node:child_process";
import { Schema } from "effect";
import { MessageUsage, TokenCounts, TokenUsageRow } from "../../contracts/models/token-usage";

const Row = Schema.Struct({
  /** Claude: Cake's ID. Pi: its own, which is the same. */
  session: Schema.NonEmptyString,
  at: Schema.Finite,
  model: Schema.NonEmptyString,
  kind: Schema.optionalKey(TokenUsageRow.fields.kind.schema),
  workingDirectory: Schema.optionalKey(Schema.String),
  tokens: TokenCounts,
  costUsd: Schema.optionalKey(Schema.Finite),
  messages: Schema.Array(MessageUsage),
});
export type TranscriptUsageRow = typeof Row.Type;
const decode = Schema.decodeUnknownPromise(Schema.fromJsonString(Schema.Array(Row)));

/** USD for a million tokens. */
interface Rate {
  readonly input: number;
  readonly cacheRead: number;
  readonly output: number;
}
export interface ClaudePrices {
  readonly models: Readonly<
    Record<
      string,
      Rate & {
        /** Prices of a request whose whole prompt is longer than `above` tokens. */
        readonly long?: Rate & { readonly above: number };
        /** Fast mode exists. */
        readonly fast?: true;
      }
    >
  >;
  /** Times the price of input, for a cache that lasts 5 minutes or an hour. */
  readonly shortWrite: number;
  readonly longWrite: number;
  /** Times every price. */
  readonly fast: number;
  readonly usOnly: number;
  /** USD for each search. */
  readonly webSearch: number;
}

interface PiTranscripts {
  readonly format: "pi";
  readonly roots: readonly {
    readonly path: string;
    /** What the sessions in a folder directly below it are. */
    readonly kinds?: Readonly<Record<string, TranscriptUsageRow["kind"]>>;
  }[];
}
interface ClaudeTranscripts {
  readonly format: "claude";
  readonly root: string;
  /** Cake's session for each of Claude Code's own. Others are not counted. */
  readonly sessions: Readonly<Record<string, string>>;
  readonly prices: ClaudePrices;
}
/** For the program, in its process. */
export type TranscriptUsageInput = (PiTranscripts | ClaudeTranscripts) & {
  readonly since: number;
  readonly until: number;
  readonly maxLifetimeMs: number;
};

const maxLifetimeMs = 5 * 60_000;

/** Reads transcripts in a separate process, which ends as soon as `signal` aborts. */
export async function transcriptUsage(
  input: (PiTranscripts | ClaudeTranscripts) & Pick<TranscriptUsageInput, "since" | "until">,
  signal: AbortSignal,
): Promise<readonly TokenUsageRow[]> {
  // Loaded here, because Electron specs import this module without Vite's `?raw`.
  const { default: program } = await import("./transcript-usage-program.ts?raw");
  signal.throwIfAborted();
  const written = await new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module-typescript", "--eval", program], {
      // Nothing of Cake's environment: it can hold keys, and options that change Node.
      env: { ELECTRON_RUN_AS_NODE: "1" },
      stdio: ["pipe", "pipe", "ignore"],
      signal,
      killSignal: "SIGKILL",
    });
    const output: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => output.push(chunk));
    // It can end before it has read everything. `close` says so.
    child.stdin.on("error", () => undefined);
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) resolve(Buffer.concat(output).toString("utf8"));
      else reject(new Error("Its saved sessions could not be read."));
    });
    child.stdin.end(JSON.stringify({ ...input, maxLifetimeMs } satisfies TranscriptUsageInput));
  });
  return (await decode(written)).map(({ session, ...row }) => ({ sessionId: session, ...row }));
}
