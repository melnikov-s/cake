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
const board = '<div className="excalidraw" data-testid="content" style={{ height: "100%" }} />';
const react = (body: string) => `export default function Widget() { return ${body}; }`;
/** The layout of Cake's Excalidraw template before it reached the edges itself. */
const savedBoard = react(
  `<main><div style={{ height: 640, width: "100%" }}>${board}</div><p role="status" hidden /></main>`,
);

it.each([
  ["from Cake's previous template", savedBoard],
  [
    "that an agent sized around the padding",
    react(`<div style={{ height: "calc(100vh - 32px)" }}>${board}</div>`),
  ],
  [
    "from Cake's current template",
    react(
      `<main style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 360 }}><style>{"body { padding: 0 }"}</style><div style={{ flex: 1, minHeight: 0, width: "100%" }}>${board}</div></main>`,
    ),
  ],
])("a saved Excalidraw board %s reaches every edge of its window", async (_name, source) => {
  expect(await measure("react", source)).toEqual(everyEdge);
  // A browser gets the saved page separately and writes it into the frame.
  expect(await measure("react", source, { downloaded: true })).toEqual(everyEdge);
});

it("a saved board keeps its own height in a chat", async () => {
  expect(await measure("react", savedBoard, { presentation: "inline" })).toEqual({
    ...everyEdge,
    height: 640,
  });
});

it("a save message stays visible under a saved board", async () => {
  const box = await measure(
    "react",
    savedBoard.replace(
      '<p role="status" hidden />',
      '<p role="alert" style={{ margin: 0, height: 40 }}>Could not save drawing</p>',
    ),
  );
  expect(box).toEqual({ ...everyEdge, height: size.height - 40 });
});

it("any widget reaches the edges when its CSS removes the page padding", async () => {
  const fill = '<main data-testid="content" style="height:100%"><canvas></canvas></main>';
  expect(await measure("html", `<style>body{padding:0}</style>${fill}`)).toEqual(everyEdge);
});

it("widgets with text keep their space, also when they fill the height or contain a board", async () => {
  const space = { x: 16, y: 16, width: size.width - 32 };
  for (const [language, source] of [
    ["html", '<main data-testid="content"><h1 style="margin:0">Plan</h1><input></main>'],
    [
      "html",
      '<main data-testid="content" style="height:100%"><h1 style="margin:0">Plan</h1><canvas></canvas></main>',
    ],
    ["react", react('<main data-testid="content"><h1 style={{ margin: 0 }}>Plan</h1></main>')],
    [
      "react",
      react(
        '<main data-testid="content"><h1 style={{ margin: 0 }}>Plan</h1><div style={{ height: 300 }}><div className="excalidraw" /></div></main>',
      ),
    ],
  ] as const)
    expect(await measure(language, source)).toMatchObject(space);
});
