import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { basename, join, relative, sep } from "node:path";
import { Worker } from "node:worker_threads";
import type { TranscriptUsageInput, TranscriptUsageRow } from "./transcriptUsage";

/**
 * Adds up the tokens in the transcripts of Pi or Claude Code, in a process of its own: they can
 * be more than a gigabyte, and ending the process stops the scan at once.
 *
 * Cake starts this file from its source text, so it can import nothing but Node's modules.
 *
 * Only usage, models, IDs, times and folders leave this process, never text of a conversation.
 */
const input: TranscriptUsageInput = JSON.parse(readFileSync(0, "utf8"));
const { since, until } = input;

// Cake stops this process in time. This is for when Cake itself is gone.
new Worker(`setTimeout(() => process.kill(process.pid, "SIGKILL"), ${input.maxLifetimeMs})`, {
  eval: true,
}).unref();

/** The parts of a line that count. A field can be missing, or be something else after an update. */
interface PiUsage {
  readonly input?: number;
  readonly cacheWrite?: number;
  readonly cacheRead?: number;
  readonly output?: number;
  readonly cost?: { readonly total?: number };
}
interface PiEntry {
  readonly type?: string;
  readonly id?: string;
  readonly timestamp?: string;
  /** In the first line only. */
  readonly cwd?: string;
  /** Of a compaction. */
  readonly usage?: PiUsage;
  readonly message?: {
    readonly role?: string;
    readonly model?: string;
    readonly responseId?: string;
    readonly usage?: PiUsage;
  };
}
interface ClaudeUsage {
  readonly input_tokens?: number;
  readonly cache_creation_input_tokens?: number;
  readonly cache_read_input_tokens?: number;
  readonly output_tokens?: number;
  readonly cache_creation?: { readonly ephemeral_1h_input_tokens?: number } | null;
  readonly server_tool_use?: { readonly web_search_requests?: number } | null;
  readonly speed?: string | null;
  readonly inference_geo?: string | null;
}
interface ClaudeLine {
  readonly type?: string;
  readonly timestamp?: string;
  readonly cwd?: string;
  readonly requestId?: string;
  readonly message?: {
    readonly id?: string;
    readonly model?: string;
    readonly usage?: ClaudeUsage;
  };
  readonly attachment?: {
    readonly type?: string;
    readonly sent?: { readonly model?: string };
    readonly came?: { readonly requestId?: string; readonly usage?: ClaudeUsage };
  };
}

interface TranscriptFile {
  readonly path: string;
  /** Its folders and name below the root. */
  readonly parts: readonly string[];
  readonly createdAt: number;
}

