import { Array as Arr, Effect, Option, Predicate, Sink, Stream, type Schema } from "effect";
import { SessionFamilyStorage } from "../../services/storage/SessionFamilyStorage";
import { pendingIncomingParts } from "./pendingIncoming";
import type { TurnStop } from "../../contracts/conversations/turn-stop";
import { SessionRuntimeError } from "../../services/integrations/CakeSessionRuntimes";
import type {
  CakeSessionRuntimeAcquireOptions,
  SessionRuntimeEvent,
  CakeSessionHandle,
  CakeSessionRuntimes,
  SessionRuntimeUpdate,
} from "../../services/integrations/CakeSessionRuntimes";
import type { PiQueuedMessages } from "../../contracts/conversations/pending-message-data";
import type { ProjectSessionPresentationMode } from "../../contracts/project-sessions/project-session-presentation";
import type { ConversationResponseMode } from "../../contracts/conversations/response-mode-reminders";
import type {
  Annotation,
  Attachment,
  ChatConfiguration,
  PiSettingUpdate,
  UiPart,
  ConversationSnapshot as RuntimeConversationSnapshot,
  ThinkingLevel,
} from "../../contracts/conversations/session-contract";
import type { SessionModel } from "../../utils/chat-session-end";
import { toJsonValue } from "../../utils/to-json-value";
import {
  TurnId,
  type ConversationEvent,
  type ConversationLifecycle,
  type ConversationSnapshot,
  type ConversationUpdate,
  type QueuedConversationMessages,
} from "../../contracts/conversations/conversation-data";

export * from "../../contracts/conversations/conversation-data";

/** Maps Pi's transient runtime queue into Cake's conversation projection. */
export const projectQueuedMessages = (queued: PiQueuedMessages): QueuedConversationMessages => ({
  steering: [...queued.steering],
  followUp: [...queued.followUp],
});

export const projectPreviewSnapshot = (preview: {
  readonly integration?: string;
  readonly integrationCapabilities?: NonNullable<ConversationSnapshot["integrationCapabilities"]>;
  readonly sessionId: string;
  readonly sessionFile: string;
  readonly parts: ReadonlyArray<unknown>;
  readonly model?: { readonly provider: string; readonly modelId: string; readonly name?: string };
  readonly currentModel?: {
    readonly provider: string;
    readonly modelId: string;
    readonly name?: string;
  };
  readonly usage?: RuntimeConversationSnapshot["usage"];
  readonly diagnostics?: readonly string[];
  readonly historyCursor?: string;
  readonly extensionUi?: RuntimeConversationSnapshot["extensionUi"];
}): ConversationSnapshot => {
  const model = preview.model ?? preview.currentModel;
  const projected: ConversationSnapshot = {
    sessionId: preview.sessionId,
    ...(preview.integration
      ? {
          integration: preview.integration,
          integrationCapabilities: preview.integrationCapabilities ?? {},
        }
      : null),
    sessionFile: preview.sessionFile,
    parts: preview.parts.map(toJsonValue),
    models: [],
    thinkingLevel: "off",
    availableThinkingLevels: [],
    streaming: false,
    diagnostics: preview.diagnostics ?? [],
    commands: [],
    compatibility: { resources: [], diagnostics: [] },
    extensionUi: preview.extensionUi ? toJsonValue(preview.extensionUi) : { statuses: [] },
    tree: [],
  };
  if (preview.historyCursor !== undefined)
    Object.assign(projected, { historyCursor: preview.historyCursor });
  if (preview.usage) Object.assign(projected, { usage: toJsonValue(preview.usage) });
  // A local preview need not load a catalog just to supply a display name.
  if (model)
    Object.assign(projected, {
      model: { provider: model.provider, id: model.modelId, name: model.name ?? model.modelId },
    });
  return projected;
};

