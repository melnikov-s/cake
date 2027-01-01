import { Store, observable } from "r-state-tree";
import type {
  CompiledInlineWidget,
  InlineWidgetCapability,
  InlineWidgetLanguage,
} from "../../contracts/widgets/inline-widget-contract";
import type { CakeArtifactV1 } from "../../contracts/artifacts/artifact-contract";
import type { WidgetBrowserOutput } from "../../contracts/widgets/widget-browser-output";
import { ClientContext } from "./context/ClientContext";
import { ArtifactNavigationContext } from "./context/ArtifactNavigationContext";
import {
  editArtifactState,
  type ArtifactState,
  type ArtifactStateSince,
  type ArtifactStateViewUpdate,
} from "../../contracts/artifacts/artifact-state";
import {
  decodeArtifactRevisionNumber,
  type ArtifactLineageId,
} from "../../contracts/artifacts/artifact-lineage";
import type {
  WidgetEventSubscription,
  WidgetPollOptions,
} from "../../contracts/widgets/widget-updates";
import type { JsonValue } from "../../contracts/serialization/json-contract";
import { createSpeechPlayback } from "../speech/playback";
import { createWidgetSpeech, type WidgetSpeech } from "../speech/widget-speech";
import type {
  WidgetComposerAttachInput,
  WidgetComposerAttachResult,
  WidgetComposerTarget,
  WidgetItemOrigin,
} from "../../contracts/widgets/widget-composer-item";
import type { WidgetComposerStore, WidgetViewSession } from "./WidgetComposerStore";
import type { WidgetViewsStore } from "./WidgetViewsStore";
import type { WidgetViewStore } from "./WidgetViewStore";
import {
  MAX_WIDGET_DIAGNOSTIC,
  type WidgetErrorKind,
  type WidgetRepairReceipt,
} from "../../contracts/widgets/widget-errors";
import type { ClientReport } from "../../contracts/diagnostics/client-report";
import { isReportableId } from "../../contracts/diagnostics/client-report";
import { ClientError } from "../client/Client";
import { problemReports } from "../diagnostics/problem-reports";
import { silenceLimit } from "../lib/silence-limit";
import { widgetError } from "../lib/widget-error";

export interface InlineWidgetState {
  language: InlineWidgetLanguage;
  capability: InlineWidgetCapability;
  source: string;
  browser?: WidgetBrowserOutput;
  status: "building" | "ready" | "error";
  /** The publication that the mounted frame shows. */
  compiled?: CompiledInlineWidget;
  /** Keeps the widget's files available after a reconnect, while its frame stays as it is. */
  renewed?: CompiledInlineWidget;
  diagnostic?: string;
  /** `loading`: its files did not arrive. Changing its code would not help. */
  failure?: "widget" | "loading";
  /** The part of its files that has arrived, from 0 to 1. */
  downloaded?: number;
  /** The frame has shown its content. */
  running?: boolean;
  /** How many problems that did not stop it were passed on. */
  problems?: number;
}

const LOADING_LIMIT_SECONDS = 15;
/** A widget can repeat a problem with each frame that it draws. */
const PROBLEM_LIMIT = 5;

