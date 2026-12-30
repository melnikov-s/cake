import { child, createStore, observable, Store } from "r-state-tree";
import { decodeArtifactRevisionNumber } from "../../contracts/artifacts/artifact-lineage";
import type { WidgetItemOrigin } from "../../contracts/widgets/widget-composer-item";
import type {
  WidgetChatMessage,
  WidgetViewToolCall,
  WidgetViewToolResult,
} from "../../contracts/widgets/widget-view";
import {
  MAX_ARTIFACT_VIEWS_WITH_TOOLS,
  type ArtifactViewTools,
} from "../../contracts/artifacts/artifact-viewing";
import type { Client } from "../client/Client";
import { readWidgetImages } from "../lib/widget-images";
import { speechUnavailable } from "./CaptureRecordingStore";
import type { DictationStore } from "./DictationStore";
import type { ToastStore } from "./ToastStore";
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
  client: Pick<Client, "sessionChats" | "outbox" | "artifacts">;
  dictation(): DictationStore;
  /** Ends dictation and voice mode in this window. */
  silence(): Promise<void>;
  /** What a chat is called. Null for one that takes no messages. */
  chat(sessionId: string): WidgetViewChat | null;
  toasts: Pick<ToastStore, "show">;
  /** Why widgets can't record in this window. */
  unavailable?: string;
}> {
  private readonly sources = observable(new Map<string, WidgetViewSource>());
  private readonly closed = observable(new Set<string>());
  private readonly sends = observable(new Map<string, Promise<void>>());
  private readonly refusals = observable(new Map<string, number>());

  constructor(props: WidgetViewsStore["props"]) {
    super(props);
    this.effect(() => {
      const closing = (event: BeforeUnloadEvent) => {
        const view = this.open.find(({ recording }) => recording);
        if (!view) return;
        event.preventDefault();
        event.returnValue = "";
        view.recording?.pause();
        this.props.toasts.show({
          tone: "warning",
          title: `${view.title} still has a recording`,
          message: "Send or discard it before you close this window.",
          coalesceKey: "widget-recording-open",
        });
      };
      window.addEventListener("beforeunload", closing);
      return () => window.removeEventListener("beforeunload", closing);
    });
  }

  get dictationUnavailable() {
    return this.props.unavailable ?? speechUnavailable(this.props.dictation().state);
  }

  @child get views(): WidgetViewStore[] {
    return [...this.sources].map(([id, source]) =>
      createStore(WidgetViewStore, { key: id, id, source, views: this }),
    );
  }
  private get open() {
    return this.views.filter((view) => !this.closed.has(view.props.id));
  }
  find(id: string) {
    return this.open.find((view) => view.props.id === id);
  }
  /** Recordings whose Stop button in the widget's toolbar is out of sight. */
  get hiddenRecordings() {
    return this.open.filter(
      ({ recording, toolbarVisible }) => recording?.active && !toolbarVisible,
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
    if (!view?.recording) {
      this.sources.delete(id);
      return;
    }
    this.closed.add(id);
    const { title } = view;
    void view.leave().then((text) => {
      if (this.signal.aborted || !this.closed.delete(id)) return;
      this.sources.delete(id);
      this.props.toasts.show({
        tone: "warning",
        title: `Recording in ${title} ended because the widget was closed`,
        message: text ? "Your words are kept here." : "No words were recognized.",
        ...(text && {
          details: text,
          action: { label: "Copy words", run: () => navigator.clipboard.writeText(text) },
        }),
      });
    });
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
    await this.props.silence();
  }
  stopRecordings(taker?: string, except?: WidgetViewStore) {
    for (const view of this.views) if (view !== except) view.recording?.yieldEngine(taker);
  }

  /** The delivery of this message, if it is on its way or done. */
  sent(origin: WidgetItemOrigin, chat: WidgetViewChat, id: string) {
    return this.sends.get(messageKey(origin, chat, id));
  }
  /** Sends to exactly this chat without its draft. The same message ID arrives there only once. */
  send(origin: WidgetItemOrigin, chat: WidgetViewChat, message: WidgetChatMessage) {
    const key = messageKey(origin, chat, message.id);
    const sending = this.deliver(key, origin, chat, message);
    this.sends.set(key, sending);
    sending.catch(() => this.sends.delete(key));
    return sending;
  }
  private async deliver(
    key: string,
    origin: WidgetItemOrigin,
    chat: WidgetViewChat,
    message: WidgetChatMessage,
  ) {
    const { client, toasts } = this.props;
    const attachments = await readWidgetImages(message.images);
    const title = origin.title?.replace(/\s+/g, " ").trim() || origin.lineageId;
    const refusals = this.refusals.get(key) ?? 0;
    try {
      await client.sessionChats.prompt(
        {
          sessionId: chat.sessionId,
          clientId: await messageId(key, refusals),
          text: `From the widget “${title}” (cake://artifact/${origin.lineageId}@r${origin.revision}):\n\n${message.text}`.trim(),
          attachments,
          renderUserMessageAsMarkdown: false,
        },
        { signal: this.signal },
      );
    } catch (error) {
      // An outbox fails only once Cake refused the message, and then never uses its ID again.
      // Without one the answer may just have been lost, so the retry must repeat the ID.
      if (client.outbox) this.refusals.set(key, refusals + 1);
      throw error;
    }
    toasts.show({ title: `Sent to “${chat.title}”`, message: `From the widget ${title}.` });
  }
}
