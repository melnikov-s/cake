import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { Effect, Option, Schema, Stream } from "effect";
import { SessionContextMetadata } from "../../contracts/conversations/session-context-metadata";
import type { IntegrationHistory, SessionBinding } from "../../integration-sdk";
import {
  SessionRuntimeError as SessionError,
  CakeSessionRuntimes,
  type SessionIdentityLocation,
} from "../integrations/CakeSessionRuntimes";
import {
  SessionBindingStorage,
  type SessionBinding as StoredBinding,
} from "../storage/SessionBindingStorage";
import { IntegrationRegistry } from "./IntegrationRegistry";
import { projectSnapshot } from "./projection";
import { isRemoteWorkspace } from "./remoteWorkspace";
import { SessionCardStorage } from "../storage/SessionCardStorage";
import { loadSessionCards, withCardWarning } from "./cards";

type ColdHistory = Pick<
  CakeSessionRuntimes["Service"],
  | "sessionIds"
  | "sessionIdsAt"
  | "catalog"
  | "catalogEntry"
  | "inspect"
  | "contextMetadata"
  | "catalogSnapshot"
  | "hasTranscript"
  | "durableArtifactReferences"
>;
type Query = Parameters<ColdHistory["catalog"]>[0];
export type HistoryTarget = Parameters<ColdHistory["inspect"]>[0];
type InspectOptions = Parameters<ColdHistory["inspect"]>[1];

/** The embedded integration can scope its SDK implementation to a local read (including
 * the one-use history handoff). No runtime, native manager or private data in the SDK. */
interface ScopedHistory extends IntegrationHistory {
  identitiesAt?(
    locations: ReadonlyArray<SessionIdentityLocation>,
    signal: AbortSignal,
  ): Promise<ReadonlyArray<ReadonlyArray<string>>>;
  forDirectory?(query: Query): IntegrationHistory;
  forTarget?(
    target: HistoryTarget,
    options?: InspectOptions,
    signal?: AbortSignal,
  ): IntegrationHistory;
}
export function historyForTarget(
  history: ScopedHistory,
  target: HistoryTarget,
  signal: AbortSignal,
  options?: InspectOptions,
) {
  return history.forTarget?.(target, options, signal) ?? history;
}
const discoveryMetadata = Schema.Struct({
  sessionFile: Schema.optionalKey(Schema.String),
  messageCount: Schema.optionalKey(Schema.Int),
  parentSessionId: Schema.optionalKey(Schema.String),
  resolved: Schema.optionalKey(Schema.Boolean),
  draft: Schema.optionalKey(Schema.Boolean),
  contextMetadata: Schema.optionalKey(SessionContextMetadata),
});
const previewMetadata = Schema.Struct({
  contextMetadata: Schema.optionalKey(SessionContextMetadata),
});
const historyError = (operation: string) => (cause: unknown) =>
  cause instanceof SessionError
    ? cause
    : new SessionError({
        operation,
        message: cause instanceof Error ? cause.message : String(cause),
      });
const atLocation = (row: StoredBinding, query: Query) =>
  !row.deleted &&
  row.workingDirectory === query.workingDirectory &&
  row.sessionDirectory === query.sessionDirectory;

const locationKey = ({ workingDirectory, sessionDirectory }: SessionIdentityLocation) =>
  JSON.stringify([workingDirectory, sessionDirectory]);

/** Sessions that an integration owns, by location. `reserved` also has deleted ones: a Cake ID
 * stays taken even if its integration is absent, or the session is deleted or elsewhere. */
function indexBindings(rows: readonly StoredBinding[]) {
  const owned = rows.filter((row) => row.integration !== "pi" || row.handoffFrom || row.deleted);
  return {
    rows,
    reserved: new Set(owned.map((row) => row.sessionId)),
    byLocation: Map.groupBy(
      owned.filter((row) => !row.deleted),
      locationKey,
    ),
  };
}

/** An opaque reference may be unique only inside its original workspace. */
export const historyBinding = Effect.fn("Integrations.history.binding")(function* (
  storage: SessionBindingStorage["Service"] | undefined,
  target: HistoryTarget,
) {
  const row = storage ? yield* storage.get(target.sessionId) : undefined;
  if (row && !atLocation(row, target))
    return yield* new SessionError({
      operation: "history",
      message: row.deleted
        ? `Session ${target.sessionId} has been deleted`
        : `Session ${target.sessionId} does not belong to the requested workspace`,
    });
  return {
    sessionId: target.sessionId,
    integrationId: row?.integration ?? "pi",
    nativeRef: row?.nativeRef ?? target.sessionId,
  } satisfies SessionBinding;
});

