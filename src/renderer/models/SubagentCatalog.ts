import { Model, id, observable, transient } from "r-state-tree";
import type { SessionUsage, UiPart } from "../../contracts/conversations/session-contract";
import type { SubagentMetadata } from "../../contracts/subagents/subagent-data";

export interface WorkerTranscript {
  readonly parts: UiPart[];
  readonly usage?: SessionUsage;
  readonly error?: string;
}

/** Parent summaries and independently demanded Pi transcripts have separate lifetimes. */
export class SubagentCatalog extends Model {
  @id sessionId = "";
  metadataLoaded = false;
  observationError: string | undefined;
  readonly metadata: SubagentMetadata[] = observable([]);
  @transient readonly transcripts = observable(new Map<string, WorkerTranscript | null>());
  @transient readonly transcriptErrors = observable(new Map<string, string>());

  get hasActiveWorkers() {
    return this.metadata.some(
      (worker) => !worker.released && (worker.status === "queued" || worker.status === "running"),
    );
  }
}
