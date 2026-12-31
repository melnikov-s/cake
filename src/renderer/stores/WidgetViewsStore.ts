import { child, createStore, observable, Store } from "r-state-tree";
import { decodeArtifactRevisionNumber } from "../../contracts/artifacts/artifact-lineage";
import type { TaskInputReference } from "../../contracts/conversations/task-input";
import type { WidgetItemOrigin } from "../../contracts/widgets/widget-composer-item";
import { withoutGuideTags } from "../../contracts/widgets/widget-guide";
import {
  widgetPictureName,
  type WidgetChatMessage,
  type WidgetViewToolCall,
  type WidgetViewToolResult,
} from "../../contracts/widgets/widget-view";
import type { UiPart } from "../../contracts/conversations/session-contract";
import { widgetMessageText } from "../../contracts/widgets/widget-message";
import {
  MAX_ARTIFACT_VIEWS_WITH_TOOLS,
  type ArtifactViewTools,
} from "../../contracts/artifacts/artifact-viewing";
import type { Client } from "../client/Client";
import { readWidgetImages } from "../lib/widget-images";
import type { SpeechCaptureSource } from "../dictation/speech-capture-source";
import type { ConversationModeStore, ConversationModeTarget } from "./ConversationModeStore";
import type { ToastStore } from "./ToastStore";
import { WidgetTemplateUpdatesStore } from "./WidgetTemplateUpdatesStore";
import { WidgetViewStore, type WidgetViewChat, type WidgetViewSource } from "./WidgetViewStore";

