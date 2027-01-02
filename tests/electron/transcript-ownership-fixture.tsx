import { createRoot } from "react-dom/client";
import { applySnapshot } from "r-state-tree";
import { emptyProjectTodos, type ProjectTodo } from "../../src/contracts/projects/project-todos";
import { CakeChatComposerHeader } from "../../src/renderer/components/cake-chat-composer-header";
import { installedDictationState } from "../helpers/dictation";
import { TurnId } from "../../src/contracts/conversations/conversation-data";
import type { TestClientOverrides } from "../app/renderer/test-client";
import { formatSessionDigestReminder } from "../../src/contracts/cake-chats/session-digest-reminder";
import { flushSync } from "react-dom";
import { StoreProvider } from "r-state-tree/react";
import { ChatTranscript } from "../../src/renderer/components/chat-transcript";
import { Chat } from "../../src/renderer/components/chat";
import { IconButtonHotkeyProvider } from "../../src/renderer/components/ui/icon-button";
import { useAppHotkeys } from "../../src/renderer/hooks/use-app-hotkeys";
import type { TranscriptScrollPosition } from "../../src/renderer/stores/ChatStore";
import type { AttachmentContent } from "../../src/contracts/conversations/attachment-reference-control";
import { createRendererStoreFixture } from "../app/renderer/renderer-store-fixture";
import { projectRecord, sessionSummary } from "../app/renderer/fixtures/catalog-fixtures";
import { applyConversationUpdate } from "../../src/renderer/reducers/ConversationReducer";
import {
  builtinSlashCommands,
  type ConversationSnapshot,
  type UiPart,
} from "../../src/contracts/conversations/session-contract";

import type { CompiledInlineWidget } from "../../src/contracts/widgets/inline-widget-contract";
import { decodeArtifactLineageId } from "../../src/contracts/artifacts/artifact-lineage";
import type { ArtifactRevision } from "../../src/contracts/artifacts/artifact-lineage";

const parameters = new URLSearchParams(location.search);
const widget = JSON.parse(parameters.get("widget") ?? "null") as CompiledInlineWidget | null;
const widgetRevision: ArtifactRevision = {
  lineageId: decodeArtifactLineageId("scroll-widget"),
  metadata: {
    revision: 1,
    digest: "a".repeat(64),
    kind: "widget",
    publishedAt: new Date(0).toISOString(),
    publishedBySessionId: "ownership",
    workingDirectory: "/project",
  },
  snapshot: {
    protocol: "cake.artifact/v1",
    id: "scroll-widget",
    sessionId: "ownership",
    revision: 1,
    kind: "widget",
    title: "Scroll widget",
    payload: {
      language: "react",
      source: "",
      brief: "Scroll fixture",
      generationSessionId: "fixture",
      browser: { digest: "a".repeat(64) },
    },
    fallback: { markdown: "Scroll widget fallback" },
    interaction: { mode: "present" },
  },
};
const withUpdates = parameters.get("updates") === "true";
const withHistory = parameters.get("history") === "true";
const historyRequests: string[] = [];
const projectAttention = parameters.get("chatMode") === "project";
const annotationMode = parameters.get("chatMode") === "annotation";
type Prompt = Parameters<
  NonNullable<NonNullable<TestClientOverrides["sessionChats"]>["prompt"]>
