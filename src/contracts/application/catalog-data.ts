import { Schema } from "effect";
import { ProjectRecord } from "./application-data";
import { ProjectSessionSummary } from "../project-sessions/project-session-data";
import { CakeChatSummary } from "../cake-chats/cake-chat-data";
import { SessionLanding } from "../worktrees/session-landing";
import { DiscussionThread } from "../discussion-sessions/discussion-session-data";

const ProjectCatalogEvent = Schema.TaggedUnion({
  Replaced: { projects: Schema.Array(ProjectRecord) },
  Upserted: { project: ProjectRecord },
  Removed: { path: ProjectRecord.fields.path },
  ActivityChanged: {
    runningProjectPaths: Schema.Array(Schema.String),
    /** Includes sessions that are idle themselves, while their subagents or side chats work. */
    workingSessionIds: Schema.Array(Schema.String),
    /** Handles of the subagents at work. */
    workingSubagentIds: Schema.Array(Schema.String),
    /** To-dos whose discussion is queued or running, or that a running reply is creating. */
    openedTodoIds: Schema.Array(Schema.String),
    /** The to-do or topic that each Project Chat is about now, by project path. */
    currentSubjects: Schema.Record(Schema.String, Schema.String),
  },
  /** Of the sessions that open to-dos link. */
  LandingsChanged: { landings: Schema.Array(SessionLanding) },
});

export const ProjectCatalogUpdate = Schema.TaggedUnion({
  Snapshot: {
    revision: Schema.Int,
    projects: Schema.Array(ProjectRecord),
  },
  Event: {
    revision: Schema.Int,
    event: ProjectCatalogEvent,
  },
});
export type ProjectCatalogUpdate = Schema.Schema.Type<typeof ProjectCatalogUpdate>;

const SessionCatalogEvent = Schema.TaggedUnion({
  Replaced: { sessions: Schema.Array(ProjectSessionSummary) },
  Upserted: { session: ProjectSessionSummary },
  UpsertedBatch: { sessions: Schema.Array(ProjectSessionSummary) },
  /** Turn start/settle: cheap live fields only, so it never re-reads a transcript. */
  ActivityChanged: {
    sessionId: ProjectSessionSummary.fields.sessionId,
    running: ProjectSessionSummary.fields.running,
    waitingForBackground: Schema.optionalKey(Schema.Boolean),
    backgroundJobs: ProjectSessionSummary.fields.backgroundJobs,
    workingStartedAt: Schema.optionalKey(Schema.NullOr(Schema.Number)),
    lastCompletedAt: Schema.optionalKey(Schema.Number),
    modifiedAt: Schema.optionalKey(ProjectSessionSummary.fields.modifiedAt),
    unread: Schema.optionalKey(ProjectSessionSummary.fields.unread),
    /** Null explicitly clears a previously blocked recovery. */
    recoveryIssue: Schema.optionalKey(Schema.NullOr(Schema.String)),
    latestTurnOutcome: Schema.optionalKey(
      Schema.NullOr(Schema.Literals(["complete", "failed", "aborted"])),
    ),
  },
  Removed: { sessionId: ProjectSessionSummary.fields.sessionId },
  RemovedBatch: { sessionIds: Schema.Array(ProjectSessionSummary.fields.sessionId) },
  TitleChanged: {
    sessionId: ProjectSessionSummary.fields.sessionId,
    title: ProjectSessionSummary.fields.title,
  },
  StatusChanged: {
    sessionId: ProjectSessionSummary.fields.sessionId,
    resolved: Schema.Boolean,
    unread: Schema.Boolean,
  },
});

export const SessionCatalogUpdate = Schema.TaggedUnion({
  Snapshot: {
    revision: Schema.Int,
    sessions: Schema.Array(ProjectSessionSummary),
    hasMore: Schema.optionalKey(Schema.Boolean),
    /** Resolved pages only: every archived session in the Project, beyond this page. */
    total: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  },
  Event: {
    revision: Schema.Int,
    event: SessionCatalogEvent,
  },
});
export type SessionCatalogUpdate = Schema.Schema.Type<typeof SessionCatalogUpdate>;

const CakeChatCatalogEvent = Schema.TaggedUnion({
  Replaced: { sessions: Schema.Array(CakeChatSummary) },
  Upserted: { session: CakeChatSummary },
  Removed: { sessionId: CakeChatSummary.fields.sessionId },
  StatusChanged: {
    sessionId: CakeChatSummary.fields.sessionId,
    resolved: Schema.Boolean,
  },
});

export const CakeChatCatalogUpdate = Schema.TaggedUnion({
  Snapshot: {
    revision: Schema.Int,
    sessions: Schema.Array(CakeChatSummary),
    hasMore: Schema.optionalKey(Schema.Boolean),
  },
  Event: { revision: Schema.Int, event: CakeChatCatalogEvent },
});
export type CakeChatCatalogUpdate = Schema.Schema.Type<typeof CakeChatCatalogUpdate>;

const DiscussionCatalogEvent = Schema.TaggedUnion({
  Replaced: { threads: Schema.Array(DiscussionThread) },
});

export const DiscussionCatalogUpdate = Schema.TaggedUnion({
  Snapshot: {
    revision: Schema.Int,
    parentSessionId: Schema.String,
    threads: Schema.Array(DiscussionThread),
  },
  Event: {
    revision: Schema.Int,
    parentSessionId: Schema.String,
    event: DiscussionCatalogEvent,
  },
});
export type DiscussionCatalogUpdate = Schema.Schema.Type<typeof DiscussionCatalogUpdate>;
