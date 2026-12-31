import { act, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StoreProvider } from "r-state-tree/react";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import type { ConversationSnapshot } from "../../../src/contracts/conversations/conversation-data";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { Chat } from "../../../src/renderer/components/chat";
import { MarkdownLinkProvider } from "../../../src/renderer/components/ai-elements/markdown";
import { ProjectPaneHeader } from "../../../src/renderer/components/project-pane-header";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import type { TestClientOverrides } from "./test-client";

export const chatSessionId = "chat-surface";
export const changedFile: UiPart = {
  id: "write-one",
  kind: "tool",
  name: "write",
  filePath: "src/one.ts",
  input: JSON.stringify({ path: "src/one.ts", content: "export const one = 1;" }),
  state: "success",
};

export function renderChatSurface(
  options: {
    parts?: UiPart[];
    snapshot?: Partial<ConversationSnapshot>;
    client?: TestClientOverrides;
    composerFocusEnabled?: boolean;
    postProcessOnSend?: boolean;
    canReplyToMessage?: boolean;
    openArtifact?(reference: string): void;
  } = {},
) {
  const fixture = createRendererStoreFixture({
    client: options.client,
    projects: [projectRecord({ path: "/project", name: "Project" })],
    sessions: [sessionSummary({ sessionId: chatSessionId, projectPath: "/project" })],
  });
  if (options.postProcessOnSend)
    fixture.root.settingsStore.applyApplicationState(1, {
      ...defaultApplicationState(),
      postProcessPromptsOnSend: true,
    });
  const session = fixture.root.sessionRegistry.load(chatSessionId, "/project");
  fixture.root.navigationStore.selectProjectSession(chatSessionId);
  fixture.root.projectWorkbenchStore.showLoadedSession(chatSessionId);
  let snapshot: ConversationSnapshot = {
    sessionId: chatSessionId,
    sessionFile: "/project/chat-surface.jsonl",
    parts: options.parts ?? [],
    models: [],
    thinkingLevel: "off",
    availableThinkingLevels: ["off"],
    streaming: false,
    diagnostics: [],
    commands: [],
    compatibility: { resources: [], diagnostics: [] },
    extensionUi: { statuses: [] },
    tree: [],
    ...options.snapshot,
  };
  let revision = 1;
  applyConversationUpdate(session.model, { _tag: "Snapshot", revision, snapshot });
  const chat = session.conversationSessionStore.chatStore;
  // Content proof only; native initial bottom alignment is covered in Electron.
  chat.transcriptInteraction.setTranscriptScrollPosition({ kind: "top" });
  const { openArtifact } = options;
  const surface = (
    <Chat
      store={chat}
      compact
      composerFocusEnabled={options.composerFocusEnabled ?? false}
      transcriptBehavior={{ canReplyToMessage: options.canReplyToMessage }}
    />
  );
  const view = render(
    <StoreProvider store={fixture.root}>
      <StoreProvider store={fixture.root.fullscreenSurfaceStore}>
        <>
          <ProjectPaneHeader session={session} />
          {openArtifact ? (
            <MarkdownLinkProvider
              actions={{ openArtifact, openExternalUrl() {}, openSession() {} }}
            >
              {surface}
            </MarkdownLinkProvider>
          ) : (
            surface
          )}
        </>
      </StoreProvider>
    </StoreProvider>,
  );
  return {
    user: userEvent.setup(),
    chat,
    root: fixture.root,
    models: fixture.models,
    publish(
      parts: UiPart[],
      streaming = false,
      queuePaused = false,
      changes: Partial<ConversationSnapshot> = {},
    ) {
      act(() => {
        snapshot = { ...snapshot, parts, streaming, queuePaused, ...changes };
        applyConversationUpdate(session.model, {
          _tag: "Snapshot",
          revision: ++revision,
          snapshot,
        });
      });
    },
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}
