import { Context, Effect, Layer, Path, Schema } from "effect";
import { SessionChatConfiguration } from "../../contracts/conversations/conversation-data";
import { CrossSessionMessageMetadata } from "../../contracts/conversations/cross-session-message";
import { ResultDelivery } from "../../contracts/conversations/result-delivery";
import { attachmentSchema } from "../../contracts/conversations/session-contract";
import { SessionPurpose } from "../../contracts/project-sessions/session-purpose";
import { LandingHold, SessionRequester } from "../../contracts/project-sessions/session-reporting";
import { makeRecoveryRecordFiles } from "./internal/recoveryRecordFiles";

/** One session that an agent is starting. It exists until the agent's call has its result. */
export const SessionLaunch = Schema.Struct({
  /** Also the ID of the prompt's message, so that an agent never takes the prompt twice. */
  sessionId: Schema.NonEmptyString,
  projectPath: Schema.NonEmptyString,
  purpose: SessionPurpose,
  name: Schema.String,
  /** With the text of its prompt files. */
  prompt: Schema.String,
  attachments: Schema.Array(attachmentSchema),
  markdown: Schema.Boolean,
  model: SessionChatConfiguration,
  /** An existing to-do. Without one, the session gets its own. */
  todoId: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(CrossSessionMessageMetadata.fields.sender),
  requester: Schema.optionalKey(SessionRequester),
  resultDelivery: ResultDelivery,
  landingHold: Schema.optionalKey(LandingHold),
  fastTrack: Schema.optionalKey(Schema.Literal(true)),
  worktreeName: Schema.optionalKey(Schema.String),
  /** The branch of its worktree, saved before Git creates it. */
  branch: Schema.optionalKey(Schema.String),
  /** Its worktree, once the setup commands are done. */
  worktreePath: Schema.optionalKey(Schema.String),
  /** Why Cake could not finish it after a restart. What it created is being removed. */
  failure: Schema.optionalKey(Schema.String),
});
export interface SessionLaunch extends Schema.Schema.Type<typeof SessionLaunch> {}

export class SessionLaunchStorageError extends Schema.TaggedError<SessionLaunchStorageError>()(
  "SessionLaunchStorageError",
  { operation: Schema.String, message: Schema.String },
) {}

export class SessionLaunchStorage extends Context.Service<
  SessionLaunchStorage,
  {
    /** Saves a launch of this run of Cake. */
    readonly begin: (launch: SessionLaunch) => Effect.Effect<void, SessionLaunchStorageError>;
    readonly update: (launch: SessionLaunch) => Effect.Effect<void, SessionLaunchStorageError>;
    readonly remove: (sessionId: string) => Effect.Effect<void, SessionLaunchStorageError>;
    /** The launches that an earlier run of Cake left unfinished. */
    readonly interrupted: () => Effect.Effect<
      ReadonlyArray<SessionLaunch>,
      SessionLaunchStorageError
    >;
    /** From now on an interrupted launch was not stopped by anyone: Cake is closing. */
    readonly close: Effect.Effect<void>;
    readonly isClosing: () => boolean;
  }
>()("cake/services/storage/SessionLaunchStorage") {}

const Document = Schema.fromJsonString(
  Schema.Struct({ version: Schema.Literal(1), data: SessionLaunch }),
);

export const makeSessionLaunchStorageLive = (stateDirectory: string) =>
  Layer.effect(
    SessionLaunchStorage,
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const records = yield* makeRecoveryRecordFiles({
        directory: path.join(stateDirectory, "session-launches"),
        idOf: (launch: SessionLaunch) => launch.sessionId,
        decode: (content) =>
          Schema.decodeUnknownEffect(Document)(content).pipe(Effect.map(({ data }) => data)),
        encode: (data) => Schema.encodeEffect(Document)({ version: 1, data }),
        onError: (operation, file, cause) =>
          new SessionLaunchStorageError({
            operation,
            message: `Cannot ${operation} the saved session launch at ${file}: ${String(cause)}`,
          }),
      });
      const own = new Set<string>();
      let closing = false;
      return SessionLaunchStorage.of({
        begin: Effect.fn("SessionLaunchStorage.begin")((launch) => {
          own.add(launch.sessionId);
          return records.update(launch);
        }),
        update: records.update,
        remove: records.remove,
        interrupted: Effect.fn("SessionLaunchStorage.interrupted")(() =>
          records
            .list()
            .pipe(Effect.map((all) => all.filter(({ sessionId }) => !own.has(sessionId)))),
        ),
        close: Effect.sync(() => {
          closing = true;
        }),
        isClosing: () => closing,
      });
    }),
  );