/** Whether a session can run, now and after its integration is turned on or off. */
export const observeRunnable = Effect.fn("Integrations.history.observeRunnable")(function* (
  sessionId: string,
) {
  const storage = yield* Effect.serviceOption(SessionBindingStorage);
  const registry = yield* Effect.serviceOption(IntegrationRegistry);
  const row = Option.isSome(storage) ? yield* storage.value.get(sessionId) : undefined;
  if (!row || row.integration === "pi" || Option.isNone(registry)) return undefined;
  return registry.value.availability(row.integration);
});

/** One saved page, or the newest without a cursor. It never opens a session. */
const readPage = Effect.fn("Integrations.history.readPage")(function* (
  target: HistoryTarget,
  binding: SessionBinding,
  cursor?: string,
) {
  const registry = yield* Effect.serviceOption(IntegrationRegistry);
  if (Option.isNone(registry))
    return yield* new SessionError({
      operation: "history",
      message: "Session history is unavailable",
    });
  const { history, capabilities } = yield* registry.value.reader(binding.integrationId);
  if (!history)
    return yield* new SessionError({
      operation: "history",
      message: `Integration ${binding.integrationId} cannot read saved conversations`,
    });
  const cardStorage = yield* Effect.serviceOption(SessionCardStorage);
  const { cards } = yield* loadSessionCards(Option.getOrUndefined(cardStorage), binding.sessionId);
  const { workingDirectory } = target;
  return yield* Effect.tryPromise({
    try: async (signal) => {
      const source = historyForTarget(history, target, signal);
      if (cursor !== undefined && !source.page)
        throw new Error("The integration does not support read-only history pages");
      const snapshot =
        cursor === undefined
          ? await source.inspect(binding, workingDirectory)
          : await source.page?.(binding, workingDirectory, cursor);
      if (!snapshot) throw new Error(`Session ${binding.sessionId} was not found`);
      const projection = projectSnapshot(
        binding,
        snapshot,
        capabilities,
        workingDirectory,
        [],
        cards,
      );
      const older = projection.historyCursor;
      return {
        parts: [...projection.parts],
        ...(older !== undefined && source.page ? { cursor: older } : null),
        /** The integration has older rows, but no way to read them. */
        incomplete: older !== undefined && !source.page,
        omits: snapshot.parts ? (history.omits ?? []) : (["tools", "reasoning"] as const),
      };
    },
    catch: historyError("history"),
  });
});

/** A resolved preview has no runtime. Continue through the same read-only owner;
 * never acquire a runtime just to fetch old rows or retry a failed live page here. */
export const readColdPage = Effect.fn("Integrations.history.readColdPage")(function* (
  row: StoredBinding,
  cursor: string,
) {
  if (row.deleted)
    return yield* new SessionError({
      operation: "history",
      message: "Session history is unavailable",
    });
  const { sessionId, integration: integrationId, nativeRef } = row;
  const page = yield* readPage(row, { sessionId, integrationId, nativeRef }, cursor);
  return {
    parts: page.parts,
    ...(page.cursor !== undefined ? { cursor: page.cursor } : null),
  };
});

/** Any session's saved rows, newest page first, and what its integration cannot tell. */
export const readSavedPage = Effect.fn("Integrations.history.readSavedPage")(function* (
  target: HistoryTarget,
  cursor?: string,
) {
  const storage = yield* Effect.serviceOption(SessionBindingStorage);
  const binding = yield* historyBinding(Option.getOrUndefined(storage), target);
  if (
    !cursor &&
    binding.integrationId === "pi" &&
    Option.isSome(storage) &&
    (yield* storage.value.get(target.sessionId))?.awaitingTranscript
  ) {
    const sessions = yield* Effect.serviceOption(CakeSessionRuntimes);
    if (Option.isSome(sessions) && !(yield* sessions.value.hasTranscript(target)))
      return { integration: "pi", parts: [], incomplete: false, omits: [], cursor: undefined };
  }
  return { integration: binding.integrationId, ...(yield* readPage(target, binding, cursor)) };
});

