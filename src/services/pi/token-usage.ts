import { homedir } from "node:os";
import type { TokenUsageRequest } from "../../integration-sdk";
import { transcriptUsage } from "../integrations/transcriptUsage";
import { piSessionDirectoryRouter } from "./PiPaths";

export interface PiSessionFolders {
  /** Sessions of projects, active and archived. */
  readonly projectSessions: readonly string[];
  /** Holds a folder for each kind of session that Cake keeps apart from those. */
  readonly cakeSessions: string;
}

/** Folders in `cakeSessions`. Sessions of a permanent chat are known by ID, or else are "other". */
const kinds = {
  "subagent-sessions": "subagent",
  "review-sessions": "side-chat",
  "widget-sessions": "other",
  "global-chat": "other",
  "project-chats": "other",
} as const;

/** Adds up Pi's own transcripts. Their sessions have no binding: Pi's IDs are Cake's IDs. */
export const piTokenUsage =
  ({ projectSessions, cakeSessions }: PiSessionFolders) =>
  ({ since, until, workingDirectories, signal }: TokenUsageRequest) => {
    // The user, or one project, can have told Pi to keep sessions elsewhere.
    const route = piSessionDirectoryRouter(projectSessions[0] ?? cakeSessions);
    const elsewhere = [homedir(), ...workingDirectories].flatMap((directory) => {
      const { directory: path, shared } = route(directory);
      return shared ? [path] : [];
    });
    const folders = new Set([...projectSessions, ...elsewhere]);
    return transcriptUsage(
      {
        format: "pi",
        roots: [...Array.from(folders, (path) => ({ path })), { path: cakeSessions, kinds }],
        since,
        until,
      },
      signal,
    );
  };
