import { createElement } from "react";
import type { Root } from "react-dom/client";
import { Schema } from "effect";
import {
  createStore,
  mount,
  effect as reactiveEffect,
  untracked,
  type StoreSnapshot,
} from "r-state-tree";
import { cakeBuildId } from "../../ipc/protocol/BackendConnectionRpc";
import type { Client } from "../client/Client";
import { makeClient } from "../client/ClientLive";
import { DesktopConnectionScreen } from "../components/desktop-connection-screen";
import { RendererRoot } from "../components/renderer-root";
import { StartupTimingProbe } from "../components/startup-timing-probe";
import { rendererStartupTiming } from "../lib/startup-timing";
import { RootProjection } from "../models/RootProjection";
import {
  observeAgentAvailability,
  observeSourceUpdate,
  observeApplicationState,
  observeEvents,
  observeModels,
  observeVsCodeState,
} from "../observers";
import { observeDesktopSharing } from "../observers/desktop-sharing";
import { observeDictation } from "../observers/dictation";
import { observeSavedDrafts } from "../observers/saved-drafts";
import { observeSignedInBrowsers } from "../observers/signed-in-browsers";
import { observeSpeechOutput } from "../observers/speech-output";
import { migrateSavedDrafts } from "../persistence/migrate-saved-drafts";
import { storeSnapshotSchema } from "../persistence/StoreSnapshot";
import { WindowStatePersistence } from "../persistence/WindowStatePersistence";
import { makeRemoteRuntime, makeRuntime, type Runtime } from "../runtime";
import { DesktopConnectionStore } from "../stores/DesktopConnectionStore";
import { mountRootStore } from "./mount-root-store";
import { startCakeChatOverlay } from "./start-cake-chat-overlay";

interface PersistenceRef {
  current?: WindowStatePersistence;
}

/**
 * Opens Cake in the current document and closes it again on `pagehide`. `main.ts` is only the
 * browser entry around this, so tests/full-app can open the same window in jsdom.
 */
export async function startDesktop(
  bridge: NonNullable<typeof window.cake>,
  root: Root,
  overlay: boolean,
) {
  const initialRuntime = makeRuntime(bridge.rpc);
  const host = await makeClient(initialRuntime).desktopHost.current();
  let runtime: Runtime = initialRuntime;
  let client: Client;
  let started = false;
  const connection = mount(
    createStore(DesktopConnectionStore, {
      host,
      client: () => client,
      connect: async () => {
        await client.backendConnection.connect(
          { buildId: cakeBuildId },
          { signal: AbortSignal.timeout(10_000) },
        );
        connection.connectionChanged(true);
        if (!started) {
          started = true;
          await mountDesktop(root, runtime, client, connection, overlay);
        }
      },
    }),
  );
  if (import.meta.hot && !import.meta.env.SSR && import.meta.env.MODE !== "test")
    void import("../dev/inspector").then(({ registerRoot }) =>
      registerRoot("DesktopConnection", connection, connection.signal),
    );
  if (host.kind === "remote") {
    await initialRuntime.dispose();
    runtime = makeRemoteRuntime(bridge.rpc, host.url, (connected) => {
      connection.connectionChanged(false);
      if (connected && started)
        void client.backendConnection
          .connect({ buildId: cakeBuildId }, { signal: AbortSignal.timeout(10_000) })
          .then(() => connection.connectionChanged(true))
          .catch((error: unknown) => {
            connection.error = error instanceof Error ? error.message : String(error);
          });
    });
    client = makeClient(runtime, {
      kind: "remote",
      connection,
    });
    root.render(createElement(DesktopConnectionScreen, { connection }));
    void connection.retry();
  } else {
    client = makeClient(runtime);
    await mountDesktop(root, runtime, client, connection, overlay);
  }
  window.addEventListener(
    "pagehide",
    () => {
      connection[Symbol.dispose]();
      void runtime.dispose();
    },
    { once: true },
  );
}

