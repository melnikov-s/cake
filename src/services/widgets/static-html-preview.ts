import { staticHtmlDocument } from "../../utils/static-html-document";
import type { CompiledInlineWidgetDocument } from "./inline-widget-service";

function reportReady(token: string) {
  const send = (type: string, value: number | boolean) =>
    parent.postMessage({ source: "cake-inline-widget", token, type, value }, "*");
  addEventListener("load", () => {
    send("height", document.documentElement.scrollHeight);
    send("ready", true);
  });
}

/**
 * Static HTML as the user will see it, for one screenshot. Cake's script comes before the page's
 * policy, which only then forbids every script, so nothing in the HTML itself can run.
 */
export function staticHtmlPreview(html: string): CompiledInlineWidgetDocument {
  const token = crypto.randomUUID();
  return {
    token,
    document: staticHtmlDocument(
      html,
      `<script>(${reportReady.toString()})(${JSON.stringify(token)});</script>`,
    ),
  };
}
