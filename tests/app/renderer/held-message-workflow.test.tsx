/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createStore, mount } from "r-state-tree";
import { afterEach, expect, it, vi } from "vitest";
import { TurnId } from "../../../src/contracts/conversations/conversation-data";
import type { WorktreeRecord } from "../../../src/contracts/worktrees/managed-worktree-data";
import type { Client } from "../../../src/renderer/client/Client";
import { Chat } from "../../../src/renderer/components/chat";
import type { MessageOperation } from "../../../src/renderer/persistence/outbox-storage";
import {
  MessageOutboxStore,
  type OutgoingMessage,
} from "../../../src/renderer/stores/MessageOutboxStore";
import { browserStorage } from "../../helpers/browserStorage";
import { hostConnection } from "../../helpers/hostConnection";
import { renderConversationSession } from "./conversation-session-workflow-fixture";
import { projectRecord } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";

const never = () => new Promise<never>(() => undefined);
afterEach(cleanup);

/** One page of a browser. The next page starts with what this one left in its storage. */
function openPage(browser = browserStorage()) {
  const sent: OutgoingMessage[] = [];
  const outbox = mount(
    createStore(MessageOutboxStore, {
      connection: hostConnection(),
      storage: browser.storage,
      send: async (id, message) => {
        sent.push(message);
        return TurnId.make(id);
      },
      check: async () => "unknown",
      withdraw: async () => "withdrawn",
      connectionLost: () => false,
    }),
  );
  const deliver =
    (operation: MessageOperation) =>
    async (
      input: OutgoingMessage["input"] & { sessionId: string },
      options?: { readonly signal?: AbortSignal },
    ) => {
      const message = { operation, sessionId: input.sessionId, input };
      return TurnId.make(String(await outbox.deliver(message, options?.signal)));
    };
  const client = {
    outbox,
    sessionChats: {
      prompt: deliver("sessionChats.prompt"),
      editMessage: deliver("sessionChats.editMessage"),
    },
    projectSessions: { start: deliver("projectSessions.start") },
  };
  return {
    outbox,
    sent,
    client,
    reload: () => {
      outbox[Symbol.dispose]();
      return openPage(browser);
    },
  };
}
const sendText = async (
  fixture: Pick<ReturnType<typeof renderConversationSession>, "inputLabel" | "user">,
  text: string,
) => {
  const input = screen.getByRole<HTMLTextAreaElement>("combobox", { name: fixture.inputLabel });
  await fixture.user.type(input, text);
  await fixture.user.click(screen.getByRole("button", { name: "Send" }));
  expect(input.value).toBe("");
};

it("sends the text as written when the page closes while a prompt is cleaned up", async () => {
  const page = openPage();
  using fixture = renderConversationSession(
    "project",
    { ...page.client, workspaces: { postProcessPrompt: never } },
    [],
    "Preview",
  );
  fixture.enablePostProcessing();
  await sendText(fixture, "first words");
  await sendText(fixture, "second words");
  expect(page.sent).toEqual([]);
  const { sent } = page.reload();
  await waitFor(() =>
    expect(sent.map(({ input }) => input.text)).toEqual(["first words", "second words"]),
  );
});

it("sends a message when its chat is closed while a prompt is cleaned up", async () => {
  const page = openPage();
  const fixture = renderConversationSession(
    "project",
    { ...page.client, workspaces: { postProcessPrompt: never } },
    [],
    "Preview",
  );
  fixture.enablePostProcessing();
  await sendText(fixture, "written words");
  fixture[Symbol.dispose]();
  await waitFor(() => expect(page.sent.map(({ input }) => input.text)).toEqual(["written words"]));
});

it("sends a message when the page closes while its session is loading", async () => {
  const page = openPage();
  using fixture = renderConversationSession("project", page.client, [], "Unobserved");
  await sendText(fixture, "early words");
  expect(page.sent).toEqual([]);
  const { sent } = page.reload();
  await waitFor(() => expect(sent.map(({ input }) => input.text)).toEqual(["early words"]));
});

it("sends an edit when the page closes while its session is loading", async () => {
  const page = openPage();
  using fixture = renderConversationSession("project", page.client, [], "Unobserved");
  const { deliveryStore } = fixture.composer;
  void deliveryStore.sendEdit("entry", "edited words", [], false);
  expect(page.sent).toEqual([]);
  const { sent } = page.reload();
  await waitFor(() =>
    expect(sent).toMatchObject([
      { operation: "sessionChats.editMessage", input: { entryId: "entry", text: "edited words" } },
    ]),
  );
});

it("does not send a message later that was cancelled while its session was loading", async () => {
  const page = openPage();
  using fixture = renderConversationSession("project", page.client, [], "Unobserved");
  await sendText(fixture, "cancelled words");
  const { deliveryStore, draftStore } = fixture.composer;
  await act(() => deliveryStore.takeBack(deliveryStore.activeOperations[0]!));
  expect(draftStore.text).toBe("cancelled words");
  fixture.publish({ streaming: false });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(page.sent).toEqual([]);
  expect(page.outbox.waiting).toBe(0);
});

/** A session that nobody has written to yet, and that gets a new worktree. */
function renderNewSession(
  page: ReturnType<typeof openPage>,
  create: Client["managedWorktrees"]["create"],
) {
  const fixture = createRendererStoreFixture({
    projects: [projectRecord({ path: "/project", name: "Project" })],
    client: {
      ...page.client,
      managedWorktrees: { create },
      workspaces: {
        generateSessionTitle: async () => undefined,
        loadStagedSlashCommands: async () => [],
      },
    },
  });
  const { sessionId, conversationSessionStore } =
    fixture.root.sessionRegistry.pendingSessions.prepareStaged("/project", "new-session");
  fixture.root.navigationStore.selectProjectSession(sessionId);
  fixture.root.projectWorkbenchStore.showLoadedSession(sessionId);
  fixture.root.projectSessionCreationStore.configureDraftActivation(sessionId, { kind: "new" });
  const view = render(
    <Chat store={conversationSessionStore.chatStore} composerFocusEnabled={false} />,
  );
  return {
    inputLabel: "Message",
    user: userEvent.setup(),
    draft: conversationSessionStore.composerStore.draftStore,
    [Symbol.dispose]() {
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}

it("gives back a first message when the page closes while its worktree is created", async () => {
  const page = openPage();
  const create = vi.fn(never);
  using fixture = renderNewSession(page, create);
  await sendText(fixture, "new work");
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  const next = page.reload();
  expect(next.outbox.returned).toMatchObject([
    { text: "new work", refusal: "The page was closed before this message could be sent." },
  ]);
  expect(next.sent).toEqual([]);
});

it("sends two messages in order that waited for the same new worktree", async () => {
  const page = openPage();
  let created!: (record: WorktreeRecord) => void;
  const create = vi.fn(() => new Promise<WorktreeRecord>((resolve) => (created = resolve)));
  using fixture = renderNewSession(page, create);
  await sendText(fixture, "first work");
  await sendText(fixture, "second work");
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  await act(async () =>
    created({
      projectPath: "/project",
      worktreePath: "/worktrees/new",
      branch: "agent/new",
      baseBranch: "main",
      state: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
    }),
  );
  const start = (text: string) => ({
    operation: "projectSessions.start",
    input: { text, workingDirectory: "/worktrees/new" },
  });
  await waitFor(() => expect(page.sent).toMatchObject([start("first work"), start("second work")]));
  expect(create).toHaveBeenCalledOnce();
  expect(fixture.draft.text).toBe("");
});
