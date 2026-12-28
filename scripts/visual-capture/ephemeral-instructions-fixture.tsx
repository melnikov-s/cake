import { createRoot } from "react-dom/client";
import { applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import type { EphemeralInstruction } from "../../src/contracts/cake-chats/ephemeral-instructions";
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
const skill = (
  index: number,
  name: string,
  content: string,
  rest: Partial<EphemeralInstruction> = {},
): EphemeralInstruction => ({
  id: `00000000-0000-4000-8000-00000000000${index}`,
  kind: "skill",
  name,
  text: content,
  addedBy: "user",
  addedAt: Date.now(),
  ...rest,
});
const endsAt = new Date();
endsAt.setHours(18, 30, 0, 0);

const fixture = createRendererStoreFixture({
  projects: [projectRecord({ path: "/project", name: "Cake" })],
});
applySnapshot(fixture.models.cakeChatCatalog, {
  loaded: true,
  sessions: [{ sessionId, title: "Project Chat", projectPath: "/project" }],
});
await fixture.root.cakeChatCollectionStore.initialize();
await fixture.root.navigationStore.openCakeChat(sessionId);
const conversation = fixture.models.cakeChatConversation(sessionId);
applyConversationUpdate(conversation, {
  _tag: "Snapshot",
  revision: 1,
  snapshot: {
    sessionId,
    sessionFile: "/chats/project.sqlite",
    parts: [
      text("1", "user", "/plain-language How does the prompt cache work?"),
      text(
        "2",
        "assistant",
        "The model remembers the start of our chat. If the start stays the same, the next answer is faster and costs less.",
      ),
      text("3", "user", "And when it changes?"),
      text("4", "assistant", "Then the model reads everything again. That is slower, once."),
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
conversation.ephemeralInstructions = [
  skill(
    1,
    "plain-language",
    "Explain it the way you would to a friend who does not write software.\n\nUse short sentences and everyday words. Leave out code and file names.",
  ),
  skill(2, "idea-review", "Ask one question at a time.", { endsAt: endsAt.getTime() }),
  skill(3, "cake:prototype-ui", "Compare five alternatives.", { addedBy: "agent" }),
];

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
