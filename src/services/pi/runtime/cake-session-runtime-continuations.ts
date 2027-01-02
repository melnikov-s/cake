import { SessionManager, type AgentSession } from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import { Schema } from "effect";
import {
  ResolutionCleanupFailed,
  type ResolutionCleanupFailure,
} from "../../../contracts/project-sessions/project-session-resolution";
import type { ArtifactPointer } from "../../../contracts/artifacts/artifact-contract";
import type { JsonValue } from "../../../contracts/serialization/json-contract";
import {
  SESSION_TITLE_MAX_LENGTH,
  type UtilityModel,
} from "../../../contracts/conversations/session-contract";
import type { CakeSessionRuntimeOptions } from "./cake-session-runtime";
import { makeInitialSessionLabeler } from "../../integrations/initial-session-labels";
import { projectConversationForkDisplay } from "./conversation-display-projection";
import { appendForkBoundary } from "./fork-boundary";
import {
  appendForkDisplayProvenance,
  captureForkDisplayProvenance,
} from "./fork-display-provenance";
import { appendToolPrunedBranch } from "./session-tool-prune";
import { projectArtifactPointers } from "./session-projection";
import { textFromContent } from "./tool-projection";
import { stripPresentationModeReminder } from "../../../contracts/conversations/presentation-mode-reminders";
import { stripResponseModeReminder } from "../../../contracts/conversations/response-mode-reminders";

interface PendingSessionFork {
  readonly entryId?: string;
  readonly prompt?: string;
  readonly title?: string;
  readonly resolveSource: boolean;
  readonly open: boolean;
  readonly destinationWorkingDirectory?: string;
}

export interface CakeSessionRuntimeContinuations {
  activeSessionTitle(): string;
  initializeSessionFromFirstMessage(
    currentUserMessage: string,
    automaticTitle?: boolean,
  ): Promise<void>;
  rename(name: string, reportAction?: boolean, onlyIfUnnamed?: boolean): Promise<string>;
  fork(
    entryId: string,
    title: string,
  ): Promise<{
    sessionId: string;
    sessionFile: string;
    artifactPointers: ReadonlyArray<ArtifactPointer>;
  }>;
  toolPrune(entryId: string): Promise<{ sessionId: string; sessionFile: string }>;
  scheduleFork(input: PendingSessionFork): Promise<JsonValue>;
  setResolved(resolved: boolean): Promise<JsonValue>;
  /** Whether the session forks or resolves as this turn settles, so nothing continues it here. */
  leavesOnSettle(): boolean;
  finishSettledTurn(): Promise<void>;
  dispose(): void;
}

