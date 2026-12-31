import type { WindowCloseAnswer } from "../../contracts/desktop/window-close-answer";
import { isMacPlatform } from "../lib/platform";
import type { Runtime } from "../runtime";
import type { RootStore } from "../stores/RootStore";

/** Cake asks only before it closes the window or quits. */
const answerClose = (root: RootStore, requestId: string, save: () => Promise<void>) =>
  save()
    .then(
      (): WindowCloseAnswer => {
        const recordings = root.widgetViewsStore.holdRecordings();
        return recordings.length ? { recordings } : {};
      },
      (error: unknown): WindowCloseAnswer => ({
        error: error instanceof Error ? error.message : String(error),
      }),
    )
    .then((answer) => root.props.client.windowState.respondFlush({ requestId, ...answer }));

/**
 * On macOS, closing leaves a view that covers the workspace instead of the window. Cake asks when
 * the user closes, so this holds from the moment the view opens.
 */
const closeLeavesView = (root: RootStore) => isMacPlatform && root.appShellStore.coversLeftBar;

const leaveView = async (root: RootStore, requestId: string) => {
  // Cake ignores another close until it has the answer, which must not wait for the workspace.
  await root.props.client.windowState.respondFlush({ requestId, leftView: true });
  root.navigationStore.returnToWorkbench();
};

/** A window that shows one artifact saves nothing, but a widget in it can have a recording. */
export const observeArtifactWindowClose = (runtime: Runtime, root: RootStore) =>
  runtime.observe(
    (client) => client.events.surfaces(),
    (event) => {
      if (event.type === "window-state-flush-requested")
        void answerClose(root, event.requestId, async () => undefined).catch((error: unknown) =>
          console.error("[cake] Artifact window could not answer before closing", error),
        );
    },
    {
      reportFailure: (error) => console.error("[cake] Artifact window close observation", error),
    },
  );

/** Routes window-focused native surface events to their Store owner. */
export const observeSurfaceEvents = (
  runtime: Runtime,
  root: RootStore,
  /** The drop-down chat leaves saving to the main window. */
  savesWindowState = true,
) =>
  runtime.observe(
    (client) => client.events.surfaces(),
    (event) => {
      if (event.type === "screen-capture-attachment-requested")
        void root.screenCaptureStore.attach(event);
      if (event.type === "window-state-flush-requested")
        void (
          event.closing && closeLeavesView(root)
            ? leaveView(root, event.requestId)
            : answerClose(root, event.requestId, async () => {
                await Promise.all([
                  root.projectWorkbenchStore.acknowledgeSelectedSession(),
                  root.dictationStore.voices.flush(),
                  root.settingsStore.modelPresets.flush(),
                  root.settingsStore.appearance.saved(),
                ]);
                if (savesWindowState) await root.props.flushWindowState();
              })
        ).catch((error: unknown) =>
          root.projectWorkbenchStore.setError(error, "Window close acknowledgement"),
        );
      if (event.type === "fullscreen-surface-close-requested")
        root.fullscreenSurfaceStore.requestClose(event.surfaceId);
    },
    {
      reportFailure: (error) =>
        root.projectWorkbenchStore.setError(error, "Surface event observation"),
    },
  );