>[0];
const prompts: Prompt[] = [];
const selectionMenus: string[] = [];
let releaseSelectionMenu: ((action: "add-annotation") => void) | undefined;
function annotationBehavior(pane: string) {
  return {
    showSelectionContextMenu: () => {
      selectionMenus.push(pane);
      return new Promise<"add-annotation">((resolve) => {
        releaseSelectionMenu = resolve;
      });
    },
  };
}
const projectChatId = `project-chat:${"a".repeat(64)}`;
const attentionTodo: ProjectTodo = {
  id: "00000000-0000-4000-8000-000000000011",
  title: "Review queued result",
  description: "",
  status: "",
  state: "open",
  revision: 0,
  associations: [],
  needsAttention: true,
  attentionReason: "Review findings",
};
let deferAttentionProjection = false;
function queuePart(automatic: boolean): UiPart {
  const text = automatic ? "Queued attention activation" : "Already queued input";
  return {
    kind: "text",
    id: automatic ? "attention-queue" : "existing-queue",
    role: "user",
    status: "complete",
    text,
    deliveryState: "queued",
    queuedInput: {
      itemId: automatic
        ? "20000000-0000-4000-8000-000000000002"
        : "20000000-0000-4000-8000-000000000001",
      turnId: automatic
        ? "10000000-0000-4000-8000-000000000002"
        : "10000000-0000-4000-8000-000000000001",
      text,
      attachments: [],
      renderUserMessageAsMarkdown: false,
      ...(automatic ? { internal: "UpdateBatch" as const } : {}),
    },
  };
}
function projectAttentionQueue() {
  parts = [...parts.filter((part) => part.id !== "attention-queue"), queuePart(true)];
  publish(true);
  render();
}
const archivedParts = new Map<string, UiPart>();
let releaseHistory: (() => void) | undefined;
let releaseReport: (() => void) | undefined;
const reportReady = new Promise<void>((resolve) => {
  releaseReport = resolve;
});
const client: TestClientOverrides | undefined = withUpdates
  ? {
      sessionChats: {
        inspect: async (input) => {
          if (input.kind !== "messages-read") throw new Error("Expected original report read");
          await reportReady;
          const ref = `cake://session/${input.sessionId}?message=${input.entryId}`;
          const text = "## Report start\n\n" + "Detailed finding. ".repeat(900);
          return {
            message: {
              ref,
              link: ref,
              sessionId: input.sessionId,
              entryId: input.entryId,
              parentId: null,
              timestamp: new Date(0).toISOString(),
              role: "assistant",
              active: true,
              inputRefs: [],
              hasImages: false,
            },
            text,
            totalChars: text.length,
            offset: 0,
            nextOffset: null,
            truncated: false,
          };
        },
      },
    }
  : widget
    ? {
        inlineWidgets: { open: async () => widget },
        artifacts: {
          stateRead: async () => ({
            lineageId: widgetRevision.lineageId,
            version: 1,
            value: { title: "Saved widget content" },
          }),
          referenceMetadata: async () => ({
            lineage: {
              id: widgetRevision.lineageId,
              title: "Scroll widget",
              createdAt: widgetRevision.metadata.publishedAt,
              latestRevision: 1,
              latest: widgetRevision.metadata,
              stableRef: "cake://artifact/scroll-widget",
            },
            revision: widgetRevision.metadata,
            links: [],
            stableRef: "cake://artifact/scroll-widget",
            exactRef: "cake://artifact/scroll-widget@r1",
          }),
        },
      }
    : undefined;
