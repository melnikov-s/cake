import { batch } from "r-state-tree";
import type { UiPart } from "../../contracts/conversations/session-contract";
import type { Conversation } from "../models/Conversation";
import { unloadTranscript } from "../reducers/ConversationReducer";

/** Reopening one of these shows its transcript at once; an older one is read again. */
export const IDLE_TRANSCRIPT_LIMIT = 20;
/** Long transcripts reach this first. The sessions Cake still observes are kept beyond both. */
export const IDLE_TRANSCRIPT_BYTES = 64 * 1024 * 1024;
/** Measured heap per message beyond its text: its Model and tree entry. */
const MESSAGE_BYTES = 4 * 1024;

/** Transcripts without a subscription, oldest first. Past the limits, their memory is freed. */
export const createIdleTranscripts = () => {
  const idle = new Map<Conversation, number>();
  return {
    add(model: Conversation) {
      idle.delete(model);
      idle.set(model, transcriptBytes(model));
    },
    delete(model: Conversation) {
      idle.delete(model);
    },
    /** Kept, visible and running conversations stay loaded and don't count toward the limits. */
    trim(kept: (model: Conversation) => boolean) {
      let count = 0;
      let bytes = 0;
      batch(() => {
        for (const [model, size] of [...idle].toReversed()) {
          if (!model.parent) {
            idle.delete(model);
            continue;
          }
          if (kept(model) || inUse(model)) continue;
          count += 1;
          bytes += size;
          if (count <= IDLE_TRANSCRIPT_LIMIT && bytes <= IDLE_TRANSCRIPT_BYTES) continue;
          idle.delete(model);
          unloadTranscript(model);
        }
      });
    },
  };
};

/** A reader can outlive its subscription, for example when the working directory is gone. */
const inUse = (model: Conversation) =>
  model.transcriptReaders > 0 || model.streaming || model.activeTurnIds.length > 0;

function transcriptBytes(model: Conversation) {
  let bytes = 0;
  for (const part of [...model.parts.map((message) => message.value), ...model.earlierParts])
    bytes += MESSAGE_BYTES + textLength(part);
  return bytes;
}

/** An estimate from the fields that can be long, without serializing every message. */
function textLength(part: UiPart) {
  switch (part.kind) {
    case "text":
    case "context":
    case "reasoning":
      return part.text.length;
    case "tool":
      return (
        part.input.length +
        (part.output?.length ?? 0) +
        (part.diff?.length ?? 0) +
        (part.outputContent ? JSON.stringify(part.outputContent).length : 0) +
        (part.nestedCalls ? JSON.stringify(part.nestedCalls).length : 0)
      );
    case "command":
      return part.output.length;
    case "attachment":
      return (part.data?.length ?? 0) + (part.outerHTML?.length ?? 0);
    case "skill":
      return part.content.length;
    case "compaction":
      return part.summary.length;
    default:
      return 0;
  }
}
