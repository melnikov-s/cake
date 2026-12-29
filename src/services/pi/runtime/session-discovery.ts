import { SessionManager, getPackageDir } from "@earendil-works/pi-coding-agent";
import { CombinedAutocompleteProvider } from "@earendil-works/pi-tui";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Effect, Stream } from "effect";
import {
  type FileSuggestion,
  type PiSessionPreview,
  type PiSessionSummary,
} from "../../../contracts/conversations/session-contract";
import {
  projectConversationDisplay,
  projectConversationForkDisplay,
} from "./conversation-display-projection";
import { appendForkBoundary } from "./fork-boundary";
import {
  appendForkDisplayProvenance,
  captureForkDisplayProvenance,
} from "./fork-display-provenance";
import { projectArtifactPointers } from "./session-projection";
import { sessionTitleFromFile } from "./session-title";
import { projectSessionContextMetadata } from "./session-context-metadata";
import { savedSessionModel } from "./saved-session-model";
import { openExisting, type SessionHistoryHandoff } from "./session-history";
import { safeError } from "../../../utils/safe-error";
import {
  findSessionFileMetadataById,
  findSessionFileById,
  type SessionFileSnapshot,
  streamSessionFileIds,
  streamSessionFiles,
  type SessionFilesError,
  workingDirectorySessionPath,
} from "../../storage/session-files";

export function loadPiChangelog() {
  try {
    return readFileSync(join(getPackageDir(), "CHANGELOG.md"), "utf8");
  } catch {
    return "# Changelog\n\nNo changelog entries found.";
  }
}

/** Loads cheap metadata for one active session without opening its transcript body. */
export async function loadWorkspacePiSessionSummary(
  cwd: string,
  sessionId: string,
  sessionDir: string,
  options: StreamWorkspaceSessionsOptions = {},
): Promise<PiSessionSummary | undefined> {
  const item = await findSessionFileMetadataById(sessionId, {
    workingDirectory: cwd,
    root: sessionDir,
    direct: options.direct,
    fileSnapshot: options.fileSnapshot,
  });
  return item
    ? {
        id: item.id,
        sessionFile: item.path,
        title: await Effect.runPromise(sessionTitleFromFile(item.path, cwd)),
        created: item.createdAt,
        modified: item.modifiedAt,
        messageCount: 0,
        resolved: false,
      }
    : undefined;
}

/** Mirror Pi's documented per-workspace directory layout beneath Cake's session root. */
export function cakeWorkspaceSessionDirectory(cwd: string, sessionRoot: string) {
  return workingDirectorySessionPath(cwd, sessionRoot);
}

export function forkWorkspaceSession(
  sourceFile: string,
  sourceCwd: string,
  entryId: string,
  destinationCwd: string,
  sessionRoot: string,
  title: string,
  sourceSessionId?: string,
) {
  if (sourceSessionId !== undefined) openExisting(sourceFile, sourceCwd, sourceSessionId);
  // Opened for the destination, so that the copy's header names the source itself. The prompt
  // cache key follows that link; a temporary branch file in between would break it.
  const directory = cakeWorkspaceSessionDirectory(destinationCwd, sessionRoot);
  const manager = SessionManager.open(sourceFile, directory, destinationCwd);
  const displayProvenance = captureForkDisplayProvenance(
    projectConversationForkDisplay(manager, entryId),
  );
  mkdirSync(directory, { recursive: true });
  if (!manager.createBranchedSession(entryId))
    throw new Error("The current session is not persisted");
  appendForkBoundary(manager);
  appendForkDisplayProvenance(manager, displayProvenance);
  manager.appendSessionInfo(title);
  return {
    sessionId: manager.getSessionId(),
    sessionFile: manager.getSessionFile() ?? undefined,
    artifactPointers: projectArtifactPointers(manager),
  };
}

