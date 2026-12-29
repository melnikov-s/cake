import { observable, Store, untracked } from "r-state-tree";
import type { BackgroundJobCommand } from "../../contracts/conversations/background-work";
import type { Conversation } from "../models/Conversation";
import { ClientContext } from "./context/ClientContext";
import { SessionMetadataContext } from "./context/SessionMetadataContext";

type Read<Value> = Value | "unreadable";
/** What an opened job shows. Each part is absent until its first answer. */
interface OpenedJob {
  readonly command?: Read<BackgroundJobCommand>;
  readonly output?: Read<{ readonly text: string }>;
}

/** What one session left running, and the details of the jobs that the reader opened. */
export class BackgroundJobsStore extends Store<{
  sessionId: string;
  workingDirectory(): string;
  model: Conversation;
  /** Scrolls the chat to its end, where the jobs are. */
  showEnd(): void;
}> {
  private readonly opened = observable(new Map<string, OpenedJob>());
  /** The latest read of each job's output. An older answer can come after it. */
  private readonly latest = observable(new Map<string, number>());
  private reads = 0;

  constructor(props: BackgroundJobsStore["props"]) {
    super(props);
    type Shown = { output: number | false; command: boolean };
    let shown = new Map<string, Shown>();
    this.effect(() => {
      const next = new Map<string, Shown>();
      for (const { id, hasOutput, runs } of this.jobs)
        if (this.opened.has(id))
          next.set(id, {
            output: hasOutput ? (this.lastOutputAt(id) ?? 0) : false,
            command: runs !== undefined,
          });
      const previous = shown;
      shown = next;
      untracked(() => {
        for (const id of this.opened.keys()) if (!next.has(id)) this.opened.delete(id);
        for (const [id, { output, command }] of next) {
          const before = previous.get(id);
          if (output !== false && output !== before?.output) void this.readOutput(id);
          if (command && !before?.command) void this.readCommand(id);
        }
      });
    });
  }

  /** The same list that the session's row in the sidebar reads. */
  get jobs() {
    return SessionMetadataContext.consume(this)?.backgroundJobs(this.props.sessionId) ?? [];
  }

  lastOutputAt(jobId: string) {
    return this.props.model.backgroundOutput[jobId];
  }

  details(jobId: string) {
    return this.opened.get(jobId);
  }

  toggle(jobId: string) {
    if (this.opened.delete(jobId)) return;
    this.opened.set(jobId, {});
    // Otherwise the output would push the jobs below it under the message box.
    this.props.showEnd();
  }

  showEnd() {
    this.props.showEnd();
  }

  private async readOutput(jobId: string) {
    const request = ++this.reads;
    this.latest.set(jobId, request);
    const output = await this.sessions
      .readBackgroundJob(this.target(jobId), { signal: this.signal })
      .catch(() => "unreadable" as const);
    if (this.latest.get(jobId) === request) this.show(jobId, { output });
  }

  /** It never changes, so once is enough. */
  private async readCommand(jobId: string) {
    const command = await this.sessions
      .readBackgroundJobCommand(this.target(jobId), { signal: this.signal })
      .catch(() => "unreadable" as const);
    this.show(jobId, { command });
  }

  private show(jobId: string, part: OpenedJob) {
    const job = this.opened.get(jobId);
    if (job && !this.signal.aborted) this.opened.set(jobId, { ...job, ...part });
  }

  private get sessions() {
    return ClientContext.consume(this)!.projectSessions;
  }

  private target(jobId: string) {
    return {
      sessionId: this.props.sessionId,
      workingDirectory: this.props.workingDirectory(),
      jobId,
    };
  }
}