/** A UUID that is the same for the same message, also after the widget or Cake was restarted. */
async function messageId(...parts: readonly (string | number)[]) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(["cake:widget-message", ...parts])),
  );
  const bytes = new Uint8Array(digest);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes.subarray(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const messageKey = (origin: WidgetItemOrigin, chat: WidgetViewChat, id: string) =>
  JSON.stringify([origin.lineageId, chat.sessionId, id]);

/** Every widget that this window shows. They share one microphone and one way into a chat. */
export class WidgetViewsStore extends Store<{
  client: Pick<Client, "sessionChats" | "artifacts">;
  /** How recordings in this window hear the user. */
  speech(): SpeechCaptureSource;
  /** Ends dictation and voice mode in this window. */
  silence(): Promise<void>;
  /** What a chat is called. Null for one that takes no messages. */
  chat(sessionId: string): WidgetViewChat | null;
  /** False while a chat of this window has no running session, for example after it was resolved. */
  chatOpen(sessionId: string): boolean;
  /** Voice mode of this window. Missing where it can't run. */
  voice?: {
    readonly mode: ConversationModeStore;
    /** Undefined for a chat that this window does not show. */
    target(sessionId: string): ConversationModeTarget | undefined;
  };
  toasts: Pick<ToastStore, "show">;
}> {
  private readonly sources = observable(new Map<string, WidgetViewSource>());
  private readonly closed = observable(new Set<string>());
  private readonly sends = observable(new Map<string, Promise<void>>());
  private claims = 0;

  constructor(props: WidgetViewsStore["props"]) {
    super(props);
    this.effect(() => {
      if (!this.views.some(({ recording }) => recording)) return;
      const closing = (event: BeforeUnloadEvent) => {
        if (!this.holdRecordings().length) return;
        event.preventDefault();
        event.returnValue = "";
      };
      window.addEventListener("beforeunload", closing);
      return () => window.removeEventListener("beforeunload", closing);
    });
  }

  /** The window is about to close. Pauses the recordings that would be lost and says whose they are. */
  holdRecordings() {
    const titles = this.views.filter(({ recording }) => recording).map(({ title }) => title);
    if (!titles.length) return titles;
    this.pauseRecordings();
    const several = titles.length > 1;
    this.props.toasts.show({
      tone: "warning",
      title: several
        ? `${new Intl.ListFormat("en").format(titles)} still have recordings`
        : `${titles[0]} still has a recording`,
      message: `Send or discard ${several ? "them" : "it"} before you close this window.`,
      coalesceKey: "widget-recording-open",
    });
    return titles;
  }

  get dictationUnavailable() {
    return this.props.speech().unavailable;
  }

  @child get views(): WidgetViewStore[] {
    return [...this.sources].map(([id, source]) =>
      createStore(WidgetViewStore, { key: id, id, source, views: this }),
    );
  }
  @child get templateUpdates(): WidgetTemplateUpdatesStore {
    const { client, toasts, chatOpen } = this.props;
    return createStore(WidgetTemplateUpdatesStore, {
      client,
      toasts,
      chatOpen,
      views: () => this.open,
    });
  }
  private get open() {
    return this.views.filter((view) => !this.closed.has(view.props.id));
  }
  find(id: string) {
    return this.open.find((view) => view.props.id === id);
  }
  /** Widgets that listen while Cake's button that ends it is out of sight. */
  get hiddenListeners() {
    return this.open.filter(
      ({ recording, conversation, toolbarVisible }) =>
        (recording?.active || conversation) && !toolbarVisible,
    );
  }
  /** Recordings of closed widgets that Cake could not write down. Their sound is kept. */
  get unwrittenRecordings() {
    return this.views.filter(
      ({ recording, props: { id } }) => this.closed.has(id) && recording?.recognitionError,
    );
  }

  show(id: string, source: WidgetViewSource) {
    this.closed.delete(id);
    this.sources.set(id, source);
  }
  /** A closed view stops listening at once. What was said so far is handed to the user. */
  close(id: string) {
    // The whole window can end before its views do.
    if (this.signal.aborted) return;
    const view = this.find(id);
    view?.leaveConversation();
    if (!view?.recording) {
      this.sources.delete(id);
      return;
    }
    this.closed.add(id);
    void this.handOver(view);
  }
  private async handOver(view: WidgetViewStore) {
    const { text, error } = await view.heard();
    // It can be shown again, or its recording discarded, in the meantime.
    if (this.signal.aborted || !this.closed.has(view.props.id)) return;
    const words = text && {
      details: text,
      action: { label: "Copy words", run: () => navigator.clipboard.writeText(text) },
    };
    const toast = {
      title: `Recording in ${view.title} ended because the widget was closed`,
      coalesceKey: `widget-recording-ended:${view.props.id}`,
    };
    if (error !== undefined) {
      this.props.toasts.show({
        ...toast,
        ...words,
        tone: "error",
        message: `Cake could not write down all of it: ${error}`,
      });
      return;
    }
    this.forget(view);
    this.props.toasts.show({
      ...toast,
      ...words,
      tone: "warning",
      message: text ? "Your words are kept here." : "No words were recognized.",
    });
  }
  /** Reads the recording of a closed widget again. */
  async writeDown(view: WidgetViewStore) {
    // Something else may take the speech engine first. The recording then stays as it is.
    await view.readAgain().catch(() => undefined);
    await this.handOver(view);
  }
  /** Drops a closed widget with its recording. */
  forget({ props: { id } }: WidgetViewStore) {
    this.closed.delete(id);
    this.sources.delete(id);
  }

  /** What agents can call in this window. */
  get withTools(): ArtifactViewTools[] {
    return this.open
      .filter(({ tools }) => tools.length > 0)
      .slice(0, MAX_ARTIFACT_VIEWS_WITH_TOOLS)
      .map(({ viewId, tools, source: { origin, surface, chat } }) => ({
        view: viewId,
        lineageId: origin.lineageId,
        revision: decodeArtifactRevisionNumber(origin.revision),
        surface,
        sessionId: chat?.sessionId ?? null,
        tools,
      }));
  }
  /** A call of an agent. It is not a click, so the tool can neither record nor send. */
  async callTool({ callId, view: viewId, name, input }: WidgetViewToolCall) {
    const view = this.open.find((candidate) => candidate.viewId === viewId);
    const result: WidgetViewToolResult = view
      ? await view.callTool(callId, name, input)
      : { ok: false, error: `View ${viewId} is closed.` };
    await this.props.client.artifacts
      .respondViewTool({ callId, result }, { signal: this.signal })
      // A call that was cancelled or timed out has nobody left who waits for the result.
      .catch(() => undefined);
  }

  /** Only one thing in Cake listens at a time. Other windows notice the claim by themselves. */
  async claimMicrophone(owner: WidgetViewStore) {
    this.stopRecordings("Another widget", owner);
    const { claims } = this;
    await this.props.silence();
    // Voice mode takes a moment to end. Whatever asked for the microphone last gets it.
    if (this.claims !== claims) throw new Error("Something else started listening.");
  }
  stopRecordings(taker?: string, except?: WidgetViewStore) {
    this.claims++;
    for (const view of this.views) if (view !== except) view.recording?.yieldEngine(taker);
  }
  pauseRecordings() {
    this.claims++;
    for (const { recording } of this.views) recording?.pause();
  }

  /** The delivery of this message, if it is on its way or done. */
  sent(origin: WidgetItemOrigin, chat: WidgetViewChat, id: string) {
    return this.sends.get(messageKey(origin, chat, id));
  }
  /** Sends to exactly this chat without its draft. The same message ID arrives there only once. */
  send(origin: WidgetItemOrigin, chat: WidgetViewChat, message: WidgetChatMessage) {
    const key = messageKey(origin, chat, message.id);
    const sending = this.deliver(key, origin, chat, message).then(() => undefined);
    this.sends.set(key, sending);
    sending.catch(() => this.sends.delete(key));
    return sending;
  }
  /** One turn in voice mode. The user hears the answer, so nothing else confirms it. */
  sendTurn(
    origin: WidgetItemOrigin,
    chat: WidgetViewChat,
    message: WidgetChatMessage,
    repeated: readonly TaskInputReference[],
  ) {
    return this.deliver(messageKey(origin, chat, message.id), origin, chat, message, { repeated });
  }
  /** What the agent got with a message of a widget. Pictures only for the user are left out. */
  agentPictures(chat: WidgetViewChat, messageId: string): readonly TaskInputReference[] {
    const row = this.props.voice
      ?.target(chat.sessionId)
      ?.parts()
      .findLast(
        (part): part is Extract<UiPart, { kind: "text" }> =>
          part.kind === "text" && part.role === "user" && part.turnId === messageId,
      );
    return (row?.widgetMessage?.pictures ?? []).flatMap(({ reference, userOnly }) =>
      userOnly ? [] : [reference],
    );
  }
  private async deliver(
    key: string,
    origin: WidgetItemOrigin,
    chat: WidgetViewChat,
    message: WidgetChatMessage,
    /** A turn in voice mode. */
    spoken?: { readonly repeated: readonly TaskInputReference[] },
  ) {
    const { client, toasts, voice } = this.props;
    const { images, userImages = [], format } = message;
    if (message.repeatImages?.length && !spoken)
      throw new Error("Only a turn in voice mode can repeat images.");
    if (spoken) voice?.mode.turnWritten();
    const files = [...images, ...userImages];
    // The Markdown names its pictures, so there they keep the names that the widget gave them.
    const pictures = (await readWidgetImages(files)).map((picture, index) =>
      format ? { ...picture, name: widgetPictureName(files[index]!, index) } : picture,
    );
    const attachments = pictures.slice(0, images.length);
    const forUser = pictures.slice(images.length);
    const repeated = spoken?.repeated ?? [];
    const clientId = await messageId(key);
    const title = origin.title?.replace(/\s+/g, " ").trim() || origin.lineageId;
    if (spoken)
      voice?.mode.turnDispatched({
        turn: clientId,
        pictures: pictures.length,
        pictureBytes: files.reduce((total, { size }) => total + size, 0),
        repeatedPictures: repeated.length,
      });
    await client.sessionChats.prompt(
      {
        sessionId: chat.sessionId,
        clientId,
        text: format
          ? widgetMessageText({
              widget: origin,
              markdown: message.text,
              userImages: forUser.map(({ name }) => name),
            })
          : `From the widget “${title}” (cake://artifact/${origin.lineageId}@r${origin.revision}):\n\n${withoutGuideTags(message.text)}`.trim(),
        attachments: [...attachments, ...repeated],
        // Cake renders a widget's Markdown by its own rules, and only where it has the widget's record.
        renderUserMessageAsMarkdown: false,
        ...(spoken && voice
          ? { responseMode: voice.mode.captureResponseMode(chat.sessionId) }
          : null),
        ...(format ? { widgetMessage: { widget: origin, userImages: forUser } } : null),
      },
      { signal: this.signal },
    );
    if (!spoken)
      toasts.show({ title: `Sent to “${chat.title}”`, message: `From the widget ${title}.` });
    return clientId;
  }
}