const projectSnapshot = (snapshot: RuntimeConversationSnapshot): ConversationSnapshot => {
  const projected: ConversationSnapshot = {
    sessionId: snapshot.sessionId,
    ...(snapshot.integration
      ? {
          integration: snapshot.integration,
          integrationCapabilities: snapshot.integrationCapabilities ?? {},
        }
      : null),
    sessionFile: snapshot.sessionFile,
    ...(snapshot.options ? { options: snapshot.options } : null),
    ...(snapshot.effectiveOptions ? { effectiveOptions: snapshot.effectiveOptions } : null),
    parts: snapshot.parts.map(toJsonValue),
    models: snapshot.models.map(toJsonValue),
    thinkingLevel: snapshot.thinkingLevel,
    availableThinkingLevels: [...snapshot.availableThinkingLevels],
    streaming: snapshot.streaming,
    ...(snapshot.queuePaused ? { queuePaused: true } : null),
    ...(snapshot.stopsAfterStep === undefined ? null : { stopsAfterStep: snapshot.stopsAfterStep }),
    diagnostics: [...snapshot.diagnostics],
    commands: snapshot.commands.map(toJsonValue),
    compatibility: toJsonValue(snapshot.compatibility),
    extensionUi: toJsonValue(snapshot.extensionUi),
    tree: snapshot.tree.map(toJsonValue),
    ...(snapshot.backgroundOutput ? { backgroundOutput: snapshot.backgroundOutput } : null),
  };
  if (snapshot.historyCursor !== undefined)
    Object.assign(projected, { historyCursor: snapshot.historyCursor });
  if (snapshot.sessionListed !== undefined)
    Object.assign(projected, { sessionListed: snapshot.sessionListed });
  if (snapshot.model !== undefined)
    Object.assign(projected, { model: toJsonValue(snapshot.model) });
  if (snapshot.preset !== undefined) Object.assign(projected, { preset: snapshot.preset });
  if (snapshot.fastMode !== undefined) Object.assign(projected, { fastMode: snapshot.fastMode });
  if (snapshot.fastModeAvailable !== undefined)
    Object.assign(projected, { fastModeAvailable: snapshot.fastModeAvailable });
  if (snapshot.piSettings !== undefined)
    Object.assign(projected, { piSettings: toJsonValue(snapshot.piSettings) });
  if (snapshot.usage !== undefined)
    Object.assign(projected, { usage: toJsonValue(snapshot.usage) });
  return projected;
};

const projectEvent = (event: SessionRuntimeEvent): ConversationEvent => {
  switch (event.type) {
    case "snapshot-updated":
      return { _tag: "SnapshotUpdated", snapshot: projectSnapshot(event.snapshot) };
    case "part-updated":
      return { _tag: "PartUpdated", sessionId: event.sessionId, part: toJsonValue(event.part) };
    case "part-removed":
      return { _tag: "PartRemoved", sessionId: event.sessionId, partId: event.partId };
    case "streaming":
      return { _tag: "StreamingChanged", sessionId: event.sessionId, streaming: event.streaming };
    case "usage-updated":
      return {
        _tag: "UsageUpdated",
        sessionId: event.sessionId,
        usage: toJsonValue(event.usage),
        ...(event.diagnostics === undefined ? null : { diagnostics: event.diagnostics }),
      };
    case "extension-ui":
      return { _tag: "ExtensionUi", sessionId: event.sessionId, event: toJsonValue(event.event) };
    case "background-output":
      return {
        _tag: "BackgroundOutput",
        sessionId: event.sessionId,
        jobId: event.jobId,
        at: event.at,
      };
    case "turn-accepted":
      return {
        _tag: "TurnAccepted",
        sessionId: event.sessionId,
        turnId: TurnId.make(event.turnId),
        delivery: event.delivery,
      };
    case "turn-settled": {
      const settled: ConversationEvent = {
        _tag: "TurnSettled",
        sessionId: event.sessionId,
        turnId: TurnId.make(event.turnId),
        outcome: event.outcome,
      };
      if (event.message !== undefined) Object.assign(settled, { message: event.message });
      return settled;
    }
  }
};

const projectUpdates = (updates: Stream.Stream<SessionRuntimeUpdate, SessionRuntimeError>) =>
  updates.pipe(
    Stream.mapAccum(
      () => 0,
      (revision, update) => {
        const nextRevision = revision + 1;
        const projected: ConversationUpdate =
          update._tag === "Snapshot"
            ? {
                _tag: "Snapshot",
                revision: nextRevision,
                snapshot: projectSnapshot(update.snapshot),
              }
            : { _tag: "Event", revision: nextRevision, event: projectEvent(update.event) };
        return [nextRevision, [projected]] as const;
      },
    ),
  );

