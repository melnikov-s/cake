import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createStore, mount, applySnapshot } from "r-state-tree";
import { StoreProvider } from "r-state-tree/react";
import { afterEach, beforeEach, vi } from "vitest";
import type {
  CaptureCompletion,
  CapturePreferences,
  CaptureResult,
} from "../../../src/contracts/desktop/screen-capture-data";
import {
  TurnId,
  type ConversationSnapshot,
} from "../../../src/contracts/conversations/conversation-data";
import type { Client } from "../../../src/renderer/client/Client";
import { App } from "../../../src/renderer/components/app";
import { ScreenCaptureOverlay } from "../../../src/renderer/components/screen-capture-overlay";
import type { Microphone } from "../../../src/renderer/dictation/microphone";
import { applyConversationUpdate } from "../../../src/renderer/reducers/ConversationReducer";
import { ScreenCaptureOverlayStore } from "../../../src/renderer/stores/ScreenCaptureOverlayStore";
import { projectRecord, sessionSummary } from "./fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "./renderer-store-fixture";
import { createTestClient } from "./test-client";

export const projectChatId = `project-chat:${"a".repeat(64)}`;
export const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";

export interface CaptureSpeechFixture {
  dictation?: Partial<Client["dictation"]>;
  postProcess?: Client["workspaces"]["postProcessDictation"];
  microphone?: Microphone;
}

export function emptyConversation(sessionId: string): ConversationSnapshot {
  return {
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
  };
}
export type CaptureFixtureCompletion = CaptureCompletion & { capture?: CaptureResult };

