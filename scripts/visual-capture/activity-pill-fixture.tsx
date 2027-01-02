import { createRoot } from "react-dom/client";
import { applySnapshot, createStore, mount } from "r-state-tree";
import { unframePackets } from "../../src/contracts/dictation/opus-packets";
import { emptyProjectTodos } from "../../src/contracts/projects/project-todos";
import { SubagentHandleId } from "../../src/contracts/subagents/subagent-data";
import { ConnectionStore } from "../../src/renderer/stores/ConnectionStore";
import { DETECTOR_FRAME_SAMPLES } from "../../src/contracts/speech/voice-mode-data";
import { RendererRoot } from "../../src/renderer/components/renderer-root";
import { applyDocumentTheme } from "../../src/renderer/lib/resolved-color-theme";
import { applySessionCatalogGroupUpdate } from "../../src/renderer/reducers/CatalogReducer";
import { applyConversationUpdate } from "../../src/renderer/reducers/ConversationReducer";
import { applyScheduledMessageUpdate } from "../../src/renderer/reducers/ScheduledMessageReducer";
import { projectRecord, sessionSummary } from "../../tests/app/renderer/fixtures/catalog-fixtures";
import { applySubagentUpdate } from "../../tests/app/renderer/fixtures/subagent-projection-fixture";
import { queuePart } from "../../tests/app/renderer/prompt-queue-workflow-fixture";
import { createRendererStoreFixture } from "../../tests/app/renderer/renderer-store-fixture";
import { speechOutputSettings } from "../../tests/helpers/speech-output";
import { workerActivity } from "../../tests/app/renderer/subagent-activity-workflow-fixture";

/** The whole app over real Stores. Only what works, waits and was said is made up. */
const query = new URLSearchParams(location.search);
document.documentElement.dataset.host = "browser";
const shows = (what: string) => query.get("shows")?.split("-").includes(what) ?? false;
const path = "/project";
const chatId = `project-chat:${"a".repeat(64)}`;
const titles = shows("idle")
  ? []
  : [
      "Move the cache next to the client",
      "Show the plan usage by project",
      ...(shows("many")
        ? [
            "Keep the draft when a session closes",
            "Load the order history in pages",
            "Explain a failed merge in one sentence",
            "Open links from a report beside the chat",
            "Measure the checkout on a slow network",
            "Name the device that is signed in",
            "Show the last check of each branch",
            "Sort the projects by their last message",
            "Warn before a large file is attached",
            "Remember the width of the side panel",
            "Read the release notes in the app",
            "Find sessions by the files they changed",
          ]
        : []),
    ];
const tasks = shows("idle") || shows("sessions") ? [] : ["Find every caller of the price lookup"];

/** Voice mode hears the same words for as long as the picture takes. */
const PACKET_SAMPLES = 320;
const received = new Map<string, { from: number; end: number }>();
const connection = mount(createStore(ConnectionStore, {}));
connection.connectionChanged(true);

