import type { WidgetBrowserOutput } from "../../contracts/widgets/widget-browser-output";
import { silenceLimit } from "../lib/silence-limit";

const STALLED_AFTER_SECONDS = 15;

/** The widget's files did not arrive. Its code is not at fault. */
export class WidgetDownloadError extends Error {
  override readonly name = "WidgetDownloadError";
  constructor(
    readonly code: "Stalled" | "Refused" | "Interrupted",
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export interface WidgetDownloads {
  /** `progress` gets the received part, from 0 to 1. */
  read(browser: WidgetBrowserOutput, progress: (part: number) => void): Promise<string>;
}

/**
 * Downloads saved widget output from its content address, which the browser keeps for good. Views
 * of the same output share one download, and a view that starts over joins the running one.
 */
export function makeWidgetDownloads(): WidgetDownloads {
  const running = new Map<
    string,
    { readonly document: Promise<string>; readonly listeners: Set<(part: number) => void> }
  >();
  return {
    read({ digest }, progress) {
      let download = running.get(digest);
      if (!download) {
        const listeners = new Set<(part: number) => void>();
        const document = receive(digest, (part) => {
          for (const listener of listeners) listener(part);
        }).finally(() => running.delete(digest));
        download = { document, listeners };
        running.set(digest, download);
      }
      download.listeners.add(progress);
      return download.document;
    },
  };
}

async function receive(digest: string, progress: (part: number) => void): Promise<string> {
  const stalled = new AbortController();
  const silence = silenceLimit(STALLED_AFTER_SECONDS, () => stalled.abort());
  try {
    const response = await fetch(`/widget-assets/output/${digest}`, {
      // The address names the content, so a kept copy is right however old it is.
      cache: "force-cache",
      signal: stalled.signal,
    });
    if (!response.ok || !response.body)
      throw new WidgetDownloadError(
        "Refused",
        `Cake did not return this widget's files (status ${response.status}).`,
      );
    const total = Number(response.headers.get("Cake-Content-Length"));
    const decoder = new TextDecoder();
    const reader = response.body.getReader();
    let received = 0;
    let document = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      silence.heard();
      received += value.byteLength;
      document += decoder.decode(value, { stream: true });
      if (total > 0) progress(Math.min(1, received / total));
    }
    return document + decoder.decode();
  } catch (error) {
    if (error instanceof WidgetDownloadError) throw error;
    throw stalled.signal.aborted
      ? new WidgetDownloadError(
          "Stalled",
          `Nothing arrived for ${STALLED_AFTER_SECONDS} seconds while this widget was downloading. Check the connection, then try again.`,
          { cause: error },
        )
      : new WidgetDownloadError(
          "Interrupted",
          "The connection was lost while this widget was downloading.",
          { cause: error },
        );
  } finally {
    silence.stop();
  }
}
