import { Option, Schema } from "effect";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Markdown } from "@/components/ai-elements/markdown";
import { WidgetFailure } from "./widget-failure";
import { WidgetLoading } from "./widget-loading";
import { cn } from "@/lib/utils";
import { useWidgetUpdates } from "../hooks/use-widget-updates";
import type { ArtifactNavigationContext } from "../../contracts/artifacts/artifact-navigation-context";
import { observer } from "r-state-tree/react";
import type { CakeArtifactV1 } from "../../contracts/artifacts/artifact-contract";
import {
  artifactStateRequestEnvelope,
  inlineWidgetMessageSchema,
} from "../../utils/inline-widget-message";
import type { InlineWidgetStore } from "../stores/InlineWidgetStore";
import { InlineWidgetFrame } from "./inline-widget-frame";
import { decodeArtifactLineageId } from "../../contracts/artifacts/artifact-lineage";
import { ArtifactState, ArtifactStateConflict } from "../../contracts/artifacts/artifact-state";
import { artifactStateWireError } from "../../contracts/widgets/artifact-state-wire";
import { useWidgetSpeech } from "../hooks/use-widget-speech";
import { useWidgetView } from "../hooks/use-widget-view";
import type { WidgetSurface } from "../../contracts/widgets/widget-view";
import type { WidgetViewStore } from "../stores/WidgetViewStore";
import { WidgetToolbar } from "./widget-toolbar";
import { UnsentVoiceControls } from "./chat-conversation-controls";
import {
  decodeWidgetComposerAttachInput,
  widgetComposerInputError,
} from "../../contracts/widgets/widget-composer-item";

const detachedState = Schema.decodeUnknownSync(Schema.fromJsonString(ArtifactState));

/** What the widget's code gets to know about a save that somebody else's save refused. */
const stateConflict = (error: unknown) => {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof ArtifactStateConflict
    ? { conflict: { path: cause.path ?? null, version: cause.actualVersion } }
    : null;
};

interface WidgetFrameProps {
  artifact: Extract<CakeArtifactV1, { kind: "widget" }>;
  inlineWidgets?: InlineWidgetStore;
  stateSessionId?: string;
  linkedStateOnly?: boolean;
  attachmentId?: string;
  viewSession?: ArtifactNavigationContext["session"];
  onInteraction?(): void;
  fill?: boolean;
  presentation?: "inline" | "workspace";
}
interface WidgetArtifactProps extends WidgetFrameProps {
  surface: WidgetSurface;
  /** The chat that shows this view. Null for none; without a value it is the open conversation. */
  chatSessionId?: string | null;
  /** The host's toolbar. Null until it is there; without one the buttons sit above the frame. */
  toolbar?: HTMLElement | null;
  /** Shows this view full screen without a new document. Missing where it already is or can't be. */
  onFullscreen?(): void;
}

/** Another widget in the same place is another view: nothing of the last one stays. */
export function WidgetArtifact(props: WidgetArtifactProps) {
  return <WidgetView key={props.artifact.id} {...props} />;
}

