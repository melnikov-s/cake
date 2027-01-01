import { expect, type Dialog, type Locator, type Page } from "@playwright/test";
import type { CakeArtifactV1 } from "../../src/contracts/artifacts/artifact-contract";
import { pdfFile, pdfStream } from "./pdf-file";

const rectangle = "0 0 1 rg 0 0 300 300 re f";
const faxImage = "q 300 0 0 300 0 0 cm /Scan Do Q";
const japanese = "BT /Kanji 120 Tf 20 100 Td <65E5672C> Tj ET";

/**
 * Three pages: a blue one, a fax scan in red, and Japanese text in a font that is not in the file.
 * It also tries to leave: a script that opens a dialog, and a link to another page over all of page 1.
 */
const pdf = () =>
  pdfFile([
    "<</Type/Catalog/Pages 2 0 R/OpenAction<</S/JavaScript/JS(app.alert\\('from the PDF'\\))>>>>",
    "<</Type/Pages/Kids[3 0 R 4 0 R 5 0 R]/Count 3/MediaBox[0 0 300 300]>>",
    "<</Type/Page/Parent 2 0 R/Contents 6 0 R/Annots[<</Type/Annot/Subtype/Link/Rect[0 0 300 300]/Border[0 0 0]/A<</S/URI/URI(http://127.0.0.1:9/from-the-pdf)>>>>]>>",
    "<</Type/Page/Parent 2 0 R/Contents 7 0 R/Resources<</XObject<</Scan 9 0 R>>>>>>",
    "<</Type/Page/Parent 2 0 R/Contents 8 0 R/Resources<</Font<</Kanji 10 0 R>>>>>>",
    pdfStream("", rectangle),
    pdfStream("", faxImage),
    pdfStream("", japanese),
    // Eight rows that are equal to the white row above them, in a palette where white is red.
    pdfStream(
      "/Type/XObject/Subtype/Image/Width 8/Height 8/BitsPerComponent 1/ColorSpace[/Indexed/DeviceRGB 1<FF0000FF0000>]/Filter[/ASCIIHexDecode/CCITTFaxDecode]/DecodeParms[null<</K -1/Columns 8/Rows 8>>]",
      "FF001001>",
    ),
    "<</Type/Font/Subtype/Type0/BaseFont/HeiseiKakuGo-W5/Encoding/UniJIS-UTF16-H/DescendantFonts[11 0 R]>>",
    "<</Type/Font/Subtype/CIDFontType0/BaseFont/HeiseiKakuGo-W5/CIDSystemInfo<</Registry(Adobe)/Ordering(Japan1)/Supplement 2>>/DW 1000/FontDescriptor 12 0 R>>",
    "<</Type/FontDescriptor/FontName/HeiseiKakuGo-W5/Flags 4/FontBBox[-92 -250 1010 922]/ItalicAngle 0/Ascent 752/Descent -221/CapHeight 737/StemV 114>>",
  ]);

const page = `<!doctype html><body><h1>Not a PDF</h1><script>
parent.document.body.dataset.pdfEscape = "yes"; top.location = "http://127.0.0.1:9/from-the-page";
</script></body>`;

const files = [
  { title: "Readable document", name: "readable.pdf", content: pdf(), readable: true },
  { title: "Web page named PDF", name: "page.pdf", content: page, readable: false },
  {
    title: "Web page that starts as PDF",
    name: "page-with-header.pdf",
    content: `%PDF-1.7\n${page}`,
    readable: false,
  },
];

export const pdfArtifacts = (sessionId: string) =>
  files.map(({ title, name, content, readable }) => ({
    readable,
    content,
    artifact: {
      protocol: "cake.artifact/v1",
      id: name.replace(".", "-"),
      sessionId,
      revision: 1,
      kind: "file",
      title,
      payload: {
        name,
        mimeType: "application/pdf",
        data: Buffer.from(content).toString("base64"),
        byteSize: Buffer.byteLength(content),
      },
      fallback: { markdown: title },
      interaction: { mode: "present" },
    } satisfies CakeArtifactV1,
  }));

/** The share of a page's pixels that are mostly of one color, from 0 to 1. */
async function inked(pdfPage: Locator, color: "red" | "blue" | "black") {
  const canvas = pdfPage.locator("canvas");
  if ((await canvas.count()) === 0) return 0;
  return canvas.evaluate((element: HTMLCanvasElement, wanted) => {
    const { data } = element.getContext("2d")!.getImageData(0, 0, element.width, element.height);
    let matching = 0;
    for (let at = 0; at < data.length; at += 4) {
      const [red, green, blue] = [data[at]! > 128, data[at + 1]! > 128, data[at + 2]! > 128];
      if (!green && red === (wanted === "red") && blue === (wanted === "blue")) matching++;
    }
    return matching / (data.length / 4);
  }, color);
}

/** Only a real page draws, has a PDF viewer to avoid, and enforces a content policy. */
export async function expectPdfArtifact(
  { within, page }: { within: Locator; page: Page },
  readable: boolean,
) {
  const address = page.url();
  const dialogs: string[] = [];
  const onDialog = (dialog: Dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  };
  page.on("dialog", onDialog);
  if (readable) {
    for (const [number, color, share] of [
      [1, "blue", 0.9],
      [2, "red", 0.9],
      [3, "black", 0.02],
    ] as const) {
      const pdfPage = within.getByRole("img", { name: `Page ${number} of 3`, exact: true });
      await pdfPage.scrollIntoViewIfNeeded();
      await expect
        .poll(() => inked(pdfPage, color), { message: `page ${number}` })
        .toBeGreaterThan(share);
    }
    const first = within.getByRole("img", { name: "Page 1 of 3", exact: true });
    await first.scrollIntoViewIfNeeded();
    await first.click();
  } else {
    await expect(within.getByText("Cake can't show this file.")).toBeVisible();
    await expect(within.getByRole("button", { name: "Download file" })).toBeVisible();
  }
  await expect(within.locator("iframe, embed, object")).toHaveCount(0);
  expect(page.url()).toBe(address);
  page.off("dialog", onDialog);
  expect(dialogs).toEqual([]);
  expect(await page.locator("body").getAttribute("data-pdf-escape")).toBeNull();
}
