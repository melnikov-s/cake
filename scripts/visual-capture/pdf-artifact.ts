import { expect } from "@playwright/test";
import { CAKE_CHAT_SESSION_ID } from "../../src/contracts/cake-chats/cake-chat-identity";
import { pdfFile, pdfStream } from "../../tests/fixtures/pdf-file";
import { dialogue, seedPermanentChat } from "../../tests/helpers/permanentChat";
import type { seedArtifact, VisualCaptureScenario } from "./scenarios";

const title = "Trail maintenance report";

function report() {
  const line = (font: string, size: number, y: number, text: string) =>
    `BT /${font} ${size} Tf 56 ${y} Td (${text}) Tj ET`;
  const first = [
    "0.13 0.35 0.29 rg 0 752 612 40 re f 0 g",
    line("Bold", 22, 700, title),
    line("Text", 11, 680, "North ridge, October to December"),
    line("Bold", 13, 640, "Work done"),
    line("Text", 11, 620, "Crews cleared 14 fallen trees and rebuilt two footbridges."),
    line("Text", 11, 604, "The upper loop opened again on 9 November."),
    line("Bold", 13, 564, "Hours by month"),
    ...[
      [120, "October"],
      [210, "November"],
      [90, "December"],
    ].flatMap(([hours, month], index) => [
      line("Text", 11, 538 - index * 30, String(month)),
      `0.24 0.55 0.46 rg 130 ${532 - index * 30} ${Number(hours) * 1.5} 18 re f 0 g`,
    ]),
  ].join("\n");
  return pdfFile([
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R 4 0 R]/Count 2/MediaBox[0 0 612 792]/Resources<</Font<</Text 7 0 R/Bold 8 0 R>>>>>>",
    "<</Type/Page/Parent 2 0 R/Contents 5 0 R>>",
    "<</Type/Page/Parent 2 0 R/Contents 6 0 R>>",
    pdfStream("", first),
    pdfStream("", line("Bold", 13, 720, "Planned for spring")),
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica-Bold>>",
  ]);
}

export const createPdfArtifactScenario = (
  base: VisualCaptureScenario,
  seed: typeof seedArtifact,
): VisualCaptureScenario => ({
  name: "pdf-artifact",
  description: "A PDF file artifact beside the chat that links to it",
  states: ["default"],
  async seed(paths, theme) {
    await base.seed(paths, theme);
    await seedPermanentChat(
      paths.cakeHome,
      dialogue([
        "Write up the trail work as a PDF.",
        `The report is ready: [${title}](cake://artifact/visual-pdf).`,
      ]),
      { home: paths.home },
    );
    const content = Buffer.from(report());
    await seed(
      paths,
      {
        protocol: "cake.artifact/v1",
        id: "visual-pdf",
        sessionId: CAKE_CHAT_SESSION_ID,
        revision: 1,
        kind: "file",
        title,
        payload: {
          name: "trail-report.pdf",
          mimeType: "application/pdf",
          data: content.toString("base64"),
          byteSize: content.length,
        },
        fallback: { markdown: title },
        interaction: { mode: "present" },
      },
      new Date(0).toISOString(),
    );
  },
  async prepare(page) {
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    await page.mouse.move(900, 400);
    await page.getByRole("link", { name: title }).click();
    const pane = page.getByRole("complementary", { name: title, exact: true });
    await expect(pane.getByRole("img", { name: "Page 1 of 2" }).locator("canvas")).toBeVisible();
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator("body"),
});
