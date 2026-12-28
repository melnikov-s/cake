import { observable, Store, untracked } from "r-state-tree";
import type { Conversation } from "../models/Conversation";
import { ClientContext } from "./context/ClientContext";
import { SessionMetadataContext } from "./context/SessionMetadataContext";

/** What an opened job shows. Empty until the first answer. */
interface OpenedOutput {
  readonly text?: string;
  readonly unreadable?: true;
}

/** What one session left running, and the output of the jobs that the reader opened. */
export class BackgroundJobsStore extends Store<{
  sessionId: string;
  workingDirectory(): string;
  model: Conversation;
  /** Scrolls the chat to its end, where the jobs are. */
  showEnd(): void;
}> {
  private readonly opened = observable(new Map<string, OpenedOutput>());
  /** The latest read of each job. An older answer can come after it. */
  private readonly latest = observable(new Map<string, number>());
  private reads = 0;

  constructor(props: BackgroundJobsStore["props"]) {
    super(props);
    let shown = new Map<string, number | undefined>();
    this.effect(() => {
      const next = new Map<string, number | undefined>();
      for (const { id } of this.jobs) if (this.opened.has(id)) next.set(id, this.lastOutputAt(id));
      const previous = shown;
      shown = next;
      untracked(() => {
        for (const id of this.opened.keys()) if (!next.has(id)) this.opened.delete(id);
        for (const [id, at] of next)
          if (!previous.has(id) || previous.get(id) !== at) void this.read(id);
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

  output(jobId: string) {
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

  private async read(jobId: string) {
    const request = ++this.reads;
    this.latest.set(jobId, request);
    const output = await ClientContext.consume(this)!
      .projectSessions.readBackgroundJob(
        {
          sessionId: this.props.sessionId,
          workingDirectory: this.props.workingDirectory(),
          jobId,
        },
        { signal: this.signal },
      )
      .catch(() => ({ unreadable: true }) as const);
    if (this.signal.aborted || this.latest.get(jobId) !== request) return;
    if (this.opened.has(jobId)) this.opened.set(jobId, output);
  }
}
