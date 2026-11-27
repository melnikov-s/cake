/** Build actual PDF objects and byte offsets; no parsing or worker mocks consume this fixture. */
export function tutorPdfFixture({
  title = "Tutor fixture",
  pages,
  bookmarks,
  pageOne = 1,
}: {
  readonly title?: string;
  readonly pages: readonly (readonly string[])[];
  readonly bookmarks?: readonly { readonly title: string; readonly page: number }[];
  readonly pageOne?: number;
}) {
  const objects: string[] = ["", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const push = (value: string) => objects.push(value);
  const ref = (id: number) => `${id} 0 R`;
  const literal = (value: string) => `(${value.replace(/[()\\]/g, "\\$&")})`;
  const kids: number[] = [];
  for (const lines of pages) {
    const contents = `BT /F1 18 Tf 50 730 Td 27 TL\n${lines.map((line, i) => `${i ? "T* " : ""}${literal(line)} Tj`).join("\n")}\nET\n`;
    const stream = push(
      `<< /Length ${Buffer.byteLength(contents)} >>\nstream\n${contents}endstream`,
    );
    kids.push(
      push(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${ref(stream)} >>`,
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
