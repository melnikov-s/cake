import { createElement, Fragment } from "react";
import { observeBrowserPageLifecycle } from "./lib/browser-page-lifecycle";
import { createRoot } from "react-dom/client";
import { createStore, effect, mount, onSnapshot, toSnapshot } from "r-state-tree";
import { ConnectionStore } from "./stores/ConnectionStore";
import { Option } from "effect";
import { makeNetworkRuntime } from "./runtime";
import { makeClient } from "./client/ClientLive";
import { pageHasEditor } from "./client/browser-editor";
import { browserSaveLimitMeta } from "../contracts/artifacts/large-state-saves";
import { browserOutboxStorage } from "./persistence/outbox-storage";
import { BrowserFiles } from "./client/BrowserFiles";
import { makeWidgetDownloads } from "./client/widget-downloads";
import { browserWindowState, phoneDraftStorage } from "./persistence/browser-window-state";
import { pollBrowserAuthentication } from "./client/BrowserAuthentication";
import { BrowserMenuStore } from "./stores/BrowserMenuStore";
import { ContextActionMenu } from "./components/ui/context-action-menu";
import { RootProjection } from "./models/RootProjection";
import { RendererRoot } from "./components/renderer-root";
import { observeWindowErrors, problemReports } from "./diagnostics/problem-reports";
import { observeUserActions } from "./diagnostics/user-actions";
import { mountRootStore } from "./bootstrap/mount-root-store";
import { startAppearance } from "./bootstrap/start-appearance";
import { keepDeviceAppearance, savedDeviceAppearance } from "./persistence/device-appearance";
import {
  keepDeviceWorkspaceVisibility,
  withDeviceWorkspaceVisibility,
} from "./persistence/device-workspace-visibility";
import { browserInitialSnapshot } from "./bootstrap/browser-initial-snapshot";
import { observeBrowserThemeColor } from "./lib/browser-theme-color";
import { isPhoneLayout } from "./lib/phone-layout";
import { BrowserHistoryStore } from "./stores/BrowserHistoryStore";
import { decodeVisit, placeMemory } from "./persistence/place-memory";
import { signInAddress } from "../contracts/application/page-address";
import {
  observeModels,
  observeAgentAvailability,
  observeApplicationState,
  observeCakeAppearance,
  observeDiscussedTodos,
  observeSourceUpdate,
} from "./observers";
import { observeApplicationEvents } from "./observers/application-events";
import { observeArtifactEvents } from "./observers/artifact-events";
import { observeSignedInBrowsers } from "./observers/signed-in-browsers";
import { observeRecordedDictation } from "./observers/recorded-dictation";
import { observeVoiceMode, observeVoicePresence } from "./observers/voice-mode";
import { observeWindowOrientation } from "./observers/window-orientation";
import { observeTerminalEvents } from "./observers/terminal-events";
import "streamdown/styles.css";
import "./styles.css";

observeUserActions(window);
observeWindowErrors(window, problemReports);
const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Browser entry root is missing");
const root = createRoot(rootElement);
const projection = RootProjection.create();
const signInRequired = document.querySelector('meta[name="cake-sign-in"]') !== null;
/** Whose messages this page may send. Another tab can sign in as somebody else. */
const signedInAccount = () =>
  (signInRequired && /(?:^|; )__Host-cake-account=([^;]*)/.exec(document.cookie)?.[1]) || "";