export function createCakeSessionRuntimeContinuations(input: {
  options: CakeSessionRuntimeOptions;
  session: Pick<
    AgentSession,
    | "sessionManager"
    | "setSessionName"
    | "sessionFile"
    | "isStreaming"
    | "navigateTree"
    | "model"
    | "thinkingLevel"
  >;
  sessionId: string;
  isDisposed(): boolean;
  emitSnapshot(): Promise<void>;
  emitNotice(part: {
    id: string;
    kind: "notice";
    tone: "error";
    title: string;
    detail: string;
  }): void;
  drainReloads(): Promise<void> | undefined;
  handleSettledTurn(): Promise<void>;
  reportAgentAction(action: "rename" | "resolve" | "restore", detail?: string): Promise<void>;
}): CakeSessionRuntimeContinuations {
  const {
    options,
    session,
    sessionId,
    isDisposed,
    emitSnapshot,
    emitNotice,
    drainReloads,
    handleSettledTurn,
    reportAgentAction,
  } = input;
  const initialLabels = makeInitialSessionLabeler(
    options,
    options.newSession ??
      !session.sessionManager.getEntries().some((entry) => entry.type === "message"),
  );
  let sessionNamingInFlight = false;
  const sessionNamingController = new AbortController();
  let forkOnSettle: PendingSessionFork | undefined;
  let resolveOnSettle = false;

  const activeSessionTitle = () => {
    const firstUserMessage = session.sessionManager
      .getEntries()
      .flatMap((entry) => {
        if (
          entry.type !== "message" ||
          entry.message.role !== "user" ||
          !("content" in entry.message)
        )
          return [];
        return [
          stripResponseModeReminder(
            stripPresentationModeReminder(textFromContent(entry.message.content)),
          ).trim(),
        ];
      })
      .find(Boolean);
    return (session.sessionManager.getSessionName() || firstUserMessage || "New chat").slice(
      0,
      SESSION_TITLE_MAX_LENGTH,
    );
  };

  const rename = async (name: string, shouldReport = false, onlyIfUnnamed = false) => {
    const currentName = session.sessionManager.getSessionName();
    if (onlyIfUnnamed && currentName) return currentName;
    const normalizedName = name.trim().slice(0, SESSION_TITLE_MAX_LENGTH);
    session.setSessionName(normalizedName);
    await emitSnapshot();
    const committedTitle = session.sessionManager.getSessionName() ?? name.trim();
    if (shouldReport) await reportAgentAction("rename", committedTitle);
    return committedTitle;
  };

  return {
    activeSessionTitle,
    async initializeSessionFromFirstMessage(currentUserMessage, automaticTitle = true) {
      if (isDisposed() || sessionNamingInFlight) return;
      const firstUserMessage = session.sessionManager
        .getBranch()
        .flatMap((entry) => (entry.type === "message" ? [entry.message] : []))
        .filter((message) => message.role === "user")
        .map((message) =>
          stripResponseModeReminder(
            stripPresentationModeReminder(textFromContent(message.content)),
          ).trim(),
        )
        .find(Boolean);
      const userText =
        firstUserMessage ||
        stripResponseModeReminder(stripPresentationModeReminder(currentUserMessage)).trim();
      if (!userText) return;
      const utilityModel: UtilityModel | undefined = options.utilityModel?.();
      if (!utilityModel) return;
      // Utility work bounds each attempt; a shared 15s deadline would cancel its timeout retry.
      const signal = sessionNamingController.signal;
      sessionNamingInFlight = true;
      try {
        const titleWork =
          automaticTitle && options.generateSessionTitle && !session.sessionManager.getSessionName()
            ? options
                .generateSessionTitle({ utilityModel, firstUserMessage: userText, signal })
                .then(async (title) => {
                  if (isDisposed() || !title || session.sessionManager.getSessionName()) return;
                  session.setSessionName(title.trim().slice(0, SESSION_TITLE_MAX_LENGTH));
                  await emitSnapshot();
                })
            : Promise.resolve();
        const labelWork = initialLabels(userText, utilityModel)?.(signal);
        await Promise.allSettled([titleWork, labelWork]);
      } finally {
        sessionNamingInFlight = false;
      }
    },
    rename,
    async fork(entryId, title) {
      const sourceSessionFile = session.sessionFile;
      if (!sourceSessionFile || !existsSync(sourceSessionFile))
        throw new Error(
          "This session has not been saved yet. Wait for the first assistant response before forking it.",
        );
      // Branch a separate SessionManager opened on the source file, as Pi's own
      // AgentSessionRuntime.fork() does. Branching the live session manager in
      // place would repoint this still-running source runtime at the fork's
      // file while its Agent keeps the source session ID (and prompt cache key).
      const forked = SessionManager.open(
        sourceSessionFile,
        session.sessionManager.getSessionDir(),
        options.cwd,
      );
      const displayProvenance = captureForkDisplayProvenance(
        projectConversationForkDisplay(forked, entryId),
      );
      const sessionFile = forked.createBranchedSession(entryId);
      if (!sessionFile) throw new Error("The current session is not persisted");
      appendForkBoundary(forked);
      appendForkDisplayProvenance(forked, displayProvenance);
      forked.appendSessionInfo(title);
      return {
        sessionId: forked.getSessionId(),
        sessionFile,
        artifactPointers: projectArtifactPointers(forked),
      };
    },
    async toolPrune(entryId) {
      const configuration = session.model
        ? {
            provider: session.model.provider,
            modelId: session.model.id,
            thinkingLevel: session.thinkingLevel,
          }
        : undefined;
      const previousLeafId = session.sessionManager.getLeafId();
      const result = appendToolPrunedBranch(session.sessionManager, entryId, configuration);
      if (!result.sessionFile) throw new Error("The current session is not persisted");
      if (previousLeafId) session.sessionManager.branch(previousLeafId);
      else session.sessionManager.resetLeaf();
      const navigation = await session.navigateTree(result.leafId, { summarize: false });
      if (navigation.cancelled) throw new Error("Tool pruning navigation was cancelled");
      await emitSnapshot();
      return { sessionId: result.sessionId, sessionFile: result.sessionFile };
    },
    async scheduleFork(pending) {
      if (!options.currentSessionControl?.forkSession)
        throw new Error("This Project Session cannot be forked by its agent");
      if (!(await options.currentSessionControl.readPolicy()).canFork)
        throw new Error("Session Family members cannot be forked by their agent");
      forkOnSettle = pending;
      return { sessionId, forkOnSettle: true, resolveSource: pending.resolveSource };
    },
    async setResolved(resolved) {
      if (!options.currentSessionControl)
        throw new Error("This Cake runtime cannot change session resolution");
      if (
        resolved &&
        session.isStreaming &&
        (await options.currentSessionControl.readPolicy()).deferResolution
      ) {
        resolveOnSettle = true;
        return {
          sessionId,
          resolved: options.currentSessionControl.resolved(),
          resolveOnSettle: true,
        };
      }
      resolveOnSettle = false;
      let cleanupFailures: ReadonlyArray<ResolutionCleanupFailure> | undefined;
      try {
        await options.currentSessionControl.setResolved(resolved);
      } catch (error) {
        if (!resolved || !Schema.is(ResolutionCleanupFailed)(error)) throw error;
        cleanupFailures = error.cleanupFailures;
      }
      await reportAgentAction(resolved ? "resolve" : "restore");
      return {
        sessionId,
        resolved,
        resolveOnSettle: false,
        ...(cleanupFailures ? { cleanupFailures } : null),
      };
    },
    leavesOnSettle: () => forkOnSettle !== undefined || resolveOnSettle,
    async finishSettledTurn() {
      if (forkOnSettle) {
        await emitSnapshot().catch(() => undefined);
        if (isDisposed() || session.isStreaming) return;
        const pending = forkOnSettle;
        forkOnSettle = undefined;
        const entryId = pending.entryId ?? session.sessionManager.getLeafId();
        try {
          if (!entryId) throw new Error("The current session does not contain a message to fork");
          await options.currentSessionControl?.forkSession?.({ ...pending, entryId });
        } catch (error) {
          if (isDisposed()) return;
          emitNotice({
            id: "session-fork-failed",
            kind: "notice",
            tone: "error",
            title: "Could not fork session",
            detail: error instanceof Error ? error.message : String(error),
          });
        }
        return;
      }
      if (resolveOnSettle) {
        await emitSnapshot().catch(() => undefined);
        if (isDisposed()) return;
        if (session.isStreaming) return;
        resolveOnSettle = false;
        try {
          await options.currentSessionControl?.resolveDeferredStandalone();
          await reportAgentAction("resolve");
        } catch (error) {
          if (isDisposed()) return;
          if (Schema.is(ResolutionCleanupFailed)(error)) {
            emitNotice({
              id: "session-resolution-cleanup-failed",
              kind: "notice",
              tone: "error",
              title: "Session resolved; Working Directory cleanup failed",
              detail: [
                `Resolved sessions: ${error.resolvedSessionIds.join(", ")}`,
                error.message,
                ...error.cleanupFailures.map(
                  (failure) => `${failure.workingDirectory}: ${failure.message}`,
                ),
              ].join("\n"),
            });
            await reportAgentAction("resolve");
          } else {
            emitNotice({
              id: "session-resolution-failed",
              kind: "notice",
              tone: "error",
              title: "Could not resolve session",
              detail: error instanceof Error ? error.message : String(error),
            });
          }
        }
        return;
      }
      await drainReloads()?.catch(() => undefined);
      await emitSnapshot().catch(() => undefined);
      await handleSettledTurn();
    },
    dispose() {
      sessionNamingController.abort();
    },
  };
}
