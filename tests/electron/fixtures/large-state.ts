import { mkdir, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { cakeWorkspaceSessionDirectory } from "../../../src/services/pi/runtime/session-discovery";
import { DOCUMENT_VERSION } from "../../../src/services/storage/sessionFamilyDocumentCodec";
import { recoveryRecordFileName } from "../../../src/services/storage/internal/recoveryRecordFiles";
import { WINDOW_STATE_DOCUMENT_VERSION } from "../../../src/services/storage/WindowStateStorage";
import { store } from "../../fixtures/window-state";
import { fixtureDefaultPreset, fixtureModelChange, writeFixtureModels } from "./fixture-model";

const timestamp = "2026-01-01T00:00:00.000Z";
const uuid = (group: number, index: number) =>
  `00000000-0000-4000-8${String(group).padStart(3, "0")}-${String(index + 1).padStart(12, "0")}`;

export const largeStateSession = (index: number) => ({
  id: uuid(0, index),
  title: `Large state session ${index}`,
});

export interface LargeStateSizes {
  readonly sessions: number;
  readonly visits: number;
  readonly layoutVisits: number;
  readonly notices: number;
  readonly completions: number;
  readonly boardDeliveries: number;
}

/** One saved Project Session entry in the shape earlier releases wrote for every session. */
const savedSession = (key: string, draft: string) => ({
  key,
  ...store(
    { presentationMode: "normal", workspaceChatSidebarVisible: true },
    {
      ...Object.fromEntries(
        [
          "editorSelectionsStore",
          "changesStore",
          "worktreeStore",
          "subagentActivityStore",
          "stagedCommandStore",
          "history",
          "sessionArtifactsStore",
          "messageCommentsStore",
        ].map((name) => [name, store()]),
      ),
      conversationSessionStore: store(
        {},
        {
          configurationStore: store(),
          sideChatStore: store(),
          composerStore: store(
            {},
            {
              draftStore: store({ text: draft, attachments: [], annotations: [] }),
              deliveryStore: store(),
              pendingSessionDraftStore: store(),
            },
          ),
          chatStore: store(
            { localDraft: "" },
            {
              transcriptInteraction: store(),
              workLogPresentation: store(),
              scheduledMessageInteraction: store(),
              promptCache: store(),
            },
          ),
        },
      ),
    },
  ),
});

function largeFamilies(project: string, sizes: LargeStateSizes, parked: string) {
  const session = (index: number) => largeStateSession(index % sizes.sessions).id;
  return {
    families: [],
    turns: [],
    spawnedSessions: [],
    passiveNotices: Array.from({ length: sizes.notices }, (_, index) => ({
      id: uuid(1, index),
      text: `Finished update ${index}. ${"What changed and how it was checked. ".repeat(12)}`,
      crossSession: {
        version: 1,
        messageId: uuid(1, index),
        threadId: uuid(1, index),
        sequence: 1,
        expectsResponse: false,
        sender: {
          sessionId: session(index),
          title: largeStateSession(index % sizes.sessions).title,
          kind: "project-session",
          projectName: "Large state",
          workingDirectory: project,
        },
      },
      recipientSessionId: session(index + 1),
      admissionTurnId: uuid(2, index),
      delivered: true,
    })),
    completionInbox: Array.from({ length: sizes.completions }, (_, index) => ({
      id: uuid(3, index),
      coordinatorSessionId: session(index),
      sessionId: session(index + 1),
      title: largeStateSession((index + 1) % sizes.sessions).title,
      summary: `Result ${index}. ${"The reported outcome of the work. ".repeat(10)}`,
      reportedAt: timestamp,
      kind: "ready",
      decisions: ["review", "resolve", "next-step"],
      state: "handled",
    })),
    boardDeliveries: Array.from({ length: sizes.boardDeliveries }, (_, index) => ({
      boardId: `board-${index % 200}`,
      sequences: [index + 1],
      through: index + 1,
      recipientSessionId: session(index),
      turnId: uuid(4, index),
      status: "consumed",
    })),
    // The recipient was stopped, so this overdue batch can only wait for its user.
    coordinatorDigest: [
      {
        id: uuid(5, 0),
        coordinatorSessionId: parked,
        sessionId: session(1),
        title: "Waiting result",
        status: "completed",
        summary: "Finished while its recipient was stopped.",
        reportedAt: timestamp,
      },
    ],
    updateBatches: [{ recipientSessionId: parked, openedAt: timestamp, dueAt: timestamp }],
  };
}

/** A profile whose window state and session records match a long-used installation. */
export async function seedLargeState(
  directory: string,
  sizes: LargeStateSizes,
  options: { readonly baseUrl: string; readonly draft: string },
) {
  const project = join(directory, "project");
  const cakeHome = join(directory, "cake");
  const userData = join(directory, "user-data");
  const sessions = cakeWorkspaceSessionDirectory(project, join(cakeHome, "pi", "sessions"));
  const recovery = join(cakeHome, "state", "recovery-intents");
  await Promise.all(
    [project, userData, sessions, recovery].map((path) => mkdir(path, { recursive: true })),
  );
  const all = Array.from({ length: sizes.sessions }, (_, index) => largeStateSession(index));
  const parked = all.at(-1)!.id;
  const windowStatePath = join(userData, "window-state.json");
  const familiesPath = join(cakeHome, "state", "session-families.json");
  const visit = (index: number) => all[index % all.length]!.id;
  await Promise.all([
    writeFile(
      windowStatePath,
      `${JSON.stringify(
        {
          version: WINDOW_STATE_DOCUMENT_VERSION,
          data: store(
            {},
            {
              appShellStore: store({
                navigationVersion: 4,
                recentVisits: all.slice(0, 8).map(({ id, title }) => ({ sessionId: id, title })),
                sessionHistory: Array.from({ length: sizes.visits }, (_, index) => ({
                  kind: "project-session",
                  sessionId: visit(index),
                })),
                sessionHistoryCursor: sizes.visits - 1,
              }),
              projectWorkbenchStore: store(
                {},
                { projectOpenStore: store({ projectPath: project }) },
              ),
              projectCatalogStore: store({ projectOrder: [project] }),
              sessionRegistry: store(
                { targets: all.map(({ id }) => ({ sessionId: id, workspacePath: project })) },
                {
                  observationRetention: store({
                    materializedSessionIds: all.map(({ id }) => id),
                  }),
                  // Only the last session has unsent text.
                  sessions: all.map(({ id }) =>
                    savedSession(id, id === parked ? options.draft : ""),
                  ),
                },
              ),
              sessionLayoutStore: store({
                history: Array.from({ length: sizes.layoutVisits }, (_, index) => visit(index)),
                historyCursor: sizes.layoutVisits - 1,
              }),
            },
          ),
        },
        null,
        2,
      )}\n`,
    ),
    writeFile(
      familiesPath,
      `${JSON.stringify(
        { version: DOCUMENT_VERSION, data: largeFamilies(project, sizes, parked) },
        null,
        2,
      )}\n`,
    ),
    writeFile(
      join(recovery, recoveryRecordFileName(parked)),
      JSON.stringify({
        version: 1,
        data: {
          sessionId: parked,
          workingDirectory: project,
          sessionDirectory: sessions,
          profile: "ProjectSession",
          transcriptPersisted: true,
          inputs: [],
          state: "stopped",
        },
      }),
    ),
    writeFile(
      join(cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          ...fixtureDefaultPreset(),
          projects: [
            { path: project, name: "Large state", addedAt: timestamp, lastOpenedAt: timestamp },
          ],
        },
      }),
    ),
    writeFixtureModels(cakeHome, { baseUrl: options.baseUrl }),
  ]);
  for (let start = 0; start < all.length; start += 100)
    await Promise.all(
      all.slice(start, start + 100).map(async ({ id, title }, offset) => {
        const messages = Array.from({ length: start + offset < 20 ? 40 : 1 }, (_, turn) => ({
          type: "message",
          id: `turn-${turn}`,
          parentId: turn ? `turn-${turn - 1}` : "title",
          timestamp,
          message: {
            role: "user",
            timestamp: turn,
            content: [{ type: "text", text: `Saved message ${turn} of ${title}. ` }],
          },
        }));
        const path = join(sessions, `2026-01-01T00-00-00-000Z_${id}.jsonl`);
        await writeFile(
          path,
          [
            { type: "session", version: 3, id, timestamp, cwd: project },
            fixtureModelChange(timestamp),
            { type: "session_info", id: "title", parentId: "model", timestamp, name: title },
            ...messages,
          ]
            .map((entry) => JSON.stringify(entry))
            .join("\n") + "\n",
        );
        const modified = new Date(Date.parse(timestamp) - (start + offset) * 1000);
        await utimes(path, modified, modified);
      }),
    );
  return {
    project,
    cakeHome,
    userData,
    windowStatePath,
    familiesPath,
    parked,
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      ELECTRON_RENDERER_URL: "",
      CAKE_ELECTRON_USER_DATA: userData,
      CAKE_HOME: cakeHome,
      PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  };
}