export async function suggestProjectFiles(options: {
  cwd: string;
  prefix: string;
  agentDir: string;
  fdPath?: string;
}): Promise<FileSuggestion[]> {
  const installedFd = join(options.agentDir, "bin", process.platform === "win32" ? "fd.exe" : "fd");
  const provider = new CombinedAutocompleteProvider(
    [],
    options.cwd,
    options.fdPath ?? (existsSync(installedFd) ? installedFd : "fd"),
  );
  const text = `@${options.prefix}`;
  const suggestions = await provider.getSuggestions([text], 0, text.length, {
    signal: AbortSignal.timeout(5_000),
  });
  return (suggestions?.items ?? [])
    .slice(0, 20)
    .map(({ value, label, description }) => ({ value, label, description }));
}

export interface StreamWorkspaceSessionsOptions {
  direct?: boolean;
  excludedSessionIds?: ReadonlyArray<string>;
  fileSnapshot?: SessionFileSnapshot;
}

/** Streams active session IDs from filenames without reading transcript titles or file metadata. */
export function streamWorkspaceSessionIds(
  cwd: string,
  sessionDir: string,
  options: StreamWorkspaceSessionsOptions = {},
): Stream.Stream<string, SessionFilesError> {
  const excluded = new Set(options.excludedSessionIds);
  return streamSessionFileIds({
    workingDirectory: cwd,
    root: sessionDir,
    direct: options.direct,
  }).pipe(Stream.filter((id) => !excluded.has(id)));
}

/** Streams cheap file metadata for active sessions without opening transcript bodies. */
export function streamWorkspaceSessions(
  cwd: string,
  sessionDir: string,
  options: StreamWorkspaceSessionsOptions = {},
): Stream.Stream<PiSessionSummary, SessionFilesError> {
  return streamSessionFiles({
    workingDirectory: cwd,
    root: sessionDir,
    direct: options.direct,
    // Filter Cake lifecycle metadata before stat calls and transcript title reads.
    excludedSessionIds: options.excludedSessionIds,
  }).pipe(
    Stream.mapEffect(
      (item) =>
        sessionTitleFromFile(item.path, cwd).pipe(
          Effect.map((title): PiSessionSummary => ({
            id: item.id,
            sessionFile: item.path,
            title,
            created: item.createdAt,
            modified: item.modifiedAt,
            messageCount: 0,
            resolved: false,
          })),
          // One unreadable transcript must not hide the rest of the directory.
          Effect.catch((cause) =>
            Effect.logWarning("Skipping unreadable Pi session file", {
              path: item.path,
              error: safeError(cause),
            }).pipe(Effect.as(undefined)),
          ),
        ),
      { concurrency: 16 },
    ),
    Stream.filter((item) => item !== undefined),
  );
}

export async function findSessionFile(
  cwd: string,
  sessionId: string,
  sessionDir: string,
  direct = false,
): Promise<string | undefined> {
  return findSessionFileById(sessionId, {
    workingDirectory: cwd,
    root: sessionDir,
    direct,
  });
}

export interface WorkspacePiSessionPreviewOptions {
  readonly includeParts?: boolean;
  readonly sessionFile?: string;
  readonly historyHandoff?: SessionHistoryHandoff;
}

export async function loadWorkspacePiSessionPreview(
  cwd: string,
  sessionId: string,
  sessionDir: string,
  direct = false,
  options: WorkspacePiSessionPreviewOptions = {},
): Promise<PiSessionPreview | undefined> {
  const target = options.sessionFile ?? (await findSessionFile(cwd, sessionId, sessionDir, direct));
  // Pi opens a missing explicit path as a new session; stale catalog evidence is not creation.
  if (!target || (options.sessionFile !== undefined && !existsSync(target))) return undefined;
  const manager = options.historyHandoff
    ? options.historyHandoff.prepare(target, cwd, sessionId)
    : openExisting(target, cwd, sessionId);
  const model = savedSessionModel(manager.getBranch());
  return {
    workspacePath: cwd,
    sessionId,
    sessionFile: target,
    parts: options.includeParts === false ? [] : projectConversationDisplay(manager),
    contextMetadata: projectSessionContextMetadata(manager),
    ...(model ? { currentModel: { provider: model.provider, modelId: model.modelId } } : undefined),
  };
}
