import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { createRoot } from "react-dom/client";
import { StoreProvider } from "r-state-tree/react";
import { decodeArtifactLineageId } from "../../src/contracts/artifacts/artifact-lineage";
import type { ArtifactRecord } from "../../src/contracts/artifacts/artifact-contract";
import type { ConversationSnapshot } from "../../src/contracts/conversations/conversation-data";
import type { UiPart } from "../../src/contracts/conversations/session-contract";
import { ArtifactHost } from "../../src/renderer/components/artifact-host";
import { RendererRoot } from "../../src/renderer/components/renderer-root";
import { applyDocumentTheme } from "../../src/renderer/lib/resolved-color-theme";
import { applyConversationSnapshot } from "../../src/renderer/reducers/ConversationReducer";
import { projectRecord, sessionSummary } from "../../tests/app/renderer/fixtures/catalog-fixtures";
import { createRendererStoreFixture } from "../../tests/app/renderer/renderer-store-fixture";
import { speechOutputSettings } from "../../tests/helpers/speech-output";

/**
 * The chat or the board with the real voice mode. The microphone, the recognizer and the voice are
 * made up, so that a state lasts for as long as the picture takes.
 */
const query = new URLSearchParams(location.search);
if (query.has("browser")) document.documentElement.dataset.host = "browser";
const path = "/project";
const id = "planning";
const words = "Move the cache next to the client and call it";
const voice = {
  /** What the microphone hears from now on. */
  talking: false,
  /** The agent has a message and works on it. */
  work() {
    parts = [...parts, text("3", "user", "What does the arrow mean?")];
    publish(true);
  },
  /** The answer is spoken and does not end. */
  answer() {
    voice.work();
    parts = [...parts, text("4", "assistant", "The client sends each request to the API.")];
    publish();
  },
};
Object.assign(globalThis, { voice });

const text = (key: string, role: "user" | "assistant", content: string): UiPart => ({
  id: key,
  entryId: key,
  kind: "text",
  role,
  text: content,
  status: "complete",
});
let parts: UiPart[] = [
  text("1", "user", "Draw how the client reads its data."),
  text("2", "assistant", "The drawing has a client and an API now."),
];
const publish = (streaming = false) =>
  applyConversationSnapshot(session.model, {
    sessionId: id,
    sessionFile: `/sessions/${id}.jsonl`,
    parts,
    models: [],
    thinkingLevel: "off",
    availableThinkingLevels: ["off"],
    streaming,
    diagnostics: [],
    commands: [],
    compatibility: { resources: [], diagnostics: [] },
    extensionUi: { statuses: [] },
    tree: [],
  } satisfies ConversationSnapshot);

const lineageId = decodeArtifactLineageId("board");
const artifact = {
  protocol: "cake.artifact/v1",
  id: lineageId,
  sessionId: id,
  revision: 1,
  title: "How the client reads its data",
  kind: "widget",
  payload: {
    language: "html",
    source: "",
    brief: "A drawing to talk about",
    generationSessionId: "visual-generation",
    browser: { digest: "c".repeat(64) },
  },
  fallback: { markdown: "Board" },
} satisfies ArtifactRecord["artifact"];
const heard = new Map<string, number>();
const { root } = createRendererStoreFixture({
  projects: [projectRecord({ path, name: "Cake" })],
  sessions: [sessionSummary({ sessionId: id, title: "Plan the cache", projectPath: path })],
  microphone: {
    open: async (onSamples) => {
      const timer = setInterval(
        () => onSamples(new Float32Array(1600).fill(voice.talking ? 0.1 : 0)),
        100,
      );
      const stop = () => clearInterval(timer);
      return { stop, finish: async () => stop(), discardPending: async () => {} };
    },
    devices: async () => [],
  },
  speechPlayback: {
    start: async () => {},
    enqueue: async () => {},
    drain: () => new Promise(() => {}),
    cue: () => {},
    stop: () => {},
  },
  client: {
    projectSessions: { open: async () => undefined },
    dictation: {
      prepare: async () => {},
      release: async () => {},
      listVoices: async () => ({ voices: [] }),
      detectSpeech: async ({ pcm }) =>
        new Float32Array(Uint8Array.from(atob(pcm), (c) => c.charCodeAt(0)).buffer)[0]! > 0,
      transcribeWords: async ({ utteranceId, pcm }) => {
        const seconds = (heard.get(utteranceId) ?? 0) + (pcm.length * 3) / 4 / 64_000;
        heard.set(utteranceId, seconds);
        return {
          text: words
            .split(" ")
            .slice(0, Math.ceil(seconds * 4))
            .join(" "),
        };
      },
    },
    voiceMode: { hold: () => () => {} },
    speechOutput: {
      synthesize: async (_request, consume) =>
        consume({ encoding: "pcm_s16le", sampleRate: 24_000, pcm: "AAA=" }),
      trace: async () => {},
    },
    inlineWidgets: {
      open: async () => {
        const token = query.get("token")!;
        return { token, url: `cake-widget://document/${token}` };
      },
    },
    artifacts: {
      stateRead: async () => ({ lineageId, version: 0, value: null }),
      catalog: async () => ({ items: [], offset: 0, limit: 50, total: 0, hasMore: false }),
      reportViewing: async () => undefined,
    },
    electron: { setFullscreenSurfaceOpen: async () => undefined },
    workspaces: {
      // The words break off, so nobody knows whether the user is done.
      judgeSpeechEnd: async () => ({ verdict: "unfinished", scores: null }),
      speechEndStatus: async () => ({ paused: null, episode: 0 }),
    },
  },
});
root.speechSettingsStore.applySettings(speechOutputSettings());
root.settingsStore.applyApplicationState(1, {
  ...defaultApplicationState(),
  speechEndModel: { kind: "classifier", provider: "typesafe", modelId: "turn-end" },
});
const session = root.sessionRegistry.load(id, path);
publish();
root.navigationStore.selectProjectSession(id);
root.projectWorkbenchStore.showLoadedSession(id);
root.sessionLayoutStore.showSession(id);
root.workspaceNavigatorStore.close();

const theme = query.get("theme") === "dark" ? "dark" : "light";
root.settingsStore.appearance.setTheme(theme);
applyDocumentTheme(theme);
const nothing = () => {};
createRoot(document.getElementById("root")!).render(
  query.has("board") ? (
    <StoreProvider store={root}>
      <StoreProvider store={root.fullscreenSurfaceStore}>
        <ArtifactHost
          record={{
            artifact,
            workspacePath: path,
            digest: "d".repeat(64),
            createdAt: "",
            updatedAt: "",
          }}
          presentation="fullscreen"
          stateSessionId={id}
          openedFrom={id}
          inlineWidgets={root.inlineWidgetStore}
        />
      </StoreProvider>
    </StoreProvider>
  ) : (
    <RendererRoot
      rootStore={root}
      openExternalUrl={nothing}
      openSession={nothing}
      openSubagent={nothing}
      openTodo={nothing}
    />
  ),
);