/**
 * Mounts a desktop window. The drop-down Cake Chat overlay mounts the same Root Store against the
 * same backend, so it shows the live shared conversation; it reads the main window's snapshot for
 * preferences such as theme but never writes window state, migrates drafts, or registers shortcuts.
 */
async function mountDesktop(
  root: Root,
  runtime: Runtime,
  client: Client,
  connection: DesktopConnectionStore,
  overlay: boolean,
) {
  const projection = RootProjection.create();
  let hydrationError: unknown;
  let savedDraftsReady = false;
  let windowStateReady = false;
  rendererStartupTiming("window-state-load-start");
  const loadedWindow = await client.windowState.load().catch((error: unknown) => {
    hydrationError = error;
    return undefined;
  });
  rendererStartupTiming("window-state-load-end");
  let snapshot: StoreSnapshot = { state: {}, children: {} };
  if (loadedWindow !== undefined)
    try {
      // Missing storage returns a valid empty snapshot. A failed load/decode must not
      // authorize migration writes or replacement of a recoverable document with defaults.
      snapshot = Schema.decodeUnknownSync(storeSnapshotSchema)(loadedWindow);
      if (!overlay) {
        const migratedWindow = await migrateSavedDrafts(client, loadedWindow);
        snapshot = Schema.decodeUnknownSync(storeSnapshotSchema)(migratedWindow);
        savedDraftsReady = true;
      }
      windowStateReady = true;
    } catch (error) {
      hydrationError = error;
    }
  const persistenceRef: PersistenceRef = {};
  const rootStore = mountRootStore(
    client,
    snapshot,
    () => persistenceRef.current?.flush() ?? Promise.resolve(),
    projection,
    connection,
    connection.remote ? connection : undefined,
  );
  // A failed window read cannot establish a legacy grant to everyone.
  // A valid encrypted policy, if present, supersedes this blocked fallback.
  if (!windowStateReady) rootStore.speechInputSettingsStore.setDictationVoiceIds([]);
  rendererStartupTiming("window-state-hydrated");
  rendererStartupTiming("renderer-observers-start");
  const stopObservingConnection = reactiveEffect(() => {
    if (connection.remote && !connection.connected)
      untracked(() => {
        rootStore.terminalStore.disconnected();
        rootStore.projectWorkbenchStore.presentationStore.embeddedEditorStore.disconnected();
      });
  });
  const stopObservingSharing = connection.remote
    ? () => {}
    : observeDesktopSharing(runtime, rootStore.settingsStore.desktopSharing);
  const stopObservingSignedInBrowsers =
    overlay || connection.remote
      ? () => {}
      : observeSignedInBrowsers(runtime, rootStore.settingsStore);
  const stopObservingApplicationState = observeApplicationState(runtime, rootStore);
  const stopObservingAgentAvailability = observeAgentAvailability(runtime, rootStore);
  // A window of another computer's Cake could not connect to a build that it does not have.
  const stopObservingSourceUpdate =
    overlay || connection.remote ? () => {} : observeSourceUpdate(runtime, rootStore);
  const stopObservingVsCodeState = observeVsCodeState(runtime, rootStore);
  const stopObservingDictation = observeDictation(runtime, rootStore.dictationStore);
  const stopObservingSpeech = observeSpeechOutput(runtime, rootStore.speechSettingsStore);
  rendererStartupTiming("renderer-observers-end");
  rendererStartupTiming("window-persistence-start");
  const persistence =
    overlay || !windowStateReady
      ? undefined
      : new WindowStatePersistence(
          client,
          (error) =>
            rootStore.toastStore.show({
              tone: "error",
              title: "Window state could not be saved",
              message: error instanceof Error ? error.message : String(error),
            }),
          savedDraftsReady,
        );
  persistenceRef.current = persistence;
  persistence?.observe(rootStore);
  rendererStartupTiming("window-persistence-end");
  rendererStartupTiming("capture-overlays-setup-start");
  if (!overlay) {
    void rootStore.screenCaptureStore.configure();
    void rootStore.settingsStore.cakeChatOverlay.configure();
  }
  rendererStartupTiming("capture-overlays-setup-end");
  rendererStartupTiming("model-observers-start");
  const stopObservingModels = observeModels(runtime, projection, rootStore);
  const stopObservingEvents = observeEvents(runtime, projection, rootStore);
  rendererStartupTiming("model-observers-end");
  rendererStartupTiming("saved-drafts-observe-start");
  const stopObservingSavedDrafts = observeSavedDrafts(
    runtime,
    (records) => {
      rootStore.sessionRegistry.pendingSessions.applySavedDraftSnapshot(records);
      rendererStartupTiming("saved-drafts-initial-received");
    },
    (error) =>
      rootStore.toastStore.show({
        tone: "warning",
        title: "Saved Draft updates disconnected",
        message: error instanceof Error ? error.message : String(error),
      }),
  );
  // Saved Draft observation is current-first and already reconciles interrupted claims.
  // A second startup list duplicated that work and unnecessarily gated app controls.
  // Navigation and persisted composer drafts were hydrated before mounting the Store.
  rendererStartupTiming("app-controls-start");
  void (overlay ? startCakeChatOverlay(rootStore) : rootStore.initialize())
    .then(() => rendererStartupTiming("app-controls-end"))
    .catch((error: unknown) => {
      rendererStartupTiming("app-controls-failed");
      rootStore.toastStore.show({
        tone: "error",
        title: "Could not start app controls",
        message: error instanceof Error ? error.message : String(error),
      });
    });
  if (!windowStateReady)
    rootStore.toastStore.show({
      tone: "warning",
      title: "Window state could not be restored",
      message: `${hydrationError instanceof Error ? hydrationError.message : String(hydrationError)}${
        overlay
          ? ""
          : " Window-state saving is disabled for this window to preserve the original document. New unsent input and window changes will not be saved; restart after correcting the load error."
      }`,
    });
  const reportLinkError = (error: unknown) =>
    rootStore.toastStore.show({
      tone: "error",
      title: "Could not open link",
      message: error instanceof Error ? error.message : String(error),
    });
  rendererStartupTiming("render-scheduled");
  root.render(
    createElement(StartupTimingProbe, {
      rootStore,
      children: createElement(RendererRoot, {
        rootStore,
        variant: overlay ? "cake-chat-overlay" : "app",
        openExternalUrl: (url) => {
          void rootStore.openExternalUrl(url).catch(reportLinkError);
        },
        openSubagent: (parentSessionId, handleId, messageId) => {
          void rootStore.navigationStore
            .openSubagentLink(parentSessionId, handleId, messageId)
            .catch(reportLinkError);
        },
        openTodo: (todoId) => {
          void rootStore.navigationStore.openTodoLink(todoId).catch(reportLinkError);
        },
        openSession: (sessionId, messageId, attachmentId) => {
          void rootStore.navigationStore
            .openSessionLink(sessionId, messageId, attachmentId)
            .catch(reportLinkError);
        },
      }),
    }),
  );
  // The window is already visible; the model loads in main's speech process, off this thread.
  if (!overlay) rootStore.dictationStore.preloadOnLaunch();
  window.addEventListener(
    "pagehide",
    () => {
      persistence?.saveBeforeUnload();
      persistence?.[Symbol.dispose]();
      stopObservingConnection();
      stopObservingSharing();
      stopObservingSignedInBrowsers();
      stopObservingEvents();
      stopObservingDictation();
      stopObservingSpeech();
      stopObservingSavedDrafts();
      stopObservingVsCodeState();
      stopObservingAgentAvailability();
      stopObservingSourceUpdate();
      stopObservingApplicationState();
      stopObservingModels();
      root.unmount();
      rootStore[Symbol.dispose]();
      projection[Symbol.dispose]();
    },
    { once: true },
  );
}