/** Which integration runs a session, its ID there, and the file it writes now. */
export const sessionOrigin = Effect.fn("Integrations.history.sessionOrigin")(function* (
  target: HistoryTarget,
) {
  const storage = yield* Effect.serviceOption(SessionBindingStorage);
  const registry = yield* Effect.serviceOption(IntegrationRegistry);
  const binding = yield* historyBinding(Option.getOrUndefined(storage), target);
  const origin = { integration: binding.integrationId, nativeId: binding.nativeRef };
  if (Option.isNone(registry)) return origin;
  // Its integration may be gone, or unable to look. The rest is still worth knowing.
  return yield* registry.value.reader(binding.integrationId).pipe(
    Effect.flatMap(({ history }) =>
      Effect.tryPromise(async (signal) => {
        const source = history && historyForTarget(history, target, signal);
        const file = await source?.transcriptFile?.(binding, target.workingDirectory);
        return file && isAbsolute(file) && (await stat(file)).isFile()
          ? { ...origin, transcriptFile: file }
          : origin;
      }),
    ),
    Effect.catch(() => Effect.succeed(origin)),
  );
});

/** Metadata enumeration never connects to an installed integration. Only the built-in
 * discovery source has pre-binding sessions. Never infer an owner from an ID's syntax. */
export const makeIntegrationHistory = Effect.fn("Integrations.makeHistory")(function* (
  native: ColdHistory,
) {
  const storage = yield* SessionBindingStorage;
  const cardStorage = yield* SessionCardStorage;
  const registry = yield* IntegrationRegistry;
  // Storage returns a new array after any binding changes, which replaces this index.
  let indexed: ReturnType<typeof indexBindings> | undefined;
  const bindingIndex = Effect.fn("Integrations.history.bindingIndex")(function* () {
    const rows = yield* storage.list();
    if (indexed?.rows !== rows) indexed = indexBindings(rows);
    return indexed;
  });
  const rowsFor = Effect.fn("Integrations.history.rowsFor")(
    function* (query: Query) {
      if (query.cakeChatSessionId || query.direct) return { rows: [], reserved: new Set<string>() };
      const { byLocation, reserved } = yield* bindingIndex();
      const excluded = new Set(query.excludedSessionIds);
      const rows = byLocation.get(locationKey(query)) ?? [];
      return { rows: rows.filter((row) => !excluded.has(row.sessionId)), reserved };
    },
    Effect.mapError(historyError("catalog")),
  );
  const summary = Effect.fn("Integrations.history.summary")(function* (row: StoredBinding) {
    const remote = yield* registry.get(row.integration).pipe(
      Effect.map(isRemoteWorkspace),
      Effect.orElseSucceed(() => false),
    );
    return {
      id: row.sessionId,
      title: row.name ?? row.fallbackTitle ?? row.sessionId,
      created: new Date(row.createdAt).toISOString(),
      modified: new Date(row.modifiedAt ?? row.createdAt).toISOString(),
      messageCount: row.messageCount ?? 0,
      resolved: false,
      integration: row.integration,
      integrationUnavailable: !(yield* registry.has(row.integration)),
      ...(remote ? { remoteWorkspace: true } : null),
    };
  });
  const catalogEntry: ColdHistory["catalogEntry"] = Effect.fn("Integrations.history.catalogEntry")(
    function* (query: Query, id: string, snapshot?: Parameters<ColdHistory["catalogEntry"]>[2]) {
      const row = yield* storage.get(id);
      if ((row && !atLocation(row, query)) || query.excludedSessionIds?.includes(id))
        return undefined;
      if (!row || row.integration === "pi") {
        const entry = yield* native.catalogEntry(query, id, snapshot);
        if (entry || !row?.handoffFrom) return entry;
      }
      return yield* summary(row);
    },
    Effect.mapError(historyError("catalogEntry")),
  );
  const inspect: ColdHistory["inspect"] = Effect.fn("Integrations.history.inspect")(
    function* (target: HistoryTarget, options?: InspectOptions) {
      const binding = yield* historyBinding(storage, target);
      if (
        binding.integrationId === "pi" &&
        (yield* storage.get(target.sessionId))?.awaitingTranscript &&
        !(yield* native.hasTranscript(target))
      )
        return {
          sessionId: target.sessionId,
          workspacePath: target.workingDirectory,
          sessionFile: "",
          parts: [],
          awaitingTranscript: true as const,
        };
      const integration = yield* registry.reader(binding.integrationId);
      const history = integration.history;
      if (!history)
        return yield* new SessionError({
          operation: "inspect",
          message: `Integration ${integration.id} does not support cold history`,
        });
      const snapshot = yield* Effect.tryPromise({
        try: (signal) =>
          historyForTarget(history, target, signal, options).inspect(
            binding,
            target.workingDirectory,
          ),
        catch: historyError("inspect"),
      });
      if (!snapshot)
        return yield* new SessionError({
          operation: "inspect",
          message: `Session ${target.sessionId} was not found`,
        });
      const { contextMetadata } = yield* Schema.decodeUnknownEffect(previewMetadata)(snapshot);
      const { cards, issue } = yield* loadSessionCards(
        integration.id === "pi" ? undefined : cardStorage,
        binding.sessionId,
      );
      // Cold and live projections must apply the same validation, ownership and rich-part precedence.
      const projection = yield* Effect.try({
        try: () => {
          const projected = projectSnapshot(
            binding,
            snapshot,
            integration.capabilities,
            target.workingDirectory,
            [],
            cards,
          );
          return issue === undefined
            ? projected
            : withCardWarning(projected, issue, projected.parts.at(-1)?.id);
        },
        catch: historyError("inspect"),
      });
      const preview = {
        sessionId: binding.sessionId,
        workspacePath: target.workingDirectory,
        sessionFile: projection.sessionFile,
        parts: options?.includeParts === false ? [] : projection.parts,
      };
      if (integration.id !== "pi")
        Object.assign(preview, {
          integration: integration.id,
          integrationCapabilities: integration.capabilities ?? {},
        });
      if (projection.model && (projection.model.provider || integration.id !== "pi"))
        Object.assign(preview, {
          currentModel: {
            provider: projection.model.provider,
            modelId: projection.model.id,
            ...(snapshot.model?.name !== undefined ? { name: projection.model.name } : null),
          },
        });
      if (contextMetadata) Object.assign(preview, { contextMetadata });
      if (history.page && projection.historyCursor !== undefined)
        Object.assign(preview, { historyCursor: projection.historyCursor });
      if (projection.usage) Object.assign(preview, { usage: projection.usage });
      if (projection.diagnostics.length)
        Object.assign(preview, { diagnostics: projection.diagnostics });
      if (snapshot.extensionUi) Object.assign(preview, { extensionUi: projection.extensionUi });
      return preview;
    },
    Effect.mapError(historyError("inspect")),
  );
  const contextMetadata: ColdHistory["contextMetadata"] = Effect.fn(
    "Integrations.history.contextMetadata",
  )(
    function* (target, options) {
      const binding = yield* historyBinding(storage, target);
      if (binding.integrationId === "pi") return yield* native.contextMetadata(target, options);
      const { history } = yield* registry.reader(binding.integrationId);
      // `inspect` may load a whole conversation or call a service, which a list must not do.
      const metadata = yield* Effect.tryPromise({
        try: async () => history?.contextMetadata?.(binding, target.workingDirectory),
        catch: historyError("contextMetadata"),
      });
      return metadata && (yield* Schema.decodeUnknownEffect(SessionContextMetadata)(metadata));
    },
    Effect.mapError(historyError("contextMetadata")),
  );
  const discover = (query: Query, identitiesOnly: boolean, reserved: ReadonlySet<string>) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const builtin: ScopedHistory | undefined = (yield* registry.get()).history;
        const history = builtin?.forDirectory?.(query) ?? builtin;
        if (!history?.discover) return Stream.empty;
        return Stream.fromAsyncIterable(
          history.discover(query.workingDirectory, {
            identitiesOnly,
            exclude: query.excludedSessionIds,
          }),
          historyError("discover"),
        );
      }).pipe(Effect.mapError(historyError("discover"))),
    ).pipe(Stream.filter((entry) => !reserved.has(entry.nativeRef)));
  const discoverIdentities = Effect.fn("Integrations.history.discoverIdentities")(function* (
    locations: ReadonlyArray<SessionIdentityLocation>,
    reserved: ReadonlySet<string>,
  ) {
    const builtin: ScopedHistory | undefined = (yield* registry.get()).history;
    const identitiesAt = builtin?.identitiesAt?.bind(builtin);
    if (!identitiesAt)
      return yield* Effect.forEach(locations, (location) =>
        discover(location, true, reserved).pipe(
          Stream.map((entry) => entry.nativeRef),
          Stream.runCollect,
        ),
      );
    const found = yield* Effect.tryPromise({
      try: (signal) => identitiesAt(locations, signal),
      catch: historyError("discover"),
    });
    return found.map((ids) => ids.filter((id) => !reserved.has(id)));
  });
  const result: ColdHistory = {
    catalogSnapshot: native.catalogSnapshot,
    // A custom session has no Pi transcript to scan, but its artifacts are just as reachable.
    durableArtifactReferences: Effect.fn("Integrations.history.durableArtifactReferences")(
      function* (roots) {
        const references = yield* native.durableArtifactReferences(roots);
        const owned = new Set(
          (yield* storage.list())
            .filter((row) => row.integration !== "pi" && !row.deleted)
            .map((row) => row.sessionId),
        );
        const lineageIds = (yield* cardStorage.list())
          .filter((record) => owned.has(record.sessionId))
          .flatMap((record) => record.cards)
          .flatMap((card) => (card.kind === "artifact" ? [card.pointer.lineageId] : []));
        return {
          sessionIds: [...new Set([...references.sessionIds, ...owned])],
          lineageIds: [...new Set([...references.lineageIds, ...lineageIds])],
        };
      },
      Effect.mapError(historyError("durableArtifactReferences")),
    ),
    sessionIds: (query) =>
      Stream.unwrap(
        rowsFor(query).pipe(
          Effect.map(({ rows, reserved }) =>
            discover(query, true, reserved).pipe(
              Stream.map((entry) => entry.nativeRef),
              Stream.concat(Stream.fromIterable(rows.map((row) => row.sessionId))),
            ),
          ),
        ),
      ),
    sessionIdsAt: Effect.fn("Integrations.history.sessionIdsAt")(
      function* (locations: ReadonlyArray<SessionIdentityLocation>) {
        const { byLocation, reserved } = yield* bindingIndex();
        const discovered = yield* discoverIdentities(locations, reserved);
        return locations.map((location, index) => [
          ...(discovered[index] ?? []),
          ...(byLocation.get(locationKey(location)) ?? []).map((row) => row.sessionId),
        ]);
      },
      Effect.mapError(historyError("catalog")),
    ),
    catalog: (query) =>
      Stream.unwrap(
        rowsFor(query).pipe(
          Effect.map(({ rows, reserved }) =>
            discover(query, false, reserved).pipe(
              Stream.mapEffect(
                Effect.fn("Integrations.history.discoveryEntry")(
                  function* (entry) {
                    const fields = yield* Schema.decodeUnknownEffect(discoveryMetadata)(entry);
                    const created =
                      entry.createdAt ?? entry.modifiedAt ?? new Date(0).toISOString();
                    return {
                      id: entry.nativeRef,
                      title: entry.title ?? entry.nativeRef,
                      created,
                      modified: entry.modifiedAt ?? created,
                      messageCount: 0,
                      resolved: false,
                      ...fields,
                    };
                  },
                  Effect.mapError(historyError("catalog")),
                ),
              ),
              Stream.concat(
                Stream.fromIterable(rows).pipe(
                  Stream.mapEffect((row): ReturnType<ColdHistory["catalogEntry"]> =>
                    row.integration === "pi" ? catalogEntry(query, row.sessionId) : summary(row),
                  ),
                  Stream.filter((item) => item !== undefined),
                ),
              ),
            ),
          ),
        ),
      ),
    catalogEntry,
    inspect,
    contextMetadata,
    hasTranscript: Effect.fn("Integrations.history.hasTranscript")(
      function* (target: HistoryTarget) {
        const row = yield* storage.get(target.sessionId);
        if (row && !atLocation(row, target)) return false;
        if (!row || row.integration === "pi") return yield* native.hasTranscript(target);
        const { history } = yield* registry.reader(row.integration);
        if (!history)
          return yield* new SessionError({
            operation: "hasTranscript",
            message: `Cannot verify history for ${row.integration}`,
          });
        const snapshot = yield* Effect.tryPromise({
          try: (signal) =>
            historyForTarget(history, target, signal).inspect(
              {
                sessionId: row.sessionId,
                nativeRef: row.nativeRef,
                integrationId: row.integration,
              },
              target.workingDirectory,
            ),
          catch: historyError("hasTranscript"),
        });
        return snapshot !== undefined;
      },
      Effect.mapError(historyError("hasTranscript")),
    ),
  };
  return result;
});
