import { applySnapshot, updateStore, type StoreSnapshot } from "r-state-tree";
import { CAKE_CHAT_SESSION_ID } from "../../../src/contracts/cake-chats/cake-chat-identity";
import type { OpusRecorder } from "../../../src/renderer/dictation/opus-recorder";
import type { Microphone } from "../../../src/renderer/dictation/microphone";
import type { SpeechPlayback } from "../../../src/renderer/speech/playback";
import type { ProjectRecord } from "../../../src/contracts/application/application-data";
import { mountRootStore } from "../../../src/renderer/bootstrap/mount-root-store";
import { RootProjection } from "../../../src/renderer/models/RootProjection";
import type { SessionSummaryFixture } from "./fixtures/catalog-fixtures";
import type { ArtifactWindowTarget } from "../../../src/contracts/artifacts/artifact-window";
import { earlierAppearance } from "../../../src/contracts/application/earlier-appearance";
import { startAppearance } from "../../../src/renderer/bootstrap/start-appearance";
import {
  createTestClient,
  testCakeAppearance,
  type TestCakeAppearance,
  type TestClientOverrides,
} from "./test-client";
import type { DesktopConnectionStore } from "../../../src/renderer/stores/DesktopConnectionStore";
import type { ConnectionStore } from "../../../src/renderer/stores/ConnectionStore";

export interface RendererStoreFixtureOptions {
  readonly client?: TestClientOverrides;
  readonly projects?: readonly ProjectRecord[];
  readonly sessions?: readonly SessionSummaryFixture[];
  readonly flushWindowState?: () => Promise<void>;
  readonly snapshot?: StoreSnapshot;
  /** Pass the one of an earlier fixture to open a window of the same Cake again. */
  readonly cakeAppearance?: TestCakeAppearance;
  readonly desktopConnection?: DesktopConnectionStore;
  readonly connection?: ConnectionStore;
  readonly microphone?: Microphone;
  /** The Store tree of the browser app instead of a desktop window. */
  readonly browserHost?: boolean;
  /** False for a browser that has no address for VS Code. */
  readonly editorAvailable?: boolean;
  /** The Store tree of a window that shows only this artifact. */
  readonly artifactPage?: ArtifactWindowTarget;
  readonly opusRecorder?: OpusRecorder;
  readonly speechPlayback?: SpeechPlayback;
}

/** Mounts the real renderer Store tree over real projection Models and controlled services. */
export function createRendererStoreFixture(options: RendererStoreFixtureOptions = {}) {
  const models = RootProjection.create();
  applySnapshot(models.projects, { projects: [...(options.projects ?? [])] });
  applySnapshot(models.sessionCatalog, {
    sessions: [...(options.sessions ?? [])],
    resolvedHasMoreByProject: {},
  });
  // The backend takes over an appearance that the snapshot of an earlier build still has.
  const cakeAppearance =
    options.cakeAppearance ?? testCakeAppearance(earlierAppearance(options.snapshot));
  const client = createTestClient({
    ...options.client,
    projectSessions: {
      lookup: async ({ sessionId }) => {
        const session = models.sessionCatalog.find(sessionId);
        if (!session) throw new Error(`Cake could not find Project Session ${sessionId}`);
        return session;
      },
      ...options.client?.projectSessions,
    },
    // The real Root Store starts its selected chat independently of passive catalog tests.
    cakeChats: {
      open: async () => {},
      lookup: async ({ sessionId }) => {
        const existing = models.cakeChatCatalog.sessions.find(
          (item) => item.sessionId === sessionId,
        );
        if (existing) return existing;
        if (sessionId !== CAKE_CHAT_SESSION_ID) throw new Error("Chat is not registered");
        return {
          sessionId,
          title: "Cake Chat",
          createdAt: "2026-01-01T00:00:00Z",
          modifiedAt: "2026-01-01T00:00:00Z",
          messageCount: 0,
          unstarted: true,
          resolved: false,
          unread: false,
          running: false,
        };
      },
      ...options.client?.cakeChats,
    },
    application: { ...cakeAppearance.application, ...options.client?.application },
    // Who else has voice mode matters only to workflows with two devices.
    voiceMode: { hold: () => () => {}, report: async () => {}, ...options.client?.voiceMode },
    // Most UI workflows use a static to-do authority; reconciliation is exercised separately.
    projectTodos: { reconcile: async () => {}, ...options.client?.projectTodos },
    // Resource disposal is incidental in workflows that do not inspect publication lifetimes.
    inlineWidgets: { release: async () => {}, ...options.client?.inlineWidgets },
    nonChatModels: { list: async () => [], ...options.client?.nonChatModels },
    piSettings: { extensions: async () => [], ...options.client?.piSettings },
  });
  const root = mountRootStore(
    client,
    options.snapshot ?? { state: {}, children: {} },
    options.flushWindowState ?? (async () => undefined),
    models,
    options.desktopConnection,
    options.connection,
    options.browserHost,
    undefined,
    options.artifactPage,
    options.editorAvailable,
  );

  // Starting appearance creates the settings and dictation stores. Dictation wraps its
  // microphone at construction, so install the fixture's media services first.
  updateStore(root, {
    microphone: options.microphone,
    opusRecorder: options.opusRecorder,
    speechPlayback: options.speechPlayback,
  });
  startAppearance(root, options.snapshot, cakeAppearance.current());
  return {
    client,
    cakeAppearance,
    models,
    root,
    [Symbol.dispose]() {
      root[Symbol.dispose]();
      models[Symbol.dispose]();
    },
  };
}

/**
 * The renderer unmounts React before disposing its Root Store (`main.ts` pagehide), so mounted
 * observers never read a disposed tree. Declare `using view = unmountOnDispose(render(...))`
 * after the store fixture to keep that order: `using` disposes in reverse declaration order.
 */
export function unmountOnDispose<View extends { unmount(): void }>(view: View): View & Disposable {
  return Object.assign(view, { [Symbol.dispose]: () => view.unmount() });
}
