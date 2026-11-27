import type {
  SubagentActivity,
  SubagentMetadata,
} from "../../../../src/contracts/subagents/subagent-data";
import type { SubagentCatalog } from "../../../../src/renderer/models/SubagentCatalog";
import {
  applySubagentMetadata,
  applyWorkerTranscript,
} from "../../../../src/renderer/reducers/SubagentReducer";
import { batch } from "r-state-tree";

export const workerSummary = ({
  parts: _parts,
  usage: _usage,
  revision: _revision,
  released = false,
  ...summary
}: SubagentActivity): SubagentMetadata => ({ ...summary, released });

export const workerMetadataFixture = (
  worker: Pick<SubagentMetadata, "parentSessionId" | "handleId" | "task"> &
    Partial<SubagentMetadata>,
): SubagentMetadata => ({
  anchorPartId: "spawn",
  status: "complete",
  streaming: false,
  released: false,
  resolved: false,
  resolvedModel: {
    requested: "current",
    source: "current",
    provider: "test",
    modelId: "model",
    thinkingLevel: "off",
    fallbacks: [],
  },
  fastMode: false,
  ...worker,
});

interface FixtureEvent {
  revision: number;
  parentSessionId: string;
}

/** Seed both channels for renderer tests that exercise UI without running observation. */
export type SubagentUpdate = FixtureEvent &
  (
    | { _tag: "Snapshot"; activities: readonly SubagentActivity[]; backgroundActive: boolean }
    | { _tag: "Activity"; activity: SubagentActivity }
    | { _tag: "Removed"; handleId: string }
    | { _tag: "Background"; active: boolean }
  );

export function applySubagentUpdate(
  model: SubagentCatalog,
  parentSessionId: string,
  update: SubagentUpdate,
) {
  batch(() => {
    if (update._tag === "Snapshot") {
      model.transcripts.clear();
      applySubagentMetadata(model, update.activities.map(workerSummary));
      for (const activity of update.activities)
        applyWorkerTranscript(model, { parentSessionId, handleId: activity.handleId }, activity);
    } else if (update._tag === "Activity") {
      const summaries = new Map(model.metadata.map((worker) => [worker.handleId, worker]));
      summaries.set(update.activity.handleId, workerSummary(update.activity));
      applySubagentMetadata(model, [...summaries.values()]);
      applyWorkerTranscript(
        model,
        { parentSessionId, handleId: update.activity.handleId },
        update.activity,
      );
    } else if (update._tag === "Removed") {
      applySubagentMetadata(
        model,
        model.metadata.map((worker) =>
          worker.handleId === update.handleId
            ? { ...worker, released: true, resolved: true }
            : worker,
        ),
      );
    }
  });
}
