/** @vitest-environment jsdom */
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { Effect, Queue, Stream } from "effect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { applicationEventSchema } from "../../../src/contracts/application/cake-rpc-contract";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import type { Client } from "../../../src/renderer/client/Client";
import { observeApplicationEvents } from "../../../src/renderer/observers/application-events";
import { quietFreezes, quietNetwork } from "../helpers/resourceUseTestLayer";
import { observerClient, observerRuntime } from "./observers/observer-test-runtime";
import { renderRootAppWorkflow } from "./root-app-workflow-fixture";

const incident = {
  id: "incident-1",
  at: "2026-12-30T10:00:00.000Z",
  resource: "freezes",
  title: "Cake froze",
  message: "Cake did not respond for 12 seconds.",
} as const;
const prompt = 'Find the cause.\n\n```json\n{"seconds":12}\n```';
const projectChat = `project-chat:${"b".repeat(64)}`;

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** The whole app with one recorded problem, on a project's session. */
function renderApp(projectPath: string | null) {
  const readResourceIncident = vi.fn<Client["application"]["readResourceIncident"]>(async () => ({
    ...incident,
    projectPath,
    prompt,
  }));
  const send = vi.fn();
  const fixture = renderRootAppWorkflow({
    application: {
      readResourceIncident,
      readResourceUse: async () => ({
        memory: null,
        cpu: null,
        network: quietNetwork,
        helpers: null,
        freezes: quietFreezes,
        incidents: [incident],
        diskWrites: {
          countedSince: null,
          lastHour: { bytes: 0, systemBytes: null, countedBytes: 0, files: [] },
          lastDay: { bytes: 0, systemBytes: null, countedBytes: 0, files: [] },
          limits: { fileBytesPerDay: 1, totalBytesPerDay: 1 },
          warning: null,
        },
      }),
    },
    electron: { showNotification: async () => undefined },
    cakeChats: { start: send },
    projectSessions: { start: send },
    sessionChats: { prompt: send, steer: send, followUp: send },
  });
  const events = Effect.runSync(Queue.unbounded<typeof applicationEventSchema.Type>());
  const runtime = observerRuntime(
    observerClient({ events: { application: () => Stream.fromQueue(events) } }),
  );
  const stop = observeApplicationEvents(runtime, fixture.root);
  const chat = (sessionId: string) => fixture.root.cakeChatCollectionStore.registry.load(sessionId);
  return {
    ...fixture,
    readResourceIncident,
    send,
    chat,
    draft: (sessionId: string) => chat(sessionId).conversationSessionStore.composerStore.draftStore,
    alert: () =>
      act(async () => {
        Queue.offerUnsafe(events, {
          type: "notification",
          tone: "warning",
          title: incident.title,
          message: incident.message,
          resourceIncidentId: incident.id,
        });
        await Effect.runPromise(Queue.take(runtime.consumed));
        await vi.advanceTimersByTimeAsync(3_000);
      }),
    openSettings: () =>
      act(async () => {
        fixture.root.settingsStore.selectPage("resources");
        fixture.root.navigationStore.showSettings();
      }),
    [Symbol.dispose]() {
      stop();
      fixture[Symbol.dispose]();
    },
  };
}

const field = (name: string) => screen.findByRole<HTMLTextAreaElement>("combobox", { name });

it("adds the evidence of an alert to the source project's chat, below its draft, and sends nothing", async () => {
  using app = renderApp("/beta");
  const draft = app.draft(projectChat);
  act(() => {
    draft.setText("Look at the startup too.");
    draft.addPastedText("a pasted log");
    app.chat(projectChat).todos.focusedItemIds = ["00000000-0000-4000-8000-000000000001"];
  });
  await app.alert();
  await app.user.click(await screen.findByRole("button", { name: "Investigate" }));

  const message = await field("Message Project Chat");
  expect(app.root.appShellStore.activeConversation?.sessionId).toBe(projectChat);
  expect(app.readResourceIncident).toHaveBeenCalledWith({ id: incident.id }, expect.anything());
  expect(message.value).toBe(`Look at the startup too.\n\n${prompt}`);
  expect(draft.attachments).toEqual([expect.objectContaining({ text: "a pasted log" })]);
  // Otherwise the message would go to the to-do that was open there.
  expect(app.chat(projectChat).todos.focusedItemIds).toEqual([]);
  expect(app.root.newSessionStore.open).toBe(false);
  expect(app.draft(CAKE_CHAT_SESSION_ID).text).toBe("");
  expect(app.send).not.toHaveBeenCalled();
});

it("opens Cake Chat from Settings without a source project, and adds the evidence only once", async () => {
  using app = renderApp(null);
  act(() => app.draft(CAKE_CHAT_SESSION_ID).setText("Unsent"));
  for (let visit = 0; visit < 2; visit++) {
    await app.openSettings();
    await app.user.click(await screen.findByRole("button", { name: "Investigate" }));
    const message = await field("Message Cake Chat");
    expect(app.root.appShellStore.activeConversation?.sessionId).toBe(CAKE_CHAT_SESSION_ID);
    expect(message.value).toBe(`Unsent\n\n${prompt}`);
  }
  expect(app.root.newSessionStore.open).toBe(false);
  expect(app.send).not.toHaveBeenCalled();
});

it("stays in Settings and says why when the problem is no longer recorded", async () => {
  using app = renderApp("/beta");
  app.readResourceIncident.mockRejectedValueOnce(new Error("This problem is no longer recorded."));
  await app.openSettings();
  await app.user.click(await screen.findByRole("button", { name: "Investigate" }));
  await waitFor(() =>
    expect(app.root.toastStore.toasts.at(-1)?.message).toContain("no longer recorded"),
  );
  expect(app.root.appShellStore.applicationSurface).toBe("settings");
  expect(app.draft(projectChat).text).toBe("");
});