export const acquire = Effect.fn("Conversations.acquire")(function* (
  sessions: CakeSessionRuntimes["Service"],
  options: CakeSessionRuntimeAcquireOptions,
) {
  return yield* sessions.acquire(options);
});

/** Acquires one scoped Pi handle at the point a shared conversation operation uses it. */
export const use = Effect.fn("Conversations.use")(function* <A, E, R, E2, R2>(
  acquisition: Effect.Effect<CakeSessionHandle, E, R>,
  operation: (handle: CakeSessionHandle) => Effect.Effect<A, E2, R2>,
): Effect.fn.Return<A, E | E2, R | R2> {
  return yield* operation(yield* acquisition);
});

export type ConversationDelivery = "prompt" | "steer" | "follow-up";

export const deliver = Effect.fn("Conversations.deliver")(function* <E, R>(
  acquisition: Effect.Effect<CakeSessionHandle, E, R>,
  delivery: ConversationDelivery,
  text: string,
  attachments: ReadonlyArray<Attachment>,
  renderUserMessageAsMarkdown: boolean,
  presentationMode?: ProjectSessionPresentationMode,
  responseMode?: ConversationResponseMode,
) {
  return yield* use(acquisition, (handle) => {
    switch (delivery) {
      case "prompt":
        return handle.prompt(
          text,
          attachments,
          renderUserMessageAsMarkdown,
          presentationMode,
          undefined,
          responseMode,
        );
      case "steer":
        return handle.steer(
          text,
          attachments,
          renderUserMessageAsMarkdown,
          presentationMode,
          responseMode,
        );
      case "follow-up":
        return handle.followUp(
          text,
          attachments,
          renderUserMessageAsMarkdown,
          presentationMode,
          responseMode,
        );
    }
  });
});

/** Prompts an idle conversation or queues a follow-up behind its active turn. */
export const deliverWhenAvailable = Effect.fn("Conversations.deliverWhenAvailable")(function* <
  E,
  R,
>(
  acquisition: Effect.Effect<CakeSessionHandle, E, R>,
  text: string,
  attachments: ReadonlyArray<Attachment>,
  renderUserMessageAsMarkdown: boolean,
) {
  return yield* use(acquisition, (handle) =>
    handle
      .snapshot()
      .pipe(
        Effect.flatMap((snapshot) =>
          snapshot.streaming
            ? handle.followUp(text, attachments, renderUserMessageAsMarkdown)
            : handle.prompt(text, attachments, renderUserMessageAsMarkdown),
        ),
      ),
  );
});

export const abort = Effect.fn("Conversations.abort")(function* <E, R>(
  acquisition: Effect.Effect<CakeSessionHandle, E, R>,
  stop?: TurnStop,
  confirmSharedRun?: string,
) {
  yield* use(acquisition, (handle) => handle.abort(stop, confirmSharedRun));
});

export const compact = Effect.fn("Conversations.compact")(function* <E, R>(
  acquisition: Effect.Effect<CakeSessionHandle, E, R>,
  instructions?: string,
) {
  yield* use(acquisition, (handle) => handle.compact(instructions));
});

export const editMessage = Effect.fn("Conversations.editMessage")(function* <E, R>(
  acquisition: Effect.Effect<CakeSessionHandle, E, R>,
  entryId: string,
  text: string,
  attachments: ReadonlyArray<Attachment>,
  renderUserMessageAsMarkdown: boolean,
  presentationMode?: ProjectSessionPresentationMode,
  responseMode?: ConversationResponseMode,
  turnId?: string,
) {
  yield* use(acquisition, (handle) =>
    handle.editMessage(
      entryId,
      text,
      attachments,
      renderUserMessageAsMarkdown,
      presentationMode,
      responseMode,
      turnId,
    ),
  );
});

/** What a switch by hand would stop, for the user to confirm with `stopWork`. If it returns any,
 * nothing was changed. */
const unlessWorkStops = (
  { workStoppedBy }: CakeSessionHandle,
  next: SessionModel,
  stopWork: true | undefined,
  change: Effect.Effect<void, SessionRuntimeError>,
) =>
  Effect.suspend(() => {
    const work = stopWork ? undefined : workStoppedBy?.(next);
    return work ? Effect.succeed(work) : Effect.as(change, undefined);
  });

