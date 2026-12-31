import { createRoot } from "react-dom/client";
import type { ConversationSnapshot } from "../../src/contracts/conversations/conversation-data";
import type { UiPart } from "../../src/contracts/conversations/session-contract";
import { RendererRoot } from "../../src/renderer/components/renderer-root";
import { applyDocumentTheme } from "../../src/renderer/lib/resolved-color-theme";
import { applyConversationSnapshot } from "../../src/renderer/reducers/ConversationReducer";
import { projectRecord, sessionSummary } from "../../tests/app/renderer/fixtures/catalog-fixtures";
import { queuePart } from "../../tests/app/renderer/prompt-queue-workflow-fixture";
import { createRendererStoreFixture } from "../../tests/app/renderer/renderer-store-fixture";

/** The whole app over real Stores. Only the session, its messages and its answers are made up. */
const query = new URLSearchParams(location.search);
const phone = query.has("phone");
if (phone) document.documentElement.dataset.host = "browser";
const path = "/project";
const id = "working";
const text = (key: string, role: "user" | "assistant", content: string): UiPart => ({
  id: key,
  entryId: key,
  kind: "text",
  role,
  text: content,
  status: "complete",
});
const waiting: Record<string, UiPart[]> = {
  own: [
    queuePart(1, "Then update the release notes."),
    queuePart(2, "Also check the layout on a phone."),
  ],
  incoming: [queuePart(3, "The API review is done.", { agent: true })],
};
let snapshot: ConversationSnapshot = {
  sessionId: id,
  sessionFile: `/sessions/${id}.jsonl`,
  parts: [
    text("1", "user", "Move the undo history into the composer and run its tests."),
    text("2", "assistant", "The history is in the composer now. I'm running its tests."),
    {
      id: "3",
      kind: "tool",
      name: "bash",
      input: JSON.stringify({ command: "pnpm test tests/composer" }),
      state: "running",
    },
    ...(waiting[query.get("queue") ?? ""] ?? []),
  ],
  models: [],
  thinkingLevel: "off",
  availableThinkingLevels: ["off"],
  streaming: true,
  stopsAfterStep: false,
  queuePaused: false,
  diagnostics: [],
  commands: [],
  compatibility: { resources: [], diagnostics: [] },
  extensionUi: { statuses: [] },
  tree: [],
};
const update = (changes: Partial<ConversationSnapshot>) => {
  snapshot = { ...snapshot, ...changes };
  applyConversationSnapshot(session.model, snapshot);
};
const fixture = createRendererStoreFixture({
  browserHost: phone,
  projects: [projectRecord({ path, name: "Cake" })],
  sessions: [
    sessionSummary({
      sessionId: id,
      title: "Undo dictation as one edit",
      projectPath: path,
      running: true,
      workingStartedAt: Date.now() - 180_000,
    }),
  ],
  client: {
    projectSessions: { open: async () => undefined },
    sessionChats: {
      stopAfterStep: async ({ stop }) => update({ stopsAfterStep: stop }),
      setQueuePaused: async ({ paused }) => update({ queuePaused: paused }),
    },
  },
});
const session = fixture.root.sessionRegistry.load(id, path);
applyConversationSnapshot(session.model, snapshot);
fixture.root.navigationStore.selectProjectSession(id);
fixture.root.projectWorkbenchStore.showLoadedSession(id);
fixture.root.sessionLayoutStore.showSession(id);
fixture.root.workspaceNavigatorStore.close();

const theme = query.get("theme") === "dark" ? "dark" : "light";
fixture.root.settingsStore.appearance.setTheme(theme);
applyDocumentTheme(theme);
const nothing = () => {};
createRoot(document.getElementById("root")!).render(
  <RendererRoot
    rootStore={fixture.root}
    openExternalUrl={nothing}
    openSession={nothing}
    openSubagent={nothing}
    openTodo={nothing}
  />,
);
