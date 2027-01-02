import type { CompiledInlineWidgetDocument } from "./inline-widget-service";
import { inlineWidgetErrorScript } from "./inline-widget-errors";
import { widgetFrameDocument } from "./inline-widget-frame-document";
import { withInlineWidgetLinks } from "./inline-widget-links";
import { inlineWidgetRuntime } from "./inline-widget-runtime";
import { withInlineWidgetScrollInput } from "./inline-widget-scroll-input";

export const inlineWidgetScheme = "cake-widget";

// One process-local publication authority shared by producers and host adapters.
// Documents are transient; revocation removes only the specified capability.
const documents = new Map<string, CompiledInlineWidgetDocument>();

/** Cake's current scripts. In the head, they run before anything that the widget contains. */
const headStart = inlineWidgetErrorScript;
const headEnd = ({ token, capability }: CompiledInlineWidgetDocument) =>
  withInlineWidgetScrollInput(
    withInlineWidgetLinks(
      `${capability ? inlineWidgetRuntime(token, capability) : ""}</head>`,
      token,
    ),
    token,
  ).slice(0, -"</head>".length);

/** A document as a frame runs it. */
export const openedWidgetDocument = (compiled: CompiledInlineWidgetDocument) =>
  compiled.document
    .replace("<head>", () => `<head>${headStart(compiled.token)}`)
    .replace("</head>", () => `${headEnd(compiled)}</head>`);

export function publishInlineWidget(compiled: CompiledInlineWidgetDocument) {
  documents.set(compiled.token, { ...compiled, document: openedWidgetDocument(compiled) });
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
  const compiled = documents.get(token);
  if (!compiled?.output) return undefined;
  const { digest, savedRuntime } = compiled.output;
  return widgetFrameDocument({
    token,
    digest,
    start: headStart(token),
    end: headEnd(compiled),
    ...(savedRuntime && { savedRuntime }),
  });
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
