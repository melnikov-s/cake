import { constants, watch, type FSWatcher } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, join, normalize } from "node:path";
import type { SDKBackgroundTasksChangedMessage } from "@anthropic-ai/claude-agent-sdk";
import { Predicate, Schema } from "effect";
import type { IntegrationBackgroundJob } from "../../../../integration-sdk";
import type { Block } from "./native";

export type BackgroundTask = SDKBackgroundTasksChangedMessage["tasks"][number];

/** A command that prints all the time is looked at only this often. */
const lookEvery = 1_000;
const stateTail = 8 * 1024;
const outputTail = 64 * 1024;

/** How Claude Code answers a command that goes on in the background. */
const LeftRunning = Schema.Struct({
  backgroundTaskId: Schema.String.check(Schema.isPattern(/^[\w-]+$/)),
  backgroundOutputPath: Schema.String,
});
export const leftRunning = Schema.decodeUnknownOption(LeftRunning);

/** What a task was started with: a command, or what an agent was asked. */
type Started = Pick<IntegrationBackgroundJob, "command" | "task">;

/** The command of a call that can go on in the background, such as one of Bash or Monitor. */
export const calledCommand = ({ type, input }: Block) =>
  type === "tool_use" &&
  Predicate.hasProperty(input, "command") &&
  Predicate.isString(input.command)
    ? input.command
    : undefined;

/**
 * The state that Cake's own queue for checks last printed. No other queue is known, so a command
 * that waits in one shows as running.
 */
export function queueState(output: string): "running" | "queued" {
  const last = [...output.matchAll(/^\[cake:[\w-]+\] (queued|running|released)\b/gm)].at(-1);
  return last?.[1] === "queued" ? "queued" : "running";
}

/** The end of a file, from its first whole line. Never follows a link out of the folder. */
async function readEnd(path: string, limit: number) {
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const { size, mtimeMs } = await file.stat();
    const start = Math.max(0, size - limit);
    const { buffer, bytesRead } = await file.read(
      Buffer.alloc(size - start),
      0,
      size - start,
      start,
    );
    const text = buffer.toString("utf8", 0, bytesRead);
    return { size, at: mtimeMs, text: start ? text.slice(text.indexOf("\n") + 1) : text };
  } finally {
    await file.close();
  }
}

interface Job {
  readonly id: string;
  readonly description: string;
  started?: Started;
  state: "running" | "queued";
  since: number;
  path?: string;
  watcher?: FSWatcher;
  /** Until it ends, new output only sets `again`. */
  pause?: NodeJS.Timeout;
  again: boolean;
  wroteAt: number;
}

/** What Claude left running in the background, and the files with what those commands print. */
export class BackgroundJobs {
  readonly #jobs = new Map<string, Job>();
  /** Where the output goes, by task. Claude Code can say so before it lists the task. */
  readonly #paths = new Map<string, string>();
  /** What each running task was started with. One in the foreground can still be moved. */
  readonly #started = new Map<string, Started>();
  readonly #onChanged: () => void;
  readonly #onOutput: (jobId: string, at: number) => void;

  constructor(onChanged: () => void, onOutput: (jobId: string, at: number) => void) {
    this.#onChanged = onChanged;
    this.#onOutput = onOutput;
  }

  get list(): readonly IntegrationBackgroundJob[] {
    return [...this.#jobs.values()].map(({ id, description, started, state, since, path }) => ({
      id,
      ...(description ? { description } : null),
      ...started,
      state,
      since: Math.round(since),
      ...(path ? { hasOutput: true } : null),
    }));
  }

  /** Takes the complete list, and answers whether it is another one. */
  update(tasks: readonly BackgroundTask[]) {
    const ids = new Set(tasks.map(({ task_id }) => task_id));
    const ended = [...this.#jobs.values()].filter(({ id }) => !ids.has(id));
    for (const job of ended) this.#forget(job);
    const started = tasks.filter(({ task_id }) => !this.#jobs.has(task_id));
    for (const { task_id: id, description } of started) {
      const started = this.#started.get(id);
      const job: Job = {
        id,
        description,
        ...(started ? { started } : null),
        state: "running",
        since: Date.now(),
        again: false,
        wroteAt: 0,
      };
      this.#jobs.set(id, job);
      this.#follow(job);
    }
    return ended.length > 0 || started.length > 0;
  }

  /** Claude Code says so just after it lists the task, or long before if it moves there later. */
  noteStart(id: string, started: Started) {
    this.#started.set(id, started);
    const job = this.#jobs.get(id);
    if (!job) return;
    job.started = started;
    this.#onChanged();
  }

  /** A task ended, in the background or not. */
  noteEnd(id: string) {
    this.#started.delete(id);
  }

  /** Learns from the result of a command where its output goes. */
  noteResult(result: typeof LeftRunning.Type, sessionId: string) {
    const { backgroundTaskId: id, backgroundOutputPath: path } = result;
    // Only this session's own file for this task.
    if (!isAbsolute(path) || normalize(path) !== path) return;
    if (!path.endsWith(join("/", sessionId, "tasks", `${id}.output`))) return;
    this.#paths.set(id, path);
    const job = this.#jobs.get(id);
    if (!job || job.path) return;
    this.#follow(job);
    this.#onChanged();
  }

  async output(id: string) {
    const path = this.#jobs.get(id)?.path;
    if (!path) throw new Error("This job has no output that Cake can read");
    return { text: (await readEnd(path, outputTail)).text };
  }

  clear() {
    for (const job of this.#jobs.values()) this.#forget(job);
    this.#paths.clear();
    this.#started.clear();
  }

  #forget(job: Job) {
    job.watcher?.close();
    clearTimeout(job.pause);
    this.#jobs.delete(job.id);
    this.#paths.delete(job.id);
    this.#started.delete(job.id);
  }

  #follow(job: Job) {
    const path = this.#paths.get(job.id);
    if (!path) return;
    job.path = path;
    try {
      job.watcher = watch(path, { persistent: false }, () => this.#look(job));
      job.watcher.on("error", () => job.watcher?.close());
    } catch {
      // The output can still be read when the user asks for it.
    }
    this.#look(job);
  }

  #look(job: Job) {
    job.again = job.pause !== undefined;
    if (job.again) return;
    job.pause = setTimeout(() => {
      job.pause = undefined;
      if (job.again) this.#look(job);
    }, lookEvery);
    job.pause.unref();
    void this.#read(job).catch(() => {});
  }

  async #read(job: Job) {
    const { path } = job;
    if (!path) return;
    const { size, at, text } = await readEnd(path, stateTail);
    if (this.#jobs.get(job.id) !== job) return;
    if (size && at !== job.wroteAt) {
      job.wroteAt = at;
      this.#onOutput(job.id, Math.round(at));
    }
    const state = queueState(text);
    if (state === job.state) return;
    job.state = state;
    job.since = Date.now();
    this.#onChanged();
  }
}
