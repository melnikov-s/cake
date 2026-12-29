import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useEditorColorTheme } from "../lib/resolved-color-theme";
import { readWidgetTheme } from "../lib/widget-theme";
import { cn } from "@/lib/utils";
import type { CompiledInlineWidget } from "../../contracts/widgets/inline-widget-contract";
import { widgetDocumentUrl } from "../lib/widget-document-url";
import { Option, Schema } from "effect";
import {
  inlineWidgetDocumentRequest,
  inlineWidgetEscapeMessage,
  inlineWidgetLinkMessage,
  inlineWidgetScrollInputMessage,
} from "../../utils/inline-widget-link-message";
import { useMarkdownLinkActions } from "./ai-elements/markdown";
import { openWidgetLink } from "../lib/open-widget-link";
import { fullscreenFrameEscapeEvent } from "../lib/fullscreen-escape";

/** Authoritative opaque-origin execution frame for compiled Cake widgets. */
export const InlineWidgetFrame = forwardRef<
  HTMLIFrameElement,
  {
    title: string;
    compiled: CompiledInlineWidget;
    className?: string;
    style?: CSSProperties;
    presentation?: "inline" | "workspace";
    sizing?: "viewport" | "content";
    /** Artifact-owned export controls may download generated local files. */
    downloads?: boolean;
    /** Gets the saved document for a frame that asks for it. Without it, the frame loads its own. */
    loadDocument?: (token: string) => Promise<string | undefined>;
  }
>(function InlineWidgetFrame(
  {
    title,
    compiled,
    className,
    style,
    presentation = "workspace",
    sizing = "viewport",
    downloads = false,
    loadDocument,
  },
  ref,
) {
  const colorTheme = useEditorColorTheme();
  const linkActions = useMarkdownLinkActions();
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const receive = (event: MessageEvent<unknown>) => {
      const element = frame.current;
      if (!element || event.source !== element.contentWindow) return;
      const escape = Schema.decodeUnknownOption(inlineWidgetEscapeMessage)(event.data);
      if (Option.isSome(escape) && escape.value.token === compiled.token) {
        element.dispatchEvent(new Event(fullscreenFrameEscapeEvent, { bubbles: true }));
        return;
      }
      const input = Schema.decodeUnknownOption(inlineWidgetScrollInputMessage)(event.data);
      if (Option.isSome(input) && input.value.token === compiled.token) {
        frame.current?.dispatchEvent(
          new CustomEvent("transcript-reader-input", { bubbles: true, detail: input.value.value }),
        );
        return;
      }
      if (!linkActions) return;
      const parsed = Schema.decodeUnknownOption(inlineWidgetLinkMessage)(event.data);
      if (Option.isNone(parsed) || parsed.value.token !== compiled.token) return;
      openWidgetLink(parsed.value.value.url, linkActions);
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [compiled.token, linkActions]);
  const postPresentation = useCallback(() => {
    frame.current?.contentWindow?.postMessage(
      {
        source: "cake-widget-host",
        token: compiled.token,
        type: "presentation",
        value: { theme: readWidgetTheme(colorTheme), presentation, sizing },
      },
      "*",
    );
  }, [colorTheme, compiled.token, presentation, sizing]);
  const latestPresentation = useRef(postPresentation);
  useEffect(() => {
    latestPresentation.current = postPresentation;
    postPresentation();
  }, [postPresentation]);
  useEffect(() => {
    if (!loadDocument) return;
    const { token } = compiled;
    const receive = (event: MessageEvent<unknown>) => {
      const target = frame.current?.contentWindow;
      if (!target || event.source !== target) return;
      const request = Schema.decodeUnknownOption(inlineWidgetDocumentRequest)(event.data);
      if (Option.isNone(request) || request.value.token !== token) return;
      void loadDocument(token).then((document) => {
        if (document === undefined || frame.current?.contentWindow !== target) return;
        target.postMessage(
          { source: "cake-widget-host", token, type: "document", value: document },
          "*",
        );
        // The page that asked could not take over what changed during the download.
        latestPresentation.current();
      });
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [compiled, loadDocument]);
  // The initial theme is carried before first paint. Live changes are posted,
  // never assigned to src: reloading would erase widget interaction state.
  const [initial] = useState(() =>
    encodeURIComponent(
      JSON.stringify({ theme: readWidgetTheme(colorTheme), presentation, sizing }),
    ),
  );
  useImperativeHandle(ref, () => frame.current!, [compiled.token]);
  const url = widgetDocumentUrl(compiled, window.location, loadDocument !== undefined);
  if (!url) return null;
  const src = `${url}#cake-widget=${initial}`;
  return (
    <iframe
      ref={frame}
      onLoad={postPresentation}
      title={title}
      sandbox={downloads ? "allow-scripts allow-downloads" : "allow-scripts"}
      referrerPolicy="no-referrer"
      src={src}
      className={cn("block min-h-0 w-full border-none", className)}
      style={style}
    />
  );
});
