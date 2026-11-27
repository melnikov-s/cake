/** Build actual PDF objects and byte offsets; no parsing or worker mocks consume this fixture. */
export function tutorPdfFixture({
  title = "Tutor fixture",
  pages,
  bookmarks,
  pageOne = 1,
  fontSize = 18,
  diagramPages = [],
  japaneseTitlePage,
  positionedText = {},
}: {
  readonly title?: string;
  readonly pages: readonly (readonly string[])[];
  readonly bookmarks?: readonly { readonly title: string; readonly page: number }[];
  readonly pageOne?: number;
  readonly fontSize?: number;
  readonly diagramPages?: readonly number[];
  readonly japaneseTitlePage?: number;
  readonly positionedText?: Readonly<
    Record<number, readonly { readonly x: number; readonly y: number; readonly text: string }[]>
  >;
}) {
  const objects: string[] = ["", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const push = (value: string) => objects.push(value);
  const ref = (id: number) => `${id} 0 R`;
  const literal = (value: string) => `(${value.replace(/[()\\]/g, "\\$&")})`;
  const japaneseFont = (() => {
    if (japaneseTitlePage === undefined) return null;
    const descriptor = push(
      "<< /Type /FontDescriptor /FontName /HeiseiMin-W3 /Flags 6 /FontBBox [-123 -257 1001 910] /ItalicAngle 0 /Ascent 723 /Descent -241 /CapHeight 709 /StemV 69 >>",
    );
    const cid = push(
      `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiMin-W3 /FontDescriptor ${ref(descriptor)} /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 6 >> /DW 1000 >>`,
    );
    return push(
      `<< /Type /Font /Subtype /Type0 /BaseFont /HeiseiMin-W3 /Encoding /UniJIS-UTF16-H /DescendantFonts [${ref(cid)}] >>`,
    );
  })();
  const kids: number[] = [];
  for (const [index, lines] of pages.entries()) {
    // A fraction bar drawn as vector paths, with no text layer on the diagram-only page.
    const diagram = diagramPages.includes(index + 1)
      ? "0.15 0.33 0.79 rg 84 440 222 88 re f 0.12 0.16 0.23 RG 3 w 84 440 444 88 re S 195 440 m 195 528 l 306 440 m 306 528 l 417 440 m 417 528 l S\n"
      : "";
    const japanese =
      japaneseTitlePage === index + 1
        ? "BT /F2 24 Tf 50 440 Td <65E5672C8A9E> Tj ET\n" // 日本語 via a predefined PDF CMap.
        : "";
    const positioned = (positionedText[index + 1] ?? [])
      .map(({ x, y, text }) => `BT /F1 ${fontSize} Tf ${x} ${y} Td ${literal(text)} Tj ET\n`)
      .join("");
    const contents = `${diagram}${japanese}${positioned}BT /F1 ${fontSize} Tf 50 730 Td 27 TL\n${lines.map((line, i) => `${i ? "T* " : ""}${literal(line)} Tj`).join("\n")}\nET\n`;
    const stream = push(
      `<< /Length ${Buffer.byteLength(contents)} >>\nstream\n${contents}endstream`,
    );
    kids.push(
      push(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R${japaneseFont ? ` /F2 ${ref(japaneseFont)}` : ""} >> >> /Contents ${ref(stream)} >>`,
      ),
    );
  }
  const info = push(`<< /Title ${literal(title)} >>`);
  let outline = "";
  if (bookmarks?.length) {
    const parent = push("");
    const first = parent + 1;
    const last = first + bookmarks.length - 1;
    objects[parent - 1] =
      `<< /Type /Outlines /First ${ref(first)} /Last ${ref(last)} /Count ${bookmarks.length} >>`;
    for (const [i, bookmark] of bookmarks.entries()) {
      const page = kids[bookmark.page - 1];
      if (!page) throw new Error("Bad fixture bookmark destination");
      const prev = i > 0 ? `/Prev ${ref(first + i - 1)}` : "";
      const next = i < bookmarks.length - 1 ? `/Next ${ref(first + i + 1)}` : "";
      push(
        `<< /Title ${literal(bookmark.title)} /Parent ${ref(parent)} /Dest [${ref(page)} /Fit] ${prev} ${next} >>`,
      );
    }
    outline = `/Outlines ${ref(parent)}`;
  }
  const labels =
    pageOne > 1 ? ` /PageLabels << /Nums [0 << /S /r >> ${pageOne - 1} << /S /D >>] >>` : "";
  objects[0] = `<< /Type /Catalog /Pages 2 0 R ${outline}${labels} >>`;
  objects[1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map(ref).join(" ")}] >>`;
  let pdf = "%PDF-1.7\n";
  const xref: string[] = [];
  for (const [i, object] of objects.entries()) {
    xref.push(`${String(Buffer.byteLength(pdf)).padStart(10, "0")} 00000 n \n`);
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const pointer = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${xref.join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${ref(info)} >>\nstartxref\n${pointer}\n%%EOF\n`;
  return Buffer.from(pdf, "utf8");
}
