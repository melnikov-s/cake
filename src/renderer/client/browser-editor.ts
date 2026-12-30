import { editorOriginMeta, editorPortMeta } from "../../contracts/vscode/editor-page";

/** Where the page at `app` reaches the browser editor: on another origin than Cake, and over HTTPS
 * only at an address that was set up for it. */
export function browserEditorOrigin(
  app: URL,
  { editorPort, editorOrigin }: { readonly editorPort?: number; readonly editorOrigin?: string },
): string {
  if (app.protocol === "https:") {
    if (!editorOrigin)
      throw new Error("Browser VS Code requires a configured public HTTPS editor origin");
    if (
      !URL.canParse(editorOrigin) ||
      new URL(editorOrigin).origin !== editorOrigin ||
      !editorOrigin.startsWith("https://") ||
      editorOrigin === app.origin
    )
      throw new Error("Invalid public HTTPS editor origin: it must differ from Cake's origin");
    return editorOrigin;
  }
  if (
    app.protocol !== "http:" ||
    editorPort === undefined ||
    !Number.isInteger(editorPort) ||
    editorPort < 1 ||
    editorPort > 65535
  )
    throw new Error("Invalid isolated editor lease port");
  const editor = new URL(app.origin);
  editor.port = String(editorPort);
  if (editor.origin === app.origin) throw new Error("Editor origin must differ from Cake");
  return editor.origin;
}

/** Whether Cake's listener serves an editor that this page can show. Known before it connects. */
export function pageHasEditor(page: Document, { href }: Pick<Location, "href">): boolean {
  const content = (name: string) =>
    page.querySelector<HTMLMetaElement>(`meta[name="${name}"]`)?.content;
  const port = content(editorPortMeta);
  const editorOrigin = content(editorOriginMeta);
  try {
    browserEditorOrigin(new URL(href), {
      ...(port ? { editorPort: Number(port) } : null),
      ...(editorOrigin ? { editorOrigin } : null),
    });
    return true;
  } catch {
    return false;
  }
}
