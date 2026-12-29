import { expect, type Page } from "@playwright/test";
import { retainArtifactBrowser, seedArtifactScenario } from "./scenarios.ts";

export const drawingWidgetScenario = {
  name: "browser-drawing-widget",
  description:
    "A widget with unsaved work: in the chat, full screen in the same frame, while it downloads, and when its files did not arrive",
  states: ["inline", "fullscreen", "loading", "failed"],
} as const;

const sessionId = "00000000-0000-4000-8000-0000000000aa";
const title = "Sketch pad";

/** Keeps its strokes only in the page, so a reload of its frame would lose them. */
const source = `<style>
  html, body { height: 100%; margin: 0 }
  main { display: flex; flex-direction: column; gap: 8px; height: 100vh; min-height: 320px; box-sizing: border-box; padding: 12px }
  canvas { flex: 1; min-height: 0; width: 100%; touch-action: none; border: 1px solid var(--border); border-radius: 8px }
</style>
<main><canvas aria-label="Sketch"></canvas><output>0 strokes, not saved</output></main>
<script>
  const canvas = document.querySelector("canvas");
  const strokes = [];
  const draw = () => {
    const { width, height } = canvas.getBoundingClientRect();
    canvas.width = width * devicePixelRatio;
    canvas.height = height * devicePixelRatio;
    const context = canvas.getContext("2d");
    context.scale(devicePixelRatio, devicePixelRatio);
    context.strokeStyle = getComputedStyle(document.body).color;
    context.lineWidth = 3;
    context.lineCap = context.lineJoin = "round";
    for (const stroke of strokes) {
      context.beginPath();
      for (const [x, y] of stroke) context.lineTo(x, y);
      context.stroke();
    }
    document.querySelector("output").textContent = strokes.length + " strokes, not saved";
  };
  canvas.onpointerdown = (event) => {
    canvas.setPointerCapture(event.pointerId);
    strokes.push([[event.offsetX, event.offsetY]]);
  };
  canvas.onpointermove = (event) => {
    if (!canvas.hasPointerCapture(event.pointerId)) return;
    strokes.at(-1).push([event.offsetX, event.offsetY]);
    draw();
  };
  new ResizeObserver(draw).observe(canvas);
</script>`;

export async function seedDrawingWidget(
  paths: { cakeHome: string; project: string; userData: string },
  theme: "light" | "dark",
) {
  const files = { ...paths, home: paths.cakeHome };
  await seedArtifactScenario(
    files,
    theme,
    {
      protocol: "cake.artifact/v1",
      id: "sketch-pad",
      sessionId,
      revision: 1,
      kind: "widget",
      title,
      payload: {
        language: "html",
        source,
        browser: await retainArtifactBrowser(files, "html", source),
        brief: "A sketch pad",
        generationSessionId: "visual-generation",
      },
      fallback: { markdown: "A sketch pad for the Apple Pencil." },
      interaction: { mode: "present" },
    },
    true,
  );
}

async function drawWave(page: Page, top: number) {
  const canvas = page.locator(`iframe[title="${title}"]`).last().contentFrame().locator("canvas");
  const box = (await canvas.boundingBox())!;
  const point = (step: number) =>
    [
      box.x + 60 + ((box.width - 120) * step) / 40,
      box.y + box.height * top + Math.sin(step / 3) * 40,
    ] as const;
  await page.mouse.move(...point(0));
  await page.mouse.down();
  for (let step = 1; step <= 40; step += 1) await page.mouse.move(...point(step));
  await page.mouse.up();
}

export async function prepareDrawingWidget(page: Page, state: string) {
  await page.route("**/widget-assets/output/*", async (route) => {
    // Never answered: the download is still on its way.
    if (state === "loading") return;
    if (state === "failed") await route.fulfill({ status: 503 });
    else await route.continue();
  });
  await page.goto(new URL(`session/${sessionId}`, page.url()).href);
  if (state === "loading") {
    const loading = page.getByText("Loading widget…").last();
    await expect(loading).toBeVisible();
    await loading.scrollIntoViewIfNeeded();
    return;
  }
  if (state === "failed") {
    const failure = page.getByRole("alert").filter({ hasText: "Widget not loaded" }).last();
    await expect(failure).toBeVisible();
    await failure.scrollIntoViewIfNeeded();
    await expect(failure).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "Repair" })).toHaveCount(0);
    return;
  }
  const frame = page.locator(`iframe[title="${title}"]`).last();
  const strokes = frame.contentFrame().getByRole("status");
  await expect(strokes).toBeVisible();
  await expect(page.getByRole("status", { name: `Loading ${title}` })).toHaveCount(0);
  await frame.scrollIntoViewIfNeeded();
  await drawWave(page, 0.35);
  await expect(strokes).toHaveText("1 strokes, not saved");
  if (state === "inline") return;
  const inline = (await frame.boundingBox())!;
  await page
    .getByRole("button", { name: `View ${title} fullscreen` })
    .last()
    .click();
  await expect.poll(async () => (await frame.boundingBox())!.width).toBeGreaterThan(inline.width);
  await drawWave(page, 0.7);
  await expect(strokes).toHaveText("2 strokes, not saved");
}
