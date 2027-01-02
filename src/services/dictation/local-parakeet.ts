import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  constants,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { isAbsolute, join, dirname } from "node:path";
import { createInterface } from "node:readline";
import { Schema } from "effect";
import manifest from "./parakeet-coreml-manifest.json";
import ctcManifest from "./parakeet-ctc-manifest.json";
import {
  DictationVocabulary,
  emptyVocabulary,
  type VocabularyEntry,
} from "../../contracts/dictation/vocabulary";
import vadManifest from "../../../native/dictation/vad-manifest.json";
import { VoiceEmbedding } from "./voice-profiles";
import { withoutDiscarded } from "../../contracts/dictation/discard-filters";
import { withoutInvented } from "../../utils/invented-words";
import { trackNativeHelper } from "../diagnostics/native-helpers";
import {
  DICTATION_PREPARATION_TIMEOUT_MS,
  DICTATION_SPEAKER_PREPARATION_TIMEOUT_MS,
  DictationError,
  TimedTranscript,
  VoiceDetection,
  type DictationAudio,
  type SpeechDetectionAudio,
} from "../../contracts/dictation/dictation-data";

export async function loadVocabulary(root: string): Promise<DictationVocabulary> {
  const path = join(root, "vocabulary.json");
  if (!(await exists(path))) return emptyVocabulary();
  return Schema.decodeUnknownPromise(DictationVocabulary)(JSON.parse(await readFile(path, "utf8")));
}

export async function saveVocabulary(root: string, vocabulary: DictationVocabulary) {
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "vocabulary.json.tmp"), JSON.stringify(vocabulary));
  await rename(join(root, "vocabulary.json.tmp"), join(root, "vocabulary.json"));
}

export async function vocabularyModelInstalled(root: string) {
  return exists(join(root, "ctc", "installed.json"));
}

async function validateVocabularyModel(path: string) {
  for (const file of ctcManifest.files) {
    if ((await stat(join(path, file.path))).size !== file.bytes)
      throw new Error(`Missing or incomplete vocabulary model file: ${file.path}`);
  }
}
export interface InstallProgress {
  message: string;
  downloadedBytes: number;
  totalBytes: number;
}
const WorkerReply = Schema.Union([
  Schema.Struct({ embedding: VoiceEmbedding }),
  Schema.Struct({ ready: Schema.Literal(true) }),
  Schema.Struct({ prepared: Schema.Literal(true) }),
  // Older helpers accept this command but ignore enrollment and follow the first speaker.
  Schema.Struct({
    speakerPrepared: Schema.Literal(true),
    reused: Schema.Boolean,
    protocolVersion: Schema.Literal(6),
  }),
  Schema.Struct({
    ...TimedTranscript.fields,
    speakerPassedSpeech: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({ speech: Schema.Boolean }),
  VoiceDetection,
  Schema.Struct({ pcm: Schema.String }),
  Schema.Struct({ roundEnded: Schema.Literal(true) }),
  Schema.Struct({ error: Schema.String }),
]);
const Config = Schema.Struct({ modelPath: Schema.String });

async function exists(path: string) {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

export async function helperAvailable(path: string) {
  try {
    await access(path, constants.X_OK);
    return true;
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "EACCES")
    )
      return false;
    throw error;
  }
}

export async function loadModelPath(root: string): Promise<string | undefined> {
  const path = join(root, "settings.json");
  if (!(await exists(path))) return undefined;
  return Schema.decodeUnknownSync(Config)(JSON.parse(await readFile(path, "utf8"))).modelPath;
}

export async function saveModelPath(root: string, modelPath: string) {
  await mkdir(root, { recursive: true });
  await writeFile(join(root, "settings.json.tmp"), JSON.stringify({ modelPath }));
  await rename(join(root, "settings.json.tmp"), join(root, "settings.json"));
}

export async function validateModel(path: string) {
  if (!isAbsolute(path))
    throw new Error("Choose an absolute path to a Core ML Parakeet TDT v2 model folder.");
  const files = ["parakeet_vocab.json"];
  for (const component of ["Preprocessor", "Encoder", "Decoder", "JointDecision"]) {
    for (const file of ["coremldata.bin", "model.mil", "weights/weight.bin"])
      files.push(`${component}.mlmodelc/${file}`);
  }
  for (const file of files) {
    if (!(await stat(join(path, file))).isFile())
      throw new Error(`Missing Core ML model file: ${file}`);
  }
  // Core ML and FluidAudio validate the graph and vocabulary before Listening is shown.
}

async function download(
  file: (typeof manifest.files)[number],
  destination: string,
  signal: AbortSignal,
  progress: (bytes: number) => void,
  assets: typeof manifest,
) {
  const response = await fetch(
    `https://huggingface.co/${assets.repository}/resolve/${assets.revision}/${file.path}`,
    { signal },
  );
  if (!response.ok || !response.body)
    throw new Error(`Model download failed: HTTP ${response.status}`);
  await mkdir(dirname(destination), { recursive: true });
  const handle = await open(destination, "w");
  const digest = createHash("sha256");
  let bytes = 0;
  try {
    const reader = response.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      signal.throwIfAborted();
      bytes += value.length;
      if (bytes > file.bytes) {
        await reader.cancel();
        throw new Error(`Unexpected model file size: ${file.path}`);
      }
      digest.update(value);
      let offset = 0;
      while (offset < value.length) offset += (await handle.write(value, offset)).bytesWritten;
      progress(bytes);
    }
    if (bytes !== file.bytes || digest.digest("hex") !== file.sha256)
      throw new Error(`Model checksum did not match: ${file.path}. Please retry.`);
  } finally {
    await handle.close();
  }
}

