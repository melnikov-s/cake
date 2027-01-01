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
import { StartupScreen, StartupTimingProbe } from "../components/startup-timing-probe";
import { rendererStartupTiming } from "../lib/startup-timing";
import { RootProjection } from "../models/RootProjection";
import {
  observeAgentAvailability,
  observeCakeAppearance,
  observeSourceUpdate,
  observeApplicationState,
  observeDiscussedTodos,
  observeEvents,
  observeModels,
  observeVsCodeState,
} from "../observers";
import { observeDesktopSharing } from "../observers/desktop-sharing";
import { observeDictation } from "../observers/dictation";
import { observeSignedInBrowsers } from "../observers/signed-in-browsers";
import { observeWindowOrientation } from "../observers/window-orientation";
import { observeSpeechOutput } from "../observers/speech-output";
import { observeVoicePresence, shareVoiceSettings } from "../observers/voice-mode";
import { storeSnapshotSchema } from "../persistence/StoreSnapshot";
import { checkpoint, WindowStatePersistence } from "../persistence/WindowStatePersistence";
import { makeRemoteRuntime, makeRuntime, type Runtime } from "../runtime";
import { DesktopConnectionStore } from "../stores/DesktopConnectionStore";
import { mountRootStore } from "./mount-root-store";
import { startAppearance } from "./start-appearance";
import type { ArtifactWindowTarget } from "../../contracts/artifacts/artifact-window";
import { mountArtifactWindow } from "./start-artifact-window";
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
  shows: "app" | "cake-chat-overlay" | ArtifactWindowTarget,
) {
  const persistence: PersistenceRef = {};
  const mountWindow = (runtime: Runtime, client: Client, connection: DesktopConnectionStore) =>
    shows === "app" || shows === "cake-chat-overlay"
      ? mountDesktop(root, runtime, client, connection, persistence, shows === "cake-chat-overlay")
      : mountArtifactWindow(root, runtime, client, connection, shows);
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
          await mountWindow(runtime, client, connection);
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
      connection: connection.link,
    });
    root.render(createElement(DesktopConnectionScreen, { connection }));
    void connection.retry();
  } else {
    client = makeClient(runtime);
    if (shows === "app") {
      rendererStartupTiming("render-scheduled");
      root.render(createElement(StartupScreen));
    }
  }
  // Chromium runs the window's pagehide listeners in the order they were added, capturing or not.
  // The last save needs the runtime, so one listener does both.
  window.addEventListener(
    "pagehide",
    () => {
      try {
        persistence.current?.saveBeforeUnload();
      } finally {
        persistence.current?.[Symbol.dispose]();
        client.outbox?.[Symbol.dispose]();
        connection[Symbol.dispose]();
        void runtime.dispose();
      }
    },
    { once: true },
  );
  if (!connection.remote) await mountWindow(runtime, client, connection);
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
  persistenceRef: PersistenceRef,
  overlay: boolean,
) {
  let hydrationError: unknown;
  let windowStateReady = false;
  rendererStartupTiming("window-state-load-start");
  // The first local backend read waits for required recovery. Never mount the
  // workspace or start saving if it fails. Remote windows already have a
  // connection screen and retry appearance through their observer.
  const appearance = client.application.getAppearance();
  const [cakeAppearance, loadedWindow] = await Promise.all([
    connection.remote ? appearance.catch(() => undefined) : appearance,
    client.windowState
      .load()
      .catch((error: unknown) => {
        hydrationError = error;
        return undefined;
      })
      .finally(() => rendererStartupTiming("window-state-load-end")),
  ]);
  let snapshot: StoreSnapshot = { state: {}, children: {} };
  if (loadedWindow !== undefined)
    try {
      // Missing storage returns a valid empty snapshot. A failed load/decode must not
      // authorize replacement of a recoverable document with defaults.
      snapshot = Schema.decodeUnknownSync(storeSnapshotSchema)(loadedWindow);
      windowStateReady = true;
    } catch (error) {
      hydrationError = error;
    }
  const projection = RootProjection.create();
  const rootStore = mountRootStore(
    client,
    snapshot,
    () => checkpoint(persistenceRef.current),
    projection,
    connection,
    connection.remote ? connection.link : undefined,
  );
  const stopObservingOrientation = observeWindowOrientation(rootStore);
  startAppearance(rootStore, snapshot, cakeAppearance);
  // Finish before controls, links or the first composer can select another destination.
  if (!overlay) await rootStore.restoreDesktopConversation();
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
  const stopObservingCakeAppearance = observeCakeAppearance(runtime, rootStore);
  const stopObservingDiscussedTodos = observeDiscussedTodos(runtime, projection);
  const stopObservingAgentAvailability = observeAgentAvailability(runtime, rootStore);
  // A window of another computer's Cake could not connect to a build that it does not have.
  const stopObservingSourceUpdate =
    overlay || connection.remote ? () => {} : observeSourceUpdate(runtime, rootStore);
  const stopObservingVsCodeState = observeVsCodeState(runtime, rootStore);
  const stopObservingDictation = observeDictation(runtime, rootStore.dictationStore);
  const stopObservingSpeech = observeSpeechOutput(runtime, rootStore.speechSettingsStore);
  const stopObservingVoicePresence = observeVoicePresence(runtime, rootStore.voicePresenceStore);
  // Another computer's Cake has a window with settings of its own.
  const stopSharingVoiceSettings =
    overlay || connection.remote ? () => {} : shareVoiceSettings(client, rootStore);
  rendererStartupTiming("renderer-observers-end");
  rendererStartupTiming("window-persistence-start");
  const persistence =
    overlay || !windowStateReady
      ? undefined
      : new WindowStatePersistence(client, (error) =>
          rootStore.toastStore.show({
            tone: "error",
            title: "Window state could not be saved",
            message: error instanceof Error ? error.message : String(error),
          }),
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
  const stopObservingEvents = observeEvents(runtime, projection, rootStore, !overlay);
  rendererStartupTiming("model-observers-end");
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
      stopObservingConnection();
      stopObservingOrientation();
      stopObservingSharing();
      stopObservingSignedInBrowsers();
      stopObservingEvents();
      stopObservingDictation();
      stopObservingSpeech();
      stopSharingVoiceSettings();
      stopObservingVoicePresence();
      stopObservingVsCodeState();
      stopObservingAgentAvailability();
      stopObservingSourceUpdate();
      stopObservingApplicationState();
      stopObservingCakeAppearance();
      stopObservingDiscussedTodos();
      stopObservingModels();
      root.unmount();
      rootStore[Symbol.dispose]();
      projection[Symbol.dispose]();
    },
    { once: true },
  );
}
