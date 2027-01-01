import { Schema } from "effect";
import { applySnapshot, batch, untracked, type Snapshot } from "r-state-tree";
import type {
  ConversationEvent,
  ConversationLifecycle,
  ConversationLifecycleUpdate,
  ConversationSnapshot,
  ConversationUpdate,
} from "../../contracts/conversations/conversation-data";
import type { DiscussionSessionUpdate } from "../../contracts/discussion-sessions/discussion-session-data";
import {
  extensionUiEventSchema,
  sessionUsageSchema,
  conversationSnapshotSchema,
  type UiPart,
  type ConversationSnapshot as RuntimeConversationSnapshot,
} from "../../contracts/conversations/session-contract";
import { projectionId } from "../../utils/projection-id";
import { isSystemPromptBaseline } from "../../utils/system-prompt-baseline";
import { modelOptionKey } from "../../utils/model-option-key";
import type { Conversation } from "../models/Conversation";
import { applyConversationCatalog } from "./ConversationCatalogReducer";
import { applyModelOptions } from "./ModelOptionCatalogReducer";
import { readableParts, withoutRepeats } from "./readableParts";
import { applyPartUpdate, messageSnapshotChanges, removePart } from "./SessionPartReducer";

export function applyConversationUpdate(model: Conversation, update: ConversationUpdate) {
  if (update._tag === "Snapshot" || update._tag === "Preview") {
    assertConversationSnapshotIdentity(model, update.snapshot);
    batch(() => {
      applyConversationSnapshot(model, update.snapshot, false, update._tag === "Preview");
      // A history preview precedes every live (re)acquisition, including retries after a
      // runtime start failure. Only a live snapshot proves the failure has recovered.
      if (update._tag === "Snapshot") return markLive(model);
      model.transcriptCurrent = true;
      model.historyOnly = true;
    });
    return;
  }
  if (update._tag === "ModelUnavailable") {
    model.observationError = update.message;
    return;
  }
  if (update.event._tag === "SnapshotUpdated")
    assertConversationSnapshotIdentity(model, update.event.snapshot);
  else if (update.event.sessionId !== model.sessionId)
    throw new Error(`Conversation event identity collision: ${model.sessionId}`);
  applyConversationEvent(model, update.event);
}

function markLive(model: Conversation) {
  model.transcriptCurrent = true;
  model.historyOnly = false;
  model.observedSnapshotRevision += 1;
  model.observationError = undefined;
}

function assertConversationSnapshotIdentity(model: Conversation, snapshot: ConversationSnapshot) {
  if (snapshot.sessionId !== model.sessionId)
    throw new Error(`Conversation snapshot identity collision: ${model.sessionId}`);
}

/** Frees what a transcript subscription delivered. The next one starts as for a session never
 * opened; turn activity and outcomes come from the lifecycle and stay. */
export function unloadTranscript(model: Conversation) {
  batch(() => {
    applySnapshot(model, {
      sessionFile: "",
      parts: [],
      // Observation lifetime is shorter than this session identity's lifetime.
      // Keep its last authoritative selection visible until hydration replaces it.
      model: model.model ? { id: model.model.id } : undefined,
      preset: undefined,
      fastMode: false,
      fastModeAvailable: false,
      thinkingLevel: "off",
      availableThinkingLevels: [],
      piSettings: undefined,
      diagnostics: [],
      commands: [],
      usage: undefined,
      resources: [],
      resourceDiagnostics: [],
      tree: [],
      extensionUi: { statuses: [], compatibilityDiagnostics: [] },
    });
    model.modelCatalog = undefined;
    model.historyCursor = undefined;
    model.backgroundOutput = {};
    model.earlierParts.splice(0);
    model.incomingAnchors.splice(0);
    model.incomingParts.splice(0);
    model.observedSnapshotRevision = 0;
    model.transcriptCurrent = false;
    model.historyOnly = false;
    model.observationError = undefined;
  });
}

export function unloadConversationProjection(model: Conversation) {
  batch(() => {
    unloadTranscript(model);
    model.streaming = false;
    model.activeTurnIds.splice(0);
    model.settledTurnRevision = 0;
    model.settledTurns.splice(0);
  });
}

