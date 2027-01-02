/** Stands for the token of an opening in saved browser output, so that its bytes never change. */
export const widgetTokenPlaceholder = "__CAKE_WIDGET_TOKEN__";

/** The characters that Cake's own script takes up in a document from before it was added at opening. */
export interface SavedRuntime {
  readonly from: number;
  readonly to: number;
}

interface FrameValues {
  readonly token: string;
  readonly placeholder: string;
  readonly assets: string;
  readonly start: string;
  readonly end: string;
  readonly savedRuntime?: SavedRuntime;
}

/** Runs inside the sandboxed frame, whose origin, address and policy stay the same afterwards. */
function receiveDocument({ token, placeholder, assets, start, end, savedRuntime }: FrameValues) {
  addEventListener("message", (event) => {
    const message = event.data;
    if (
      event.source !== parent ||
      message?.source !== "cake-widget-host" ||
      message.token !== token ||
      message.type !== "document"
    )
      return;
    const saved = String(message.value);
    const html = (
      savedRuntime ? saved.slice(0, savedRuntime.from) + saved.slice(savedRuntime.to) : saved
    )
      .replaceAll(`./${placeholder}/assets/`, assets)
      .replaceAll(placeholder, token)
      .replace("<head>", () => `<head>${start}`)
      .replace("</head>", () => `${end}</head>`);
    document.open();
    document.write(html);
    document.close();
  });
  parent.postMessage({ source: "cake-inline-widget", token, type: "document-request" }, "*");
}

/**
 * The small part of a widget that differs each time it is opened. A browser gets the large part
 * from an address based on its content, can keep it, and hands it to this page.
 */
export function widgetFrameDocument(options: {
  readonly token: string;
  readonly digest: string;
  readonly start: string;
  readonly end: string;
  readonly savedRuntime?: SavedRuntime;
}) {
  const values: FrameValues = {
    token: options.token,
    placeholder: widgetTokenPlaceholder,
    assets: `../output/${options.digest}/assets/`,
    start: options.start,
    end: options.end,
    ...(options.savedRuntime && { savedRuntime: options.savedRuntime }),
  };
  const json = JSON.stringify(values).replaceAll("<", "\\u003c");
  return `<!doctype html><html><head><meta charset="utf-8"><script>(${receiveDocument.toString()})(${json});</script></head><body></body></html>`;
}