const account = signedInAccount();
const saveLimit = Number(
  document.querySelector<HTMLMetaElement>(`meta[name="${browserSaveLimitMeta}"]`)?.content,
);
const snapshotKey = "cake.browser.presentation.v1" + (account ? ":" + account : "");
const tab = browserWindowState(
  () => sessionStorage.getItem(snapshotKey),
  (content) => sessionStorage.setItem(snapshotKey, content),
);
const { snapshot } = tab;
const url = new URL("/rpc", window.location.href);
url.protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
const connection = mount(
  createStore(ConnectionStore, {
    tryNow: () => runtime.reconnect(),
    confirm: () => runtime.confirm(),
  }),
);
connection.setOnline(navigator.onLine);
let started = false;
const runtime = makeNetworkRuntime(url.href, (value) => {
  if (value && signedInAccount() !== account) return window.location.reload();
  const reconnected = value && connection.everConnected && !connection.connected;
  connection.connectionChanged(value);
  if (reconnected) rootStore.inlineWidgetStore.backendReconnected();
  if (value && !started) {
    started = true;
    void initialize(rootStore);
  }
  if (!value) {
    rootStore.terminalStore.disconnected();
    rootStore.projectWorkbenchStore.presentationStore.embeddedEditorStore.disconnected();
  }
});
/** A refused socket looks like a lost one, so ask while disconnected whether the sign-in expired. */
const SIGN_IN_CHECK_MS = 5_000;
const stopCheckingSignIn = effect(() => {
  if (!signInRequired || connection.connected || connection.signedOut) return;
  return pollBrowserAuthentication(connection.everConnected, SIGN_IN_CHECK_MS, () =>
    connection.signInExpired(),
  );
});
const files = new BrowserFiles();
const fullscreenSurfaces = new Set<string>();
let ownsFullscreen = false;
const onFullscreenChange = () => {
  if (!document.fullscreenElement) {
    ownsFullscreen = false;
    fullscreenSurfaces.clear();
  }
};
document.addEventListener("fullscreenchange", onFullscreenChange);
const menus = mount(createStore(BrowserMenuStore));
const client = makeClient(runtime, {
  phoneDrafts:
    isPhoneLayout() && (!signInRequired || account) ? phoneDraftStorage(account) : undefined,
  kind: "browser",
  ...(saveLimit ? { saveLimit } : null),
  widgetDownloads: makeWidgetDownloads(),
  files,
  menus,
  setFullscreenSurfaceOpen: async (surfaceId, open) => {
    if (open) {
      fullscreenSurfaces.add(surfaceId);
      if (!document.fullscreenElement) {
        try {
          await document.documentElement.requestFullscreen();
          ownsFullscreen = true;
          if (!fullscreenSurfaces.size) {
            ownsFullscreen = false;
            await document.exitFullscreen();
          }
        } catch (error) {
          fullscreenSurfaces.delete(surfaceId);
          throw error;
        }
      }
    } else {
      fullscreenSurfaces.delete(surfaceId);
      if (!fullscreenSurfaces.size && ownsFullscreen && document.fullscreenElement) {
        ownsFullscreen = false;
        await document.exitFullscreen();
      }
    }
  },
  showNotification: async ({ title, body }) => {
    if (!("Notification" in window) || Notification.permission !== "granted")
      throw new Error("Enable browser notifications for Cake in site settings");
    new Notification(title, { body });
  },
  connection,
  // Plain HTTP has no locks, and pages could then not share these messages safely.
  ...("locks" in navigator ? { outboxStorage: browserOutboxStorage(files, account) } : null),
  openExternalUrl: async (value) => {
    const external = new URL(value);
    if (!["https:", "http:", "mailto:"].includes(external.protocol))
      throw new Error("Only web and mail links can be opened in this browser");
    window.open(external.href, "_blank", "noopener,noreferrer");
  },
});
const rootStore = mountRootStore(
  client,
  browserInitialSnapshot(withDeviceWorkspaceVisibility(snapshot, localStorage), isPhoneLayout()),
  async () => tab.save(() => toSnapshot(rootStore)),
  projection,
  undefined,
  connection,
  true,
  {
    back: () => window.history.back(),
    forward: () => window.history.forward(),
    forget: () => history.forget(),
  },
  undefined,
  pageHasEditor(document, window.location),
);
// Before the address opens or closes the Workspace.
const stopOrientation = observeWindowOrientation(rootStore);
const { appearance } = rootStore.settingsStore;
const saved = savedDeviceAppearance(localStorage);
startAppearance(rootStore, snapshot, undefined);
if (saved.own) appearance.applyOwnAppearance(saved.own);
if (saved.followed) appearance.applyCakeAppearance({ revision: 0, appearance: saved.followed });
const stopKeepingAppearance = keepDeviceAppearance(appearance, localStorage, (error) =>
  rootStore.toastStore.show({
    tone: "warning",
    title: "Appearance could not be saved",
    message: error instanceof Error ? error.message : String(error),
  }),
);
const stopKeepingWorkspaceVisibility = keepDeviceWorkspaceVisibility(
  rootStore.workspaceNavigatorStore,
  localStorage,
);
const history: BrowserHistoryStore = mount(
  createStore(BrowserHistoryStore, {
    root: rootStore,
    connection,
    memory: placeMemory(account, sessionStorage, localStorage),
    browser: {
      address: () => window.location.pathname + window.location.search,
      visit: () => Option.getOrUndefined(decodeVisit(window.history.state)),
      push: (visit, address) => window.history.pushState(visit, "", address),
      replace: (visit, address) => window.history.replaceState(visit, "", address),
      back: () => window.history.back(),
    },
  }),
);
const onPopState = () => history.popped();
window.addEventListener("popstate", onPopState);
if (import.meta.hot && !import.meta.env.SSR && import.meta.env.MODE !== "test")
  void import("./dev/inspector").then(({ registerRoot }) => {
    registerRoot("BrowserConnection", connection, connection.signal);
    registerRoot("BrowserMenus", menus, menus.signal);
    registerRoot("BrowserHistory", history, history.signal);
  });
if (tab.blocked)
  rootStore.toastStore.show({
    tone: "warning",
    title: "Tab state unavailable",
    message: tab.blocked.message,
  });
