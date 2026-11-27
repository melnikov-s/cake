import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, open, rename, rm, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  extractTutorPdf,
  MAX_TUTOR_PDF_BYTES,
  planTutorOutline,
  prepareTutorSections,
  renderTutorPdfPhysicalPage,
  type TutorOutlineModel,
} from "./book-pipeline";
import type { TopicStorage } from "./topic-storage";

const CHUNK_BYTES = 192 * 1024;
const sourcePath = (directory: string, bookId: string) => join(directory, bookId, "source.pdf");

export async function importTutorBook(
  storage: TopicStorage,
  directory: string,
  source: string,
  signal: AbortSignal,
  infer?: TutorOutlineModel,
) {
  signal.throwIfAborted();
  const input = await stat(source);
  if (!input.isFile() || input.size < 1 || input.size > MAX_TUTOR_PDF_BYTES)
    throw new Error("Choose a PDF file up to 100 MB");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const staging = join(directory, `.staging-${id}`);
  const final = join(directory, id);
  await mkdir(staging, { mode: 0o700 });
  let publishedFile = false;
  const stagedPdf = join(staging, "source.pdf");
  try {
    const digest = createHash("sha256");
    let size = 0;
    const copyAndHash = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length;
        if (size > MAX_TUTOR_PDF_BYTES)
          return callback(new Error("Choose a PDF file up to 100 MB"));
        digest.update(chunk);
        callback(null, chunk);
      },
    });
    await pipeline(
      createReadStream(source),
      copyAndHash,
      createWriteStream(stagedPdf, { flags: "wx", mode: 0o600 }),
      { signal },
    );
    const sha256 = digest.digest("hex");
    const existing = storage.findBookHash(sha256);
    if (existing) {
      // A local folder restore may contain learning state but lack its immutable PDF.
      try {
        await stat(sourcePath(directory, existing));
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
        await mkdir(join(directory, existing), { recursive: true, mode: 0o700 });
        await rename(stagedPdf, sourcePath(directory, existing));
      }
      signal.throwIfAborted();
      storage.select({ _tag: "SelectItem", itemId: existing });
      return storage.read();
    }
    const pdf = await extractTutorPdf(stagedPdf, signal);
    const outline = await planTutorOutline(
      pdf,
      basename(source).replace(/\.pdf$/i, ""),
      signal,
      infer,
    );
    const prepared = await prepareTutorSections(pdf.pages, outline, signal);
    signal.throwIfAborted();
    await rename(staging, final);
    publishedFile = true;
    signal.throwIfAborted();
    storage.insertBook(id, sha256, pdf.pages, pdf.warning, prepared);
  } catch (error) {
    if (publishedFile && !storage.hasBook(id)) await rm(final, { recursive: true, force: true });
    throw error;
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return storage.read();
}

/** Authorize one physical page of the active, locally managed book before and after rendering. */
export async function renderTutorBookPage(
  storage: TopicStorage,
  directory: string,
  bookId: string,
  physicalPage: number,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  storage.resolveBookPdfPage(bookId, physicalPage);
  const path = sourcePath(directory, bookId);
  try {
    const file = await stat(path);
    if (!file.isFile() || file.size < 1 || file.size > MAX_TUTOR_PDF_BYTES)
      throw new Error("Managed Tutor PDF is unavailable");
    const timeout = AbortSignal.timeout(20_000);
    const image = await renderTutorPdfPhysicalPage(
      path,
      physicalPage,
      signal ? AbortSignal.any([signal, timeout]) : timeout,
    );
    return { ...storage.resolveBookPdfPage(bookId, physicalPage), image };
  } catch {
    signal?.throwIfAborted();
    // Do not put a local filename from a PDF.js/Node error in model tool history.
    throw new Error("Tutor could not render this PDF page image. Open it in the PDF tab.");
  }
}

/** A book-ID-scoped renderer transport only. No paths or bytes enter the model adapter. */
export async function readTutorPdfChunk(
  storage: TopicStorage,
  directory: string,
  bookId: string,
  offset: number,
) {
  if (!storage.hasBook(bookId)) throw new Error("Tutor book not found");
  const file = await open(sourcePath(directory, bookId), "r");
  try {
    const { size } = await file.stat();
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= size || size > MAX_TUTOR_PDF_BYTES)
      throw new Error("Invalid Tutor PDF byte range");
    const bytes = Buffer.alloc(Math.min(CHUNK_BYTES, size - offset));
    const { bytesRead } = await file.read(bytes, 0, bytes.length, offset);
    if (!bytesRead) throw new Error("Could not read Tutor PDF");
    return { size, data: bytes.subarray(0, bytesRead).toString("base64") };
  } finally {
    await file.close();
  }
}
