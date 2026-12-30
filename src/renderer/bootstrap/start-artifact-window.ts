import { createElement } from "react";
import type { Root } from "react-dom/client";
import { Option, Schema } from "effect";
import type { StoreSnapshot } from "r-state-tree";
import {
  ARTIFACT_WINDOW_ATTACHMENT_QUERY,
  ARTIFACT_WINDOW_CHAT_QUERY,
  ARTIFACT_WINDOW_CHAT_TITLE_QUERY,
  ARTIFACT_WINDOW_QUERY,
  ARTIFACT_WINDOW_STATE_QUERY,
  ArtifactWindowTarget,
} from "../../contracts/artifacts/artifact-window";
import { decodeArtifactLineageId } from "../../contracts/artifacts/artifact-lineage";
import { TextProcessingMode } from "../../contracts/dictation/dictation-data";
import { todoLink } from "../../contracts/conversations/cake-link";
import { sessionLink } from "../../contracts/conversations/message-reference";
import { subagentLink } from "../../contracts/subagents/subagent-reference";
import type { Client } from "../client/Client";
import { RendererRoot } from "../components/renderer-root";
import { RootProjection } from "../models/RootProjection";
import {
  observeApplicationState,
  observeArtifactEvents,
  observeCakeAppearance,
} from "../observers";
import { observeDictation } from "../observers/dictation";
import { observeArtifactWindowClose } from "../observers/surface-events";
import { storeSnapshotSchema } from "../persistence/StoreSnapshot";
import type { Runtime } from "../runtime";
import type { DesktopConnectionStore } from "../stores/DesktopConnectionStore";
import { mountRootStore } from "./mount-root-store";
import { startAppearance } from "./start-appearance";

export const artifactWindowTarget = (query: URLSearchParams) =>
  Option.getOrUndefined(
    Schema.decodeUnknownOption(ArtifactWindowTarget)({
      lineageId: query.get(ARTIFACT_WINDOW_QUERY),
      ...(query.has(ARTIFACT_WINDOW_CHAT_QUERY)
        ? { sessionId: query.get(ARTIFACT_WINDOW_CHAT_QUERY) }
        : null),
      ...(query.has(ARTIFACT_WINDOW_CHAT_TITLE_QUERY)
        ? { chatTitle: query.get(ARTIFACT_WINDOW_CHAT_TITLE_QUERY) }
        : null),
      ...(query.has(ARTIFACT_WINDOW_STATE_QUERY)
        ? { stateSessionId: query.get(ARTIFACT_WINDOW_STATE_QUERY) }
        : null),
      ...(query.has(ARTIFACT_WINDOW_ATTACHMENT_QUERY)
        ? { attachmentId: query.get(ARTIFACT_WINDOW_ATTACHMENT_QUERY) }
        : null),
    }),
  );

/** Carry appearance and recording preferences, never a saved conversation or an enabled mic. */
export const artifactWindowSnapshot = (saved: StoreSnapshot): StoreSnapshot => {
  const settings = saved.children?.settingsStore;
  const appearance = settings && !Array.isArray(settings) && settings.children?.appearance;
  const speech = saved.children?.speechInputSettingsStore;
  const dictation = saved.children?.dictationStore;
  const state = dictation && !Array.isArray(dictation) && dictation.state;
  return {
    state: {},
    children: {
      ...(appearance && { settingsStore: { state: {}, children: { appearance } } }),
      ...(speech && { speechInputSettingsStore: speech }),
      ...(state && {
        dictationStore: {
          state: {
            ...(Schema.is(Schema.String)(state.deviceId) && { deviceId: state.deviceId }),
            ...(Schema.is(TextProcessingMode)(state.textProcessingMode) && {
              textProcessingMode: state.textProcessingMode,
            }),
          },
        },
      }),
    },
  };
};

/**
 * Mounts a window that shows one artifact and nothing else. It opens no chat, saves no window state
 * and answers no agent commands, so the main window keeps all of them.
 */
export async function mountArtifactWindow(
  root: Root,
  runtime: Runtime,
  client: Client,
  connection: DesktopConnectionStore,
  target: ArtifactWindowTarget,
) {
  const projection = RootProjection.create();
  // The main window reports a failed read, and the observation below tries again.
  const cakeAppearance = client.application.getAppearance().catch(() => undefined);
  const snapshot = await client.windowState
    .load()
    .then((saved) => Schema.decodeUnknownSync(storeSnapshotSchema)(saved))
    // The main window reports this. An artifact is readable in the default theme.
    .catch((): StoreSnapshot => ({ state: {}, children: {} }));
  const rootStore = mountRootStore(
    client,
    artifactWindowSnapshot(snapshot),
    () => Promise.resolve(),
    projection,
    connection,
    connection.remote ? connection.link : undefined,
    false,
    undefined,
    target,
  );
  startAppearance(rootStore, snapshot, await cakeAppearance);
  const stopObserving = [
    observeCakeAppearance(runtime, rootStore),
    observeApplicationState(runtime, rootStore),
    observeArtifactEvents(runtime, rootStore),
    observeDictation(runtime, rootStore.dictationStore),
    observeArtifactWindowClose(runtime, rootStore),
  ];
  const showError = (error: unknown) =>
    rootStore.toastStore.show({
      tone: "error",
      title: "Could not open link",
      message: error instanceof Error ? error.message : String(error),
    });
  const openInMainWindow = (link: string) =>
    void client.electron.showMainWindow(link).catch(showError);
  root.render(
    createElement(RendererRoot, {
      rootStore,
      variant: "artifact",
      openExternalUrl: (url) => void rootStore.openExternalUrl(url).catch(showError),
      openSession: (sessionId, messageId, attachmentId) =>
        openInMainWindow(sessionLink(sessionId, messageId, attachmentId)),
      openSubagent: (parentSessionId, handleId, messageId) =>
        openInMainWindow(subagentLink(parentSessionId, handleId, messageId)),
      openTodo: (todoId) => openInMainWindow(todoLink(todoId)),
      openArtifact: (lineageId) =>
        void rootStore
          .openArtifactWindow(decodeArtifactLineageId(lineageId), target.sessionId)
          .catch(showError),
    }),
  );
  window.addEventListener(
    "pagehide",
    () => {
      for (const stop of stopObserving) stop();
      root.unmount();
      rootStore[Symbol.dispose]();
      projection[Symbol.dispose]();
    },
    { once: true },
  );
}