/** Applies one Discussion Session sidecar observation to its own `Conversation` Model. */
export function applyDiscussionSessionUpdate(
  model: Conversation,
  sessionId: string,
  update: DiscussionSessionUpdate,
) {
  if (update._tag === "Snapshot") {
    if (
      update.snapshot.identity._tag !== "DiscussionSession" ||
      update.snapshot.identity.sessionId !== sessionId
    )
      throw new Error(`Discussion Session identity collision: ${sessionId}`);
    assertConversationSnapshotIdentity(model, update.snapshot.conversation);
    batch(() => {
      applyConversationSnapshot(model, update.snapshot.conversation, false);
      markLive(model);
    });
    return;
  }
  if (update.sessionId !== sessionId)
    throw new Error(`Discussion Session event identity collision: ${sessionId}`);
  if (update._tag === "ModelUnavailable") {
    model.observationError = update.message;
    return;
  }
  if (update.event._tag === "SnapshotUpdated")
    assertConversationSnapshotIdentity(model, update.event.snapshot);
  applyConversationEvent(model, update.event);
}

const entryIdOf = (part: UiPart) =>
  "entryId" in part && part.entryId !== undefined ? part.entryId : undefined;

/** A live snapshot is a bounded recent window. Retain what left it only after older history was
 * loaded, so the two stay contiguous; ordinary observation stays bounded. Undefined when the
 * two no longer meet. */
function evictedParts(model: Conversation, incoming: readonly UiPart[]): UiPart[] | undefined {
  const ids = new Set(incoming.flatMap((part) => [part.id, entryIdOf(part) ?? part.id]));
  const known = new Set(model.earlierParts.map((part) => part.id));
  const current = model.parts.map((part) => part.value);
  const start = current.findIndex(
    (part) => part.kind === "text" && (ids.has(part.id) || ids.has(part.entryId ?? part.id)),
  );
  let evicted = current.slice(0, Math.max(0, start));
  if (start < 0) {
    // Only numbered entries can still tell what came before.
    const oldest = Math.min(...incoming.flatMap((part) => Number(entryIdOf(part) ?? [])));
    evicted = current.filter((part) => Number(entryIdOf(part)) < oldest);
    if (!evicted.length && current.length && incoming.length) {
      // Messages between the two are missing, so older history is read again from the new window.
      return undefined;
    }
  }
  return evicted.filter(
    (part) => !ids.has(part.id) && !known.has(part.id) && !isSystemPromptBaseline(part),
  );
}

export function applyConversationSnapshot(
  model: Conversation,
  conversation: ConversationSnapshot,
  preserveActiveTurns = false,
  historyOnly = false,
) {
  // Only these local fields survive hydration; do not snapshot the old transcript,
  // resources, and Pi tree just to retain them.
  const activeTurnIds =
    preserveActiveTurns || model.lifecycleObserved ? model.activeTurnIds.slice() : [];
  const compatibilityDiagnostics = model.extensionUi.compatibilityDiagnostics.slice();
  const decoded = Schema.decodeUnknownSync(conversationSnapshotSchema)({
    ...conversation,
    parts: [],
    workspacePath: "",
  });
  const parsed = { ...decoded, parts: readableParts(conversation.parts, model.sessionId) };
  const authoritative = untracked(() => conversationSnapshot(parsed, model));
  batch(() => {
    const evicted = model.earlierParts.length ? evictedParts(model, parsed.parts) : [];
    applyConversationCatalog(model, parsed, historyOnly);
    applyModelOptions(model, parsed.models, parsed.integration);
    const snapshot: Snapshot<Conversation> = {
      ...authoritative,
      // A history preview can lack configuration, unlike a complete live snapshot.
      model:
        historyOnly && !parsed.model && model.model ? { id: model.model.id } : authoritative.model,
      activeTurnIds,
      extensionUi: {
        ...authoritative.extensionUi,
        compatibilityDiagnostics,
      },
    };
    applySnapshot(model, snapshot);
    // Only now: a rejected snapshot leaves everything the transcript shows as it was.
    if (evicted) model.earlierParts.push(...evicted);
    else model.earlierParts.splice(0);
    model.reconcileIncomingOrder(parsed.parts);
    model.options = parsed.options;
    model.effectiveOptions = parsed.effectiveOptions;
    model.backgroundOutput = parsed.backgroundOutput ?? {};
  });
}