export const applyConfiguration = Effect.fn("Conversations.applyConfiguration")(function* <E, R>(
  acquisition: Effect.Effect<CakeSessionHandle, E, R>,
  configuration: ChatConfiguration,
  stopWork?: true,
) {
  return yield* use(acquisition, (handle) =>
    unlessWorkStops(handle, configuration, stopWork, handle.applyConfiguration(configuration)),
  );
});

export const setModel = Effect.fn("Conversations.setModel")(function* <E, R>(
  acquisition: Effect.Effect<CakeSessionHandle, E, R>,
  provider: string,
  modelId: string,
  stopWork?: true,
) {
  return yield* use(acquisition, (handle) =>
    unlessWorkStops(handle, { provider, modelId }, stopWork, handle.setModel(provider, modelId)),
  );
});

export const setThinkingLevel = Effect.fn("Conversations.setThinkingLevel")(function* <E, R>(
  acquisition: Effect.Effect<CakeSessionHandle, E, R>,
  level: ThinkingLevel,
) {
  yield* use(acquisition, (handle) => handle.setThinkingLevel(level));
});

export const setFastMode = Effect.fn("Conversations.setFastMode")(function* <E, R>(
  acquisition: Effect.Effect<CakeSessionHandle, E, R>,
  enabled: boolean,
) {
  yield* use(acquisition, (handle) => handle.setFastMode(enabled));
});

export const setPiSetting = Effect.fn("Conversations.setPiSetting")(function* <E, R>(
  acquisition: Effect.Effect<CakeSessionHandle, E, R>,
  update: PiSettingUpdate,
) {
  yield* use(acquisition, (handle) => handle.setPiSetting(update));
});

/** Detaches RPC-decoded attachments from their input arrays before passing them to Pi. */
export const projectAttachments = (values: ReadonlyArray<Attachment>): ReadonlyArray<Attachment> =>
  values.map((value): Attachment => {
    switch (value.kind) {
      case "input":
      case "text":
      case "forwarded-input":
        return { ...value };
      case "file":
        // Keep the stored-input reference so the transcript can reopen the original.
        return {
          kind: "file",
          name: value.name,
          path: value.path,
          ...(value.inputReference ? { inputReference: { ...value.inputReference } } : null),
        };
      case "image":
        return { ...value };
      case "source":
        return {
          ...value,
          location: {
            path: value.location.path,
            range: {
              start: { line: value.location.range.start.line },
              end: { line: value.location.range.end.line },
            },
          },
        };
      case "browser":
        return {
          kind: "browser",
          name: value.name,
          url: value.url,
          tagName: value.tagName,
          selector: value.selector,
          outerHTML: value.outerHTML,
          text: value.text,
        };
      case "widget-item":
        return {
          kind: "widget-item",
          name: value.name,
          itemId: value.itemId,
          widget: { ...value.widget },
          ...(value.data !== undefined ? { data: structuredClone(value.data) } : null),
        };
      case "annotation":
        return {
          kind: "annotation",
          annotations: value.annotations.map((annotation) => {
            const projected: Annotation = {
              id: annotation.id,
              messageId: annotation.messageId,
              selectedText: annotation.selectedText,
              startOffset: annotation.startOffset,
              endOffset: annotation.endOffset,
              contextBefore: annotation.contextBefore,
              contextAfter: annotation.contextAfter,
            };
            if (annotation.artifactId !== undefined)
              Object.assign(projected, { artifactId: annotation.artifactId });
            if (annotation.entryId !== undefined)
              Object.assign(projected, { entryId: annotation.entryId });
            if (annotation.comment !== undefined)
              Object.assign(projected, { comment: annotation.comment });
            return projected;
          }),
        };
    }
  });

export const inactiveLifecycle = (sessionId: string): ConversationLifecycle => ({
  _tag: "Runtime",
  sessionId,
  ready: false,
  streaming: false,
  activeTurnIds: [],
});

export const observe = (handle: CakeSessionHandle) =>
  observeAll(handle).pipe(Stream.mapArray(withoutSuperseded));

