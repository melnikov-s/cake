import { createHash } from "node:crypto";
import { mkdir, mkdtemp, open, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  localSpeechEngines,
  type LocalSpeechEngine,
} from "../../contracts/speech/local-speech-data";
import phonon from "./phonon-manifest.json";
import pocketTts from "./pocket-tts-manifest.json";

/** Cake's managed directory for each engine, inside the desktop's private speech data. */
export const localSpeechModelDirectory = (root: string, engine: LocalSpeechEngine) =>
  join(root, engine, "model");

const manifests = { phonon, "pocket-tts": pocketTts };
type Manifest = (typeof manifests)[LocalSpeechEngine];

const attributions = {
  phonon:
    "Phonon 31M by Gradium, with the Everly voice: https://huggingface.co/gradium/phonon-31m-en\n" +
    "Core ML conversion by FluidInference: https://huggingface.co/FluidInference/pocket-tts-coreml\n" +
    "Phonon builds on Pocket TTS and Mimi by Kyutai.\n" +
    "Model, tokenizer and voice are under the Apache License 2.0. See LICENSE beside the model.\n" +
    "Cake does not modify the published model weights.\n",
  "pocket-tts":
    "Pocket TTS by Kyutai. Core ML conversion by FluidInference.\n" +
    "Model, tokenizer and Alba voice: https://huggingface.co/FluidInference/pocket-tts-coreml\n" +
    "Alba voice by Alba MacKenna (CC BY 4.0).\n" +
    "Voice source and license: https://huggingface.co/kyutai/tts-voices#alba-mackenna\n" +
    "Base model: https://huggingface.co/kyutai/pocket-tts\n" +
    "Creative Commons Attribution 4.0 International (CC BY 4.0).\n" +
    "https://creativecommons.org/licenses/by/4.0/\n" +
    "Cake does not modify the published model weights.\n",
};

/** Marks a complete installation. Changing a manifest makes every existing installation of that
 * engine count as missing. */
const identity = (manifest: Manifest) =>
  createHash("sha256").update(JSON.stringify(manifest)).digest("hex");

export const localSpeechBytes = (engine: LocalSpeechEngine) =>
  manifests[engine].files.reduce((total, file) => total + file.bytes, 0);

/** The engines a computer can run, best first. Phonon's Core ML model needs macOS 15 (Darwin 24). */
export function supportedLocalSpeech(
  platform: string,
  arch: string,
  osRelease: string,
): LocalSpeechEngine[] {
  const darwin = Number.parseInt(osRelease, 10);
  if (platform !== "darwin" || arch !== "arm64" || !(darwin >= 23)) return [];
  return darwin >= 24 ? ["phonon", "pocket-tts"] : ["pocket-tts"];
}

/** Installation marker plus exact file sizes; the native engine validates model graphs on load.
 * All bytes are SHA-256 verified before the marker is published. No startup network calls.
 */
export async function localSpeechInstalled(
  root: string,
  engine: LocalSpeechEngine,
): Promise<boolean> {
  const directory = localSpeechModelDirectory(root, engine);
  const manifest = manifests[engine];
  try {
    if ((await readFile(join(directory, "installation.sha256"), "utf8")) !== identity(manifest))
      return false;
    for (const file of manifest.files) {
      const info = await stat(join(directory, manifest.modelDirectory, file.path));
      if (!info.isFile() || info.size !== file.bytes) return false;
    }
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

/** Downloads one file of a pinned Hugging Face revision and checks its size and SHA-256. */
export async function downloadPinnedFile(
  name: string,
  source: { readonly repository: string; readonly revision: string; readonly directory: string },
  file: Manifest["files"][number],
  destination: string,
  signal: AbortSignal,
  progress: (bytes: number) => void,
  fetchFile: typeof fetch = fetch,
) {
  const url = `https://huggingface.co/${source.repository}/resolve/${source.revision}/${source.directory}/${file.path}`;
  const response = await fetchFile(url, { signal });
  if (!response.ok || !response.body)
    throw new Error(`${name} download failed: HTTP ${response.status}`);
  await mkdir(dirname(destination), { recursive: true });
  const output = await open(destination, "wx", 0o600);
  const reader = response.body.getReader();
  const digest = createHash("sha256");
  let bytes = 0;
  try {
    while (true) {
      signal.throwIfAborted();
      const next = await reader.read();
      if (next.done) break;
      bytes += next.value.byteLength;
      if (bytes > file.bytes) throw new Error(`Unexpected ${name} file size: ${file.path}`);
      digest.update(next.value);
      let offset = 0;
      while (offset < next.value.length)
        offset += (await output.write(next.value, offset)).bytesWritten;
      progress(bytes);
    }
    if (bytes !== file.bytes || digest.digest("hex") !== file.sha256)
      throw new Error(`${name} checksum did not match: ${file.path}. Please retry.`);
  } finally {
    await reader.cancel().catch(() => undefined);
    await output.close();
  }
}

/** Explicit download of pinned data only, never executable code. Caller serializes installs/removal.
 * Bytes are staged and verified separately. `load` then starts the engine on the model in its final
 * place, because macOS prepares a model again after a move; only a model that loads gets the marker.
 */
export async function installLocalSpeech(
  root: string,
  engine: LocalSpeechEngine,
  options: {
    signal: AbortSignal;
    progress: (downloadedBytes: number) => void;
    load: (directory: string, signal: AbortSignal) => Promise<void>;
    fetchFile?: typeof fetch;
  },
): Promise<void> {
  const { signal, progress, load, fetchFile = fetch } = options;
  const manifest = manifests[engine];
  const model = localSpeechModelDirectory(root, engine);
  await mkdir(dirname(model), { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(dirname(model), ".download-"));
  let downloadedBytes = 0;
  try {
    for (const file of manifest.files) {
      await downloadPinnedFile(
        localSpeechEngines[engine].name,
        { ...manifest, directory: manifest.remoteDirectory },
        file,
        join(staging, manifest.modelDirectory, file.path),
        signal,
        (bytes) => progress(downloadedBytes + bytes),
        fetchFile,
      );
      downloadedBytes += file.bytes;
    }
    await writeFile(join(staging, "ATTRIBUTION.txt"), attributions[engine]);
    signal.throwIfAborted();
    await rm(model, { recursive: true, force: true });
    await rename(staging, model);
    try {
      await load(model, signal);
      signal.throwIfAborted();
      await writeFile(join(model, "installation.sha256"), identity(manifest));
    } catch (error) {
      await rm(model, { recursive: true, force: true });
      throw error;
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

export async function removeLocalSpeech(root: string, engine: LocalSpeechEngine): Promise<void> {
  // Only Cake's managed data. Do not touch speech settings, keys, or the bundled executable.
  await rm(localSpeechModelDirectory(root, engine), { recursive: true, force: true });
}
