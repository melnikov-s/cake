import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { downloadPinnedFile } from "../local-speech-model";

const source = {
  repository: "Zyphra/ZONOS3-Mini",
  revision: "8843977b1f3340c2bd8d7082692809ad5189e33c",
  directory: "gguf",
};
const files = [
  {
    path: "backbone-ptq-edit.gguf",
    bytes: 663_491_840,
    sha256: "7e23d261e2cef3cbbbaa33f43fbe683acb393a157ac672f2de04858aef21011f",
  },
  {
    path: "zac-keep2.gguf",
    bytes: 452_325_440,
    sha256: "834e5b70b88294afc3c702a478487e0664dcc6b574c16fc6167d72444aabeafd",
  },
];
const attribution =
  "ZONOS3-Mini by Zyphra: https://huggingface.co/Zyphra/ZONOS3-Mini\n" +
  "Model weights are under the Apache License 2.0: https://www.apache.org/licenses/LICENSE-2.0\n" +
  "Cake does not modify the published model weights.\n";
const identity = createHash("sha256").update(JSON.stringify({ source, files })).digest("hex");

export const zonos3Bytes = files.reduce((total, file) => total + file.bytes, 0);
export const zonos3Backbone = (model: string) => join(model, "backbone-ptq-edit.gguf");

/** Every byte was verified before the marker was written, so later checks only compare sizes. */
export async function zonos3Installed(model: string) {
  try {
    if ((await readFile(join(model, "installation.sha256"), "utf8")) !== identity) return false;
    for (const file of files)
      if ((await stat(join(model, file.path))).size !== file.bytes) return false;
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

export async function downloadZonos3(
  dataDir: string,
  model: string,
  signal: AbortSignal,
  progress: (downloadedBytes: number) => void,
) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(dataDir, ".download-"));
  let finished = 0;
  let reported = 0;
  try {
    for (const file of files) {
      await downloadPinnedFile(
        "ZONOS3-Mini",
        source,
        file,
        join(staging, file.path),
        signal,
        (bytes) => {
          // Settings follows every report, and 1.1 GB arrives in thousands of pieces.
          if (Date.now() - reported < 250) return;
          reported = Date.now();
          progress(finished + bytes);
        },
      );
      finished += file.bytes;
    }
    await writeFile(join(staging, "ATTRIBUTION.txt"), attribution);
    await writeFile(join(staging, "installation.sha256"), identity);
    signal.throwIfAborted();
    await rm(model, { recursive: true, force: true });
    await rename(staging, model);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