/**
 * What a client still needs of the updates that queued up while it was slow. A later snapshot, or
 * a later version of the same part, already holds the earlier ones.
 */
export const withoutSuperseded = (
  updates: Arr.NonEmptyReadonlyArray<ConversationUpdate>,
): Arr.NonEmptyReadonlyArray<ConversationUpdate> => {
  const kept: (ConversationUpdate | undefined)[] = [];
  const parts = new Map<string, number>();
  for (const update of updates) {
    const event = update._tag === "Event" ? update.event : undefined;
    if (!event) parts.clear();
    else if (event._tag === "SnapshotUpdated") {
      for (const [index, earlier] of kept.entries())
        if (earlier?._tag === "Event" && isTranscriptState(earlier.event)) kept[index] = undefined;
      parts.clear();
    } else if (event._tag === "PartRemoved") parts.delete(event.partId);
    else if (event._tag === "PartUpdated") {
      const id = partId(event.part);
      const earlier = id === undefined ? undefined : parts.get(id);
      if (earlier !== undefined) {
        kept[earlier] = update;
        continue;
      }
      if (id !== undefined) parts.set(id, kept.length);
    }
    kept.push(update);
  }
  const rest = kept.filter((update) => update !== undefined);
  return Arr.isReadonlyArrayNonEmpty(rest) ? rest : updates;
};

const isTranscriptState = ({ _tag }: ConversationEvent) =>
  _tag === "SnapshotUpdated" ||
  _tag === "PartUpdated" ||
  _tag === "PartRemoved" ||
  _tag === "UsageUpdated";

const partId = (part: Schema.Json) =>
  Predicate.hasProperty(part, "id") && Predicate.isString(part.id) ? part.id : undefined;

const observeAll = (handle: CakeSessionHandle) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const storage = yield* Effect.serviceOption(SessionFamilyStorage);
      if (Option.isNone(storage) || handle.profile === "SubagentSession")
        return projectUpdates(handle.updates);
      const inbox = storage.value;
      // The runtime subscribes before taking this snapshot. Keep that subscription
      // and use its first projection for inbox hydration too.
      const [first, runtime] = yield* Stream.peel(handle.updates, Sink.head());
      if (Option.isNone(first)) return Stream.empty;
      const initial = first.value;
      if (initial._tag !== "Snapshot")
        return yield* new SessionRuntimeError({
          operation: "observeConversation",
          message: "The runtime observation did not start with a snapshot",
        });
      const { sessionId } = initial.snapshot;
      let initialParts: readonly UiPart[] | undefined = initial.snapshot.parts;
      const pending = () =>
        inbox.state().pipe(
          Effect.map((document) => pendingIncomingParts(document, sessionId)),
          Effect.mapError(
            (cause) =>
              new SessionRuntimeError({ operation: "observeIncoming", message: String(cause) }),
          ),
        );
      // Inbox invalidations never replace Pi's runtime state or submit input. On admission,
      // include Pi's own matching entries so transport/event ordering cannot create a gap.
      const incoming = inbox.changes().pipe(
        Stream.mapEffect(pending),
        Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)),
        Stream.mapAccumEffect(
          () => new Set<string>(),
          (known, previews) =>
            Effect.gen(function* () {
              const ids = new Set([...known, ...previews.map((part) => part.id)]);
              const firstParts = initialParts;
              initialParts = undefined;
              const partsToCheck = ids.size ? (firstParts ?? (yield* handle.snapshot()).parts) : [];
              const admitted = partsToCheck.filter((part) => ids.has(part.id));
              const actual = new Set(admitted.map((part) => part.id));
              const parts = [...admitted, ...previews.filter((part) => !actual.has(part.id))];
              const next = new Set(parts.map((part) => part.id));
              const update: ConversationUpdate = {
                _tag: "Event",
                revision: 0,
                event: { _tag: "IncomingUpdated", sessionId, parts: parts.map(toJsonValue) },
              };
              return [next, [update]] as const;
            }),
        ),
      );
      return projectUpdates(Stream.succeed(initial)).pipe(
        Stream.concat(Stream.merge(projectUpdates(runtime), incoming)),
        Stream.mapAccum(
          () => 0,
          (revision, update) => [revision + 1, [{ ...update, revision: revision + 1 }]] as const,
        ),
      );
    }),
  );
