import { StoreProvider } from "r-state-tree/react";
import { act, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { defaultApplicationState } from "../../../src/contracts/application/application-data";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import type {
  ConversationEvent,
  ConversationSnapshot,
  TurnId,
} from "../../../src/contracts/conversations/conversation-data";
import type { UiPart } from "../../../src/contracts/conversations/session-contract";
import { Chat } from "../../../src/renderer/components/chat";
import {
  applyConversationUpdate,
  unloadConversationProjection,
} from "../../../src/renderer/reducers/ConversationReducer";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import type { TestClientOverrides } from "./test-client";

export type ConversationSessionProfile = "project" | "cake-chat" | "project-chat";
export const originalUserPart: UiPart = {
  id: "user-part",
  entryId: "user-entry",
  kind: "text",
  role: "user",
  text: "Original prompt",
  status: "complete",
};
export const workingAssistantPart: UiPart = {
  id: "assistant-part",
  entryId: "assistant-entry",
  kind: "text",
  role: "assistant",
  text: "Working on the prompt",
  status: "streaming",
};
export function queuedUserPart(text: string, turnId?: TurnId): UiPart {
  return {
    id: "queued-part",
    kind: "text",
    role: "user",
    text,
    status: "complete",
    deliveryState: "queued",
    queuedInput: {
      itemId: "20000000-0000-4000-8000-000000000001",
      ...(turnId !== undefined ? { turnId } : null),
      text,
      attachments: [],
      renderUserMessageAsMarkdown: false,
    },
  };
}

export function renderConversationSession(
  profile: ConversationSessionProfile,
  client: TestClientOverrides,
  parts: UiPart[] = [originalUserPart, workingAssistantPart],
  initialUpdate: "Snapshot" | "Preview" | "Unobserved" = "Snapshot",
) {
  const sessionId =
    profile === "project"
      ? "conversation-session"
      : profile === "project-chat"
        ? `project-chat:${"a".repeat(64)}`
        : CAKE_CHAT_SESSION_ID;
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project", name: "Project" })],
    sessions: profile === "project" ? [sessionSummary({ sessionId, projectPath: "/project" })] : [],
    client,
  });
  const session =
    profile === "project"
      ? fixture.root.sessionRegistry.load(sessionId, "/project")
      : fixture.root.cakeChatCollectionStore.registry.load(sessionId);
  const model = session.model;
  let revision = 0;
  let snapshot: ConversationSnapshot = {
    sessionId,
    sessionFile: `/sessions/${sessionId}.jsonl`,
    parts,
    models: [],
    ...(initialUpdate !== "Preview"
      ? { model: { provider: "openai", id: "gpt-4.1", name: "GPT-4.1" } }
      : {}),
    thinkingLevel: "off",
    availableThinkingLevels: ["off"],
    streaming: initialUpdate === "Snapshot",
    diagnostics: [],
    commands: [],
    compatibility: { resources: [], diagnostics: [] },
    extensionUi: { statuses: [] },
    tree: [],
  };
  const publish = (
    changes: Partial<ConversationSnapshot>,
    tag: "Snapshot" | "Preview" = "Snapshot",
  ) => {
    snapshot = { ...snapshot, ...changes };
    applyConversationUpdate(model, { _tag: tag, revision: ++revision, snapshot });
  };
  publish({}, initialUpdate === "Unobserved" ? "Snapshot" : initialUpdate);
  if (initialUpdate === "Unobserved") unloadConversationProjection(model);
  if (profile === "project") {
    fixture.root.navigationStore.selectProjectSession(sessionId);
    fixture.root.projectWorkbenchStore.showLoadedSession(sessionId);
  } else fixture.root.navigationStore.selectCakeChat(sessionId);
  // jsdom cannot settle the initial bottom alignment. Begin at the top so the
  // real latest-prompt action mounts; native scrolling is not under test.
  session.conversationSessionStore.chatStore.transcriptInteraction.setTranscriptScrollPosition({
    kind: "top",
  });
  const chat = (
    <StoreProvider store={fixture.root}>
      // Deterministic virtual-list dimensions let jsdom mount the real transcript controls; // this
      does not replace the Chat implementation or claim native geometry/focus proof.
      <>
        <Chat
          store={session.conversationSessionStore.chatStore}
          embedded
          composerFocusEnabled={false}
        />
      </>
    </StoreProvider>
  );
  let view = render(chat);
  const event = (event: ConversationEvent) => {
    act(() => applyConversationUpdate(model, { _tag: "Event", revision: ++revision, event }));
  };
  return {
    sessionId,
    enablePostProcessing() {
      act(() =>
        fixture.root.settingsStore.applyApplicationState(1, {
          ...defaultApplicationState(),
          postProcessPromptsOnSend: true,
        }),
      );
    },
    composer: session.conversationSessionStore.composerStore,
    inputLabel:
      profile === "project"
        ? "Message"
        : profile === "project-chat"
          ? "Message Project Chat"
          : "Message Cake Chat",
    user: userEvent.setup(),
    publish(changes: Partial<ConversationSnapshot>) {
      act(() => publish(changes));
    },
    event,
    incoming(parts: UiPart[]) {
      event({ _tag: "IncomingUpdated", sessionId, parts });
    },
    failObservation(message: string) {
      act(() => {
        model.historyOnly = true;
        model.observationError = message;
      });
    },
    /** Another chat takes the screen, and this one stays loaded. */
    leave: () => view.unmount(),
    showAgain: () => void (view = render(chat)),
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}
