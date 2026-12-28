import { createRoot } from "react-dom/client";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { CakeChatSurface } from "../../src/renderer/components/cake-chat-surface";
import { applyDocumentTheme } from "../../src/renderer/lib/resolved-color-theme";
import { applyConversationUpdate } from "../../src/renderer/reducers/ConversationReducer";
import { projectRecord } from "../../tests/app/renderer/fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "../../tests/app/renderer/renderer-store-fixture";

/** The real chat over real Stores. Only what the backend would send is made up. */
const sessionId = `project-chat:${"a".repeat(64)}`;
const text = (id: string, role: string, content: string) => ({
  id,
  entryId: id,
  kind: "text",
  role,
  text: content,
  status: "complete",
});
const fixture = createRendererStoreFixture({
  projects: [projectRecord({ path: "/project", name: "Cake" })],
});
applySnapshot(fixture.models.cakeChatCatalog, {
  loaded: true,
  sessions: [{ sessionId, title: "Project Chat", projectPath: "/project" }],
});
await fixture.root.cakeChatCollectionStore.initialize();
await fixture.root.navigationStore.openCakeChat(sessionId);
applyConversationUpdate(fixture.models.cakeChatConversation(sessionId), {
  _tag: "Snapshot",
  revision: 1,
  snapshot: {
    sessionId,
    sessionFile: "/chats/project.sqlite",
    parts: [
      text("1", "user", "Which session fixes the login page?"),
      text("2", "assistant", "“Fix the login page” does. It waits in the merge queue."),
      { id: "3", kind: "tool", name: "read", input: "{}", state: "finished" },
      text("2", "assistant", "It merged a minute ago."),
      text("4", "user", "Does the rest of the chat still work?"),
      text("5", "assistant", "The last answer still shows."),
    ],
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

const dark = new URLSearchParams(location.search).get("theme") === "dark";
applyDocumentTheme(dark ? "dark" : "light");
createRoot(document.getElementById("root")!).render(
  <StoreProvider store={fixture.root}>
    <StoreProvider store={fixture.root.fullscreenSurfaceStore}>
      <div className="h-screen bg-background text-foreground">
        <CakeChatSurface />
      </div>
    </StoreProvider>
  </StoreProvider>,
);