function persist() {
  if (tab.blocked) return;
  try {
    // Browser navigation and drafts are tab-local; never write the desktop window record.
    tab.save(() => toSnapshot(rootStore));
  } catch (error) {
    rootStore.toastStore.show({
      tone: "warning",
      title: "Tab state could not be saved",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
// sessionStorage is synchronous and tab-local. Checkpoint each draft mutation
// immediately: mobile suspension can freeze a debounce and discard the document
// without pagehide, resurrecting already-submitted text and attachments on entry.
const stopPersistence = onSnapshot(rootStore, persist);
const stopModels = observeModels(runtime, projection, rootStore);
const stopApplicationState = observeApplicationState(runtime, rootStore);
const stopCakeAppearance = observeCakeAppearance(runtime, rootStore);
const stopDiscussedTodos = observeDiscussedTodos(runtime, projection);
const stopAgentAvailability = observeAgentAvailability(runtime, rootStore);
const stopSourceUpdate = observeSourceUpdate(runtime, rootStore, () => {
  history.remember();
  persist();
  window.location.reload();
});
const stopSignedInBrowsers = observeSignedInBrowsers(runtime, rootStore.settingsStore);
const stopExpectingRestart = effect(() =>
  connection.expectRestart(rootStore.sourceUpdateStore.restarting),
);
const stopApplicationEvents = observeApplicationEvents(runtime, rootStore, "browser");
const stopArtifactEvents = observeArtifactEvents(runtime, rootStore);
const stopTerminalEvents = observeTerminalEvents(runtime, rootStore);
const stopRecordedDictation = rootStore.recordedDictationStore
  ? observeRecordedDictation(runtime, rootStore.recordedDictationStore)
  : () => {};
const stopVoiceMode = rootStore.remoteVoiceStore
  ? observeVoiceMode(runtime, rootStore.remoteVoiceStore)
  : () => {};
const stopVoicePresence = observeVoicePresence(runtime, rootStore.voicePresenceStore);
async function initialize(rootStore: ReturnType<typeof mountRootStore>) {
  history.start();
  try {
    await rootStore.initialize();
  } catch (error) {
    rootStore.toastStore.show({
      tone: "error",
      title: "Could not restore navigation",
      message: error instanceof Error ? error.message : String(error),
    });
  }
}
const reportLinkError = (error: unknown) =>
  rootStore.toastStore.show({
    tone: "error",
    title: "Could not open link",
    message: error instanceof Error ? error.message : String(error),
  });
root.render(
  createElement(
    Fragment,
    null,
    createElement(RendererRoot, {
      rootStore,
      connection,
      signIn: () => window.location.assign(signInAddress(history.address)),
      openExternalUrl: (value) => void rootStore.openExternalUrl(value).catch(reportLinkError),
      openSubagent: (parentSessionId, handleId, messageId) =>
        void rootStore.navigationStore
          .openSubagentLink(parentSessionId, handleId, messageId)
          .catch(reportLinkError),
      openTodo: (todoId) =>
        void rootStore.navigationStore.openTodoLink(todoId).catch(reportLinkError),
      openSession: (id, messageId, attachmentId) =>
        void rootStore.navigationStore
          .openSessionLink(id, messageId, attachmentId)
          .catch(reportLinkError),
    }),
    createElement(ContextActionMenu, { store: menus }),
  ),
);
const stopThemeColor = observeBrowserThemeColor();
const stopPageLifecycle = observeBrowserPageLifecycle(rootElement, {
  persist: () => {
    history.remember();
    persist();
  },
  reconnect: () => {
    connection.setOnline(navigator.onLine);
    connection.resumed();
    runtime.reconnect();
  },
  dispose: () => {
    stopPageLifecycle();
    window.removeEventListener("popstate", onPopState);
    stopThemeColor();
    stopPersistence();
    stopCheckingSignIn();
    client.outbox?.[Symbol.dispose]();
    stopModels();
    stopApplicationState();
    stopCakeAppearance();
    stopKeepingAppearance();
    stopKeepingWorkspaceVisibility();
    stopOrientation();
    stopDiscussedTodos();
    stopAgentAvailability();
    stopSourceUpdate();
    stopSignedInBrowsers();
    stopExpectingRestart();
    stopApplicationEvents();
    stopArtifactEvents();
    stopTerminalEvents();
    stopRecordedDictation();
    stopVoiceMode();
    stopVoicePresence();
    document.removeEventListener("fullscreenchange", onFullscreenChange);
    root.unmount();
    history[Symbol.dispose]();
    rootStore[Symbol.dispose]();
    connection[Symbol.dispose]();
    menus[Symbol.dispose]();
    projection[Symbol.dispose]();
    void runtime.dispose();
  },
});
