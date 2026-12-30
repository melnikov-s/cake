import type { CompiledInlineWidgetDocument } from "./inline-widget-service";
import { drawingFrameScript } from "./excalidraw-frame";
import { inlineWidgetErrorScript } from "./inline-widget-errors";
import { widgetFrameDocument } from "./inline-widget-frame-document";
import { withInlineWidgetLayout } from "./inline-widget-layout";
import { withInlineWidgetLinks } from "./inline-widget-links";
import { withInlineWidgetScrollInput } from "./inline-widget-scroll-input";

export const inlineWidgetScheme = "cake-widget";

// One process-local publication authority shared by producers and host adapters.
// Documents are transient; revocation removes only the specified capability.
const documents = new Map<string, CompiledInlineWidgetDocument>();

const withHostScripts = (document: string, token: string) =>
  withInlineWidgetLayout(
    withInlineWidgetScrollInput(withInlineWidgetLinks(document, token), token).replace(
      "</head>",
      () => drawingFrameScript(token) + "</head>",
    ),
  );

export function publishInlineWidget(compiled: CompiledInlineWidgetDocument) {
  documents.set(compiled.token, {
    ...compiled,
    document: withHostScripts(compiled.document, compiled.token).replace(
      "<head>",
      () => `<head>${inlineWidgetErrorScript(compiled.token)}`,
    ),
  });
  return { token: compiled.token, url: `${inlineWidgetScheme}://document/${compiled.token}` };
}

export function inlineWidgetDocument(token: string): string | undefined {
  return documents.get(token)?.document;
}

/** Exact snapshot resources only: never a filesystem path or a package resolver. */
export function inlineWidgetResource(token: string, path: string) {
  const compiled = documents.get(token);
  if (!compiled) return undefined;
  if (path === "")
    return { data: Buffer.from(compiled.document), contentType: "text/html; charset=utf-8" };
  return compiled.assets?.find((asset) => asset.path === path);
}

/** The page of one opening, which receives the saved output from its host. */
export function inlineWidgetFrame(token: string): string | undefined {
  const output = documents.get(token)?.output;
  return (
    output &&
    widgetFrameDocument({
      token,
      digest: output.digest,
      start: inlineWidgetErrorScript(token),
      end: withHostScripts("</head>", token).slice(0, -"</head>".length),
    })
  );
}

/** Saved output by its content, only while some opening of it is published. */
export function inlineWidgetOutput(digest: string, path: string) {
  for (const { output, assets } of documents.values()) {
    if (output?.digest !== digest) continue;
    // Plain text: only the sandboxed frame may run it, never a page at Cake's own address.
    return path === ""
      ? { data: output.document, contentType: "text/plain; charset=utf-8" }
      : assets?.find((asset) => asset.path === path);
  }
  return undefined;
}

/** Releases one transient compiled capability without disturbing mounted published widgets. */
export function revokeInlineWidget(token: string) {
  documents.delete(token);
}
