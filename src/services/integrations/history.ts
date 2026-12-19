import { Effect, Schema, Stream } from "effect";
import { SessionContextMetadata } from "../../contracts/conversations/session-context-metadata";
import { uiPartSchema } from "../../contracts/conversations/session-contract";
import type { IntegrationHistory, SessionBinding } from "../../integration-sdk";
import {
  SessionRuntimeError as SessionError,
  type CakeSessionRuntimes,
} from "../integrations/CakeSessionRuntimes";
import {
  SessionBindingStorage,
  type SessionBinding as StoredBinding,
} from "../storage/SessionBindingStorage";
import { IntegrationRegistry } from "./IntegrationRegistry";
import { projectSnapshot } from "./projection";

type ColdHistory = Pick<
  CakeSessionRuntimes["Service"],
  | "sessionIds"
  | "catalog"
  | "catalogEntry"
  | "inspect"
  | "catalogSnapshot"
  | "firstTurnEvidence"
  | "hasTranscript"
  | "durableArtifactReferences"
>;
type Query = Parameters<ColdHistory["catalog"]>[0];
export type HistoryTarget = Parameters<ColdHistory["inspect"]>[0];
type InspectOptions = Parameters<ColdHistory["inspect"]>[1];

/** The embedded integration can scope its SDK implementation to a local read (including
 * the one-use history handoff). No runtime, native manager or private data in the SDK. */
interface ScopedHistory extends IntegrationHistory {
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
const catalogPresentation = Schema.Struct({
  sessionFile: Schema.optionalKey(Schema.String),
  messageCount: Schema.optionalKey(Schema.Int),
  parentSessionId: Schema.optionalKey(Schema.String),
  resolved: Schema.optionalKey(Schema.Boolean),
  draft: Schema.optionalKey(Schema.Boolean),
  contextMetadata: Schema.optionalKey(SessionContextMetadata),
});
const presentation = Schema.Struct({
  sessionFile: Schema.optionalKey(Schema.String),
  parts: Schema.optionalKey(Schema.Array(uiPartSchema)),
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

/** Metadata enumeration never connects to an installed integration. Only the built-in
 * discovery source has pre-binding sessions. Never infer an owner from an ID's syntax. */
export const makeIntegrationHistory = Effect.fn("Integrations.makeHistory")(function* (
  native: ColdHistory,
) {
  const storage = yield* SessionBindingStorage;
  const registry = yield* IntegrationRegistry;
  const rowsFor = Effect.fn("Integrations.history.rowsFor")(
    function* (query: Query) {
      const excluded = new Set(query.excludedSessionIds);
      const rows: StoredBinding[] = [];
      if (!query.cakeChatSessionId && !query.direct) {
        for (const row of yield* storage.list()) {
          if (row.integration === "pi" && !row.deleted) continue;
          if (atLocation(row, query) && !excluded.has(row.sessionId)) rows.push(row);
          // Reserve the Cake ID even if this integration is absent, deleted or in another workspace.
          excluded.add(row.sessionId);
        }
      }
      return { rows, query: { ...query, excludedSessionIds: [...excluded] } };
    },
    Effect.mapError(historyError("catalog")),
  );
  const summary = Effect.fn("Integrations.history.summary")(function* (row: StoredBinding) {
    return {
      id: row.sessionId,
      title: row.name ?? row.sessionId,
      created: new Date(row.createdAt).toISOString(),
      modified: new Date(row.modifiedAt ?? row.createdAt).toISOString(),
      messageCount: row.messageCount ?? 0,
      resolved: false,
      integration: row.integration,
      integrationUnavailable: !(yield* registry.has(row.integration)),
    };
  });
  const catalogEntry: ColdHistory["catalogEntry"] = Effect.fn("Integrations.history.catalogEntry")(
    function* (query: Query, id: string, snapshot?: Parameters<ColdHistory["catalogEntry"]>[2]) {
      const row = yield* storage.get(id);
      if ((row && !atLocation(row, query)) || query.excludedSessionIds?.includes(id))
        return undefined;
      if (!row || row.integration === "pi") return yield* native.catalogEntry(query, id, snapshot);
      return yield* summary(row);
    },
    Effect.mapError(historyError("catalogEntry")),
  );
  const inspect: ColdHistory["inspect"] = Effect.fn("Integrations.history.inspect")(
    function* (target: HistoryTarget, options?: InspectOptions) {
      const binding = yield* historyBinding(storage, target);
      const integration = yield* registry.get(binding.integrationId);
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
      const projection = yield* Schema.decodeUnknownEffect(presentation)(
        snapshot.presentation ?? {},
      );
      const parts =
        options?.includeParts === false
          ? []
          : (projection.parts ??
            (yield* Effect.try({
              try: () => projectSnapshot(binding, snapshot, integration.capabilities).parts,
              catch: historyError("inspect"),
            })));
      const preview = {
        sessionId: binding.sessionId,
        workspacePath: target.workingDirectory,
        sessionFile: integration.id === "pi" ? (projection.sessionFile ?? "") : "",
        parts,
      };
      if (integration.id !== "pi")
        Object.assign(preview, {
          integration: integration.id,
          integrationCapabilities: integration.capabilities ?? {},
        });
      if (snapshot.model?.provider && snapshot.model.modelId)
        Object.assign(preview, {
          currentModel: { provider: snapshot.model.provider, modelId: snapshot.model.modelId },
        });
      if (projection.contextMetadata)
        Object.assign(preview, { contextMetadata: projection.contextMetadata });
      return preview;
    },
    Effect.mapError(historyError("inspect")),
  );
  const discover = (query: Query, identitiesOnly: boolean) =>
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
    );
  const result: ColdHistory = {
    catalogSnapshot: native.catalogSnapshot,
    durableArtifactReferences: native.durableArtifactReferences,
    sessionIds: (query) =>
      Stream.unwrap(
        rowsFor(query).pipe(
          Effect.map(({ rows, query }) =>
            discover(query, true).pipe(
              Stream.map((entry) => entry.nativeRef),
              Stream.concat(Stream.fromIterable(rows.map((row) => row.sessionId))),
            ),
          ),
        ),
      ),
    catalog: (query) =>
      Stream.unwrap(
        rowsFor(query).pipe(
          Effect.map(({ rows, query }) =>
            discover(query, false).pipe(
              Stream.mapEffect(
                Effect.fn("Integrations.history.discoveryEntry")(
                  function* (entry) {
                    const fields = yield* Schema.decodeUnknownEffect(catalogPresentation)(
                      entry.presentation ?? {},
                    );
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
              Stream.concat(Stream.fromIterable(rows).pipe(Stream.mapEffect(summary))),
            ),
          ),
        ),
      ),
    catalogEntry,
    inspect,
    hasTranscript: Effect.fn("Integrations.history.hasTranscript")(
      function* (target: HistoryTarget) {
        const row = yield* storage.get(target.sessionId);
        if (row && !atLocation(row, target)) return false;
        if (!row || row.integration === "pi") return yield* native.hasTranscript(target);
        const integration = yield* registry.get(row.integration);
        const history = integration.history;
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
    firstTurnEvidence: Effect.fn("Integrations.history.firstTurnEvidence")(
      function* (target: HistoryTarget, expected: Parameters<ColdHistory["firstTurnEvidence"]>[1]) {
        const owner = yield* historyBinding(storage, target);
        // A binding alone proves neither admission nor non-submission. Do not retry it.
        return owner.integrationId === "pi"
          ? yield* native.firstTurnEvidence(target, expected)
          : ("uncertain" as const);
      },
      Effect.mapError(historyError("firstTurnEvidence")),
    ),
  };
  return result;
});
