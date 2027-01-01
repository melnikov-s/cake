import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentLoadingTask,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import workerAddress from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import jbig2DecoderAddress from "pdfjs-dist/wasm/jbig2_nowasm_fallback.js?url";
import "pdfjs-dist/wasm/openjpeg_nowasm_fallback.js?url";

GlobalWorkerOptions.workerSrc = workerAddress;

/** Character maps of Asian fonts, and the two symbol fonts that no system has to have. */
const fontData = import.meta.glob<string>(
  [
    "../../../node_modules/pdfjs-dist/cmaps/*.bcmap",
    "../../../node_modules/pdfjs-dist/standard_fonts/Foxit{Symbol,Dingbats}.pfb",
  ],
  { query: "?url", import: "default", eager: true },
);
const fontDataAddresses = new Map(
  Object.entries(fontData).map(([path, address]) => [path.split("/").at(-1), address]),
);

class FontData {
  async fetch({ filename }: { filename: string }) {
    const address = fontDataAddresses.get(filename);
    if (!address) throw new Error(`Cake has no PDF font data named ${filename}`);
    const response = await fetch(address);
    if (!response.ok) throw new Error(`PDF font data ${filename} did not load`);
    return new Uint8Array(await response.arrayBuffer());
  }
}

/**
 * Reads a PDF as data, to draw on canvases. Nothing in the file runs: pdf.js ignores its scripts
 * and links unless a caller adds them. A browser's own PDF viewer needs a frame without a sandbox,
 * where a script in the file can open dialogs and a link replaces Cake's page.
 */
export const openPdf = (bytes: Uint8Array): PDFDocumentLoadingTask =>
  getDocument({
    // The worker takes this buffer away from the page.
    data: bytes.slice(),
    BinaryDataFactory: FontData,
    // Cake's content policy allows no WebAssembly. pdf.js adds the decoder's file name itself.
    useWasm: false,
    wasmUrl: new URL(".", new URL(jbig2DecoderAddress, document.baseURI)).href,
  });