/** Owns compilation state for sandboxed inline transcript widgets. */
export class InlineWidgetStore extends Store<{
  /** Asks the most fitting chat for a repair and tells which one it was. */
  repair?: (
    artifact: CakeArtifactV1,
    diagnostic: string,
    shownIn: string | undefined,
  ) => Promise<WidgetRepairReceipt>;
  composer?: () => WidgetComposerStore;
  /** Buttons, recordings and messages of the widgets in this window. */
  views?: WidgetViewsStore;
  openInWidgets?: (
    widget: Extract<CakeArtifactV1, { kind: "widget" }>,
    sessionId: string,
    publishedAt: string,
  ) => void;
}> {
  get canRepair() {
    return Boolean(this.props.repair);
  }
  async repair(id: string, artifact: CakeArtifactV1, diagnostic: string) {
    if (!this.props.repair) throw new Error("Widget repair is unavailable in this surface");
    const text = this.withoutAddress(id, diagnostic);
    return this.props.repair(artifact, text, this.shown.get(id)?.chat?.sessionId);
  }

  /** The views of mounted frames. They know which chat shows them. */
  private readonly shown = observable(new Map<string, WidgetViewStore>());
  showIn(id: string, view: WidgetViewStore) {
    this.shown.set(id, view);
    return () => void (this.shown.get(id) === view && this.shown.delete(id));
  }
  /** Keeps an error for the next message that the user sends in the chat of this view. */
  private tellChat(id: string, kind: WidgetErrorKind, text: string) {
    const { chat, origin } = this.shown.get(id)?.source ?? {};
    const described = this.withoutAddress(id, text).trim().slice(0, MAX_WIDGET_DIAGNOSTIC);
    if (!chat || !origin || !described) return;
    void ClientContext.consume(this)!
      .artifacts.reportWidgetError({
        sessionId: chat.sessionId,
        lineageId: origin.lineageId,
        revision: decodeArtifactRevisionNumber(origin.revision),
        kind,
        text: described,
      })
      // The view itself shows the error, and Cake's log has it.
      .catch(() => undefined);
  }
  /** Stack traces name the address of this one opening, which is a key to its files. */
  private withoutAddress(id: string, text: string) {
    const token = this.states[id]?.compiled?.token;
    return token ? text.replaceAll(token, "widget") : text;
  }
  reportProblem(id: string, kind: Exclude<WidgetErrorKind, "stopped">, text: string) {
    const state = this.states[id];
    if (!state || state.status !== "ready" || (state.problems ?? 0) >= PROBLEM_LIMIT) return;
    state.problems = (state.problems ?? 0) + 1;
    this.tellChat(id, kind, text);
  }

  get navigationContext() {
    return ArtifactNavigationContext.consume(this)?.() ?? null;
  }

  constructor(props: InlineWidgetStore["props"]) {
    super(props);
    this.effect(() => {
      const widgets = this.inlineWidgets;
      return () => {
        for (const [id, state] of Object.entries(this.states)) {
          for (const { token } of [state.compiled, state.renewed].filter(
            (item) => item !== undefined,
          ))
            void widgets.release(token).catch(() => undefined);
          this.stopWaiting(id);
          delete this.states[id];
        }
        this.revisions.clear();
      };
    });
  }

  private releaseCompiled(compiled: CompiledInlineWidget | undefined) {
    if (compiled) void this.inlineWidgets.release(compiled.token).catch(() => undefined);
  }

  /** Each mounted surface owns its compilation, including any still-pending result. */
  release(id: string) {
    this.stopWaiting(id);
    this.releaseCompiled(this.states[id]?.compiled);
    this.releaseCompiled(this.states[id]?.renewed);
    delete this.states[id];
    this.revisions.delete(id);
  }

  get inlineWidgets() {
    return ClientContext.consume(this)!.inlineWidgets;
  }

  /** Read-aloud for inline and attached widgets: one speaking frame at a time. */
  speechActive = false;
  readonly speech: WidgetSpeech = createWidgetSpeech({
    activityChanged: (active) => {
      this.speechActive = active;
    },
    synthesize: (request, consume, options) =>
      ClientContext.consume(this)!.speechOutput.synthesize(request, consume, options),
    createPlayback: createSpeechPlayback,
  });

  readonly artifactStates = observable<
    Record<
      string,
      {
        sessionId?: string;
        attachmentId?: string;
        linkedStateOnly: boolean;
        lineageId: ArtifactLineageId;
        /** Names this copy in its updates. */
        writer: string;
        current?: ArtifactState;
        error?: string;
        loading: boolean;
      }
    >
  >({});
  /** The last update of each copy. They are saved in the order in which the widget made them. */
  private readonly updates = observable(new Map<string, Promise<unknown>>());
  bindArtifactState(
    id: string,
    sessionId: string | undefined,
    lineageId: ArtifactLineageId,
    attachmentId?: string,
    linkedStateOnly = false,
  ) {
    const current = this.artifactStates[id];
    if (
      current?.sessionId === sessionId &&
      current?.lineageId === lineageId &&
      current?.linkedStateOnly === linkedStateOnly &&
      current?.attachmentId === attachmentId
    )
      return;
    this.artifactStates[id] = observable({
      sessionId,
      lineageId,
      attachmentId,
      linkedStateOnly,
      writer: crypto.randomUUID(),
      loading: false,
    });
    void this.readArtifactState(id).catch(() => undefined);
  }
  releaseArtifactState(id: string) {
    delete this.artifactStates[id];
    this.updates.delete(id);
  }
  refreshArtifactState(lineageId?: string) {
    for (const [id, state] of Object.entries(this.artifactStates))
      if (!lineageId || state.lineageId === lineageId)
        void this.readArtifactState(id).catch(() => undefined);
  }
  private artifactScope(id: string, state = false) {
    const binding = this.artifactStates[id];
    if (!binding) throw new Error("This widget has no artifact scope");
    const lineageId = binding.lineageId;
    // Reading saved state via another project conversation's link does not
    // make that conversation the caller of a widget command or subscription.
    return binding.sessionId && (state || !binding.linkedStateOnly)
      ? { lineageId, sessionId: binding.sessionId }
      : { lineageId };
  }

  private stateScope(id: string) {
    const attachmentId = this.artifactStates[id]?.attachmentId;
    return {
      ...this.artifactScope(id, true),
      ...(attachmentId === undefined ? null : { attachmentId }),
    };
  }

  async callArtifactTool(id: string, name: string, input: JsonValue) {
    return ClientContext.consume(this)!.artifacts.callTool(
      { ...this.artifactScope(id), name, input },
      { signal: this.signal },
    );
  }

  /** `cake.composer.attach`: the caller supplies the origin from the rendered artifact. */
  attachToComposer(
    origin: WidgetItemOrigin,
    request: WidgetComposerAttachInput,
    session: WidgetViewSession,
  ): Promise<WidgetComposerAttachResult> {
    const composer = this.props.composer?.();
    return composer
      ? composer.attach(origin, request, session)
      : Promise.resolve({ ok: false, error: "Composer attachments are unavailable here" });
  }

  composerTargets(session: WidgetViewSession): WidgetComposerTarget[] {
    return this.props.composer?.().targets(session) ?? [];
  }

  async callArtifactCake(id: string, command: string, input: JsonValue) {
    return ClientContext.consume(this)!.artifacts.cakeCall(
      { ...this.artifactScope(id), command, input },
      { signal: this.signal },
    );
  }

  subscribeWidgetEvent(
    input: WidgetEventSubscription,
    consume: (value: JsonValue) => void,
    failure: (error: unknown) => void,
  ) {
    return ClientContext.consume(this)!.widgetUpdates.events(input, consume, failure);
  }

  subscribeWidgetPoll(
    id: string,
    options: WidgetPollOptions,
    consume: (value: JsonValue) => void,
    failure: (error: unknown) => void,
  ) {
    return ClientContext.consume(this)!.widgetUpdates.poll(
      { ...this.artifactScope(id), options },
      consume,
      failure,
    );
  }

  /** The state that the backend answered with, or undefined if its edits start elsewhere. */
  private receiveState(id: string, received: ArtifactStateSince): ArtifactState | undefined {
    const binding = this.artifactStates[id];
    const live = binding?.lineageId === received.lineageId && !this.signal.aborted;
    let state: ArtifactState;
    if ("edits" in received) {
      const current = live ? binding.current : undefined;
      if (!current) return undefined;
      if (current.version >= received.version) return current;
      if (current.version !== received.since) return undefined;
      const { lineageId, version, edits } = received;
      state = { lineageId, version, value: editArtifactState(current.value, edits).value };
    } else state = received;
    if (live && (!binding.current || binding.current.version <= state.version))
      binding.current = state;
    return state;
  }

  /** Only what changed since the version that this copy has, if the backend still knows that. */
  private async fetchState(id: string): Promise<ArtifactState> {
    const { artifacts } = ClientContext.consume(this)!;
    const scope = this.stateScope(id);
    const options = { signal: this.signal };
    const knownVersion = this.artifactStates[id]?.current?.version;
    if (knownVersion) {
      const state = this.receiveState(
        id,
        await artifacts.stateRead({ ...scope, knownVersion }, options),
      );
      if (state) return state;
    }
    const whole = this.receiveState(id, await artifacts.stateRead(scope, options));
    if (!whole) throw new Error("Cake did not send the saved state");
    return whole;
  }

  async readArtifactState(id: string) {
    const binding = this.artifactStates[id];
    if (!binding) throw new Error("This widget has no linked artifact state scope");
    binding.loading = true;
    try {
      const state = await this.fetchState(id);
      if (!this.signal.aborted && this.artifactStates[id] === binding) binding.error = undefined;
      return state;
    } catch (error) {
      if (!this.signal.aborted && this.artifactStates[id] === binding)
        binding.error = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      if (!this.signal.aborted && this.artifactStates[id] === binding) binding.loading = false;
    }
  }
  async saveArtifactState(id: string, value: JsonValue, expectedVersion: number) {
    const binding = this.artifactStates[id];
    if (!binding?.current || binding.error)
      throw new Error("Artifact state is not hydrated; read before saving");
    try {
      const state = await ClientContext.consume(this)!.artifacts.stateReplace(
        { ...this.stateScope(id), expectedVersion, value },
        { signal: this.signal },
      );
      if (
        !this.signal.aborted &&
        this.artifactStates[id] === binding &&
        (!binding.current || binding.current.version <= state.version)
      )
        binding.current = state;
      return state;
    } catch (error) {
      // Refresh after conflicts; never retry an obsolete value over the user's/agent's newer state.
      void this.readArtifactState(id).catch(() => undefined);
      throw error;
    }
  }

  /** Saves only what the widget changed. Other changes since `expectedVersion` stay. */
  updateArtifactState(
    id: string,
    update: Pick<ArtifactStateViewUpdate, "expectedVersion" | "edits" | "initial">,
  ): Promise<ArtifactState> {
    const binding = this.artifactStates[id];
    if (!binding?.current || binding.error)
      return Promise.reject(new Error("Artifact state is not hydrated; read before saving"));
    // Taken now: an update that still waits is saved also if the view closes meanwhile.
    const scope = this.stateScope(id);
    const save = async () => {
      const knownVersion = binding.current?.version;
      const received = await ClientContext.consume(this)!.artifacts.stateUpdate(
        {
          ...scope,
          ...update,
          writer: binding.writer,
          ...(knownVersion ? { knownVersion } : null),
        },
        { signal: this.signal },
      );
      return this.receiveState(id, received) ?? (await this.fetchState(id));
    };
    const saved = (this.updates.get(id) ?? Promise.resolve()).then(save);
    this.updates.set(
      id,
      saved.catch(() => undefined),
    );
    return saved;
  }

  readonly states: Record<string, InlineWidgetState> = observable({});
  private readonly revisions = observable(new Map<string, number>());
  private readonly waiting = observable(new Map<string, ReturnType<typeof silenceLimit>>());

  private stopWaiting(id: string) {
    this.waiting.get(id)?.stop();
    this.waiting.delete(id);
  }

  /** A published address is no proof that its frame loads, and a failed navigation says nothing. */
  private waitForFrame(id: string) {
    this.stopWaiting(id);
    this.waiting.set(
      id,
      silenceLimit(LOADING_LIMIT_SECONDS, () =>
        this.fail(id, {
          failure: "loading",
          diagnostic:
            "The widget did not finish loading. Retry this view to open the same saved revision again.",
          phase: "starting",
          error: Object.assign(new Error(), { name: "WidgetDidNotStart" }),
        }),
      ),
    );
  }

  /** Only the owning frame's authenticated messages prove that a browser mount succeeded. */
  browserViewRunning(id: string, token: string) {
    const state = this.states[id];
    if (!state || state.compiled?.token !== token || state.running) return;
    this.stopWaiting(id);
    state.running = true;
  }

  get downloadsWidgets() {
    return ClientContext.consume(this)!.widgetDownloads !== undefined;
  }

  /** What the frame of one opening shows. Undefined when that opening is over or has failed. */
  async downloadDocument(id: string, token: string): Promise<string | undefined> {
    const state = this.states[id];
    const downloads = ClientContext.consume(this)!.widgetDownloads;
    if (!downloads || !state?.browser || state.compiled?.token !== token) return undefined;
    const current = () =>
      !this.signal.aborted &&
      this.states[id] === state &&
      state.compiled?.token === token &&
      state.status === "ready";
    // The download has its own limit, which a slow connection does not reach.
    this.stopWaiting(id);
    // A frame that asks again has lost its page, for example because the browser needed its memory.
    state.running = undefined;
    try {
      const document = await downloads.read(state.browser, (part) => {
        if (current()) state.downloaded = part;
      });
      if (!current()) return undefined;
      state.downloaded = 1;
      this.waitForFrame(id);
      return document;
    } catch (error) {
      if (current())
        this.fail(id, {
          failure: "loading",
          diagnostic: error instanceof Error ? error.message : String(error),
          phase: "downloading",
          error,
        });
      return undefined;
    }
  }

  private fail(
    id: string,
    problem: {
      readonly failure: NonNullable<InlineWidgetState["failure"]>;
      readonly diagnostic: string;
      readonly phase: NonNullable<ClientReport["phase"]>;
      readonly error: unknown;
    },
  ) {
    const state = this.states[id];
    // A widget that stopped often reports the same error again in another form.
    if (!state || state.status === "error") return;
    this.stopWaiting(id);
    state.status = "error";
    state.failure = problem.failure;
    state.diagnostic = problem.diagnostic;
    const artifactId = this.artifactStates[id]?.lineageId;
    problemReports.report(problem.error, {
      kind: "widget",
      phase: problem.phase,
      ...(artifactId !== undefined && isReportableId(artifactId) ? { artifactId } : null),
    });
    // With files that did not arrive, nothing is wrong with the widget itself.
    if (problem.failure === "widget") this.tellChat(id, "stopped", problem.diagnostic);
  }

  /** Retry the accepted immutable browser output, never regenerate or recompile source. */
  retryBrowserView(id: string) {
    const browser = this.states[id]?.browser;
    if (!browser) return;
    this.release(id);
    this.prepareBrowser(id, browser);
  }

  state(id: string) {
    return this.states[id];
  }

  /** Published document tokens belong to the backend process, not the browser tab. */
  backendReconnected() {
    for (const [id, state] of Object.entries(this.states)) {
      const revision = (this.revisions.get(id) ?? 0) + 1;
      this.revisions.set(id, revision);
      if (state.browser && state.running && state.status === "ready" && this.downloadsWidgets) {
        void this.renew(id, state, state.browser, revision);
        continue;
      }
      this.stopWaiting(id);
      this.releaseCompiled(state.compiled);
      state.compiled = undefined;
      state.diagnostic = undefined;
      state.failure = undefined;
      state.downloaded = undefined;
      state.running = undefined;
      state.status = "building";
      void this.compile(id, state, state.source, revision);
    }
  }

  /**
   * A running widget has everything it needs and may hold unsaved work, so its frame stays. A new
   * publication lets it still load a font or image, whose addresses do not depend on the opening.
   */
  private async renew(
    id: string,
    state: InlineWidgetState,
    browser: WidgetBrowserOutput,
    revision: number,
  ) {
    try {
      const renewed = await this.inlineWidgets.open(browser);
      if (this.signal.aborted || this.revisions.get(id) !== revision || this.states[id] !== state)
        return this.releaseCompiled(renewed);
      this.releaseCompiled(state.renewed);
      state.renewed = renewed;
    } catch {
      // The widget itself goes on, and the next reconnect tries again.
    }
  }

  prepare(
    id: string,
    language: InlineWidgetLanguage,
    source: string,
    capability: InlineWidgetCapability = "display",
  ) {
    const current = this.states[id];
    if (
      current?.language === language &&
      current.source === source &&
      current.capability === capability
    )
      return;
    this.release(id);
    const state = observable<InlineWidgetState>({
      language,
      capability,
      source,
      status: "building",
    });
    this.states[id] = state;
    void this.compile(id, state, source);
  }

  /** Accepted browser output is immutable; neither reopen nor reconnect recompiles source. */
  prepareBrowser(id: string, browser: WidgetBrowserOutput) {
    if (this.states[id]?.browser?.digest === browser.digest) return;
    this.release(id);
    const state = observable<InlineWidgetState>({
      language: "react",
      capability: "display",
      source: "",
      browser,
      status: "building",
    });
    this.states[id] = state;
    void this.compile(id, state, "");
  }

  reportRuntimeError(id: string, diagnostic: string) {
    // Browsers announce a harmless layout loop this way. Nothing failed.
    if (diagnostic.startsWith("ResizeObserver loop")) return;
    this.fail(id, {
      failure: "widget",
      diagnostic,
      phase: this.states[id]?.running ? "running" : "starting",
      error: widgetError(diagnostic),
    });
  }

  private async compile(
    id: string,
    state: InlineWidgetState,
    source: string,
    expectedRevision?: number,
  ) {
    const revision = expectedRevision ?? (this.revisions.get(id) ?? 0) + 1;
    this.revisions.set(id, revision);
    // Capture the capability before awaiting: disposed Stores no longer have mounted Context.
    const widgets = this.inlineWidgets;
    try {
      const compiled = state.browser
        ? await widgets.open(state.browser)
        : await widgets.compile(state.language, source, state.capability);
      if (this.signal.aborted || this.revisions.get(id) !== revision || this.states[id] !== state) {
        void widgets.release(compiled.token).catch(() => undefined);
        return;
      }
      state.compiled = compiled;
      state.status = "ready";
      state.diagnostic = undefined;
      if (state.browser) this.waitForFrame(id);
    } catch (error) {
      if (this.signal.aborted || this.revisions.get(id) !== revision || this.states[id] !== state)
        return;
      state.compiled = undefined;
      this.fail(id, {
        failure: error instanceof ClientError && error.kind === "transport" ? "loading" : "widget",
        diagnostic: error instanceof Error ? error.message : String(error),
        phase: "opening",
        error,
      });
    }
  }
}