/** Download data only. The executable and frameworks are supplied by Cake and macOS. */
export const installParakeet = (
  root: string,
  signal: AbortSignal,
  progress: (value: InstallProgress) => void,
) => installModel(root, signal, progress, manifest, "model", validateModel);
export const installVocabularyModel = (
  root: string,
  signal: AbortSignal,
  progress: (value: InstallProgress) => void,
) => installModel(root, signal, progress, ctcManifest, "ctc", validateVocabularyModel);

async function installModel(
  root: string,
  signal: AbortSignal,
  progress: (value: InstallProgress) => void,
  assets: typeof manifest,
  name: string,
  validate: (path: string) => Promise<void>,
) {
  const modelBytes = assets.files.reduce((total, file) => total + file.bytes, 0);
  const staging = join(root, `${name}.download`);
  const model = join(root, name);
  const backup = join(root, `${name}.previous`);
  await mkdir(root, { recursive: true });
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging);
  let downloadedBytes = 0;
  try {
    for (const file of assets.files) {
      signal.throwIfAborted();
      await download(
        file,
        join(staging, file.path),
        signal,
        (bytes) =>
          progress({
            message:
              name === "ctc"
                ? "Downloading local vocabulary encoder…"
                : "Downloading Parakeet Core ML…",
            downloadedBytes: downloadedBytes + bytes,
            totalBytes: modelBytes,
          }),
        assets,
      );
      downloadedBytes += file.bytes;
    }
    if (name === "ctc")
      await writeFile(
        join(staging, "ATTRIBUTION.txt"),
        "NVIDIA Parakeet CTC 110M. Core ML conversion by FluidInference.\nhttps://huggingface.co/FluidInference/parakeet-ctc-110m-coreml\nLicense: CC BY 4.0 https://creativecommons.org/licenses/by/4.0/\nCake does not modify the downloaded model weights.\n",
      );
    else
      await writeFile(
        join(staging, "ATTRIBUTION.txt"),
        "NVIDIA Parakeet TDT 0.6B v2. Core ML conversion by FluidInference.\nModel: https://huggingface.co/FluidInference/parakeet-tdt-0.6b-v2-coreml\nBase model: https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2\nLicense: Creative Commons Attribution 4.0 International (CC BY 4.0)\nhttps://creativecommons.org/licenses/by/4.0/\nCake does not modify the downloaded model weights.\n",
      );
    await validate(staging);
    await writeFile(join(staging, "installed.json"), JSON.stringify({ revision: assets.revision }));
    signal.throwIfAborted();
    // Publish only a complete, verified directory; preserve the existing model if rename fails.
    const hadModel = await exists(model);
    await rm(backup, { recursive: true, force: true });
    if (hadModel) await rename(model, backup);
    try {
      await rename(staging, model);
    } catch (error) {
      if (hadModel) await rename(backup, model);
      throw error;
    }
    await rm(backup, { recursive: true, force: true });
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

/** Samples from a desktop window, or packets from the browser app that the helper decodes. */
export type SpeechAudio = Omit<DictationAudio, "pcm"> & {
  readonly pcm?: string;
  readonly opus?: string;
};

/** Serialized NDJSON over stdio to the bundled native helper. No shell or runtime installation. */
export class ParakeetWorker {
  private readonly process: ChildProcessWithoutNullStreams;
  private pending?: {
    resolve(value: Schema.Schema.Type<typeof WorkerReply>): void;
    reject(error: Error): void;
  };
  private failure?: Error;
  private errors = "";
  private readonly tracked: ReturnType<typeof trackNativeHelper>;
  readonly ready: Promise<void>;

  constructor(executable: string, modelPath: string, vocabularyPath: string) {
    this.process = spawn(
      executable,
      [modelPath, join(dirname(executable), vadManifest.model), vocabularyPath],
      {
        stdio: "pipe",
      },
    );
    this.tracked = trackNativeHelper(this.process, "Dictation");
    this.ready = this.response(DICTATION_PREPARATION_TIMEOUT_MS).then((reply) => {
      if (!("ready" in reply)) throw new Error("Invalid native dictation startup response");
    });
    const lines = createInterface({ input: this.process.stdout });
    lines.on("line", (line) => {
      try {
        const decoded = Schema.decodeUnknownResult(WorkerReply)(JSON.parse(line));
        if (decoded._tag === "Failure") throw new Error("Invalid native dictation response");
        const reply = decoded.success;
        const pending = this.pending;
        this.pending = undefined;
        if ("error" in reply) pending?.reject(new Error(reply.error));
        else pending?.resolve(reply);
      } catch {
        this.fail(new Error("Invalid response from the native speech engine"));
        this.stop();
      }
    });
    this.process.stderr.on("data", (data: Buffer) => {
      this.errors = (this.errors + data.toString()).slice(-4000);
    });
    this.process.stdin.on("error", () =>
      this.fail(
        new DictationError({
          code: "engine-exit",
          message: "Native speech engine connection closed",
        }),
      ),
    );
    this.process.once("error", (error) => this.fail(error));
    this.process.once("exit", () => {
      lines.close();
      this.fail(
        new DictationError({
          code: "engine-exit",
          message: this.errors || "Native speech engine stopped",
        }),
      );
    });
  }

  private fail(error: Error) {
    this.failure = error;
    this.pending?.reject(error);
    this.pending = undefined;
  }
  private response(timeoutMs: number): Promise<Schema.Schema.Type<typeof WorkerReply>> {
    if (this.failure) return Promise.reject(this.failure);
    this.tracked.used();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail(
          new DictationError({
            code: "engine-timeout",
            message: "The native speech engine stopped responding.",
          }),
        );
        this.stop();
      }, timeoutMs);
      this.pending = {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      };
    });
  }
  /** A resolved startup promise alone does not establish that the process is still alive. */
  async prepare() {
    await this.ready;
    if (this.failure) throw this.failure;
  }
  async prepareVocabulary() {
    if (this.failure) throw this.failure;
    const response = this.response(180_000);
    this.process.stdin.write(`${JSON.stringify({ operation: "prepareVocabulary" })}\n`);
    const reply = await response;
    if (!("prepared" in reply)) throw new Error("Invalid native vocabulary preparation response");
  }
  async enroll(samples: readonly string[]) {
    if (this.failure) throw this.failure;
    const response = this.response(DICTATION_SPEAKER_PREPARATION_TIMEOUT_MS);
    this.process.stdin.write(`${JSON.stringify({ operation: "enroll", samples })}\n`);
    const reply = await response;
    if (!("embedding" in reply)) throw new Error("Invalid native enrollment response");
    return reply.embedding;
  }
  async prepareSpeaker(embeddings: readonly (readonly number[])[]) {
    if (this.failure) throw this.failure;
    const response = this.response(DICTATION_SPEAKER_PREPARATION_TIMEOUT_MS);
    this.process.stdin.write(`${JSON.stringify({ operation: "prepareSpeaker", embeddings })}\n`);
    const reply = await response;
    if (!("speakerPrepared" in reply))
      throw new Error("Invalid native speaker preparation response");
    return { reused: reply.reused };
  }
  /** The one way from sound to words, for dictation, recordings and voice mode. */
  async transcribe(
    audio: SpeechAudio,
    vocabulary: readonly VocabularyEntry[] = [],
    wordTimes = false,
  ) {
    if (this.failure) throw this.failure;
    const { utteranceId, pcm = "", opus, final, flush, speakerRoundId, settings } = audio;
    const response = this.response(30_000);
    this.process.stdin.write(
      `${JSON.stringify({ operation: "transcribe", utteranceId, pcm, opus, final, flush, speakerRoundId, settings, evidence: true, vocabulary, ...(wordTimes && { wordTimes }) })}\n`,
    );
    const reply = await response;
    if (!("text" in reply)) throw new Error("Invalid native transcription response");
    return withoutDiscarded(withoutInvented(reply), audio);
  }
  /** The next packets of one stream as 32-bit PCM. The helper continues the stream it had before. */
  async decode(stream: { readonly streamId: string; readonly opus: string }) {
    if (this.failure) throw this.failure;
    const response = this.response(30_000);
    this.process.stdin.write(`${JSON.stringify({ operation: "decode", ...stream })}\n`);
    const reply = await response;
    if (!("pcm" in reply)) throw new Error("Invalid native audio decoding response");
    return reply.pcm;
  }
  async endRound(speakerRoundId: string) {
    if (this.failure) throw this.failure;
    const response = this.response(30_000);
    this.process.stdin.write(`${JSON.stringify({ operation: "endRound", speakerRoundId })}\n`);
    const reply = await response;
    if (!("roundEnded" in reply)) throw new Error("Invalid native dictation round response");
  }
  async detectSpeech(audio: SpeechDetectionAudio) {
    if (this.failure) throw this.failure;
    const response = this.response(30_000);
    this.process.stdin.write(`${JSON.stringify({ operation: "detectSpeech", ...audio })}\n`);
    const reply = await response;
    if (!("speech" in reply)) throw new Error("Invalid native speech detection response");
    return reply.speech;
  }
  /** The detector with the voices of `prepareSpeaker`. */
  async detectVoices({ captureId, pcm, thresholds }: SpeechDetectionAudio) {
    if (this.failure) throw this.failure;
    const response = this.response(30_000);
    this.process.stdin.write(
      `${JSON.stringify({ operation: "detectVoices", captureId, pcm, thresholds })}\n`,
    );
    const reply = await response;
    if (!("verdicts" in reply)) throw new Error("Invalid native voice detection response");
    return reply;
  }
  close() {
    this.fail(new DictationError({ code: "stopped", message: "Dictation stopped" }));
    this.stop();
  }
  private stop() {
    this.tracked.stopping();
    this.process.kill("SIGKILL");
  }
}
