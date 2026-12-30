import { child, computed, createStore, observable, Store } from "r-state-tree";
import {
  decodeWidgetViewToolValue,
  widgetViewInputError,
  type WidgetAction,
  type WidgetChatMessage,
  type WidgetSurface,
  type WidgetViewToolResult,
} from "../../contracts/widgets/widget-view";
import type { ArtifactRuntimeTool } from "../../contracts/artifacts/artifact-runtime-descriptor";
import type { WidgetItemOrigin } from "../../contracts/widgets/widget-composer-item";
import type { ArtifactNavigationContext } from "../../contracts/artifacts/artifact-navigation-context";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import { CaptureRecordingStore } from "./CaptureRecordingStore";
import type { WidgetViewsStore } from "./WidgetViewsStore";

export interface WidgetViewChat {
  readonly sessionId: string;
  readonly kind: NonNullable<ArtifactNavigationContext["session"]>["kind"];
  readonly title: string;
}
/** What Cake knows about one view. The frame can read a part of it and change nothing. */
export interface WidgetViewSource {
  readonly origin: WidgetItemOrigin;
  readonly surface: WidgetSurface;
  /** The chat that shows this view. */
  readonly chat: WidgetViewChat | null;
  /** Does what Cake's own Fullscreen button does. Missing where this view has none. */
  readonly openFullscreen?: () => void;
}
export type WidgetDictationControl = "start" | "pause" | "resume" | "stop" | "cancel";

/** What one real click on Cake's toolbar allows, in the chat that the toolbar belonged to then. */
interface Click {
  readonly chat: string | undefined;
  readonly mayListenUntil: number;
  readonly mayExpandUntil: number;
  readonly maySendUntil: number;
}

/** A click on Cake's toolbar can start the microphone and open full screen once each, for its view. */
const CLICK_LASTS_MS = 3_000;
/** The same click also lets the view send one message. Preparing it takes a widget longer. */
const CLICK_SENDS_MS = 60_000;
const needsClick =
  "Recording starts only right after the user clicks one of this widget's buttons in Cake's toolbar.";
const fullscreenNeedsClick =
  "A widget opens full screen only right after the user clicks one of its buttons in Cake's toolbar.";
const sendNeedsClick =
  "A widget can send only after the user clicks one of its buttons in Cake's toolbar, one message for each click.";

const callEnded = "The view closed or reloaded before the tool answered. It may still have run.";