/** Transcript and lifecycle are independently scoped; only lifecycle changes live status. */
export function applyConversationLifecycle(
  model: Conversation,
  update: ConversationLifecycleUpdate,
) {
  if (update.sessionId !== model.sessionId)
    throw new Error(`Conversation lifecycle identity collision: ${model.sessionId}`);
  batch(() => {
    model.lifecycleObserved = true;
    model.lifecycleError = undefined;
    if (update._tag === "Runtime") {
      model.runtimeReady = update.ready;
      model.streaming = update.streaming;
      model.activeTurnIds.splice(0, model.activeTurnIds.length, ...update.activeTurnIds);
    } else if (update._tag === "ModelUnavailable") {
      model.runtimeReady = false;
      model.streaming = false;
      model.activeTurnIds.splice(0);
      model.lifecycleError = update.message;
    } else applyTurnLifecycle(model, update);
  });
}

function applyTurnLifecycle(
  model: Conversation,
  event: Exclude<ConversationLifecycle, { _tag: "Runtime" }>,
) {
  switch (event._tag) {
    case "StreamingChanged":
      model.streaming = event.streaming;
      break;
    case "TurnAccepted":
      if (event.delivery === "follow-up" || model.activeTurnIds.includes(event.turnId)) break;
      // A queue-owning integration holds a prompt accepted while busy; it is not executing yet.
      if (
        event.delivery === "prompt" &&
        queuesBusyPrompts(model) &&
        (model.streaming || model.activeTurnIds.length > 0)
      )
        break;
      model.activeTurnIds.push(event.turnId);
      break;
    case "TurnSettled": {
      const index = model.activeTurnIds.indexOf(event.turnId);
      if (index >= 0) model.activeTurnIds.splice(index, 1);
      const previous = model.settledTurns.findIndex((turn) => turn.turnId === event.turnId);
      if (previous >= 0) break;
      model.settledTurns.push({
        turnId: event.turnId,
        outcome: event.outcome,
        ...(event.stopped ? { stopped: true } : null),
      });
      if (model.settledTurns.length > 100) model.settledTurns.splice(0, 1);
      model.settledTurnRevision += 1;
      break;
    }
  }
}

/** Pi records busy prompts as accepted turns; other integrations queue them natively. */
function queuesBusyPrompts(model: Conversation) {
  return (
    model.integration !== undefined &&
    model.integration !== "pi" &&
    Boolean(model.integrationCapabilities?.queue)
  );
}

function applyConversationEvent(model: Conversation, event: ConversationEvent) {
  if (event._tag === "SnapshotUpdated") {
    batch(() => {
      applyConversationSnapshot(model, event.snapshot, true);
      model.transcriptSnapshotRevision += 1;
      // The first snapshot of this subscription was rejected, and this one takes its place.
      if (!model.transcriptCurrent || model.historyOnly) markLive(model);
      else model.observationError = undefined;
    });
    return;
  }
  batch(() => {
    if (event._tag === "IncomingUpdated") {
      model.incomingParts.splice(
        0,
        model.incomingParts.length,
        ...readableParts(event.parts, model.sessionId),
      );
      model.reconcileIncomingOrder(model.parts.map((part) => part.value));
    } else if (event._tag === "PartUpdated") {
      const part = readableParts([event.part], model.sessionId)[0]!;
      applyPartUpdate(model.parts, part, model.sessionId);
      for (let index = model.incomingParts.length - 1; index >= 0; index -= 1)
        if (model.incomingParts[index]!.id === part.id) model.incomingParts.splice(index, 1);
    } else if (event._tag === "PartRemoved") {
      removePart(model.parts, event.partId);
      for (let index = model.incomingParts.length - 1; index >= 0; index -= 1)
        if (model.incomingParts[index]!.id === event.partId) model.incomingParts.splice(index, 1);
    } else if (event._tag === "StreamingChanged") {
      if (!model.lifecycleObserved) {
        applyTurnLifecycle(model, event);
        if (!event.streaming) model.activeTurnIds.splice(0);
      }
    } else if (event._tag === "UsageUpdated") {
      model.usage = Schema.decodeUnknownSync(sessionUsageSchema)(event.usage);
      if (event.diagnostics)
        model.diagnostics.splice(0, model.diagnostics.length, ...event.diagnostics);
    } else if (event._tag === "TurnAccepted" || event._tag === "TurnSettled") {
      if (!model.lifecycleObserved) applyTurnLifecycle(model, event);
    } else if (event._tag === "BackgroundOutput")
      model.backgroundOutput = { ...model.backgroundOutput, [event.jobId]: event.at };
    else if (event._tag === "ExtensionUi")
      applyExtensionUiEvent(model, Schema.decodeUnknownSync(extensionUiEventSchema)(event.event));
  });
}