export function renderCapture(
  startOverride?: (routing: CapturePreferences) => Promise<CaptureFixtureCompletion>,
  staged = false,
  speech: CaptureSpeechFixture = {},
) {
  let overlay: { unmount(): void } | undefined;
  let overlayStore: ScreenCaptureOverlayStore | undefined;
  const startScreenCapture = vi.fn<Client["electron"]["startScreenCapture"]>(
    startOverride
      ? async (routing) => {
          const { capture, ...completion } = await startOverride(routing);
          if (capture) await attach(capture);
          return completion;
        }
      : async (routing) => {
          const client = createTestClient({
            dictation: speech.dictation,
            workspaces: speech.postProcess && { postProcessDictation: speech.postProcess },
          });
          const completion = new Promise<CaptureCompletion>((resolve) => {
            overlayStore = mount(
              createStore(ScreenCaptureOverlayStore, {
                client: {
                  screenCaptureState: async () => ({
                    routing,
                    image: "data:image/png;base64,fixture",
                    automaticTopInset: 0,
                    width: 1200,
                    height: 800,
                    maxDimension: 1024,
                  }),
                  finishScreenCapture: async (capture, annotationColor, options) => {
                    if (capture) {
                      const { image: _image, closeUps, ...result } = capture;
                      await attach({
                        data: png,
                        ...result,
                        ...(closeUps && {
                          closeUps: closeUps.map(({ marks }) => ({ marks, data: png })),
                        }),
                      });
                    }
                    resolve({
                      annotationColor,
                      ...(options?.autoOpenNote !== undefined
                        ? { autoOpenNote: options.autoOpenNote }
                        : {}),
                      ...(options?.endBatch ? { endBatch: true } : {}),
                    });
                  },
                },
                speech: {
                  client: client.dictation,
                  postProcess: client.workspaces.postProcessDictation,
                  microphone: speech.microphone ?? {
                    open: async () => {
                      throw new Error("No microphone");
                    },
                    devices: async () => [],
                  },
                },
                renderImage: async () => "data:image/png;base64,fixture",
                renderCloseUps: async (_image, _drawings, closeUps) => [
                  { marks: closeUps.map(({ number }) => number), image: "fixture" },
                ],
                copy: async () => {},
              }),
            );
          });
          overlay = render(<ScreenCaptureOverlay store={overlayStore!} />);
          await overlayStore!.initialize();
          try {
            return await completion;
          } finally {
            overlay.unmount();
            overlay = undefined;
            overlayStore![Symbol.dispose]();
            overlayStore = undefined;
          }
        },
  );
  const respondScreenCaptureAttachment = vi.fn<
    Client["electron"]["respondScreenCaptureAttachment"]
  >(async () => {});
  async function attach(result: CaptureResult) {
    // Native finish awaits the composer's response before closing or surfacing a rejection.
    const requestId = crypto.randomUUID();
    await fixture.root.screenCaptureStore.attach({ requestId, result });
    const response = respondScreenCaptureAttachment.mock.lastCall?.[0];
    if (response?.requestId === requestId && response.error !== undefined)
      throw new Error(response.error);
  }
  const prompt = vi.fn<Client["sessionChats"]["prompt"]>(async () =>
    TurnId.make("00000000-0000-4000-8000-000000000001"),
  );
  const configureScreenCapture = vi.fn<Client["electron"]["configureScreenCapture"]>(
    async () => {},
  );
  const openSession = vi.fn<Client["projectSessions"]["open"]>(
    async ({ sessionId, workingDirectory }) => {
      applyConversationUpdate(fixture.models.projectConversation(sessionId, workingDirectory!), {
        _tag: "Snapshot",
        revision: 1,
        snapshot: emptyConversation(sessionId),
      });
    },
  );
  const menu = vi.fn<Client["electron"]["showSessionContextMenu"]>(async () => undefined);
  const projectMenu = vi.fn<Client["electron"]["showProjectContextMenu"]>(async () => undefined);
  const fixture = createRendererStoreFixture({
    projects: [
      projectRecord({ path: "/project", name: "Project" }),
      projectRecord({ path: "/other", name: "Other Project" }),
    ],
    sessions: [
      ...(!staged
        ? [sessionSummary({ sessionId: "alpha", title: "Session A", projectPath: "/project" })]
        : []),
      sessionSummary({ sessionId: "beta", title: "Session B", projectPath: "/project" }),
      sessionSummary({
        sessionId: "gamma",
        title: "Session C",
        projectPath: "/other",
        workingDirectory: "/other",
      }),
    ],
    client: {
      electron: {
        startScreenCapture,
        respondScreenCaptureAttachment,
        configureScreenCapture,
        showSessionContextMenu: menu,
        showProjectContextMenu: projectMenu,
      },
      cakeChats: {
        open: async ({ sessionId }) => {
          applyConversationUpdate(fixture.models.cakeChatConversation(sessionId), {
            _tag: "Snapshot",
            revision: 1,
            snapshot: emptyConversation(sessionId),
          });
        },
      },
      sessionChats: { prompt },
      projectSessions: { open: openSession },
      workspaces: { loadStagedSlashCommands: async () => [] },
    },
  });
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [
      {
        sessionId: projectChatId,
        title: "Project Chat",
        projectPath: "/project",
        createdAt: "2026-01-01T00:00:00Z",
        modifiedAt: "2026-01-01T00:00:00Z",
        messageCount: 0,
        resolved: false,
        unread: false,
      },
    ],
  });
  fixture.root.cakeChatCollectionStore.registry.load(projectChatId);
  applyConversationUpdate(fixture.models.cakeChatConversation(projectChatId), {
    _tag: "Snapshot",
    revision: 1,
    snapshot: emptyConversation(projectChatId),
  });
  const capture = fixture.root.screenCaptureStore;
  for (const id of ["alpha", "beta"]) {
    if (staged && id === "alpha") {
      fixture.root.sessionRegistry.pendingSessions.prepareStaged("/project", id);
      continue;
    }
    fixture.root.sessionRegistry.load(id, "/project");
    applyConversationUpdate(fixture.models.projectConversation(id, "/project"), {
      _tag: "Snapshot",
      revision: 1,
      snapshot: emptyConversation(id),
    });
  }
  const select = (id: string) => {
    fixture.root.navigationStore.selectProjectSession(id);
    fixture.root.projectWorkbenchStore.showLoadedSession(id);
    fixture.root.sessionLayoutStore.ensureSession(id);
  };
  select("alpha");
  fixture.root.sessionRegistry
    .findSession("alpha")!
    .conversationSessionStore.composerStore.draftStore.setText("Existing draft");
  fixture.root.appShellStore.recordConversationInteraction({
    kind: "project-session",
    sessionId: "alpha",
  });
  fixture.root.appShellStore.showSettings();
  fixture.root.settingsStore.selectPage("screen-capture");
  const view = render(
    <StoreProvider store={fixture.root}>
      <App />
    </StoreProvider>,
  );
  return {
    root: fixture.root,
    models: fixture.models,
    get overlayStore() {
      return overlayStore!;
    },
    capture,
    startScreenCapture,
    configureScreenCapture,
    prompt,
    menu,
    projectMenu,
    openSession,
    select,
    user: userEvent.setup(),
    [Symbol.dispose]() {
      overlay?.unmount();
      overlayStore?.[Symbol.dispose]();
      view.unmount();
      fixture[Symbol.dispose]();
    },
  };
}
/** What jsdom lacks for the app and the overlay. Call it once per test file. */
export function installCaptureDom() {
  const dom = { chatWidth: 1200 };
  beforeEach(() => {
    dom.chatWidth = 1200;
    const measure = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const rect = measure.call(this);
        return this.getAttribute("data-slot") === "side-chat-layout"
          ? { ...rect, width: dom.chatWidth }
          : rect;
      },
    );
    vi.stubGlobal("PointerEvent", MouseEvent);
    Object.defineProperty(SVGElement.prototype, "getBBox", {
      configurable: true,
      value: () => ({ x: 0, y: 0, width: 24, height: 24 }),
    });
    vi.stubGlobal("matchMedia", (query: string) => ({
      media: query,
      matches: query.includes("prefers-reduced-motion"),
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => true,
    }));
  });
  afterEach(() => {
    cleanup();
    Reflect.deleteProperty(SVGElement.prototype, "getBBox");
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
  return dom;
}