const { root, models } = createRendererStoreFixture({
  browserHost: true,
  connection,
  opusRecorder: {
    problem: () => undefined,
    start: async (events) => {
      const timer = setInterval(() => {
        events.delivered?.(new Float32Array(1600).fill(0.1));
        for (let packet = 0; packet < 5; packet++)
          events.packet(new Uint8Array([0x48, 1]), performance.now());
      }, 100);
      const stop = async () => clearInterval(timer);
      return { stop, pause: stop, resume: () => {} };
    },
  },
  speechPlayback: {
    start: async () => {},
    enqueue: async () => {},
    drain: () => new Promise(() => {}),
    cue: () => {},
    stop: () => {},
  },
  client: {
    voiceMode: {
      hold: () => () => {},
      listen: async (input) => {
        const sound = received.get(input.id) ?? { from: input.offset, end: input.offset };
        received.set(input.id, sound);
        const bytes = Uint8Array.from(atob(input.packets), (character) => character.charCodeAt(0));
        const packets = unframePackets(bytes) ?? [];
        sound.end = Math.max(sound.end, input.offset + packets.length * PACKET_SAMPLES);
        const from = Math.max(input.judged, sound.from);
        const frames = Math.max(0, Math.floor((sound.end - from) / DETECTOR_FRAME_SAMPLES));
        return { received: sound.end, from, speech: Array.from({ length: frames }, () => true) };
      },
      recognize: async () => ({ text: "Then measure the checkout again" }),
      speak: async (_text, consume) =>
        consume({ encoding: "pcm_s16le", sampleRate: 24_000, pcm: "AAA=" }),
      trace: async () => {},
    },
    cakeChats: { setComposing: async () => {} },
  },
  projects: [
    {
      ...projectRecord({ path, name: "Cake" }),
      todos: {
        ...emptyProjectTodos(),
        items:
          shows("suggestion") || shows("attention")
            ? [
                {
                  id: "00000000-0000-4000-8000-000000000011",
                  title: "Search misses files in new worktrees",
                  description: "",
                  status: "",
                  state: "open",
                  revision: 0,
                  associations: [],
                  needsAttention: shows("attention"),
                  createdAt: new Date(Date.now() - 48 * 3_600_000).toISOString(),
                },
              ]
            : [],
      },
    },
  ],
  sessions: titles.map((title, index) =>
    sessionSummary({
      sessionId: `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
      title,
      projectPath: path,
      purpose: "delegated",
      cakeChatLaunch: { requesterSessionId: chatId },
      running: true,
    }),
  ),
});
root.remoteVoiceStore!.applyState({
  speech: speechOutputSettings(),
  settings: {
    enabled: true,
    tuning: {},
    interruptions: false,
    shortCommands: true,
    textProcessingMode: "raw",
  },
});
applySnapshot(models.cakeChatCatalog, {
  loaded: true,
  sessions: [{ sessionId: chatId, title: "Project Chat", projectPath: path }],
});
const text = (id: string, role: "user" | "assistant", content: string) => ({
  id,
  entryId: id,
  kind: "text" as const,
  role,
  text: content,
  status: "complete" as const,
});
const chat = root.cakeChatCollectionStore.registry.load(chatId);
applyConversationUpdate(models.cakeChatConversation(chatId), {
  _tag: "Snapshot",
  revision: 1,
  snapshot: {
    sessionId: chatId,
    sessionFile: "/chats/project.sqlite",
    parts: [
      text("1", "user", "Which parts of the price lookup still read one item at a time?"),
      text(
        "2",
        "assistant",
        Array.from(
          { length: 9 },
          (_, index) =>
            `${index + 1}. Part ${index + 1} of the checkout asks for each price on its own. It takes a request per item, so a basket of thirty items waits for thirty answers before the total is shown.`,
        ).join("\n"),
      ),
      text("3", "user", "Start with the two slowest."),
      text(
        "4",
        "assistant",
        "Both are under way. The basket and the order history wait longest, because each of them asks for one price at a time. I will report when the new lookup is in place, and the last line of this answer has to stay readable while they work.",
      ),
      ...(shows("queued")
        ? [queuePart(5, "Then measure the checkout again on a slow network")]
        : []),
      ...(shows("waiting")
        ? [
            queuePart(6, "The price table has a new index", { agent: true }),
            queuePart(7, "The review found two open questions", { agent: true }),
          ]
        : []),
    ],
    models: [],
    thinkingLevel: "off",
    availableThinkingLevels: ["off"],
    streaming: shows("queued") || shows("waiting"),
    diagnostics: [],
    commands: [],
    compatibility: { resources: [], diagnostics: [] },
    extensionUi: { statuses: [] },
    tree: [],
  },
});
const publishWorkers = (names: readonly string[], revision: number) =>
  applySubagentUpdate(models.subagentCatalog(chatId), chatId, {
    _tag: "Snapshot",
    revision,
    parentSessionId: chatId,
    activities: names.map((task, index) =>
      workerActivity({
        parentSessionId: chatId,
        handleId: SubagentHandleId.make(`20000000-0000-4000-8000-00000000000${index}`),
        task,
      }),
    ),
    backgroundActive: names.length > 0,
  });
publishWorkers(tasks, 1);
if (shows("draft"))
  chat.conversationSessionStore.chatStore.setDraft(
    Array.from({ length: 5 }, (_, index) => `Line ${index + 1} of the draft`).join("\n"),
  );
if (shows("waiting"))
  applyScheduledMessageUpdate(models.scheduledMessageCatalog(chatId), {
    _tag: "Snapshot",
    revision: 1,
    messages: [
      {
        id: "30000000-0000-4000-8000-000000000001",
        targetSessionId: chatId,
        text: "Check the build tomorrow",
        sendAt: "2099-01-01T00:00:00.000Z",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ],
  });
/** Sessions start above the others and finish anywhere. */
const publishSessions = ({ finish = [], start }: { finish?: string[]; start?: string }) => {
  for (const session of models.sessionCatalog.sessions)
    if (finish.includes(session.title)) session.running = false;
  if (start)
    applySessionCatalogGroupUpdate(
      models.sessionCatalog,
      { projectPath: path, resolved: false },
      {
        _tag: "Event",
        revision: 1,
        event: {
          _tag: "Upserted",
          session: sessionSummary({
            sessionId: `new-${start}`,
            title: start,
            projectPath: path,
            purpose: "delegated",
            cakeChatLaunch: { requesterSessionId: chatId, launchedAt: new Date().toISOString() },
            running: true,
          }),
        },
      },
    );
};
Object.assign(globalThis, { activityPill: { publishWorkers, publishSessions } });
root.navigationStore.selectCakeChat(chatId);
root.cakeChatCollectionStore.layoutFor(chatId).showSession(chatId);
root.workspaceNavigatorStore.close();

const theme = query.get("theme") === "dark" ? "dark" : "light";
root.settingsStore.appearance.setTheme(theme);
applyDocumentTheme(theme);
const nothing = () => {};
createRoot(document.getElementById("root")!).render(
  <RendererRoot
    rootStore={root}
    openExternalUrl={nothing}
    openSession={nothing}
    openSubagent={nothing}
    openTodo={nothing}
  />,
);
