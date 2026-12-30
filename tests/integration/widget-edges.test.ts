import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser } from "@playwright/test";
import { Effect } from "effect";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  inlineWidgetDocument,
  inlineWidgetFrame,
  inlineWidgetOutput,
  publishInlineWidget,
  revokeInlineWidget,
} from "../../src/services/widgets/inline-widget-document-registry";
import { compileInlineWidget } from "../../src/services/widgets/inline-widget-service";
import { WidgetBrowserOutputs } from "../../src/services/widgets/WidgetBrowserOutputs";
import { makeWidgetBrowserOutputsLive } from "../../src/services/widgets/WidgetBrowserOutputsLive";

const size = { width: 1180, height: 820 };
let browser: Browser;
let root: string;
beforeAll(async () => {
  [browser, root] = await Promise.all([
    chromium.launch(),
    mkdtemp(join(tmpdir(), "cake-widget-edges-")),
  ]);
});
afterAll(async () => {
  await browser?.close();
  if (root) await rm(root, { recursive: true, force: true });
});

/** Saves a widget, reopens the saved bytes and measures it in a frame at the size of a window. */
async function measure(
  language: "react" | "html",
  source: string,
  options: { presentation?: "inline" | "workspace"; downloaded?: boolean } = {},
) {
  const compiled = await compileInlineWidget(language, source, "artifact");
  const reopened = await Effect.runPromise(
    Effect.gen(function* () {
      const outputs = yield* WidgetBrowserOutputs;
      return yield* outputs.open(yield* outputs.retain(compiled));
    }).pipe(Effect.provide(makeWidgetBrowserOutputsLive(root))),
  );
  const { token } = publishInlineWidget(reopened);
  const page = await browser.newPage({ viewport: size });
  try {
    const presentation = JSON.stringify({
      presentation: options.presentation ?? "workspace",
      sizing: "viewport",
    });
    const saved = inlineWidgetOutput(reopened.output!.digest, "")!.data.toString();
    await page.route("http://cake.test/**", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: route.request().url().includes("/widget")
          ? options.downloaded
            ? inlineWidgetFrame(token)
            : inlineWidgetDocument(token)
          : `<!doctype html><style>body{margin:0}iframe{display:block;border:0;width:100vw;height:100vh}</style>
             <script>addEventListener("message", ({ data, source }) => {
               if (data.type === "document-request") source.postMessage({ source: "cake-widget-host", token: data.token, type: "document", value: ${JSON.stringify(saved).replaceAll("<", "\\u003c")} }, "*");
             })</script>
             <iframe sandbox="allow-scripts" src="/widget#cake-widget=${encodeURIComponent(presentation)}"></iframe>`,
      }),
    );
    await page.goto("http://cake.test/");
    const target = page.frameLocator("iframe").getByTestId("content");
    await target.waitFor();
    return await target.boundingBox();
  } finally {
    await page.close();
    revokeInlineWidget(token);
  }
}

const everyEdge = { x: 0, y: 0, ...size };
const react = (body: string) => `export default function Widget() { return ${body}; }`;

it("any widget reaches the edges when its CSS removes the page padding", async () => {
  const fill = '<main data-testid="content" style="height:100%"><canvas></canvas></main>';
  expect(await measure("html", `<style>body{padding:0}</style>${fill}`)).toEqual(everyEdge);
});

it("widgets with text keep their space, also when they fill the height", async () => {
  const space = { x: 16, y: 16, width: size.width - 32 };
  for (const [language, source] of [
    ["html", '<main data-testid="content"><h1 style="margin:0">Plan</h1><input></main>'],
    [
      "html",
      '<main data-testid="content" style="height:100%"><h1 style="margin:0">Plan</h1><canvas></canvas></main>',
    ],
    ["react", react('<main data-testid="content"><h1 style={{ margin: 0 }}>Plan</h1></main>')],
  ] as const)
    expect(await measure(language, source)).toMatchObject(space);
});
