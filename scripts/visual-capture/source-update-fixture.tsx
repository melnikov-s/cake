import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { createRoot } from "react-dom/client";
import type { SourceUpdateStatus } from "../../src/contracts/application/source-update";
import { App } from "../../src/renderer/components/app";
import { applyDocumentTheme } from "../../src/renderer/lib/resolved-color-theme";
import { applyConversationUpdate } from "../../src/renderer/reducers/ConversationReducer";
import { projectRecord, sessionSummary } from "../../tests/app/renderer/fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "../../tests/app/renderer/renderer-store-fixture";

/** The real app over real Stores. Only what the backend would send is made up. */
const path = "/project";
const sessionId = "passkey";
const query = new URLSearchParams(location.search);
const state = query.get("state")!;
const browserHost = query.has("browser");

const updates: Record<string, SourceUpdateStatus> = {
  updating: { status: "updating", step: "build", startedAt: Date.now() - 40_000 },
  failed: {
    status: "failed",
    message: "The new version could not be built.",
    details: "Could not resolve ./missing",
  },
};

const summary = sessionSummary({
  sessionId,
  title: "Sign in with a passkey",
  projectPath: path,
});
const fixture = createRendererStoreFixture({
  browserHost,
  projects: [projectRecord({ path, name: "Cake" }), projectRecord({ path: "/docs", name: "Docs" })],
  sessions: [summary],
  client: {
    projectSessions: { open: async () => undefined },
    artifacts: {
      catalog: async ({ offset = 0, limit = 50 }) => ({
        offset,
        limit,
        items: [],
        total: 0,
        hasMore: false,
      }),
    },
  },
});
const { root, models } = fixture;
root.sessionRegistry.load(sessionId, summary.workingDirectory);
applyConversationUpdate(models.projectConversation(sessionId, summary.workingDirectory), {
  _tag: "Snapshot",
  revision: 1,
  snapshot: {
    sessionId,
    sessionFile: `/sessions/${sessionId}.jsonl`,
    parts: [],
    models: [],
    thinkingLevel: "off",
    availableThinkingLevels: ["off"],
    streaming: false,
    diagnostics: [],
    commands: [],
    compatibility: { resources: [], diagnostics: [] },
    extensionUi: { statuses: [] },
    tree: [],
  },
});
applySnapshot(models.cakeChatCatalog, { loaded: true, sessions: [] });
root.navigationStore.selectProjectSession(sessionId);
root.projectWorkbenchStore.showLoadedSession(sessionId);
root.sessionLayoutStore.ensureSession(sessionId);

if (browserHost) document.documentElement.dataset.host = "browser";
const theme = query.get("theme") === "dark" ? "dark" : "light";
// The app applies the theme of its own settings once it renders.
root.settingsStore.appearance.setTheme(theme);
applyDocumentTheme(theme);
if (state === "workspace-closed" || browserHost) root.workspaceNavigatorStore.close();
else root.workspaceNavigatorStore.show("sessions");
root.sourceUpdateStore.apply({
  update: updates[state] ?? { status: "available", commits: 3 },
  work: { sessions: 0, backgroundCommands: 0 },
});
createRoot(document.getElementById("root")!).render(
  <StoreProvider store={root}>
    <App browserMode={browserHost} />
  </StoreProvider>,
);
