import { type Snapshot } from "r-state-tree";
import type { uiPartSchema } from "../../contracts/conversations/session-contract";
import { projectionId } from "../../utils/projection-id";
import {
  isSystemPromptBaseline,
  systemPromptBaselineFirst,
} from "../../utils/system-prompt-baseline";
import { Message } from "../models/Message";

export function applyPartUpdate(parts: Message[], part: typeof uiPartSchema.Type, ownerId: string) {
  const index = parts.findIndex((current) => current.partKey === part.id);
  const createPart = () => Message.create(messageSnapshots([part], ownerId)[0]);
  if (index < 0) {
    const firstChronological = isSystemPromptBaseline(part)
      ? parts.findIndex((current) => !isSystemPromptBaseline(current.value))
      : -1;
    parts.splice(firstChronological < 0 ? parts.length : firstChronological, 0, createPart());
    return;
  }
  if (!parts[index]!.update(part)) parts.splice(index, 1, createPart());
}

export function removePart(parts: Message[], partId: string) {
  const index = parts.findIndex((part) => part.partKey === partId);
  if (index >= 0) parts.splice(index, 1);
}

/** Omit already-equal fields, retaining IDs for the snapshot loader's keyed reconciliation. */
export function messageSnapshotChanges(
  parts: ReadonlyArray<typeof uiPartSchema.Type>,
  ownerId: string,
  currentParts: readonly Message[],
): Snapshot<Message>[] {
  const snapshots = messageSnapshots(parts, ownerId, currentParts.length > 0);
  if (!currentParts.length) return snapshots;
  const currentById = new Map(currentParts.map((part) => [part.id, part]));
  for (const [index, snapshot] of snapshots.entries()) {
    const current = snapshot.id == null ? undefined : currentById.get(snapshot.id);
    if (!current) continue;
    // Only prune exact equality. Nested JSON still goes through the normal
    // snapshot codec, including its in-place hydration and rollback semantics.
    const changes: Snapshot<Message> = { id: snapshot.id };
    // SAFETY: these are own keys of the freshly mapped Message snapshot.
    for (const key of Object.keys(snapshot) as Array<keyof Snapshot<Message>>) {
      if (key !== "id" && !Object.is(current[key], snapshot[key]))
        Reflect.set(changes, key, snapshot[key]);
    }
    snapshots[index] = changes;
  }
  return snapshots;
}

export function messageSnapshots(
  parts: ReadonlyArray<typeof uiPartSchema.Type>,
  ownerId: string,
  resetPresentation = true,
): Snapshot<Message>[] {
  return systemPromptBaselineFirst(parts).map((part): Snapshot<Message> => {
    const identity = {
      id: projectionId(ownerId, part.id),
      partKey: part.id,
    };
    if (part.kind === "text") {
      const { entryId, subagentReport, widgetMessage, ...fields } = part;
      return {
        ...fields,
        ...identity,
        piId: entryId,
        // Reused Models need an explicit reset when JSON omits presentation metadata.
        renderAs: part.renderAs,
        requestedAt: part.requestedAt,
        // Cold rows already get present voice and topic metadata via fields.
        // Only reused rows need explicit clears for omitted optional keys.
        ...(resetPresentation
          ? {
              sender: part.sender,
              turnId: part.turnId,
              voiceLine: part.voiceLine,
              speechEnd: part.speechEnd,
              backgroundInputId: part.backgroundInputId,
              incompleteResponse: part.incompleteResponse,
              topicTitle: part.topicTitle,
              topic: part.topic,
            }
          : null),
        responseToTurnIds: part.responseToTurnIds,
        taskTodoId: part.taskTodoId,
        // SAFETY: runtime-validated JSON; Snapshot distributes heterogeneous
        // JSON arrays into homogeneous arrays, but its codec preserves them.
        subagentReport: subagentReport as Snapshot<Message>["subagentReport"],
        // SAFETY: as above; queued widget-item attachments carry heterogeneous JSON data.
        queuedInput: part.queuedInput as Snapshot<Message>["queuedInput"],
        // Few messages come from a widget, so cold rows get the field only when it is present.
        ...(widgetMessage || resetPresentation
          ? {
              // SAFETY: Snapshot maps the branded lineage ID as an object, but it is a plain string.
              widgetMessage: widgetMessage as Snapshot<Message>["widgetMessage"],
            }
          : null),
      };
    }
    if (part.kind === "context") {
      const { subagentReport: _report, ...fields } = part;
      return {
        ...fields,
        ...identity,
        taskTodoId: part.taskTodoId,
        openedFrom: part.openedFrom,
        openedReason: part.openedReason,
      };
    }
    if (part.kind === "skill") {
      const { entryId, ...fields } = part;
      return { ...fields, ...identity, piId: entryId };
    }
    if (part.kind === "compaction") {
      const { firstKeptEntryId, ...fields } = part;
      return { ...fields, ...identity, firstKeptPiId: firstKeptEntryId };
    }
    if (part.kind === "notice")
      return { ...part, ...identity, stopSource: part.stopSource, itemError: part.itemError };
    if (part.kind === "annotation")
      return { ...part, ...identity, annotations: [...part.annotations] };
    if (part.kind === "review-run") return { ...part, ...identity, threadIds: [...part.threadIds] };
    if (part.kind === "tool")
      // SAFETY: the transport schema validates this plain JSON projection.
      // r-state-tree's Snapshot type distributes heterogeneous JSON/enum
      // arrays into homogeneous arrays; its snapshot codec preserves them.
      return {
        ...part,
        ...identity,
        interview: part.interview as Snapshot<Message>["interview"],
        interviewResult: part.interviewResult as Snapshot<Message>["interviewResult"],
      };
    if (part.kind === "attachment")
      // SAFETY: as above; widget-item data is validated heterogeneous JSON.
      return {
        ...part,
        ...identity,
        widgetItem: part.widgetItem as Snapshot<Message>["widgetItem"],
      };
    return { ...part, ...identity };
  });
}
