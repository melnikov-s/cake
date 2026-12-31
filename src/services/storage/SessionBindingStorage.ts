import { isCakeChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import { Context, Effect, Layer, Path, Schema, Semaphore, Struct } from "effect";
import { ToldResponseStyle } from "../../contracts/conversations/response-mode-reminders";
import { SessionChatConfiguration } from "../../contracts/conversations/conversation-data";
import { makeRecoveryRecordFiles } from "./internal/recoveryRecordFiles";

const epochMillis = Schema.Int.check(
  Schema.isBetween({ minimum: -8640000000000000, maximum: 8640000000000000 }),
);
/** What a forked session has of its parent. */
export const ForkContinuation = Schema.Struct({
  readOnly: Schema.Boolean,
  /** The parent's prompt. Sending other text loses the prompt cache. */
  instructions: Schema.String,
  /** The last transcript row of the parent. */
  through: Schema.optionalKey(Schema.String),
});
export interface ForkContinuation extends Schema.Schema.Type<typeof ForkContinuation> {}

/** Routing, selection and list metadata only. The integration owns every transcript and cursor. */
export const SessionBinding = Schema.Struct({
  sessionId: Schema.NonEmptyString,
  integration: Schema.NonEmptyString,
  /** Atomic ownership edge. The predecessor remains readable under its original ID. */
  handoffFrom: Schema.optionalKey(Schema.NonEmptyString),
  handoffPending: Schema.optionalKey(Schema.Boolean),
  /** A new Pi peer has no native file until its first persisted turn. */
  awaitingTranscript: Schema.optionalKey(Schema.Boolean),
  nativeRef: Schema.NonEmptyString,
  workingDirectory: Schema.NonEmptyString,
  sessionDirectory: Schema.NonEmptyString,
  createdAt: epochMillis,
  configuration: Schema.optionalKey(SessionChatConfiguration),
  name: Schema.optionalKey(Schema.String),
  /** Shown until the session has a name, which may be never without a Utility model. */
  fallbackTitle: Schema.optionalKey(Schema.String),
  modifiedAt: Schema.optionalKey(epochMillis),
  messageCount: Schema.optionalKey(Schema.Int),
  /** Forked to go on with its parent's context. */
  fork: Schema.optionalKey(ForkContinuation),
  /** The session's own web page, as its integration last reported it. */
  webUrl: Schema.optionalKey(Schema.String),
  /** Acceptance receipts only. Input text and queue ordering stay native. */
  pendingTurns: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        turnId: Schema.NonEmptyString,
        sender: Schema.optionalKey(Schema.String),
        /** The answering mode that its message tells the agent about. */
        guidance: Schema.optionalKey(ToldResponseStyle),
      }),
    ),
  ),
  /** The answering mode that the agent was last told about. */
  responseMode: Schema.optionalKey(ToldResponseStyle),
  /** The latest compaction that `responseMode` takes into account. */
  lastCompaction: Schema.optionalKey(Schema.String),
  /** Owner queue payloads parked by Resolve, never used as a queue or a delivery receipt. */
  withdrawnInputs: Schema.optionalKey(Schema.Array(Schema.Json)),
  deleted: Schema.optionalKey(Schema.Boolean),
}).check(
  Schema.makeFilter(
    (binding) =>
      !binding.configuration || (binding.configuration.integration ?? "pi") === binding.integration,
    { expected: "configuration for the bound integration" },
  ),
);
export interface SessionBinding extends Schema.Schema.Type<typeof SessionBinding> {}

type SessionMetadata = Pick<
  SessionBinding,
  | "name"
  | "handoffPending"
  | "awaitingTranscript"
  | "fallbackTitle"
  | "modifiedAt"
  | "messageCount"
  | "pendingTurns"
  | "responseMode"
  | "lastCompaction"
  | "withdrawnInputs"
  | "configuration"
> & {
  /** `null` removes the saved one. */
  readonly webUrl?: string | null;
};
type SessionOwner = Pick<SessionBinding, "integration" | "nativeRef">;
/** One external session at one location. Only one live Cake binding may own it. */
export type AttachedSessionKey = Pick<
  SessionBinding,
  "integration" | "nativeRef" | "workingDirectory"
