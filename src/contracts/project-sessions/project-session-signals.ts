import { Schema } from "effect";
import { SessionPurpose } from "./session-purpose";
import { ProjectSessionSummary } from "./project-session-data";

/** Background attention/routing facts, never list titles, message counts or transcript metadata. */
export const ProjectSessionSignal = Schema.Struct({
  purpose: ProjectSessionSummary.fields.purpose,
  sessionId: Schema.String,
  /** What it runs on, when that is not Pi. */
  integration: ProjectSessionSummary.fields.integration,
  handoffFrom: Schema.optionalKey(Schema.NonEmptyString),
  /** The session's own web page, supplied by its integration. */
  webUrl: Schema.optionalKey(Schema.String),
  projectPath: Schema.String,
  workingDirectory: Schema.String,
  running: Schema.Boolean,
  waitingForBackground: ProjectSessionSummary.fields.waitingForBackground,
  backgroundJobs: ProjectSessionSummary.fields.backgroundJobs,
  /** A live turn is visible before its transcript can supply catalog details. */
  awaitingTranscript: Schema.optionalKey(Schema.Literal(true)),
  workingStartedAt: Schema.optionalKey(Schema.Number),
  unread: Schema.Boolean,
  recoveryIssue: Schema.optionalKey(Schema.String),
  latestTurnOutcome: Schema.optionalKey(Schema.Literals(["complete", "failed", "aborted"])),
  familyParentSessionId: Schema.optionalKey(Schema.String),
  cakeChatLaunch: ProjectSessionSummary.fields.cakeChatLaunch,
  familyChildSessionIds: Schema.optionalKey(Schema.Array(Schema.String)),
});
export interface ProjectSessionSignal extends Schema.Schema.Type<typeof ProjectSessionSignal> {}

export const ProjectSessionSignalsUpdate = Schema.TaggedUnion({
  Snapshot: {
    sessions: Schema.Array(ProjectSessionSignal),
    /** Resolution metadata remains available without loading archived list details. */
    resolvedSessionIds: Schema.optionalKey(Schema.Array(Schema.String)),
    /** Explicit relationship metadata includes archives without loading list pages/transcripts. */
    purposes: Schema.optionalKey(Schema.Record(Schema.String, SessionPurpose)),
  },
  /** Reconcile only the identities affected by membership, purpose or resolution changes. */
  Reconciled: {
    entries: Schema.Array(
      Schema.Struct({
        sessionId: Schema.String,
        session: Schema.optionalKey(ProjectSessionSignal),
        purpose: Schema.optionalKey(SessionPurpose),
        resolved: Schema.Boolean,
      }),
    ),
  },
  Upserted: { session: ProjectSessionSignal },
  Removed: { sessionId: Schema.String },
  Resolved: { sessionId: Schema.String },
  TitleChanged: { sessionId: Schema.String, title: Schema.String },
});
export type ProjectSessionSignalsUpdate = Schema.Schema.Type<typeof ProjectSessionSignalsUpdate>;
