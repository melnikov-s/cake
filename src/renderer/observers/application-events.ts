import { toStoreEvent } from "../events/StoreEvent";
import { respondBrowserNative } from "./browser-native-responder";
import { respondWidgetCapture } from "./widget-capture-responder";
import { createNativeRequestDispatch } from "./native-request-dispatch";
import { cakeNativeHotkeyInputEventName } from "../lib/hotkeys";
import { cakeChatOverlayShownEventName } from "../lib/cake-chat-overlay";
import { openFromCakeMenu } from "../commands/cake-menu";
import { receiveCakeChatOverlayContext } from "../bootstrap/start-cake-chat-overlay";
import type { Runtime } from "../runtime";
import type { RootStore } from "../stores/RootStore";

/** Routes window-focused application events to their Store owners. */
export const observeApplicationEvents = (
  runtime: Runtime,
  root: RootStore,
  host: "desktop" | "browser" = "desktop",
) => {
  const nativeRequests = createNativeRequestDispatch(runtime, (error, context) =>
    root.projectWorkbenchStore.setError(error, context),
  );
  const stop = runtime.observe(
    (client) => client.events.application(),
    (event) => {
      if (event.type === "screen-capture-requested") {
        if (host === "desktop") void root.screenCaptureStore.capture(event.talkAndDraw);
        return;
      }
      if (event.type === "cake-chat-overlay-requested") {
        if (host === "desktop") void root.cakeChatOverlayStore.request();
        return;
      }
      if (event.type === "cake-chat-overlay-shown") {
        void receiveCakeChatOverlayContext(root, event)
          .then(() => window.dispatchEvent(new Event(cakeChatOverlayShownEventName)))
          .catch((error: unknown) =>
            root.toastStore.show({
              tone: "error",
              title: "Could not open quick Cake Chat",
              message: error instanceof Error ? error.message : String(error),
            }),
          );
        return;
      }
      if (event.type === "cake-link-open-requested") {
        void root.navigationStore.openLink(event.link).catch((error: unknown) =>
          root.toastStore.show({
            tone: "error",
            title: "Could not open link",
            message: error instanceof Error ? error.message : String(error),
          }),
        );
        return;
      }
      if (event.type === "cake-menu-requested") {
        openFromCakeMenu(root, event.destination);
        return;
      }
      if (event.type === "voice-stop-requested") {
        // It is about the screen of the Mac. Voice mode in a browser is on another device.
        if (host === "browser") return;
        void root.conversationModeStore.exit(event.cause);
        // Nobody could see that a widget in the hidden window still listens.
        if (event.cause === "window-hidden") root.widgetViewsStore.pauseRecordings();
        return;
      }
      if (event.type === "integration-plugins-changed") {
        void root.modelCatalogStore.integrations.load();
        if (!event.iconsOnly) root.modelCatalogStore.invalidate();
        return;
      }
      if (event.type === "models-catalog-changed") {
        root.modelCatalogStore.invalidate();
        root.modelCatalogStore.coordinator.invalidate();
        return;
      }
      if (event.type === "pi-settings-changed") {
        root.settingsStore.providers.piSettings = event.settings;
        return;
      }
      if (event.type === "auto-merge-landed") {
        if (root.sessionRegistry.isWorktreeLandingSilent(event.operationId)) return;
        root.sessionRegistry.silenceWorktreeLanding(event.operationId);
        const title = root.sessionCatalogStore.find(event.sessionId)?.title || event.title;
        root.toastStore.show({
          title:
            root.sessionCatalogStore.sessionPurpose(event.sessionId) === "user"
              ? "Session merged"
              : "Session auto-merged",
          // Git success is independent of subsequent resolution/cleanup failures.
          message: `“${title}” was merged into the project.`,
          coalesceKey: `worktree-landed:${event.operationId}`,
        });
        return;
      }
      if (event.type === "agent-action-notice") {
        root.applicationControlStore.presentAgentAction(event);
        return;
      }
      if (event.type === "provider-auth-notice") {
        root.settingsStore.providers.receiveAuthNotice(event);
        if (
          event.sessionId &&
          (event.notice.type === "auth_url" || event.notice.type === "device_code")
        ) {
          root.toastStore.show({
            title: "Provider authentication",
            message: "Open Settings → Providers to continue authentication on this device.",
            coalesceKey: `provider-auth:${event.integration ?? "pi"}:${event.provider}`,
          });
        }
        return;
      }
      if (event.type === "browser-native-requested") {
        nativeRequests.dispatch(
          event.requestId,
          respondBrowserNative(event, host),
          "Browser native response",
        );
        return;
      }
      if (event.type === "widget-capture-requested") {
        nativeRequests.dispatch(
          event.requestId,
          respondWidgetCapture(event, host),
          "Widget capture response",
        );
        return;
      }
      if (event.type === "application-hotkey-input") {
        window.dispatchEvent(
          new CustomEvent(cakeNativeHotkeyInputEventName, { detail: event, cancelable: true }),
        );
        return;
      }
      const storeEvent = toStoreEvent(event);
      if (!storeEvent) return;
      try {
        if (storeEvent.type === "notification") {
          const incidentId = storeEvent.resourceIncidentId;
          void root.notificationStore.enqueue({
            title: storeEvent.title,
            body: storeEvent.message,
            level: storeEvent.tone,
            ...(incidentId
              ? {
                  id: `resource-incident:${incidentId}`,
                  action: {
                    label: "Investigate",
                    run: () => root.settingsStore.resourceUse.investigate(incidentId),
                  },
                }
              : null),
          });
          return;
        }
        if (storeEvent.type === "interview-requested" || storeEvent.type === "interview-closed") {
          const sessionId =
            storeEvent.type === "interview-requested"
              ? storeEvent.record.sessionId
              : storeEvent.sessionId;
          const owner =
            root.sessionRegistry.findSession(sessionId) ??
            root.discussionNavigationStore.session(sessionId);
          owner?.conversationSessionStore.receive(storeEvent);
          return;
        }
        if (storeEvent.type === "window-control-requested") {
          void root.applicationControlStore.handleWindowRequest(storeEvent);
          return;
        }
        if (storeEvent.type === "settings-helper-call-requested") {
          void root.settingsStore.helper.receive(storeEvent);
          return;
        }
        if (storeEvent.type === "project-session-control-requested") {
          void root.applicationControlStore.handleProjectSessionRequest(storeEvent);
          return;
        }
        root.extensionUiStore.receive(storeEvent);
        root.projectWorkbenchStore.receive(storeEvent);
      } catch (error) {
        root.projectWorkbenchStore.setError(error, `Application event: ${storeEvent.type}`);
      }
    },
    {
      reportFailure: (error) =>
        root.projectWorkbenchStore.setError(error, "Application event observation"),
    },
  );
  return () => {
    stop();
    nativeRequests.dispose();
  };
};