>;
export class SessionBindingError extends Schema.TaggedError<SessionBindingError>()(
  "SessionBindingError",
  { operation: Schema.String, message: Schema.String },
) {}

export class SessionBindingStorage extends Context.Service<
  SessionBindingStorage,
  {
    readonly get: (
      sessionId: string,
    ) => Effect.Effect<SessionBinding | undefined, SessionBindingError>;
    readonly resolve: (sessionId: string) => Effect.Effect<SessionOwner, SessionBindingError>;
    /** Returns the same array until a binding changes, so that callers can keep an index of it. */
    readonly list: () => Effect.Effect<readonly SessionBinding[], SessionBindingError>;
    /** A handoff and any runtime admissions on the same ID are mutually exclusive. */
    readonly withAdmission: <A, E, R>(
      sessionId: string,
      mode: "write" | "handoff",
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | SessionBindingError, R>;
    readonly bind: (binding: SessionBinding) => Effect.Effect<void, SessionBindingError>;
    /** The active or restorable (not deleted) Cake session already attached to this key. */
    readonly findAttached: (
      key: AttachedSessionKey,
    ) => Effect.Effect<SessionBinding | undefined, SessionBindingError>;
    /** Bind a new Cake ID unless a live binding already owns the same key, atomically with
     * other writes. Returns the effective binding, so a repeated attach reuses one session. */
    readonly bindUnique: (
      binding: SessionBinding,
    ) => Effect.Effect<SessionBinding, SessionBindingError>;
    readonly updateMetadata: (
      sessionId: string,
      patch: SessionMetadata,
    ) => Effect.Effect<void, SessionBindingError>;
    /** Moves a session to another native session of its integration in one write. Fails, and
     * changes nothing, unless `from` is still its current one. */
    readonly replaceNativeRef: (
      sessionId: string,
      change: { readonly from: string; readonly to: string },
    ) => Effect.Effect<void, SessionBindingError>;
    /** Undo only the unchanged binding of a rejected first start, not a session deletion. */
    readonly rollbackUnacceptedStart: (
      binding: SessionBinding,
    ) => Effect.Effect<void, SessionBindingError>;
    readonly markDeleted: (sessionId: string) => Effect.Effect<void, SessionBindingError>;
  }
>()("cake/services/storage/SessionBindingStorage") {}

const document = Schema.fromJsonString(
  Schema.Struct({ version: Schema.Literal(1), data: SessionBinding }),
);

export const makeSessionBindingStorageLive = (stateDirectory: string) =>
  Layer.effect(
    SessionBindingStorage,
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const records = yield* makeRecoveryRecordFiles({
        directory: path.join(stateDirectory, "session-bindings"),
        idOf: (binding: SessionBinding) => binding.sessionId,
        decode: (content) =>
          Schema.decodeUnknownEffect(document)(content).pipe(
            Effect.map(({ data }) => Object.freeze(data)),
          ),
        encode: (data) => Schema.encodeEffect(document)({ version: 1, data }),
        onError: (operation, file, cause) =>
          new SessionBindingError({
            operation,
            message: `Cannot ${operation} session binding at ${file}: ${String(cause)}`,
          }),
      });
      const writes = yield* Semaphore.make(1);
      // A permanent chat is an address, not a session that somebody can select.
      // A stale record must not displace one or prevent recovery. Leave old files intact.
      const get = (sessionId: string) =>
        isCakeChatSessionId(sessionId) ? Effect.succeed(undefined) : records.get(sessionId);
      const resolve = Effect.fn("SessionBindingStorage.resolve")(function* (sessionId: string) {
        const binding = yield* get(sessionId);
        if (binding?.deleted)
          return yield* new SessionBindingError({
            operation: "resolve",
            message: `Session ${sessionId} has been deleted`,
          });
        // IDs from before integrations are opaque, including Cake Chat IDs with colons.
        return binding
          ? { integration: binding.integration, nativeRef: binding.nativeRef }
          : { integration: "pi", nativeRef: sessionId };
      });
      const bind = Effect.fn("SessionBindingStorage.bind")(function* (binding: SessionBinding) {
        if (isCakeChatSessionId(binding.sessionId))
          return yield* new SessionBindingError({
            operation: "bind",
            message: "A permanent chat runs on its own sessions, and has no binding itself",
          });
        const current = yield* records.get(binding.sessionId);
        if (current) {
          if (
            !current.deleted &&
            current.integration === binding.integration &&
            current.nativeRef === binding.nativeRef &&
            current.workingDirectory === binding.workingDirectory &&
            current.sessionDirectory === binding.sessionDirectory
          )
            return;
          return yield* new SessionBindingError({
            operation: "bind",
            message: `Session ${binding.sessionId} already has an immutable binding`,
          });
        }
        yield* records.update(Object.freeze({ ...binding }));
      }, writes.withPermit);
      const update = Effect.fn("SessionBindingStorage.update")(function* (
        sessionId: string,
        patch: SessionMetadata,
        deleted: boolean,
      ) {
        const current = yield* get(sessionId);
        if (!current || current.deleted)
          return yield* new SessionBindingError({
            operation: "update",
            message: `Cannot update missing session ${sessionId}`,
          });
        const {
          name,
          fallbackTitle,
          handoffPending,
          awaitingTranscript,
          modifiedAt,
          messageCount,
          pendingTurns,
          responseMode,
          lastCompaction,
          withdrawnInputs,
          configuration,
          webUrl = current.webUrl,
        } = patch;
        const next = {
          ...Struct.omit(current, ["webUrl"]),
          ...(webUrl == null ? null : { webUrl }),
          ...(configuration !== undefined ? { configuration } : null),
          ...(name !== undefined ? { name } : null),
          ...(awaitingTranscript !== undefined ? { awaitingTranscript } : null),
          ...(handoffPending !== undefined ? { handoffPending } : null),
          ...(fallbackTitle !== undefined ? { fallbackTitle } : null),
          ...(modifiedAt !== undefined ? { modifiedAt } : null),
          ...(messageCount !== undefined ? { messageCount } : null),
          ...(pendingTurns !== undefined
            ? {
                pendingTurns: pendingTurns.map(({ turnId, sender, guidance }) => ({
                  turnId,
                  ...(sender === undefined ? null : { sender }),
                  ...(guidance === undefined ? null : { guidance }),
                })),
              }
            : null),
          ...(responseMode !== undefined ? { responseMode } : null),
          ...(lastCompaction !== undefined ? { lastCompaction } : null),
          ...(withdrawnInputs !== undefined ? { withdrawnInputs } : null),
          ...(deleted ? { deleted: true, pendingTurns: [], withdrawnInputs: [] } : null),
        };
        if (
          !deleted &&
          awaitingTranscript === undefined &&
          handoffPending === undefined &&
          pendingTurns === undefined &&
          withdrawnInputs === undefined &&
          configuration === undefined &&
          current.name === next.name &&
          current.fallbackTitle === next.fallbackTitle &&
          current.messageCount === next.messageCount &&
          current.modifiedAt === next.modifiedAt &&
          current.responseMode === next.responseMode &&
          current.lastCompaction === next.lastCompaction &&
          current.webUrl === next.webUrl
        )
          return;
        yield* records.update(Object.freeze(next));
      }, writes.withPermit);
      const replaceNativeRef = Effect.fn("SessionBindingStorage.replaceNativeRef")(function* (
        sessionId: string,
        { from, to }: { readonly from: string; readonly to: string },
      ) {
        const current = yield* get(sessionId);
        if (!current || current.deleted || current.nativeRef !== from || !to)
          return yield* new SessionBindingError({
            operation: "replaceNativeRef",
            message: `Session ${sessionId} is no longer bound to the conversation that was replaced`,
          });
        yield* records.update(Object.freeze({ ...current, nativeRef: to }));
      }, writes.withPermit);
      const findAttached = Effect.fn("SessionBindingStorage.findAttached")(function* (
        key: AttachedSessionKey,
      ) {
        return (yield* records.list()).find(
          (row) =>
            !row.deleted &&
            !isCakeChatSessionId(row.sessionId) &&
            row.integration === key.integration &&
            row.nativeRef === key.nativeRef &&
            row.workingDirectory === key.workingDirectory,
        );
      });
      const bindUnique = Effect.fn("SessionBindingStorage.bindUnique")(function* (
        binding: SessionBinding,
      ) {
        if (
          binding.handoffFrom &&
          (yield* records.list()).some((row) => row.handoffFrom === binding.handoffFrom)
        )
          return yield* new SessionBindingError({
            operation: "bind",
            message: "Session has already been handed off",
          });
        const existing = yield* findAttached(binding);
        if (existing) return existing;
        if (isCakeChatSessionId(binding.sessionId) || (yield* records.get(binding.sessionId)))
          return yield* new SessionBindingError({
            operation: "bind",
            message: `Session ${binding.sessionId} cannot take a new binding`,
          });
        const created = Object.freeze({ ...binding });
        yield* records.update(created);
        return created;
      }, writes.withPermit);
      let selectable:
        | { readonly records: readonly SessionBinding[]; readonly rows: readonly SessionBinding[] }
        | undefined;
      const list = Effect.fn("SessionBindingStorage.list")(function* () {
        const all = yield* records.list();
        if (selectable?.records !== all)
          selectable = {
            records: all,
            rows: all.filter((row) => !isCakeChatSessionId(row.sessionId)),
          };
        return selectable.rows;
      });
      // Reserve synchronously before the first storage read. Never wait behind a running
      // tool call: it may itself be requesting a handoff. Ordinary writes can overlap.
      const admissions = new Map<string, number>();
      let indexed: readonly SessionBinding[] | undefined;
      let successors = new Map<string, string>();
      const withAdmission: SessionBindingStorage["Service"]["withAdmission"] = (id, mode, effect) =>
        Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const count = admissions.get(id) ?? 0;
            const fail = (message: string) => new SessionBindingError({ operation: mode, message });
            if (count < 0 || (mode === "handoff" && count > 0))
              return yield* fail("Session is busy. Retry when idle.");
            admissions.set(id, mode === "handoff" ? -1 : count + 1);
            return yield* restore(
              Effect.gen(function* () {
                const rows = yield* list();
                if (indexed !== rows) {
                  indexed = rows;
                  successors = new Map(
                    rows.flatMap((row) =>
                      row.handoffFrom ? [[row.handoffFrom, row.sessionId] as const] : [],
                    ),
                  );
                }
                const next = successors.get(id);
                if (next)
                  return yield* fail(
                    `Session was handed off and is read-only. Follow sessions.handoffs from ${next}.`,
                  );
                if ((yield* get(id))?.handoffPending)
                  return yield* fail("Handoff has not finished transferring ownership.");
                return yield* effect;
              }),
            ).pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  const remaining = (admissions.get(id) ?? 1) - 1;
                  if (remaining > 0) admissions.set(id, remaining);
                  else admissions.delete(id);
                }),
              ),
            );
          }),
        );
      return SessionBindingStorage.of({
        withAdmission,
        get,
        resolve,
        list,
        bind,
        findAttached,
        bindUnique,
        updateMetadata: (sessionId, patch) => update(sessionId, patch, false),
        replaceNativeRef,
        rollbackUnacceptedStart: Effect.fn("SessionBindingStorage.rollbackUnacceptedStart")(
          function* (binding: SessionBinding) {
            const { sessionId } = binding;
            if (
              (yield* get(sessionId)) !== binding ||
              binding.deleted ||
              binding.integration === "pi" ||
              binding.fork ||
              binding.handoffFrom ||
              binding.pendingTurns?.length ||
              binding.withdrawnInputs?.length ||
              binding.messageCount
            )
              return yield* new SessionBindingError({
                operation: "rollbackUnacceptedStart",
                message: `Cannot release an established or changed session binding for ${sessionId}`,
              });
            yield* records.remove(sessionId);
          },
          writes.withPermit,
        ),
        // Keep the ID reserved. Deletion must never make a named session look like legacy Pi.
        markDeleted: (sessionId) => update(sessionId, {}, true),
      });
    }),
  );
