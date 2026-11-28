import { mkdir, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cakeWorkspaceSessionDirectory } from "../../../src/services/pi/runtime/session-discovery";
import { store, windowStateChildren, windowStateDocument } from "../../fixtures/window-state";

import { fixtureDefaultPreset, writeFixtureModels } from "./fixture-model";

export const projectName = "Session churn project";
export const modelOrigin = "http://127.0.0.1:1";
const timestamp = "2026-01-01T00:00:00.000Z";
const messagesPerSession = 12;

export const churnSessionPrefix = "00000000-0000-4000-8000-";
export function churnDestination(index: number) {
  return {
    id: churnSessionPrefix + String(index + 1).padStart(12, "0"),
    marker: `Churn transcript end ${index}`,
    draft: `Unsent churn draft ${index}`,
  };
}

export async function seedChurnProfile(directory: string, count: number) {
  const project = join(directory, "project");
  const home = join(directory, "home");
  const cakeHome = join(directory, "cake");
  const userData = join(directory, "user-data");
  const piHome = join(cakeHome, "pi");
  const sessions = cakeWorkspaceSessionDirectory(project, join(piHome, "sessions"));
  await Promise.all(
    [project, home, userData, sessions, join(cakeHome, "state")].map((path) =>
      mkdir(path, { recursive: true }),
    ),
  );

  const destinations = Array.from({ length: count }, (_, index) => churnDestination(index));
  const children = windowStateChildren({ project, sessionId: destinations[0]!.id, theme: "dark" });
  children.sessionRegistry = store(
    { targets: destinations.map(({ id }) => ({ sessionId: id, workspacePath: project })) },
    {
      // Restored identities must be materialized for a cold visit to hydrate their transcript.
      observationRetention: store({ materializedSessionIds: destinations.map(({ id }) => id) }),
      sessions: destinations.map(({ id, draft }) => ({
        key: id,
        ...store(
          {},
          {
            conversationSessionStore: store(
              {},
              {
                composerStore: store(
                  {},
                  { draftStore: store({ text: draft, attachments: [], annotations: [] }) },
                ),
              },
            ),
          },
        ),
      })),
    },
  );
  await writeFile(join(userData, "window-state.json"), windowStateDocument(children));
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      schemaVersion: 1,
      ...fixtureDefaultPreset(),
      projects: [{ path: project, name: projectName, addedAt: timestamp, lastOpenedAt: timestamp }],
    }),
  );
  // A configured model exercises real runtime retention (81eb383b). No prompt is sent;
  // the unused loopback endpoint has neither a listening server nor real credentials.
  await writeFixtureModels(cakeHome, { baseUrl: `${modelOrigin}/v1` });
  await Promise.all(
    destinations.map(async ({ id, marker }, index) => {
      const entries = [
        { type: "session", version: 3, id, timestamp, cwd: project },
        {
          type: "session_info",
          id: "title",
          parentId: null,
          timestamp,
          name: `Churn session ${index}`,
        },
        ...Array.from({ length: messagesPerSession }, (_, turn) => ({
          type: "message",
          id: `turn-${turn}`,
          parentId: turn === 0 ? "title" : `turn-${turn - 1}`,
          timestamp,
          message: {
            role: "user",
            timestamp: turn,
            content: [
              {
                type: "text",
                text:
                  turn === messagesPerSession - 1
                    ? marker
                    : `Recorded turn ${turn} of session ${index}. A historical message for the session churn workload.`,
              },
            ],
          },
        })),
      ];
      const path = join(sessions, `2026-01-01T00-00-00-000Z_${id}.jsonl`);
      await writeFile(path, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
      // Keep the startup anchor in the first page of the sidebar.
      const modified = new Date(Date.parse(timestamp) - index * 1000);
      await utimes(path, modified, modified);
    }),
  );
  return { home, cakeHome, userData, piHome };
}