let releaseAttachment: ((content: AttachmentContent) => void) | undefined;
const attachmentReady = new Promise<AttachmentContent>((resolve) => {
  releaseAttachment = resolve;
});
let deliverAudio: ((samples: Float32Array) => void) | undefined;
let releaseRecognition: ((text: string) => void) | undefined;
let releaseSubmission: (() => void) | undefined;
let submissionReady: Promise<void> | undefined;
let submittedText: string | undefined;
let renamedTitle: string | undefined;
let rejectSubmission = false;
let queueSubmission = false;
const fixture = createRendererStoreFixture({
  microphone: {
    devices: async () => [],
    open: async (onAudio) => {
      deliverAudio = onAudio;
      return { finish: async () => {}, stop() {}, discardPending: async () => {} };
    },
  },
  client: {
    electron: { setFullscreenSurfaceOpen: async () => {} },
    dictation: {
      listVoices: async () => ({ voices: [] }),
      listVocabulary: async () => ({ revision: 0, entries: [], total: 0, nextOffset: null }),
      prepare: async () =>
        fixture.root.dictationStore.applyState({ ...installedDictationState, status: "ready" }),
      claim: async ({ owner }) => {
        const claim = (fixture.root.dictationStore.state?.captureClaim ?? 0) + 1;
        fixture.root.dictationStore.applyState({
          ...installedDictationState,
          status: "ready",
          captureOwner: owner,
          captureClaim: claim,
        });
        return { claim };
      },
      release: async () => {},
      trace: async () => {},
      detectSpeech: async () => true,
      transcribe: async ({ final }) =>
        final
          ? new Promise((resolve) => {
              releaseRecognition = (text) => resolve({ text });
            })
          : { text: "Dictated message. ".repeat(25) },
    },
    workspaces: { postProcessDictation: async (text) => text },
    ...client,
    projectSessions: {
      rename: async ({ name }) => {
        renamedTitle = name;
      },
    },
    projectTodos: {
      activateAttention: async () => {
        if (!deferAttentionProjection) projectAttentionQueue();
        applySnapshot(fixture.models.projects, {
          projects: [
            { ...projectRecord({ path: "/project", name: "Project" }), todos: emptyProjectTodos() },
          ],
        });
        return {
          todos: emptyProjectTodos(),
          resultPartIds: ["future-attention-result"],
          responseTurnId: "10000000-0000-4000-8000-000000000002",
          resultSource: "incoming",
        };
      },
    },
    sessionChats: {
      ...client?.sessionChats,
      readAttachment: async () => attachmentReady,
      history: async ({ cursor }) => {
        historyRequests.push(cursor);
        await new Promise<void>((resolve) => {
          releaseHistory = resolve;
        });
        const page = Number(cursor);
        return {
          parts: Array.from({ length: 64 }, (_, index): UiPart => ({
            kind: "text",
            id: `older-${page}-${index}`,
            role: index % 2 ? "assistant" : "user",
            status: "complete",
            text: `Older page ${page} message ${index}.\n\n${"Variable height Markdown. ".repeat(5 + (index % 20))}\n\n${index % 3 ? "" : "```ts\nconst earlier = true;\n```"}`,
          })).map((part) => archivedParts.get(part.id) ?? part),
          cursor: page < 2 ? String(page + 1) : undefined,
        };
      },
      prompt: async (input) => {
        if (annotationMode) {
          prompts.push(input);
          return TurnId.make("10000000-0000-4000-8000-000000000001");
        }
        const { text } = input;
        submittedText = text;
        await submissionReady;
        submissionReady = undefined;
        if (rejectSubmission) {
          rejectSubmission = false;
          throw new Error("Fixture admission rejected");
        }
        const queued = queueSubmission;
        queueSubmission = false;
        parts = [
          ...parts,
          {
            kind: "text",
            id: `sent-${revision}`,
            role: "user",
            status: "complete",
            text,
            ...(queued
              ? {
                  deliveryState: "queued" as const,
                  queuedInput: {
                    itemId: "20000000-0000-4000-8000-000000000003",
                    turnId: "10000000-0000-4000-8000-000000000001",
                    text,
                    attachments: [],
                    renderUserMessageAsMarkdown: false,
                  },
                }
              : {}),
          },
        ];
        publish();
        render();
        return TurnId.make("10000000-0000-4000-8000-000000000001");
      },
    },
  },
  projects: [
    {
      ...projectRecord({ path: "/project", name: "Project" }),
      ...(projectAttention ? { todos: { ...emptyProjectTodos(), items: [attentionTodo] } } : {}),
    },
  ],
  sessions: ["ownership", "empty-conversation"].map((sessionId) =>
    sessionSummary({ sessionId, projectPath: "/project" }),
  ),
});
if (projectAttention)
  applySnapshot(fixture.models.cakeChatCatalog, {
    loaded: true,
    sessions: [{ sessionId: projectChatId, title: "Project Chat", projectPath: "/project" }],
  });
const cakeSession = projectAttention
  ? fixture.root.cakeChatCollectionStore.registry.load(projectChatId)
  : undefined;
