import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { asked, replied, seedPermanentChat } from "../../tests/helpers/permanentChat";
import { CAKE_CHAT_SESSION_ID } from "../../src/contracts/cake-chats/cake-chat-identity";
import { pdfFile, pdfStream } from "../../tests/fixtures/pdf-file";
import type { seedArtifact, VisualCaptureScenario } from "./scenarios";

export const browserFileNavigationScenario = {
  name: "browser-file-navigation",
  description:
    "Going from image to image and PDF to PDF of a chat in full screen, back to messages that are not loaded",
  states: ["default", "first", "missing", "pdf", "pdf-chat", "swipe"],
} as const;

const scene = (title: string, color: string, width: number, height: number) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#f7f6f2"/><rect width="100%" height="64" fill="${color}"/><text x="32" y="42" font-family="sans-serif" font-size="24" font-weight="600" fill="#fff">${title}</text>${Array.from(
    { length: 12 },
    (_, index) =>
      `<rect x="${32 + (index % 3) * (width / 3 - 10)}" y="${100 + Math.floor(index / 3) * 150}" width="${width / 3 - 42}" height="118" rx="10" fill="${color}" opacity="${0.12 + index * 0.04}"/>`,
  ).join("")}</svg>`;

const pdf = (title: string) =>
  pdfFile([
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1/MediaBox[0 0 612 792]/Resources<</Font<</Text 5 0 R>>>>>>",
    "<</Type/Page/Parent 2 0 R/Contents 4 0 R>>",
    pdfStream(
      "",
      [
        "0.13 0.35 0.29 rg 0 752 612 40 re f 0 g",
        `BT /Text 22 Tf 56 700 Td (${title}) Tj ET`,
        ...Array.from(
          { length: 26 },
          (_, line) =>
            `BT /Text 11 Tf 56 ${660 - line * 22} Td (Crews cleared the path and checked every footbridge along the ridge, part ${line + 1}.) Tj ET`,
        ),
      ].join("\n"),
    ),
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ]);

/** Older than what a permanent chat loads at first. */
const EARLIER_TURNS = 300;

async function prepare(page: Page, state: string) {
  await expect(page.getByRole("combobox", { name: "Message Cake Chat" })).toBeVisible({
    timeout: 20_000,
  });
  const viewer = page.locator('[data-slot="fullscreen-surface"]');
  const shows = (name: string) =>
    expect(viewer.getByRole("heading", { level: 2, name, exact: true })).toBeVisible();
  if (state.startsWith("pdf")) {
    await page.getByRole("button", { name: "View Autumn report fullscreen" }).click();
    await shows("Autumn report");
    await viewer.getByRole("button", { name: "Next PDF" }).click();
    await shows("Winter report");
    await expect(viewer.getByRole("img", { name: /^Page 1/ }).locator("canvas")).toBeVisible();
    if (state === "pdf-chat") await viewer.getByRole("button", { name: "Open chat" }).click();
  } else {
    await page.getByRole("button", { name: "View Checkout enlarged" }).click();
    await shows("Checkout");
    const previous = viewer.getByRole("button", { name: "Previous image" });
    if (state === "swipe") {
      const box = (await viewer.getByRole("figure").boundingBox())!;
      const y = box.y + box.height / 2;
      const session = await page.context().newCDPSession(page);
      const at = (type: string, x?: number) =>
        session.send("Input.dispatchTouchEvent", {
          type: type as "touchStart",
          touchPoints: x === undefined ? [] : [{ x, y }],
        });
      await at("touchStart", box.width * 0.3);
      for (const part of [0.4, 0.5, 0.6, 0.7]) await at("touchMove", box.width * part);
      await at("touchEnd");
      await shows("Basket");
    } else if (state !== "default") {
      await previous.click();
      await shows("Basket");
      await previous.click();
      await shows("Lost screenshot");
      await expect(viewer.getByText("Image not available")).toBeVisible();
      if (state === "first") {
        // Hundreds of messages earlier, which the chat has not loaded.
        await page.keyboard.press("ArrowLeft");
        await shows("First sketch");
        await expect(viewer.getByText("1 of 4")).toBeVisible();
        await expect(previous).toHaveAttribute("aria-disabled", "true");
      }
    } else await expect(previous).toHaveAttribute("aria-disabled", "false");
  }
  await page.mouse.move(1, 1);
  await page.evaluate(() => document.fonts.ready);
}

export const createFileNavigationScenario = (
  base: VisualCaptureScenario,
  seed: typeof seedArtifact,
): VisualCaptureScenario => ({
  ...browserFileNavigationScenario,
  name: "file-navigation",
  async seed(paths, theme) {
    const close = await base.seed(paths, theme);
    const pictures = join(paths.project, "pictures");
    await mkdir(pictures, { recursive: true });
    for (const [name, title, color, width, height] of [
      ["sketch", "First sketch", "#7a5b9a", 1200, 760],
      ["basket", "Basket", "#2f6f9f", 1200, 760],
      ["checkout", "Checkout", "#2f7d5b", 1200, 760],
    ] as const)
      await writeFile(join(pictures, `${name}.svg`), scene(title, color, width, height));
    for (const [id, title] of [
      ["autumn-report", "Autumn report"],
      ["winter-report", "Winter report"],
    ] as const) {
      const content = Buffer.from(pdf(title));
      await seed(
        paths,
        {
          protocol: "cake.artifact/v1",
          id,
          sessionId: CAKE_CHAT_SESSION_ID,
          revision: 1,
          kind: "file",
          title,
          payload: {
            name: `${id}.pdf`,
            mimeType: "application/pdf",
            data: content.toString("base64"),
            byteSize: content.length,
          },
          fallback: { markdown: title },
          interaction: { mode: "present" },
        },
        new Date(0).toISOString(),
      );
    }
    let at = 0;
    await seedPermanentChat(
      paths.cakeHome,
      [
        asked("Can you sketch the shop?", at++),
        replied(`![First sketch](${pictures}/sketch.svg)`, at++),
        ...Array.from({ length: EARLIER_TURNS }, (_, turn) => [
          asked(`Is step ${turn + 1} done?`, at++),
          replied("Yes, it is done and checked.", at++),
        ]).flat(),
        asked("Show me both reports.", at++),
        replied(
          "![Autumn report](cake://artifact/autumn-report)\n\n![Winter report](cake://artifact/winter-report)",
          at++,
        ),
        asked("How do the new screens look?", at++),
        replied(
          `The lost one comes first.\n\n![Lost screenshot](${pictures}/lost.png)\n\n![Basket](${pictures}/basket.svg)\n\n![Checkout](${pictures}/checkout.svg)`,
          at++,
        ),
      ],
      { home: paths.home },
    );
    return close;
  },
  prepare,
  region: (page) => page.locator("body"),
});