const WidgetView = observer(function WidgetView({
  surface,
  chatSessionId,
  toolbar,
  onFullscreen,
  ...frame
}: WidgetArtifactProps) {
  const { inlineWidgets, viewSession, fill, presentation } = frame;
  const id = useId();
  const views = inlineWidgets?.props.views;
  const view = views?.find(id);
  // A newer revision would replace the document that holds the unsent work.
  const shown = useRef(frame.artifact);
  if (!view?.listens) shown.current = frame.artifact;
  const artifact = shown.current;
  const sessionId =
    chatSessionId === undefined
      ? viewSession === undefined
        ? inlineWidgets?.navigationContext?.session?.sessionId
        : viewSession?.sessionId
      : (chatSessionId ?? undefined);
  const chat = sessionId ? views?.props.chat(sessionId) : undefined;
  const { kind, title } = chat ?? {};
  const onFullscreenRef = useRef(onFullscreen);
  onFullscreenRef.current = onFullscreen;
  const canOpenFullscreen = Boolean(onFullscreen);
  useLayoutEffect(() => {
    views?.show(id, {
      surface,
      origin: {
        lineageId: decodeArtifactLineageId(artifact.id),
        revision: artifact.revision,
        ...(artifact.title ? { title: artifact.title.slice(0, 512) } : null),
      },
      chat: sessionId && kind && title ? { sessionId, kind, title } : null,
      ...(canOpenFullscreen && { openFullscreen: () => onFullscreenRef.current?.() }),
    });
  }, [
    views,
    id,
    surface,
    artifact.id,
    artifact.revision,
    artifact.title,
    sessionId,
    kind,
    title,
    canOpenFullscreen,
  ]);
  useLayoutEffect(() => () => views?.close(id), [views, id]);
  const controls = view && (
    <WidgetToolbar view={view} divided={Boolean(toolbar) && surface !== "window"} />
  );
  return (
    <div className={cn("flex min-w-0 flex-col", fill && "h-full min-h-0")}>
      {toolbar
        ? createPortal(controls, toolbar)
        : toolbar === undefined &&
          view?.hasControls && (
            <div
              className={cn(
                "flex shrink-0 justify-end px-2 py-1",
                presentation === "inline"
                  ? // The transcript's Fullscreen button floats in this corner.
                    "pr-10"
                  : "border-b border-hairline-subtle",
              )}
            >
              {controls}
            </div>
          )}
      <div className={cn("relative", fill && "min-h-0 flex-1")}>
        <WidgetFrame {...frame} artifact={artifact} view={view} />
        {view?.conversation && (
          <UnsentVoiceControls
            conversation={view.props.views.props.voice!.mode}
            // On an iPad, the corner belongs to the system: it resizes the window or opens a note.
            className="absolute right-3 bottom-3 z-10 touch:right-8 touch:bottom-8 rounded-full border border-border/85 bg-popover/95 p-1 shadow-md backdrop-blur-xl"
          />
        )}
      </div>
    </div>
  );
});