const session = cakeSession ?? fixture.root.sessionRegistry.load("ownership", "/project");
// The active session can send from its composer (the one scroll-to-bottom exception).
fixture.root.navigationStore.selectProjectSession("ownership");
fixture.root.projectWorkbenchStore.showLoadedSession("ownership");
const store = session.conversationSessionStore.chatStore;
let revision = 0;
if (widget) fixture.models.artifacts.upsertRevision(widgetRevision);
const count = Number(parameters.get("count") ?? 48);
const chatMode = parameters.get("chatMode");
let parts: UiPart[] = Array.from({ length: count }, (_, index) => ({
  kind: "text",
  id: `message-${index}`,
  role: index % 2 ? "assistant" : "user",
  status: "complete",
  text: `Message ${index}. ${"Reading context. ".repeat(20)}${parameters.get("images") === "true" && index % 2 ? `\n\n![History image ${index}](https://transcript.invalid/${index})` : ""}`,
}));
if (annotationMode)
  parts = [
    {
      kind: "text",
      id: "matching-id",
      entryId: "matching-entry",
      role: "assistant",
      status: "complete",
      text: `Shared guidance for this review.\n\n${"More project context for the reader.\n\n".repeat(150)}`,
    },
  ];
if (widget)
  parts.splice(count - 2, 0, {
    kind: "tool",
    id: "widget-publication",
    name: "cake",
    input: "widgets.present",
    state: "success",
    output: "Published",
    artifactId: "scroll-widget",
    artifactReference: "cake://artifact/scroll-widget@r1",
  });
if (withUpdates)
  parts.push({
    kind: "context",
    id: "session-updates",
    title: "Session updates",
    text: formatSessionDigestReminder({
      lines: [
        {
          reference: "theme",
          sessionId: "theme",
          title: "Sync open VS Code with Cake theme changes",
          status: "completed",
          summary: "Ready",
          resultMessageRef: "cake://session/theme?message=report",
        },
        {
          reference: "online",
          sessionId: "online",
          title: "Keep online control beside sidebar toggle",
          status: "completed",
          summary: "Ready",
          resultMessageRef: "cake://session/online?message=report",
        },
        {
          reference: "widgets",
          sessionId: "widgets",
          title: "Make widgets follow Cake theme live",
          status: "completed",
          summary: "Detailed update. ".repeat(900),
        },
      ],
      running: 0,
    })!,
  });
const snapshot: ConversationSnapshot = {
  sessionId: session.sessionId,
  workspacePath: "/project",
  sessionFile: "/project/ownership.jsonl",
  ...(withHistory ? { historyCursor: "1" } : {}),
  parts,
  models: [],
  thinkingLevel: "off",
  availableThinkingLevels: ["off"],
  streaming: false,
  diagnostics: [],
  commands: builtinSlashCommands,
  compatibility: { resources: [], diagnostics: [] },
  extensionUi: { statuses: [] },
  tree: [],
};
function publish(streaming = false) {
  applyConversationUpdate(session.model, {
    _tag: "Snapshot",
    revision: ++revision,
    snapshot: { ...snapshot, parts, streaming },
  });
}
publish();
const alternateSession = fixture.root.sessionRegistry.load("empty-conversation", "/project");
applyConversationUpdate(alternateSession.model, {
  _tag: "Snapshot",
  revision: 1,
  snapshot: {
    ...snapshot,
    sessionId: alternateSession.sessionId,
    parts: annotationMode ? parts : [],
  },
});
let alternateConversation = false;
const root = createRoot(document.getElementById("root")!);
let liveTimer: ReturnType<typeof setInterval> | undefined;
let tick = 0;
let dockHeight = 0;
const ignoreResponse = () => {};
function FixtureHotkeys() {
  useAppHotkeys(fixture.root, ignoreResponse);
  return null;
}
function render() {
  flushSync(() =>
    root.render(
      <IconButtonHotkeyProvider
        bindingFor={(id) => fixture.root.settingsStore.hotkeys.bindingFor(id)}
      >
        <FixtureHotkeys />
        <StoreProvider store={fixture.root}>
          <StoreProvider store={fixture.root.dictationStore}>
            <StoreProvider store={fixture.root.fullscreenSurfaceStore}>
              {annotationMode ? (
                <div className="grid h-full grid-cols-2">
                  <section aria-label="Main pane" className="h-full min-h-0 min-w-0">
                    <Chat
                      store={
                        alternateConversation
                          ? alternateSession.conversationSessionStore.chatStore
                          : store
                      }
                      transcriptBehavior={annotationBehavior(alternateConversation ? "B" : "A")}
                    />
                  </section>
                  {!alternateConversation && (
                    <section aria-label="Concurrent pane" className="h-full min-h-0 min-w-0">
                      <Chat
                        store={alternateSession.conversationSessionStore.chatStore}
                        transcriptBehavior={annotationBehavior("B")}
                        composerFocusEnabled={false}
                      />
                    </section>
                  )}
                </div>
              ) : chatMode ? (
                <Chat
                  store={
                    alternateConversation
                      ? alternateSession.conversationSessionStore.chatStore
                      : store
                  }
                  transcriptBehavior={
                    widget
                      ? {
                          messageReferenceSessionId: session.sessionId,
                          inlineWidgets: fixture.root.inlineWidgetStore,
                          inlineArtifactPreviews: fixture.root.inlineArtifactPreviewStore,
                        }
                      : undefined
                  }
                  composerHeader={
                    cakeSession || dockHeight > 0 ? (
                      <>
                        {cakeSession && <CakeChatComposerHeader session={cakeSession} />}
                        {dockHeight > 0 && (
                          <div style={{ height: dockHeight }}>Attention header fixture</div>
                        )}
                      </>
                    ) : undefined
                  }
                  compact={chatMode === "compact"}
                  embedded={withUpdates && chatMode === "compact"}
                />
              ) : (
                <ChatTranscript
                  store={store}
                  behavior={
                    widget
                      ? {
                          messageReferenceSessionId: session.sessionId,
                          inlineWidgets: fixture.root.inlineWidgetStore,
                          inlineArtifactPreviews: fixture.root.inlineArtifactPreviewStore,
                        }
                      : undefined
                  }
                  footer={<div>Activity revision {revision}</div>}
                />
              )}
            </StoreProvider>
          </StoreProvider>
        </StoreProvider>
      </IconButtonHotkeyProvider>,
    ),
  );
}
render();

// These entry points control only external projection delivery / React commit
// ordering. DOM scrolling, measurements, the list and transcript policy are real.
export interface TranscriptOwnershipFixture {
  /** Send intent before its external projection arrives; keep current embedded content mounted. */
  sendIntent(): void;
  enableDictation(): Promise<void>;
  dictate(): void;
  finishRecognition(): boolean;
  recognitionPending(): boolean;
  selectionMenus(): readonly string[];
  addFromSelectionMenu(): void;
  prompts(): readonly Prompt[];
  submittedText(): string | undefined;
  renamedTitle(): string | undefined;
  /** Schedule real reminder rows through the observer, leaving mount/measurement to React/the list. */
  sessionUpdates(batch: string): void;
  delaySubmission(): void;
  rejectNextSubmission(): void;
  queueNextSubmission(): void;
  submitProgrammatically(text: string): Promise<void>;
  admitSubmission(): void;
  queueAttentionProjection(defer: boolean): void;
  projectAttentionQueue(): void;
  revealPending(): boolean;
  openAttention(partId?: string): number;
  openAttentionResponse(turnId: string): number;
  archivePart(partId: string): void;
  admitAttention(revision: number, partIds: string[]): void;
  setDockHeight(height: number): void;
  historyRequests(): string[];
  releaseHistory(): void;
  /** Release the external original-report read after opening its disclosure. */
  loadReport(): void;
  update(): void;
  /** Leave and reopen the same transcript, retaining its real Store reading position. */
  remount(): void;
  readingPosition(): TranscriptScrollPosition | undefined;
  switchConversation(): void;
  loadAttachment(content: AttachmentContent): void;
  /** Deliver live external projections after the transcript has already rendered. */
  partsUpdated(updates: UiPart[]): void;
  stream(): void;
  /** A complete assistant message arrives without any user action. */
  arrive(): void;
  activity(): void;
  insert(): void;
  navigate(): void;
  /** Starts app-like live updates: commits are scheduled by the observer, not flushed. */
  startLive(intervalMs: number, mode: string): void;
  stopLive(): void;
  /** Projects a longer version of an existing message (content growth in place). */
  grow(messageId: string): void;
  /** The id of the newest transcript part. */
  newestId(): string | undefined;
}
Reflect.set(window, "transcriptFixture", {
  sendIntent() {
    store.transcriptInteraction.noteSentMessage();
    render();
  },
  async enableDictation() {
    fixture.root.dictationStore.applyState({ ...installedDictationState, status: "ready" });
    await fixture.root.dictationStore.setEnabled(true);
  },
  dictate() {
    deliverAudio?.(new Float32Array(16_384).fill(0.1));
  },
  finishRecognition() {
    if (!releaseRecognition) return false;
    releaseRecognition("Dictated message. ".repeat(25) + "Final recognition.");
    releaseRecognition = undefined;
    return true;
  },
  recognitionPending() {
    return !!releaseRecognition;
  },
  selectionMenus() {
    return selectionMenus;
  },
  addFromSelectionMenu() {
    if (!releaseSelectionMenu) throw new Error("No pending transcript menu");
    releaseSelectionMenu("add-annotation");
    releaseSelectionMenu = undefined;
  },
  prompts() {
    return prompts;
  },
  submittedText() {
    return submittedText;
  },
  renamedTitle() {
    return renamedTitle;
  },
  sessionUpdates(batch) {
    parts = [
      ...parts,
      ...Array.from({ length: 3 }, (_, index): UiPart => ({
        kind: "context",
        id: `${batch}-${index}`,
        title: "Session updates",
        text: formatSessionDigestReminder({
          lines: [
            {
              reference: `${batch}-${index}`,
              sessionId: `completed-${index}`,
              title: `${batch} auto-merge update ${index}`,
              status: "completed",
              summary: "Auto-merge backend outcome: merged and resolved.",
            },
          ],
        })!,
      })),
    ];
    publish();
  },
  rejectNextSubmission() {
    rejectSubmission = true;
  },
  queueNextSubmission() {
    queueSubmission = true;
  },
  async submitProgrammatically(text) {
    await store.submit(text);
  },
  delaySubmission() {
    submissionReady = new Promise<void>((resolve) => {
      releaseSubmission = resolve;
    });
  },
  admitSubmission() {
    releaseSubmission?.();
  },
  queueAttentionProjection(defer) {
    deferAttentionProjection = defer;
    parts = [...parts, queuePart(false)];
    publish(true);
    render();
  },
  projectAttentionQueue,
  revealPending() {
    return store.transcriptInteraction.resultReveal !== undefined;
  },
  openAttention(partId) {
    const revision = store.transcriptInteraction.beginResultReveal();
    if (partId)
      store.transcriptInteraction.completeResultReveal(revision, [partId], undefined, "history");
    render();
    return revision;
  },
  openAttentionResponse(turnId) {
    const revision = store.transcriptInteraction.beginResultReveal();
    store.transcriptInteraction.completeResultReveal(revision, [], turnId);
    render();
    return revision;
  },
  archivePart(partId) {
    const part = parts.find((part) => part.id === partId);
    if (part)
      archivedParts.set(partId, part.kind === "text" ? { ...part, status: "complete" } : part);
    parts = parts.filter((part) => part.id !== partId);
    applyConversationUpdate(session.model, {
      _tag: "Event",
      revision: ++revision,
      event: { _tag: "PartRemoved", sessionId: session.sessionId, partId },
    });
    render();
  },
  admitAttention(revision, partIds) {
    store.transcriptInteraction.completeResultReveal(revision, partIds);
    render();
  },
  setDockHeight(height) {
    dockHeight = height;
    render();
  },
  historyRequests() {
    return [...historyRequests];
  },
  releaseHistory() {
    releaseHistory?.();
  },
  loadReport() {
    releaseReport?.();
  },
  update() {
    publish();
    render();
  },
  remount() {
    flushSync(() => root.render(null));
    render();
  },
  readingPosition() {
    return store.transcriptInteraction.transcriptScrollPosition;
  },
  switchConversation() {
    alternateConversation = !alternateConversation;
    if (annotationMode) {
      const sessionId = alternateConversation ? alternateSession.sessionId : session.sessionId;
      fixture.root.navigationStore.selectProjectSession(sessionId);
      fixture.root.projectWorkbenchStore.showLoadedSession(sessionId);
    }
    render();
  },
  loadAttachment(content) {
    releaseAttachment?.(content);
  },
  partsUpdated(updates) {
    for (const part of updates) {
      // Keep the external snapshot in arrival order so update() also exercises rebuild ordering.
      const index = parts.findIndex((current) => current.id === part.id);
      if (index < 0) parts.push(part);
      else parts[index] = part;
      applyConversationUpdate(session.model, {
        _tag: "Event",
        revision: ++revision,
        event: { _tag: "PartUpdated", sessionId: session.sessionId, part },
      });
    }
    render();
  },
  stream() {
    const last = parts.at(-1);
    parts =
      last?.kind === "text" && last.status === "streaming"
        ? [...parts.slice(0, -1), { ...last, text: last.text + "Streaming chunk. ".repeat(30) }]
        : [
            ...parts,
            {
              kind: "text",
              id: `chunk-${revision}`,
              role: "assistant",
              status: "streaming",
              text: "Streaming chunk. ".repeat(30),
            },
          ];
    publish(true);
    render();
  },
  arrive() {
    parts = [
      ...parts,
      {
        kind: "text",
        id: `arrival-${revision}`,
        role: "assistant",
        status: "complete",
        text: `Arrival ${revision}. ${"Arriving content. ".repeat(25)}`,
      },
    ];
    publish();
    render();
  },
  newestId() {
    return parts.at(-1)?.id;
  },
  grow(messageId) {
    parts = parts.map((part) =>
      part.id === messageId && part.kind === "text"
        ? { ...part, text: `${part.text}\n\n${"Grown paragraph. ".repeat(40)}` }
        : part,
    );
    publish();
    render();
  },
  activity() {
    const toolIndex = parts.findIndex((part) => part.id === "tool");
    const tool: UiPart = {
      kind: "tool",
      id: "tool",
      name: "read",
      input: "README.md",
      state: "running",
      output: `Activity ${revision}. ${"Output. ".repeat(revision * 5)}`,
    };
    parts =
      toolIndex >= 0
        ? parts.map((part, index) => (index === toolIndex ? tool : part))
        : [...parts, tool];
    publish(true);
    render();
  },
  insert() {
    store.transcriptInteraction.noteSentMessage();
    parts = [
      ...parts,
      {
        kind: "text",
        id: `user-${revision}`,
        role: "user",
        status: "complete",
        text: "User insertion. ".repeat(20),
      },
    ];
    publish();
    render();
  },
  navigate() {
    store.transcriptInteraction.navigateToMessage("message-5");
    render();
  },
  startLive(intervalMs, mode) {
    // Ticks continue across runs so every live part keeps a unique id.
    // test-time: measurement — Generate transcript changes at a controlled rate for frame sampling.
    liveTimer = setInterval(() => {
      tick++;
      if (mode.includes("tool") && tick % 3 === 0) {
        const toolIndex = parts.findIndex((part) => part.id === "live-tool");
        const tool: UiPart = {
          kind: "tool",
          id: "live-tool",
          name: "bash",
          input: "build",
          state: "running",
          output: `Live ${tick}.\n${"Output line.\n".repeat(tick)}`,
        };
        parts =
          toolIndex >= 0
            ? parts.map((part, index) => (index === toolIndex ? tool : part))
            : [...parts, tool];
      } else if (mode.includes("arrive") && tick % 7 === 0) {
        parts = [
          ...parts,
          {
            kind: "text",
            id: `live-arrival-${tick}`,
            role: "assistant",
            status: "complete",
            text: `Live arrival ${tick}. ${"Arriving. ".repeat(30)}`,
          },
        ];
      } else {
        const last = parts.at(-1);
        parts =
          last?.kind === "text" && last.status === "streaming"
            ? [...parts.slice(0, -1), { ...last, text: last.text + "word ".repeat(6) }]
            : [
                ...parts,
                {
                  kind: "text",
                  id: `live-${tick}`,
                  role: "assistant",
                  status: "streaming",
                  text: "word ",
                },
              ];
      }
      // No render(): the observer schedules its own commit, as live projections do.
      publish(true);
    }, intervalMs);
  },
  stopLive() {
    clearInterval(liveTimer);
  },
} satisfies TranscriptOwnershipFixture);