function applyExtensionUiEvent(
  model: Conversation,
  event: typeof extensionUiEventSchema.Type,
): void {
  const extensionUi = model.extensionUi;
  if (event.kind === "status") {
    const existing = extensionUi.statuses.findIndex((item) => item.key === event.key);
    const status = event.text === undefined ? [] : [{ key: event.key, text: event.text }];
    // Replace in place, as Pi's own snapshot does, so an update never reorders the line.
    if (existing >= 0) extensionUi.statuses.splice(existing, 1, ...status);
    else extensionUi.statuses.push(...status);
    return;
  }
  if (event.kind === "title") {
    extensionUi.title = event.title;
    return;
  }
  if (event.kind === "companion-state") {
    const index = extensionUi.companions.findIndex((item) => item.id === event.id);
    const companion = extensionUi.companions[index];
    if (companion) extensionUi.companions.splice(index, 1, { ...companion, state: event.state });
    return;
  }
  if (!extensionUi.compatibilityDiagnostics.some((item) => item.id === event.diagnostic.id))
    extensionUi.compatibilityDiagnostics.push(event.diagnostic);
}

function conversationSnapshot(
  parsed: RuntimeConversationSnapshot,
  model: Conversation,
): Snapshot<Conversation> {
  return {
    sessionId: parsed.sessionId,
    sessionFile: parsed.sessionFile,
    integration: parsed.integration,
    integrationCapabilities: parsed.integrationCapabilities,
    historyCursor: parsed.historyCursor,
    parts: messageSnapshotChanges(parsed.parts, parsed.sessionId, model.parts),
    model: parsed.model ? { id: modelOptionKey(parsed.model, parsed.integration) } : undefined,
    preset: parsed.preset,
    fastMode: parsed.fastMode ?? false,
    fastModeAvailable: parsed.fastModeAvailable ?? false,
    thinkingLevel: parsed.thinkingLevel,
    availableThinkingLevels: [...parsed.availableThinkingLevels],
    piSettings: parsed.piSettings,
    streaming: model.lifecycleObserved ? model.streaming : parsed.streaming,
    queuePaused: parsed.queuePaused ?? false,
    stopsAfterStep: parsed.stopsAfterStep,
    activeTurnIds: [],
    diagnostics: [...parsed.diagnostics],
    commands: parsed.commands.map((command) => ({ ...command })),
    usage: parsed.usage,
    resources: withoutRepeats(parsed.compatibility.resources, ({ id }) => id, parsed.sessionId).map(
      (resource) => ({
        id: projectionId(parsed.sessionId, resource.id),
        resource: { id: resource.id },
        name: resource.name,
        description: resource.description,
        source: resource.source,
        scope: resource.scope,
        origin: resource.origin,
        enabled: resource.enabled,
        commands: [...resource.commands],
        tools: [...resource.tools],
      }),
    ),
    resourceDiagnostics: withoutRepeats(
      parsed.compatibility.diagnostics,
      ({ id }) => id,
      parsed.sessionId,
    ).map((diagnostic) => ({
      ...diagnostic,
      diagnosticKey: diagnostic.id,
      id: projectionId(parsed.sessionId, diagnostic.id),
    })),
    tree: withoutRepeats(parsed.tree, ({ id }) => id, parsed.sessionId).map(
      ({ id, parentId, ...entry }) => ({
        ...entry,
        piId: id,
        parentPiId: parentId,
        id: projectionId(parsed.sessionId, id),
      }),
    ),
    extensionUi: {
      title: parsed.extensionUi.title,
      statuses: parsed.extensionUi.statuses.map((status) => ({ ...status })),
      companions: parsed.extensionUi.companions?.map((companion) => ({ ...companion })) ?? [],
      compatibilityDiagnostics: [],
    },
  };
}
