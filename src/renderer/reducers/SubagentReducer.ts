import { Schema } from "effect";
import { batch } from "r-state-tree";
import type {
  SubagentActivity,
  SubagentMetadata,
  SubagentWorkerTarget,
} from "../../contracts/subagents/subagent-data";
import { sessionUsageSchema, uiPartSchema } from "../../contracts/conversations/session-contract";
import type { SubagentCatalog } from "../models/SubagentCatalog";

export function applySubagentMetadata(
  model: SubagentCatalog,
  metadata: readonly SubagentMetadata[],
) {
  const handles = new Set<string>();
  for (const worker of metadata) {
    if (worker.parentSessionId !== model.sessionId || handles.has(worker.handleId))
      throw new Error(
        `Subagent metadata identity collision: ${model.sessionId}/${worker.handleId}`,
      );
    handles.add(worker.handleId);
  }
  batch(() => {
    model.metadata.splice(0, model.metadata.length, ...metadata);
    model.metadataLoaded = true;
    model.observationError = undefined;
  });
}

export function applyWorkerTranscript(
  model: SubagentCatalog,
  { parentSessionId, handleId }: SubagentWorkerTarget,
  activity: SubagentActivity | null,
) {
  if (
    model.sessionId !== parentSessionId ||
    (activity && (activity.parentSessionId !== parentSessionId || activity.handleId !== handleId))
  )
    throw new Error(`Subagent transcript identity collision: ${parentSessionId}/${handleId}`);
  const transcript = activity && {
    parts: activity.parts.map((part) => Schema.decodeUnknownSync(uiPartSchema)(part)),
    usage:
      activity.usage === undefined
        ? undefined
        : Schema.decodeUnknownSync(sessionUsageSchema)(activity.usage),
    error: activity.error,
  };
  batch(() => {
    model.transcripts.set(handleId, transcript);
    model.transcriptErrors.delete(handleId);
  });
}