/** The buttons, tools, recording and messages of one shown widget. */
export class WidgetViewStore extends Store<{
  id: string;
  source: WidgetViewSource;
  views: WidgetViewsStore;
}> {
  /** Names this view for agents, in every window. */
  readonly viewId = crypto.randomUUID();
  actions: readonly WidgetAction[] = [];
  tools: readonly ArtifactRuntimeTool[] = [];
  /** False while the toolbar with Cake's Stop button is scrolled away, hidden or covered. */
  toolbarVisible = true;
  /** One recording from start to cancel. */
  private recordingId?: string;
  private recordingChat?: string;
  /** Replaced by each use, so that whoever waited can tell whether it is still the same. */
  private click?: Click;
  /** Changes when a start that still waits for the microphone must not open it anymore. */
  private startsCancelled = 0;
  private readonly calls = observable(new Map<string, (result: WidgetViewToolResult) => void>());
  private post?: (type: string, value: JsonValue) => void;

  constructor(props: WidgetViewStore["props"]) {
    super(props);
    this.reaction(
      () => this.chat?.sessionId,
      (sessionId) => {
        this.revokeClick();
        if (this.recording?.active && sessionId !== this.recordingChat)
          void this.recording.stop("This view now belongs to another chat, so recording stopped.");
      },
    );
    this.reaction(
      () => this.dictation,
      (next, previous) => this.postDictation(next.speech !== previous?.speech),
    );
  }

  get source() {
    return this.props.source;
  }
  get chat() {
    return this.source.chat;
  }
  get title() {
    return this.source.origin.title ?? this.source.origin.lineageId;
  }

  @child get recording(): CaptureRecordingStore | undefined {
    const { speech, toasts } = this.props.views.props;
    return this.recordingId
      ? createStore(CaptureRecordingStore, {
          key: this.recordingId,
          source: speech(),
          onInterrupted: (message) =>
            toasts.show({
              tone: "warning",
              title: `Recording in ${this.title} paused`,
              message,
              coalesceKey: `widget-recording-interrupted:${this.props.id}`,
            }),
        })
      : undefined;
  }

  /** Cake's Update button: a newer version of the widget's template exists. */
  get templateUpdate() {
    return this.props.views.templateUpdates.offer(this);
  }
  /** Something of this view belongs on Cake's toolbar. */
  get hasControls() {
    return Boolean(this.actions.length || this.recording || this.templateUpdate);
  }

  /** Connects the document in the frame. It gets text and times, never sound. */
  connect(post: (type: string, value: JsonValue) => void) {
    this.post = post;
    return () => {
      // The view can end before its frame does.
      if (this.signal.aborted || this.post !== post) return;
      this.post = undefined;
      this.documentGone();
    };
  }
  /** A new document starts without buttons. A recording stays for it, but no longer listens. */
  documentOpened() {
    this.documentGone();
    this.postDictation(true);
  }
  documentGone() {
    this.actions = [];
    this.tools = [];
    this.endCalls();
    this.revokeClick();
    if (this.recording?.active)
      void this.recording.stop("The widget reloaded, so recording stopped.");
  }

  setActions(actions: readonly WidgetAction[]) {
    this.actions = actions;
  }
  /** `trusted` is true only for a real click or key press on Cake's own button. */
  press(id: string, trusted: boolean) {
    const action = this.actions.find((candidate) => candidate.id === id);
    if (!action || action.disabled) return;
    if (trusted) {
      const now = performance.now();
      this.click = {
        chat: this.chat?.sessionId,
        mayListenUntil: now + CLICK_LASTS_MS,
        mayExpandUntil: now + CLICK_LASTS_MS,
        maySendUntil: now + CLICK_SENDS_MS,
      };
    }
    this.post?.("view-action", { id });
  }
  actionFailed(id: string, error: string) {
    const action = this.actions.find((candidate) => candidate.id === id);
    this.props.views.props.toasts.show({
      tone: "error",
      title: `“${action?.label ?? "Action"}” did not work in ${this.title}`,
      message: error.slice(0, 500) || "The widget gave no reason.",
      coalesceKey: `widget-action:${this.props.id}`,
    });
  }
  private revokeClick() {
    this.click = undefined;
    this.startsCancelled++;
  }
  /** The view may show another chat before the reaction above runs. */
  private get currentClick() {
    return this.click?.chat === this.chat?.sessionId ? this.click : undefined;
  }
  private useClick(kind: "mayListenUntil" | "mayExpandUntil" | "maySendUntil") {
    const click = this.currentClick;
    if (!click || performance.now() >= click[kind]) return false;
    this.click = { ...click, [kind]: Number.NEGATIVE_INFINITY };
    return true;
  }

  /** The document moves along, so its unsaved work and the click stay valid. */
  openFullscreen() {
    const { surface, openFullscreen } = this.source;
    if (surface === "fullscreen") return;
    if (!openFullscreen) throw new Error("This view can't be shown full screen.");
    if (!this.useClick("mayExpandUntil")) throw new Error(fullscreenNeedsClick);
    openFullscreen();
  }

  setTools(tools: readonly ArtifactRuntimeTool[]) {
    this.tools = tools;
  }
  callTool(callId: string, name: string, input: JsonValue) {
    const { post } = this;
    if (!post || !this.tools.some((tool) => tool.name === name))
      return Promise.resolve<WidgetViewToolResult>({
        ok: false,
        error: `This view no longer offers ${name}.`,
      });
    return new Promise<WidgetViewToolResult>((resolve) => {
      this.calls.set(callId, resolve);
      // The view can end before its frame disconnects.
      this.signal.addEventListener("abort", () => resolve({ ok: false, error: callEnded }), {
        once: true,
      });
      post("view-tool-call", { id: callId, name, input });
    });
  }
  toolAnswered(
    answer: { id: string; ok: true; result?: unknown } | { id: string; ok: false; error: string },
  ) {
    const settle = this.calls.get(answer.id);
    if (!settle) return;
    this.calls.delete(answer.id);
    if (!answer.ok) {
      settle({ ok: false, error: answer.error.slice(0, 2_000) || "The tool gave no reason." });
      return;
    }
    const decoded = decodeWidgetViewToolValue(answer.result);
    settle(
      decoded._tag === "Success"
        ? { ok: true, value: decoded.success }
        : { ok: false, error: widgetViewInputError("result of the tool", decoded.failure) },
    );
  }
  private endCalls() {
    const waiting = [...this.calls.values()];
    this.calls.clear();
    for (const settle of waiting) settle({ ok: false, error: callEnded });
  }

  @computed private get speech() {
    const { recording } = this;
    const words = recording?.words ?? [];
    const untimed = recording?.untimed ?? "";
    return {
      words: words.map(({ text, startMs, endMs }) => ({ text, startMs, endMs })),
      untimed,
      text: [untimed, words.map(({ text }) => text).join(" ")].filter(Boolean).join("\n"),
    };
  }
  @computed private get dictation() {
    const { recording } = this;
    const phase = !recording
      ? "idle"
      : recording.phase === "stopped" && recording.recognizing
        ? "finishing"
        : recording.phase;
    return {
      phase,
      error: recording?.error ?? recording?.recognitionError ?? null,
      unavailable: this.props.views.dictationUnavailable ?? null,
      speech: this.speech,
    };
  }
  private postDictation(withSpeech: boolean) {
    const { recording } = this;
    const { speech, ...state } = this.dictation;
    const now = performance.now();
    this.post?.("dictation-state", {
      ...state,
      ...(withSpeech ? speech : null),
      elapsedMs: this.elapsedAt(now),
      running: Boolean(recording?.active && !recording.paused),
      now,
    });
  }
  private elapsedAt(now: number) {
    const { recording } = this;
    if (!recording) return 0;
    return recording.active ? recording.timeOf(now) : recording.elapsedMs;
  }

  async control(control: WidgetDictationControl): Promise<JsonValue> {
    switch (control) {
      case "start":
        await this.start();
        return null;
      case "resume":
        await this.resume();
        return null;
      case "pause":
        this.recording?.pause();
        return null;
      case "stop":
        return this.stop();
      case "cancel":
        this.discard();
        return null;
    }
  }

  private authorizeMicrophone() {
    const { dictationUnavailable } = this.props.views;
    if (dictationUnavailable) throw new Error(dictationUnavailable);
    if (!this.useClick("mayListenUntil")) throw new Error(needsClick);
  }
  private async start() {
    if (this.recording?.active) throw new Error("This widget is recording already.");
    this.authorizeMicrophone();
    this.recordingId = crypto.randomUUID();
    const recording = this.recording!;
    try {
      await this.listen(recording, () => recording.start());
    } finally {
      if (this.recording === recording && !recording.active && !recording.elapsedMs) this.discard();
    }
  }
  private async resume() {
    const { recording } = this;
    if (!recording) throw new Error("There is no recording to resume.");
    if (recording.active && !recording.paused) return;
    if (recording.recognizing)
      throw new Error("Cake still writes down the last words. Try again in a moment.");
    this.authorizeMicrophone();
    await this.listen(recording, () => {
      if (recording.paused) return recording.resume();
      if (recording.recognitionError) recording.retry();
      return recording.start();
    });
  }
  private async listen(recording: CaptureRecordingStore, open: () => Promise<void>) {
    const { startsCancelled } = this;
    const chat = this.chat?.sessionId;
    this.recordingChat = chat;
    await this.props.views.claimMicrophone(this);
    // The user clicked for this document in this chat.
    if (
      this.recording !== recording ||
      this.startsCancelled !== startsCancelled ||
      this.chat?.sessionId !== chat
    )
      throw new Error("The recording was cancelled.");
    await open();
    if (recording.error && (recording.paused || !recording.active))
      throw new Error(recording.error);
  }
  private async stop() {
    const { recording } = this;
    if (!recording) throw new Error("There is no recording to stop.");
    if (!recording.active && recording.recognitionError) {
      // Reading the sound again takes the speech engine from whatever uses it now.
      if (!this.useClick("mayListenUntil")) throw new Error(recording.recognitionError);
      await this.readAgain();
    }
    const click = this.currentClick;
    const waits = recording.active || recording.recognizing;
    const maySend = click !== undefined && performance.now() < click.maySendUntil;
    await recording.stop();
    if (this.recording !== recording) throw new Error("The recording was cancelled.");
    // The user's click on Send waits for Cake to write down the last words. A click that was used
    // or extended in the meantime stays as it is.
    if (waits && maySend && this.click === click)
      this.click = { ...click, maySendUntil: performance.now() + CLICK_SENDS_MS };
    if (recording.recognitionError) throw new Error(recording.recognitionError);
    return { ...this.speech, elapsedMs: recording.elapsedMs };
  }
  /** Reads the kept sound again after recognition failed. */
  async readAgain() {
    const { recording } = this;
    await this.props.views.claimMicrophone(this);
    if (!recording || this.recording !== recording) throw new Error("The recording was cancelled.");
    recording.retry();
  }
  /** Also the user's Discard in Cake's toolbar. */
  discard() {
    this.recordingId = undefined;
    this.recordingChat = undefined;
  }
  /** What was said, once all of it is written down or recognition gave up. */
  async heard() {
    const { recording } = this;
    await recording?.stop();
    // The window can end in the meantime.
    if (this.signal.aborted) return { text: "", error: undefined };
    return { text: this.speech.text, error: recording?.recognitionError };
  }

  send(message: WidgetChatMessage) {
    if (!this.chat)
      throw new Error("This view belongs to no chat. Open the widget from a chat to send.");
    const { views } = this.props;
    const known = views.sent(this.source.origin, this.chat, message.id);
    if (known) return known;
    if (!this.useClick("maySendUntil")) throw new Error(sendNeedsClick);
    return views.send(this.source.origin, this.chat, message);
  }
}
