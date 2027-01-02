import { createStore, mount } from "r-state-tree";
import { createElement, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { CAKE_CHAT_OVERLAY_QUERY } from "../contracts/desktop/cake-chat-overlay-data";
import { artifactWindowTarget } from "./bootstrap/start-artifact-window";
import { startDesktop } from "./bootstrap/start-desktop";
import { makeClient } from "./client/ClientLive";
import { ScreenCaptureOverlay } from "./components/screen-capture-overlay";
import { StartupError } from "./components/startup-error";
import { TooltipLayer } from "./components/ui/tooltip";
import { observeWindowErrors, problemReports } from "./diagnostics/problem-reports";
import { observeUserActions } from "./diagnostics/user-actions";
import { microphone } from "./dictation/microphone";
import { installStaleAssetRecovery } from "./lib/stale-asset-recovery";
import { rendererStartupTiming } from "./lib/startup-timing";
import { observeDictation } from "./observers/dictation";
import { makeRuntime } from "./runtime";
import { renderCaptureCloseUps, renderCaptureImage } from "./screen-capture/render-capture";
import { ScreenCaptureOverlayStore } from "./stores/ScreenCaptureOverlayStore";
import "streamdown/styles.css";
import "./styles.css";

rendererStartupTiming("renderer-entry");
observeUserActions(window);
observeWindowErrors(window, problemReports);
const root = createRoot(document.getElementById("root")!);
window.addEventListener("pagehide", installStaleAssetRecovery(), { once: true });

if (!window.cake)
  root.render(
    createElement(StartupError, {
      error: new Error("Cake's desktop bridge did not load. Restart Cake to try again."),
    }),
  );
else if (new URLSearchParams(window.location.search).get("screenCapture") === "1") {
  const runtime = makeRuntime(window.cake.rpc);
  const client = makeClient(runtime);
  const store = mount(
    createStore(ScreenCaptureOverlayStore, {
      client: client.electron,
      speech: {
        client: client.dictation,
        postProcess: client.workspaces.postProcessDictation,
        microphone,
      },
      renderImage: renderCaptureImage,
      renderCloseUps: renderCaptureCloseUps,
      copy: (image, annotationText) => client.electron.copyScreenCapture({ image, annotationText }),
    }),
  );
  if (import.meta.hot && !import.meta.env.SSR && import.meta.env.MODE !== "test")
    void import("./dev/inspector").then(({ registerRoot }) =>
      registerRoot("ScreenCaptureOverlay", store, store.signal),
    );
  const stopDictation = observeDictation(runtime, store.dictationStore);
  root.render(
    createElement(
      Fragment,
      null,
      createElement(TooltipLayer),
      createElement(ScreenCaptureOverlay, { store }),
    ),
  );
  void store.initialize();
  window.addEventListener(
    "pagehide",
    () => {
      stopDictation();
      store[Symbol.dispose]();
      void runtime.dispose();
    },
    { once: true },
  );
} else {
  const query = new URLSearchParams(window.location.search);
  void startDesktop(
    window.cake,
    root,
    query.get(CAKE_CHAT_OVERLAY_QUERY) === "1"
      ? "cake-chat-overlay"
      : (artifactWindowTarget(query) ?? "app"),
  ).catch((error: unknown) => {
    console.error("[cake] Startup failed", error);
    problemReports.report(error, { kind: "startup" });
    root.render(createElement(StartupError, { error }));
  });
}