/** What `read` gives, or `undefined` if the file or folder is gone by now. */
function ifPresent<A>(read: () => A): A | undefined {
  try {
    return read();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}

/** Files that were written to in or after the period. An older one can hold nothing from it. */
function transcripts(root: string, extensions: readonly string[]): TranscriptFile[] {
  const entries = ifPresent(() => readdirSync(root, { recursive: true, withFileTypes: true }));
  return (entries ?? []).flatMap((entry) => {
    if (!entry.isFile() || !extensions.some((extension) => entry.name.endsWith(extension)))
      return [];
    const path = join(entry.parentPath, entry.name);
    const file = statSync(path, { throwIfNoEntry: false });
    if (!file || file.mtimeMs < since) return [];
    return [{ path, parts: relative(root, path).split(sep), createdAt: file.birthtimeMs }];
  });
}

const chunkBytes = 4 * 1_048_576;
/** Only the first line and lines with the marker are decoded. Most of a transcript is neither. */
function* lines<Line>(path: string, marker: string): Generator<Line> {
  const wanted = Buffer.from(marker);
  const file = ifPresent(() => openSync(path, "r"));
  if (file === undefined) return;
  try {
    const chunk = Buffer.allocUnsafe(chunkBytes);
    let rest: Buffer[] = [];
    let first = true;
    const decode = (line: Buffer): Line | undefined => {
      if (!first && !line.includes(wanted)) return undefined;
      first = false;
      try {
        const fields: Line | null = JSON.parse(line.toString("utf8"));
        return fields ?? undefined;
      } catch {
        // A line that is still being written, or damaged.
        return undefined;
      }
    };
    for (;;) {
      const size = readSync(file, chunk, 0, chunk.length, null);
      if (size === 0) break;
      let start = 0;
      for (;;) {
        const end = chunk.subarray(0, size).indexOf(10, start);
        if (end < 0) break;
        const tail = chunk.subarray(start, end);
        const fields = decode(rest.length ? Buffer.concat([...rest, tail]) : tail);
        rest = [];
        start = end + 1;
        if (fields) yield fields;
      }
      if (start < size) rest.push(Buffer.from(chunk.subarray(start, size)));
    }
    const fields = rest.length ? decode(Buffer.concat(rest)) : undefined;
    if (fields) yield fields;
  } finally {
    closeSync(file);
  }
}

const count = (value: number | undefined) =>
  value !== undefined && Number.isFinite(value) && value > 0 ? value : 0;
const text = (value: string | undefined) => (value ? String(value) : undefined);
const inPeriod = (at: number) => at >= since && at < until;

interface Response {
  readonly at: number;
  readonly session: string;
  readonly model: string;
  readonly kind: TranscriptUsageRow["kind"];
  readonly workingDirectory: string | undefined;
  readonly tokens: TranscriptUsageRow["tokens"];
  readonly costUsd: number | undefined;
}
const rows = new Map<string, Response>();
/** Keep one timestamp per active local hour, never a row per message. */
function add(response: Response) {
  const { session, model, kind, tokens, costUsd } = response;
  if (tokens.input + tokens.cacheWrite + tokens.cacheRead + tokens.output === 0) return;
  const hour = new Date(response.at).setMinutes(0, 0, 0);
  const key = JSON.stringify([session, model, kind, costUsd === undefined, hour]);
  const row = rows.get(key);
  rows.set(
    key,
    row
      ? {
          ...row,
          tokens: {
            input: row.tokens.input + tokens.input,
            cacheWrite: row.tokens.cacheWrite + tokens.cacheWrite,
            cacheRead: row.tokens.cacheRead + tokens.cacheRead,
            output: row.tokens.output + tokens.output,
          },
          costUsd: costUsd === undefined ? undefined : (row.costUsd ?? 0) + costUsd,
        }
      : response,
  );
}

/** Pi saves the cost with each response. A copied entry keeps its ID and its time. */
function readPi({ roots }: Extract<TranscriptUsageInput, { format: "pi" }>) {
  // Roots can contain each other.
  const files = new Map<string, TranscriptFile & { readonly kind?: TranscriptUsageRow["kind"] }>();
  for (const { path: root, kinds } of roots)
    for (const file of transcripts(root, [".jsonl"])) {
      const [folder] = file.parts;
      const kind = kinds && folder !== undefined ? kinds[folder] : undefined;
      if (!files.has(file.path) || kind) files.set(file.path, { ...file, ...(kind && { kind }) });
    }
  const seen = new Set<string>();
  // Pi puts the time that a session was created at the start of its file name.
  const inOrder = [...files.values()].toSorted((left, right) =>
    basename(left.path) < basename(right.path) ? -1 : 1,
  );
  for (const { path, kind } of inOrder) {
    let session: string | undefined;
    let workingDirectory: string | undefined;
    let createdAt = 0;
    let latestModel: string | undefined;
    for (const entry of lines<PiEntry>(path, '"usage"')) {
      if (session === undefined) {
        session = entry.type === "session" ? text(entry.id) : undefined;
        if (session === undefined) break;
        workingDirectory = text(entry.cwd);
        createdAt = Date.parse(entry.timestamp ?? "") || 0;
        continue;
      }
      const reply = entry.message?.role === "assistant" ? entry.message : undefined;
      latestModel = text(reply?.model) ?? latestModel;
      const usage = reply ? reply.usage : entry.usage;
      const at = Date.parse(entry.timestamp ?? "");
      if (!usage || !inPeriod(at)) continue;
      // Copied from the session that this one was forked from, which may be in an old database.
      if (at < createdAt - 1_000) continue;
      const id = text(reply?.responseId) ?? `${entry.id} ${entry.timestamp}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const cost = count(usage.cost?.total);
      add({
        at,
        session,
        // A compaction doesn't say which model wrote it. Pi uses the session's own.
        model: latestModel ?? "unknown",
        kind,
        workingDirectory,
        tokens: {
          input: count(usage.input),
          cacheWrite: count(usage.cacheWrite),
          cacheRead: count(usage.cacheRead),
          output: count(usage.output),
        },
        // Pi saves 0 for a model whose price it doesn't know.
        costUsd: cost || undefined,
      });
    }
  }
}

/** Claude Code saves tokens but no cost, and writes a response again for each part of it. */
function readClaude({
  root,
  sessions,
  prices,
}: Extract<TranscriptUsageInput, { format: "claude" }>) {
  const million = 1_000_000;
  const costOf = (
    model: string,
    usage: ClaudeUsage,
    tokens: Response["tokens"],
    longWrites: number,
  ) => {
    const price = prices.models[model.replace(/-\d{8}$/, "")];
    if (!price) return undefined;
    const fast = usage.speed === "fast";
    if (fast && !price.fast) return undefined;
    const prompt = tokens.input + tokens.cacheWrite + tokens.cacheRead;
    const rate = price.long && prompt > price.long.above ? price.long : price;
    const written =
      (tokens.cacheWrite - longWrites) * prices.shortWrite + longWrites * prices.longWrite;
    const dollars =
      ((tokens.input + written) * rate.input +
        tokens.cacheRead * rate.cacheRead +
        tokens.output * rate.output) /
      million;
    return (
      dollars * (fast ? prices.fast : 1) * (usage.inference_geo === "us" ? prices.usOnly : 1) +
      count(usage.server_tool_use?.web_search_requests) * prices.webSearch
    );
  };
  const respond = (
    session: string,
    model: string,
    usage: ClaudeUsage,
    from: Pick<Response, "at" | "kind" | "workingDirectory">,
  ) => {
    const tokens = {
      input: count(usage.input_tokens),
      cacheWrite: count(usage.cache_creation_input_tokens),
      cacheRead: count(usage.cache_read_input_tokens),
      output: count(usage.output_tokens),
    };
    const longWrites = Math.min(
      count(usage.cache_creation?.ephemeral_1h_input_tokens),
      tokens.cacheWrite,
    );
    add({ session, model, ...from, tokens, costUsd: costOf(model, usage, tokens, longWrites) });
  };

  const files = transcripts(root, [".jsonl", ".jsonl.record"]).toSorted(
    (left, right) => left.createdAt - right.createdAt || (left.path < right.path ? -1 : 1),
  );
  const sessionOf = ({ parts }: TranscriptFile) => (parts[1] ?? "").replace(/\.jsonl$/, "");
  // The oldest file with a response has the original. Files of sessions outside Cake count here
  // too, because a session in Cake can be a copy of one.
  const owners = new Map<string, string>();
  const requests = new Set<string>();
  for (const file of files) {
    if (file.path.endsWith(".record")) continue;
    const session = sessions[sessionOf(file)];
    const kind = file.parts.includes("subagents") ? ("subagent" as const) : undefined;
    const responses = new Map<
      string,
      { at: number; model: string; usage: ClaudeUsage; cwd: string | undefined }
    >();
    for (const line of lines<ClaudeLine>(file.path, '"usage"')) {
      const id = text(line.message?.id);
      const model = text(line.message?.model);
      const usage = line.message?.usage;
      if (line.type !== "assistant" || !usage || !id || !model || model === "<synthetic>") continue;
      if (line.requestId) requests.add(line.requestId);
      const owner = owners.get(id);
      if (owner !== undefined && owner !== file.path) continue;
      const at = Date.parse(line.timestamp ?? "");
      if (owner === undefined && !inPeriod(at)) continue;
      owners.set(id, file.path);
      const known = responses.get(id);
      // The count of the output grows until the response is complete.
      if (!known || count(usage.output_tokens) > count(known.usage.output_tokens))
        responses.set(id, { at: known?.at ?? at, model, usage, cwd: text(line.cwd) });
    }
    if (session !== undefined)
      for (const { at, model, usage, cwd } of responses.values())
        respond(session, model, usage, { at, kind, workingDirectory: cwd });
  }

  // Requests that have no message, such as a compaction, are only in a separate record.
  for (const file of files) {
    const session = sessions[sessionOf(file)];
    if (!file.path.endsWith(".record") || session === undefined) continue;
    let model: string | undefined;
    for (const line of lines<ClaudeLine>(file.path, '"model_call"')) {
      if (line.attachment?.type !== "model_call") continue;
      const { sent, came } = line.attachment;
      model = text(sent?.model) ?? model;
      const id = text(came?.requestId);
      if (!model || !id || !came?.usage || requests.has(id)) continue;
      requests.add(id);
      const at = Date.parse(line.timestamp ?? "");
      if (inPeriod(at))
        respond(session, model, came.usage, {
          at,
          kind: undefined,
          workingDirectory: text(line.cwd),
        });
    }
  }
}

if (input.format === "pi") readPi(input);
else readClaude(input);
process.stdout.write(JSON.stringify([...rows.values()]));
