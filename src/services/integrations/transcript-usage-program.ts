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
  /** Of `cacheWrite`, what lasts an hour. Only Anthropic says so. */
  readonly cacheWrite1h?: number;
  readonly cost?: {
    readonly input?: number;
    readonly cacheWrite?: number;
    readonly cacheRead?: number;
    readonly output?: number;
    readonly total?: number;
  };
}
interface PiEntry {
  readonly type?: string;
  readonly id?: string;
  readonly timestamp?: string;
  /** In the first line only. */
  readonly cwd?: string;
  readonly customType?: string;
  /** Of a compaction. */
  readonly usage?: PiUsage;
  readonly message?: {
    readonly role?: string;
    readonly provider?: string;
    readonly model?: string;
    readonly stopReason?: string;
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
  readonly isMeta?: boolean | null;
  readonly isSidechain?: boolean | null;
  readonly isCompactSummary?: boolean | null;
  /** The user stopped this message before Claude read it. */
  readonly interruptedByCancel?: boolean | null;
  /** Who wrote it, if that was not the user. */
  readonly origin?: { readonly kind?: string } | null;
  readonly message?: {
    readonly content?: string | { readonly type?: string; readonly text?: string }[];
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
/** Whether a line has this JSON in it. In the text of a conversation, its quotes are escaped. */
const has = (json: string) => {
  const bytes = Buffer.from(json);
  return (line: Buffer) => line.includes(bytes);
};
/** The kind of a line comes before its content, which can be megabytes. */
const hasEarly = (json: string) => {
  const found = has(json);
  return (line: Buffer) => found(line.subarray(0, 4_096));
};
/** Only the first line and wanted lines are decoded. Most of a transcript is neither. */
function* lines<Line>(path: string, wanted: (line: Buffer) => boolean): Generator<Line> {
  const file = ifPresent(() => openSync(path, "r"));
  if (file === undefined) return;
  try {
    const chunk = Buffer.allocUnsafe(chunkBytes);
    let rest: Buffer[] = [];
    let first = true;
    const decode = (line: Buffer): Line | undefined => {
      if (!first && !wanted(line)) return undefined;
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

type Tokens = TranscriptUsageRow["tokens"];
type Message = TranscriptUsageRow["messages"][number];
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
  readonly tokens: Tokens;
  readonly cost: Cost | undefined;
}
interface Cost {
  readonly total: number;
  readonly parts: Tokens;
}
interface Row extends Omit<Response, "cost"> {
  readonly costUsd: number | undefined;
  readonly messages: Message[];
}
const rows = new Map<string, Row>();
const contextOf = ({ input, cacheWrite, cacheRead }: Tokens) => input + cacheWrite + cacheRead;
/** One timestamp per active local hour, never a row per response. */
const rowKey = ({ at, session, model, kind, cost }: Response) =>
  JSON.stringify([session, model, kind, cost === undefined, new Date(at).setMinutes(0, 0, 0)]);
function add(response: Response) {
  const { cost, ...rest } = response;
  const { tokens } = response;
  const costUsd = cost?.total;
  if (contextOf(tokens) + tokens.output === 0) return;
  const key = rowKey(response);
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
      : { ...rest, costUsd, messages: [] },
  );
}

/** One response in the order of a transcript, also one that is a copy or outside the period. */
interface Step extends Response {
  readonly counts: boolean;
  /** How long what it wrote to the cache lasts. Absent if it doesn't say. */
  readonly cacheLifetimeMs: number | undefined;
}
/** `reduced` is where the conversation was compacted or pruned. */
type Moment = Step | "prompt" | "reduced";

const minute = 60_000;
/** Six digits after the point are enough for a cost, and keep the answer small. */
const rounded = (dollars: number) => Number(dollars.toFixed(6));

/**
 * Whether a step had to save most of its context again because the cache was gone after a break.
 * A step that wrote a lot can also have a new or a shorter context, so its size and what it still
 * read from the cache are compared with the step before.
 */
const cacheExpired = (step: Step, before: Step, lifetimeMs: number) => {
  const context = contextOf(step.tokens);
  const contextBefore = contextOf(before.tokens);
  return (
    step.model === before.model &&
    step.at - before.at > lifetimeMs &&
    context >= contextBefore * 0.8 &&
    contextBefore - step.tokens.cacheRead > context / 2
  );
};

/** Groups the steps of one transcript into messages, each from a prompt until the next one. */
function addMessages(moments: readonly Moment[]) {
  let message: { readonly steps: Step[]; exception?: Message["exception"] } | undefined;
  let before: Step | undefined;
  let begun = false;
  let reduced = false;
  let lifetimeMs = 5 * minute;
  const finish = () => {
    const [first] = message?.steps ?? [];
    // One that began before the period, or in the session that this one is a copy of.
    if (!message || !first?.counts) return;
    const costs = { input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
    let costUsd = 0;
    const steps = message.steps.filter(({ counts }) => counts);
    for (const { cost } of steps) {
      if (!cost) return;
      costUsd += cost.total;
      costs.input += cost.parts.input;
      costs.cacheWrite += cost.parts.cacheWrite;
      costs.cacheRead += cost.parts.cacheRead;
      costs.output += cost.parts.output;
    }
    rows.get(rowKey(first))?.messages.push({
      context: contextOf(first.tokens),
      steps: steps.length,
      costUsd: rounded(costUsd),
      costs: {
        input: rounded(costs.input),
        cacheWrite: rounded(costs.cacheWrite),
        cacheRead: rounded(costs.cacheRead),
        output: rounded(costs.output),
      },
      ...(message.exception && { exception: message.exception }),
    });
  };
  for (const moment of moments) {
    if (moment === "prompt") {
      finish();
      message = { steps: [] };
    } else if (moment === "reduced") reduced = true;
    else {
      // Pruning keeps earlier replies, with their tokens set to 0.
      if (contextOf(moment.tokens) > 0) {
        message?.steps.push(moment);
        if (message && !begun) message.exception = "first";
        else if (message && before && !reduced && cacheExpired(moment, before, lifetimeMs))
          message.exception ??= "expired-cache";
        before = moment;
        reduced = false;
        lifetimeMs = moment.cacheLifetimeMs ?? lifetimeMs;
      }
      begun = true;
    }
  }
  finish();
}

const tokensOf = (usage: Partial<Tokens> | undefined): Tokens => ({
  input: count(usage?.input),
  cacheWrite: count(usage?.cacheWrite),
  cacheRead: count(usage?.cacheRead),
  output: count(usage?.output),
});
/** What Anthropic writes to the cache lasts 5 minutes or an hour. Reading it says nothing. */
const writtenFor = (written: number, longWrites: number) =>
  written === 0 ? undefined : (longWrites >= written ? 60 : 5) * minute;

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
  const usage = has('"usage"');
  const user = hasEarly('"role":"user"');
  const compaction = hasEarly('"type":"compaction"');
  const prune = hasEarly('"customType":"cake.tool-compact/v1"');
  const wanted = (line: Buffer) => usage(line) || user(line) || compaction(line) || prune(line);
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
    let usesTools = false;
    const moments: Moment[] = [];
    for (const entry of lines<PiEntry>(path, wanted)) {
      if (session === undefined) {
        session = entry.type === "session" ? text(entry.id) : undefined;
        if (session === undefined) break;
        workingDirectory = text(entry.cwd);
        createdAt = Date.parse(entry.timestamp ?? "") || 0;
        continue;
      }
      // Pi gives a message that was sent during a reply to the model with the results of tools.
      if (entry.message?.role === "user" && !usesTools) moments.push("prompt");
      if (entry.type === "compaction" || entry.customType === "cake.tool-compact/v1")
        moments.push("reduced");
      const reply = entry.message?.role === "assistant" ? entry.message : undefined;
      if (reply) usesTools = reply.stopReason === "toolUse";
      latestModel = text(reply?.model) ?? latestModel;
      const usage = reply ? reply.usage : entry.usage;
      const at = Date.parse(entry.timestamp ?? "");
      if (!usage) continue;
      const id = text(reply?.responseId) ?? `${entry.id} ${entry.timestamp}`;
      const counts =
        inPeriod(at) &&
        // Copied from the session that this one was forked from, which may be in an old database.
        at >= createdAt - 1_000 &&
        !seen.has(id);
      if (counts) seen.add(id);
      const total = count(usage.cost?.total);
      const tokens = tokensOf(usage);
      const response: Response = {
        at,
        session,
        // A compaction doesn't say which model wrote it. Pi uses the session's own.
        model: latestModel ?? "unknown",
        kind,
        workingDirectory,
        tokens,
        // Pi saves 0 for a model whose price it doesn't know.
        cost: total ? { total, parts: tokensOf(usage.cost) } : undefined,
      };
      if (counts) add(response);
      // A failed request has no tokens.
      if (reply && contextOf(tokens) > 0)
        moments.push({
          ...response,
          counts,
          cacheLifetimeMs: reply.provider?.includes("openai")
            ? 30 * minute
            : writtenFor(tokens.cacheWrite, count(usage.cacheWrite1h)),
        });
    }
    addMessages(moments);
  }
}

/**
 * Whether a line is a message that someone sent: the user, or another agent. Claude Code saves
 * its own notes, results of tools and output of commands in the same way. What was sent during a
 * reply is an attachment instead.
 */
function isPrompt({ isMeta, interruptedByCancel, origin, message }: ClaudeLine) {
  const content = message?.content;
  if (isMeta || interruptedByCancel || !content) return false;
  if (origin?.kind && origin.kind !== "human") return false;
  const blocks = Array.isArray(content) ? content : [{ type: "text", text: content }];
  if (blocks.some(({ type }) => type === "tool_result")) return false;
  const start = blocks.find(({ type }) => type === "text")?.text ?? "";
  if (/^(?:\[Request interrupted|<local-command|<command-name>\/compact)/.test(start)) return false;
  // Cake asks Claude to go on after a restart. With attachments, it is the user who sent it.
  return !blocks.every(
    ({ type, text = "" }) =>
      type === "text" && text.startsWith("<cake_context>") && !/\n<cake-[a-z-]+>/.test(text),
  );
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
  ): Cost | undefined => {
    const price = prices.models[model.replace(/-\d{8}$/, "")];
    if (!price) return undefined;
    const fast = usage.speed === "fast";
    if (fast && !price.fast) return undefined;
    const prompt = tokens.input + tokens.cacheWrite + tokens.cacheRead;
    const rate = price.long && prompt > price.long.above ? price.long : price;
    const written =
      (tokens.cacheWrite - longWrites) * prices.shortWrite + longWrites * prices.longWrite;
    const times =
      ((fast ? prices.fast : 1) * (usage.inference_geo === "us" ? prices.usOnly : 1)) / million;
    const parts = {
      input: tokens.input * rate.input * times,
      cacheWrite: written * rate.input * times,
      cacheRead: tokens.cacheRead * rate.cacheRead * times,
      output: tokens.output * rate.output * times,
    };
    const searches = count(usage.server_tool_use?.web_search_requests) * prices.webSearch;
    return {
      total: parts.input + parts.cacheWrite + parts.cacheRead + parts.output + searches,
      parts,
    };
  };
  const stepOf = (
    session: string,
    model: string,
    usage: ClaudeUsage,
    from: Pick<Step, "at" | "kind" | "workingDirectory" | "counts">,
  ): Step => {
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
    return {
      session,
      model,
      ...from,
      tokens,
      cost: costOf(model, usage, tokens, longWrites),
      cacheLifetimeMs: writtenFor(tokens.cacheWrite, longWrites),
    };
  };

  const usage = has('"usage"');
  const user = hasEarly('"type":"user"');
  const toolResult = hasEarly('"type":"tool_result"');
  const wanted = (line: Buffer) => usage(line) || (user(line) && !toolResult(line));
  const files = transcripts(root, [".jsonl", ".jsonl.record"]).toSorted(
    (left, right) => left.createdAt - right.createdAt || (left.path < right.path ? -1 : 1),
  );
  const sessionOf = ({ parts }: TranscriptFile) => (parts[1] ?? "").replace(/\.jsonl$/, "");
  // The oldest file with a response has the original. Files of sessions outside Cake count here
  // too, because a session in Cake can be a copy of one.
  const owners = new Set<string>();
  const requests = new Set<string>();
  for (const file of files) {
    if (file.path.endsWith(".record")) continue;
    const session = sessions[sessionOf(file)];
    const kind = file.parts.includes("subagents") ? ("subagent" as const) : undefined;
    const responses = new Map<
      string,
      {
        at: number;
        model: string;
        usage: ClaudeUsage;
        cwd: string | undefined;
        counts: boolean;
      }
    >();
    // A response by its ID, because its tokens are known only at the end.
    const moments: { readonly id?: string; readonly mark?: "prompt" | "reduced" }[] = [];
    for (const line of lines<ClaudeLine>(file.path, wanted)) {
      if (line.type === "user") {
        // A subagent has a transcript of its own.
        if (line.isSidechain && kind === undefined) continue;
        if (line.isCompactSummary) moments.push({ mark: "reduced" });
        else if (isPrompt(line)) moments.push({ mark: "prompt" });
        continue;
      }
      const id = text(line.message?.id);
      const model = text(line.message?.model);
      const usage = line.message?.usage;
      if (line.type !== "assistant" || !usage || !id || !model || model === "<synthetic>") continue;
      if (line.requestId) requests.add(line.requestId);
      const known = responses.get(id);
      if (known) {
        // The count of the output grows until the response is complete.
        if (count(usage.output_tokens) > count(known.usage.output_tokens))
          responses.set(id, { ...known, model, usage, cwd: text(line.cwd) });
        continue;
      }
      const at = Date.parse(line.timestamp ?? "");
      const counts = !owners.has(id) && inPeriod(at);
      if (counts) owners.add(id);
      responses.set(id, { at, model, usage, cwd: text(line.cwd), counts });
      moments.push({ id });
    }
    if (session === undefined) continue;
    const steps = new Map(
      Array.from(responses, ([id, { model, usage, cwd, ...from }]) => [
        id,
        stepOf(session, model, usage, { ...from, kind, workingDirectory: cwd }),
      ]),
    );
    for (const step of steps.values()) if (step.counts) add(step);
    addMessages(moments.flatMap(({ id, mark }) => mark ?? steps.get(id ?? "") ?? []));
  }

  // Requests that have no message, such as a compaction, are only in a separate record.
  const modelCall = has('"model_call"');
  for (const file of files) {
    const session = sessions[sessionOf(file)];
    if (!file.path.endsWith(".record") || session === undefined) continue;
    let model: string | undefined;
    for (const line of lines<ClaudeLine>(file.path, modelCall)) {
      if (line.attachment?.type !== "model_call") continue;
      const { sent, came } = line.attachment;
      model = text(sent?.model) ?? model;
      const id = text(came?.requestId);
      if (!model || !id || !came?.usage || requests.has(id)) continue;
      requests.add(id);
      const at = Date.parse(line.timestamp ?? "");
      if (inPeriod(at))
        add(
          stepOf(session, model, came.usage, {
            at,
            kind: undefined,
            workingDirectory: text(line.cwd),
            counts: true,
          }),
        );
    }
  }
}

if (input.format === "pi") readPi(input);
else readClaude(input);
process.stdout.write(JSON.stringify([...rows.values()]));