const WidgetFrame = observer(function WidgetFrame({
  artifact,
  inlineWidgets,
  view,
  stateSessionId,
  linkedStateOnly,
  attachmentId,
  viewSession,
  onInteraction,
  fill = false,
  presentation = "workspace",
}: WidgetFrameProps & { view: WidgetViewStore | undefined }) {
  const instance = useId();
  const id = `${stateSessionId ?? "catalog"}:widget:${artifact.id}:${artifact.revision}:${instance}`;
  const browserDigest = artifact.payload.browser.digest;
  const state = inlineWidgets?.state(id);
  const liveState = inlineWidgets?.artifactStates[id];
  const navigation = inlineWidgets?.navigationContext;
  const openView = view?.viewId ?? null;
  const surface = view?.source.surface ?? null;
  const chat = view?.source.chat ?? null;
  const canOpenFullscreen = Boolean(view?.source.openFullscreen);
  const postContext = useCallback(() => {
    if (!state?.compiled) return;
    iframe.current?.contentWindow?.postMessage(
      {
        source: "cake-artifact-host",
        token: state.compiled.token,
        type: "context",
        value: {
          ...navigation,
          session: viewSession === undefined ? (navigation?.session ?? null) : viewSession,
          viewId: id,
          openView,
          surface,
          chat: chat && { ...chat },
          canOpenFullscreen,
        },
      },
      "*",
    );
  }, [id, navigation, state?.compiled, viewSession, openView, surface, chat, canOpenFullscreen]);
  const iframe = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(220);
  const [readyToken, setReadyToken] = useState<string>();
  const loadDocument = useCallback(
    async (token: string) => inlineWidgets?.downloadDocument(id, token),
    [id, inlineWidgets],
  );
  const activeToken = state?.status === "error" ? undefined : state?.compiled?.token;
  useWidgetView(iframe, activeToken, view);
  useWidgetSpeech(iframe, activeToken, inlineWidgets?.speech);
  useWidgetUpdates(iframe, activeToken, inlineWidgets, id);
  useEffect(postContext, [postContext]);
  useLayoutEffect(
    () => (inlineWidgets && view ? inlineWidgets.showIn(id, view) : undefined),
    [id, inlineWidgets, view],
  );
  useEffect(() => {
    if (inlineWidgets) inlineWidgets.prepareBrowser(id, { digest: browserDigest });
    if (inlineWidgets)
      inlineWidgets.bindArtifactState(
        id,
        stateSessionId,
        decodeArtifactLineageId(artifact.id),
        attachmentId,
        linkedStateOnly,
      );
    return () => {
      inlineWidgets?.release(id);
      inlineWidgets?.releaseArtifactState(id);
    };
  }, [
    artifact.id,
    attachmentId,
    browserDigest,
    id,
    inlineWidgets,
    linkedStateOnly,
    stateSessionId,
  ]);
  useEffect(() => {
    if (!state?.compiled) return;
    if (liveState?.error)
      iframe.current?.contentWindow?.postMessage(
        {
          source: "cake-artifact-host",
          token: state.compiled.token,
          type: "state-error",
          value: liveState.error,
        },
        "*",
      );
    else if (liveState?.current)
      iframe.current?.contentWindow?.postMessage(
        {
          source: "cake-artifact-host",
          token: state.compiled.token,
          type: "state",
          value: detachedState(JSON.stringify(liveState.current)),
        },
        "*",
      );
  }, [state?.compiled, liveState?.current, liveState?.error]);
  useLayoutEffect(() => {
    if (!inlineWidgets) return;
    const receive = (event: MessageEvent) => {
      if (event.source !== iframe.current?.contentWindow || !state?.compiled) return;
      const envelope = Schema.decodeUnknownOption(artifactStateRequestEnvelope)(event.data);
      const parsed = Schema.decodeUnknownOption(inlineWidgetMessageSchema)(event.data);
      const wireError =
        Option.isSome(envelope) && envelope.value.type === "artifact-state-replace"
          ? artifactStateWireError(envelope.value.value.value)
          : undefined;
      if (
        (Option.isNone(parsed) || wireError) &&
        Option.isSome(envelope) &&
        envelope.value.token === state.compiled.token
      ) {
        iframe.current?.contentWindow?.postMessage(
          {
            source: "cake-artifact-host",
            token: state.compiled.token,
            type: "state-result",
            value: {
              id: envelope.value.value.id,
              ok: false,
              error: wireError
                ? `Invalid artifact state: ${wireError}`
                : envelope.value.type === "artifact-state-update"
                  ? 'Invalid artifact state update: 1 to 1000 edits such as {op:"set",path:"/title",value} or {op:"remove",path:"/title"}, JSON values, and expectedVersion a nonnegative integer'
                  : "Invalid artifact state request: value must be JSON and expectedVersion a nonnegative integer",
            },
          },
          "*",
        );
        return;
      }
      if (Option.isNone(parsed) || parsed.value.token !== state.compiled.token) return;
      if (parsed.value.type === "artifact-interaction") onInteraction?.();
      // DOMContentLoaded's state handshake also delivers the latest navigation snapshot.
      if (parsed.value.type === "artifact-state-read" || parsed.value.type === "ready")
        postContext();
      // The first size arrives as soon as the page is there. "ready" also waits for its fonts.
      if (parsed.value.type === "height" || parsed.value.type === "ready")
        inlineWidgets.browserViewRunning(id, state.compiled.token);
      if (parsed.value.type === "ready") setReadyToken(state.compiled.token);
      if (parsed.value.type === "height")
        setHeight(Math.max(120, Math.min(1_200, Math.ceil(parsed.value.value))));
      if (parsed.value.type === "error")
        inlineWidgets.reportRuntimeError(id, String(parsed.value.value));
      if (parsed.value.type === "problem")
        inlineWidgets.reportProblem(id, parsed.value.value.kind, parsed.value.value.text);
      if (
        parsed.value.type === "artifact-tool-call" ||
        parsed.value.type === "artifact-cake-call"
      ) {
        const message = parsed.value;
        const token = state.compiled.token;
        const target = iframe.current?.contentWindow;
        const operation =
          message.type === "artifact-tool-call"
            ? inlineWidgets.callArtifactTool(id, message.value.name, message.value.input)
            : inlineWidgets.callArtifactCake(id, message.value.command, message.value.input);
        void operation.then(
          (result) =>
            target?.postMessage(
              {
                source: "cake-artifact-host",
                token,
                type: "call-result",
                value: { id: message.value.id, ok: true, result },
              },
              "*",
            ),
          (error) =>
            target?.postMessage(
              {
                source: "cake-artifact-host",
                token,
                type: "call-result",
                value: {
                  id: message.value.id,
                  ok: false,
                  error: error instanceof Error ? error.message : String(error),
                },
              },
              "*",
            ),
        );
      }
      if (parsed.value.type === "composer-attach" || parsed.value.type === "composer-targets") {
        const message = parsed.value;
        const token = state.compiled.token;
        const target = iframe.current?.contentWindow;
        const session =
          viewSession === undefined ? (navigation?.session ?? null) : (viewSession ?? null);
        const request =
          message.type === "composer-attach"
            ? decodeWidgetComposerAttachInput(message.value.item)
            : undefined;
        // The rendering host owns the widget origin; the iframe supplies only the item.
        const operation = !request
          ? Promise.resolve(inlineWidgets.composerTargets(session))
          : request._tag === "Failure"
            ? Promise.resolve({ ok: false, error: widgetComposerInputError(request.failure) })
            : inlineWidgets.attachToComposer(
                {
                  lineageId: decodeArtifactLineageId(artifact.id),
                  revision: artifact.revision,
                  ...(artifact.title ? { title: artifact.title.slice(0, 512) } : null),
                },
                request.success,
                session,
              );
        void operation.then(
          (result) =>
            target?.postMessage(
              {
                source: "cake-artifact-host",
                token,
                type: "call-result",
                value: { id: message.value.id, ok: true, result },
              },
              "*",
            ),
          (error) =>
            target?.postMessage(
              {
                source: "cake-artifact-host",
                token,
                type: "call-result",
                value: {
                  id: message.value.id,
                  ok: false,
                  error: error instanceof Error ? error.message : String(error),
                },
              },
              "*",
            ),
        );
      }
      if (
        parsed.value.type === "artifact-state-read" ||
        parsed.value.type === "artifact-state-replace" ||
        parsed.value.type === "artifact-state-update"
      ) {
        const message = parsed.value;
        const token = state.compiled.token;
        const target = iframe.current?.contentWindow;
        const operation =
          message.type === "artifact-state-read"
            ? inlineWidgets.readArtifactState(id)
            : message.type === "artifact-state-replace"
              ? inlineWidgets.saveArtifactState(
                  id,
                  message.value.value,
                  message.value.expectedVersion,
                )
              : inlineWidgets.updateArtifactState(id, {
                  expectedVersion: message.value.expectedVersion,
                  edits: message.value.edits,
                  ...(message.value.initial === undefined
                    ? null
                    : { initial: message.value.initial }),
                });
        void operation.then(
          (next) =>
            target?.postMessage(
              {
                source: "cake-artifact-host",
                token,
                type: "state-result",
                value: { id: message.value.id, ok: true, state: next },
              },
              "*",
            ),
          (error) =>
            target?.postMessage(
              {
                source: "cake-artifact-host",
                token,
                type: "state-result",
                value: {
                  id: message.value.id,
                  ok: false,
                  error: error instanceof Error ? error.message : String(error),
                  ...stateConflict(error),
                },
              },
              "*",
            ),
        );
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [
    artifact.id,
    artifact.revision,
    artifact.title,
    id,
    inlineWidgets,
    navigation?.session,
    state?.compiled,
    onInteraction,
    postContext,
    viewSession,
  ]);

  if (!inlineWidgets) return <Markdown>{artifact.fallback.markdown}</Markdown>;
  if (state?.status === "error")
    return (
      <div>
        <WidgetFailure
          diagnostic={state.diagnostic ?? "Widget view unavailable"}
          retry={() => inlineWidgets.retryBrowserView(id)}
          loading={state.failure === "loading"}
          repair={
            inlineWidgets.canRepair && state.failure !== "loading"
              ? () =>
                  inlineWidgets.repair(id, artifact, state.diagnostic ?? "Widget view unavailable")
              : undefined
          }
        />
        <Markdown>{artifact.fallback.markdown}</Markdown>
      </div>
    );
  if (!state?.compiled)
    return (
      <div className={cn("relative min-h-55", fill && "h-full")}>
        <WidgetLoading title={artifact.title ?? artifact.id} />
      </div>
    );
  return (
    <div
      className={cn("relative flex flex-col", fill && "h-full min-h-0")}
      data-widget-view-id={id}
      data-widget-view-ready={readyToken === state.compiled.token}
    >
      <InlineWidgetFrame
        ref={iframe}
        className={fill ? "min-h-0 flex-1" : undefined}
        title={artifact.title ?? artifact.id}
        compiled={state.compiled}
        downloads
        loadDocument={inlineWidgets.downloadsWidgets ? loadDocument : undefined}
        presentation={presentation}
        style={fill ? undefined : { height }}
      />
      {!state.running && (
        <WidgetLoading title={artifact.title ?? artifact.id} downloaded={state.downloaded} />
      )}
    </div>
  );
});
