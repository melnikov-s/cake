import { it } from "@effect/vitest";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { Effect, Fiber, Layer, Queue, Schema, Stream } from "effect";
import {
  LocalSpeechState,
  type LocalSpeechEngine,
} from "../../../src/contracts/speech/local-speech-data";
import type { SpeechOutputAudio } from "../../../src/contracts/speech/speech-output-data";
import * as speechOutput from "../../../src/domain/speech/speech-output";
import { LocalSpeech } from "../../../src/services/speech/LocalSpeech";
import { makeLocalSpeechLive } from "../../../src/services/speech/LocalSpeechLive";
import { makeSpeechVoicesLive } from "../../../src/services/speech/SpeechVoicesLive";
import { localSpeechInstalled } from "../../../src/services/speech/local-speech-model";

const fixture = vi.hoisted(() => {
  const content = "fixture weights\n";
  return {
    content,
    manifest: async (engine: string) => {
      const { createHash } = await import("node:crypto");
      return {
        default: {
          name: engine,
          voice: "fixture",
          license: "fixture",
          repository: `fixture/${engine}`,
          revision: "pinned",
          remoteDirectory: "remote",
          modelDirectory: "local",
          files: ["model.mil", "voices/en_us_Everly.safetensors"].map((path) => ({
            path,
            bytes: Buffer.byteLength(content),
            sha256: createHash("sha256").update(content).digest("hex"),
          })),
        },
      };
    },
    voices: async () => {
      const { createHash } = await import("node:crypto");
      return {
        default: {
          voices: ["en_us_Everly", "en_gb_Maeve", "characters_Old Wizard"].map((id) => ({
            id,
            name: id.split("_").at(-1),
            group: "Fixture",
            description: "fixture",
            bytes: Buffer.byteLength(content),
            sha256: createHash("sha256").update(content).digest("hex"),
          })),
        },
      };
    },
    constructed: [] as string[],
    closed: [] as string[],
    requests: [] as string[],
    speeds: [] as number[],
    blocked: false,
    /** Ends what is blocked. */
    finish: undefined as (() => void) | undefined,
    pcm: ["AAA="],
    /** Runs while an engine starts; a rejection means that it could not. */
    start: undefined as ((engine: string) => Promise<void>) | undefined,
    started: undefined as (() => void) | undefined,
  };
});
vi.mock("../../../src/services/speech/phonon-manifest.json", () => fixture.manifest("phonon"));
vi.mock("../../../src/services/speech/phonon-voices.json", () => fixture.voices());
vi.mock("../../../src/services/speech/pocket-tts-manifest.json", () =>
  fixture.manifest("pocket-tts"),
);
// The process is the external boundary; keep real Service locking, Scope, installer and storage.
vi.mock("../../../src/services/speech/local-speech-worker", () => ({
  LocalSpeechWorker: class {
    ready: Promise<void>;
    private closed = false;
    private reject: ((error: Error) => void) | undefined;
    constructor(
      _executable: string,
      readonly engine: string,
    ) {
      fixture.constructed.push(engine);
      this.ready = fixture.start?.(engine) ?? Promise.resolve();
    }
    async synthesize(
      { text, voice, speed }: { text: string; voice: string; speed: number },
      signal: AbortSignal,
      audio: (audio: SpeechOutputAudio) => void,
    ) {
      fixture.requests.push(`${this.engine}/${voice}: ${text}`);
      fixture.speeds.push(speed);
      fixture.started?.();
      if (fixture.blocked) {
        await new Promise<void>((resolve, reject) => {
          fixture.finish = resolve;
          this.reject = reject;
          signal.addEventListener("abort", () => this.close(), { once: true });
        });
      }
      for (const pcm of fixture.pcm) audio({ encoding: "pcm_s16le", sampleRate: 24_000, pcm });
      // The engine says that it is done in a message of its own, after the sound.
      await setImmediate();
    }
    close() {
      if (this.closed) return;
      this.closed = true;
      fixture.closed.push(this.engine);
      this.reject?.(new Error("Cancelled native synthesis"));
    }
  },
}));

let root: string;
let helper: string;
beforeEach(async () => {
  fixture.constructed = [];
  fixture.closed = [];
  fixture.start = undefined;
  fixture.requests = [];
  fixture.speeds = [];
  fixture.blocked = false;
  fixture.pcm = ["AAA="];
  fixture.started = undefined;
  root = await mkdtemp(join(tmpdir(), "cake-local-speech-"));
  const bin = join(root, "bin");
  await mkdir(bin);
  helper = join(bin, "cake-speech");
  await writeFile(helper, "fixture executable");
  await chmod(helper, 0o700);
  for (const engine of ["phonon", "pocket-tts"])
    await writeFile(join(bin, `${engine}-manifest.json`), "fixture manifest");
  await writeFile(join(bin, "phonon-voices.json"), "fixture voices");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(fixture.content)),
  );
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});
/** macOS 15 or later, unless `engine` says otherwise. Null can't speak. */
const layer = (engine: LocalSpeechEngine | null = "phonon") =>
  Layer.merge(
    makeLocalSpeechLive(join(root, "speech"), engine ?? undefined, helper),
    makeSpeechVoicesLive(join(root, "speech"), Stream.empty),
  );
const stateOf = (local: LocalSpeech["Service"]) =>
  local.observeState().pipe(
    Stream.take(1),
    Stream.runCollect,
    Effect.map((states) => {
      const state = states[0];
      if (!state) throw new Error("Local speech published no state");
      return state;
    }),
  );
const installed = (local: LocalSpeech["Service"]) =>
  Effect.map(stateOf(local), ({ model }) => model?.installed);

describe("native local speech Service", () => {
  it.effect("is inert until explicit installation/inference and keeps a serial warm engine", () =>
    Effect.gen(function* () {
      const local = yield* LocalSpeech;
      expect(yield* stateOf(local)).toMatchObject({
        engineAvailable: true,
        model: { engine: "phonon", installed: false },
        oldDownloads: [],
      });
      const encoded = yield* Schema.encodeEffect(LocalSpeechState)(yield* stateOf(local)).pipe(
        Effect.result,
      );
      expect(encoded._tag).toBe("Success");
      expect(fixture.constructed).toEqual([]);
      expect(fetch).not.toHaveBeenCalled();
      yield* local.install();
      expect(yield* installed(local)).toBe(true);
      // The installation started the engine once, to be sure that it can speak here.
      expect(fixture.closed).toEqual(["phonon"]);
      yield* local.synthesize({ text: "First phrase." }).pipe(Stream.runDrain);
      yield* local.setSpeed(2);
      expect(
        JSON.parse(
          yield* Effect.promise(() =>
            readFile(join(root, "speech", "pocket-tts", "settings.json"), "utf8"),
          ),
        ),
      ).toEqual({ speed: 2 });
      yield* local.synthesize({ text: "Second phrase." }).pipe(Stream.runDrain);
      expect(fixture.constructed).toEqual(["phonon", "phonon"]);
      expect(fixture.requests).toEqual([
        "phonon/en_us_Everly: First phrase.",
        "phonon/en_us_Everly: Second phrase.",
      ]);
      expect(fixture.speeds).toEqual([1, 2]);
      for (const speed of [0.9, 2.01, NaN]) {
        const invalid = yield* local.setSpeed(speed).pipe(Effect.result);
        expect(invalid._tag).toBe("Failure");
      }
      expect(fixture.requests).toEqual([
        "phonon/en_us_Everly: First phrase.",
        "phonon/en_us_Everly: Second phrase.",
      ]);
      yield* local.remove();
      expect(fixture.closed).toEqual(["phonon", "phonon"]);
      expect(yield* installed(local)).toBe(false);
    }).pipe(Effect.provide(layer())),
  );

  /** Files that a Cake with a choice of voices left behind. */
  const oldSettings = Effect.fn("LocalSpeechTest.oldSettings")(function* (selection?: string) {
    const directory = join(root, "speech");
    const cloudSettings = join(directory, "settings.json");
    const saved = JSON.stringify({
      version: 1,
      encryptedApiKey: "bm90LWEta2V5",
      voiceId: "cloud-voice",
      speed: 1.15,
      voices: [{ id: "cloud-voice", name: "Cloud voice" }],
    });
    yield* Effect.promise(async () => {
      await mkdir(join(directory, "pocket-tts"), { recursive: true });
      await writeFile(cloudSettings, saved);
      if (selection !== undefined)
        await writeFile(join(directory, "pocket-tts", "settings.json"), selection);
    });
    return { saved, read: Effect.promise(() => readFile(cloudSettings, "utf8")) };
  });
  const settings = speechOutput.observeSettings().pipe(
    Stream.take(1),
    Stream.runCollect,
    Effect.map((values) => values[0]),
  );

  it.effect.each([
    { name: "never tried the local voice", selection: undefined, speed: 1 },
    { name: "switched back", selection: '{"selected":false,"speed":1.5}', speed: 1.5 },
    { name: "switched back before there was a speed", selection: '{"selected":false}', speed: 1 },
  ])(
    "loads settings with ElevenLabs selected ($name), and speaks with the local voice",
    ({ selection, speed }) =>
      Effect.gen(function* () {
        const old = yield* oldSettings(selection);
        yield* Effect.gen(function* () {
          const local = yield* LocalSpeech;
          const loaded = yield* settings;
          expect(loaded).toMatchObject({
            modelId: "phonon-31m-en",
            voice: { name: "Everly" },
            speed,
          });
          expect(loaded?.localModel.message).toBeUndefined();
          const missing = yield* speechOutput
            .synthesize({ text: "Too early." })
            .pipe(Stream.runDrain, Effect.result);
          expect(missing).toMatchObject({
            failure: { message: "Download Phonon in Settings → Speech output first." },
          });
          yield* local.install();
          yield* speechOutput.synthesize({ text: "Local reply." }).pipe(Stream.runDrain);
          expect(fixture.requests).toEqual(["phonon/en_us_Everly: Local reply."]);
          expect(fixture.speeds).toEqual([speed]);
          yield* speechOutput.setSpeed(1.75);
        }).pipe(Effect.provide(layer()));
        expect(yield* settings.pipe(Effect.provide(layer()))).toMatchObject({ speed: 1.75 });
        // The saved key belongs to the user. Cake leaves its file as it was.
        expect(yield* old.read).toBe(old.saved);
      }),
  );

  it.effect("keeps the speed through removal and restart", () =>
    Effect.gen(function* () {
      yield* Effect.gen(function* () {
        const local = yield* LocalSpeech;
        yield* local.install();
        yield* local.setSpeed(1.75);
        yield* local.remove();
        expect(yield* stateOf(local)).toMatchObject({ speed: 1.75 });
      }).pipe(Effect.provide(layer()));
      expect(yield* settings.pipe(Effect.provide(layer()))).toMatchObject({ speed: 1.75 });
    }),
  );

  it.effect(
    "cancellation kills active inference without retry and the next explicit request reloads",
    () =>
      Effect.gen(function* () {
        const local = yield* LocalSpeech;
        yield* local.install();
        fixture.blocked = true;
        const started = yield* Queue.unbounded<void>();
        fixture.started = () => {
          Queue.offerUnsafe(started, undefined);
        };
        const request = yield* local
          .synthesize({ text: "Interrupted phrase." })
          .pipe(Stream.runDrain, Effect.forkScoped);
        yield* Queue.take(started);
        yield* Fiber.interrupt(request);
        expect(fixture.closed).toEqual(["phonon", "phonon"]);
        expect(fixture.requests).toEqual(["phonon/en_us_Everly: Interrupted phrase."]);
        fixture.blocked = false;
        yield* local.synthesize({ text: "Fresh phrase." }).pipe(Stream.runDrain);
        expect(fixture.constructed).toEqual(["phonon", "phonon", "phonon"]);
        expect(fixture.requests).toEqual([
          "phonon/en_us_Everly: Interrupted phrase.",
          "phonon/en_us_Everly: Fresh phrase.",
        ]);
      }).pipe(Effect.provide(layer())),
  );

  it.effect("keeps the engine when a sentence ends or a waiting one is cancelled", () =>
    Effect.gen(function* () {
      const local = yield* LocalSpeech;
      yield* local.install();
      fixture.constructed = [];
      fixture.closed = [];
      for (const text of ["One.", "Two.", "Three."])
        yield* local.synthesize({ text }).pipe(Stream.runDrain);
      expect(fixture.constructed).toEqual(["phonon"]);
      expect(fixture.closed).toEqual([]);
      fixture.blocked = true;
      const started = yield* Queue.unbounded<void>();
      fixture.started = () => {
        Queue.offerUnsafe(started, undefined);
      };
      const speak = (text: string) =>
        local
          .synthesize({ text })
          .pipe(Stream.runDrain, Effect.forkScoped({ startImmediately: true }));
      const speaking = yield* speak("Speaking.");
      yield* Queue.take(started);
      const waiting = yield* speak("Waiting.");
      const cancelled = yield* Fiber.interrupt(waiting).pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
      fixture.finish?.();
      yield* Fiber.join(speaking);
      yield* Fiber.join(cancelled);
      expect(fixture.closed).toEqual([]);
      const interrupted = yield* speak("Interrupted.");
      yield* Queue.take(started);
      yield* Fiber.interrupt(interrupted);
      expect(fixture.closed).toEqual(["phonon"]);
    }).pipe(Effect.provide(layer())),
  );

  it.effect("shortens the silence around a sentence, more so at a higher speed", () =>
    Effect.gen(function* () {
      const local = yield* LocalSpeech;
      yield* local.install();
      const samples = new Int16Array(24_000);
      samples.fill(1_000, 6_000, 12_000);
      fixture.pcm = [Buffer.from(samples.buffer).toString("base64")];
      const spokenSamples = local.synthesize({ text: "Hello." }).pipe(
        Stream.runCollect,
        Effect.map((parts) =>
          parts.reduce((total, { pcm }) => total + Buffer.byteLength(pcm, "base64") / 2, 0),
        ),
      );
      expect(yield* spokenSamples).toBe(1_200 + 6_000 + 4_320);
      yield* local.setSpeed(2);
      expect(yield* spokenSamples).toBe(600 + 6_000 + 2_160);
    }).pipe(Effect.provide(layer())),
  );

  it.effect(
    "cancels a download and finishes cleanup before reporting an uninstalled state or allowing retry",
    () =>
      Effect.gen(function* () {
        const local = yield* LocalSpeech;
        const started = yield* Queue.unbounded<void>();
        vi.stubGlobal(
          "fetch",
          vi.fn(async (_url: string, options: RequestInit) => {
            const signal = options.signal;
            if (!signal) throw new Error("Missing download signal");
            return new Response(
              new ReadableStream({
                start(controller) {
                  signal.addEventListener(
                    "abort",
                    () => controller.error(new Error("Cancelled download")),
                    { once: true },
                  );
                  Queue.offerUnsafe(started, undefined);
                },
              }),
            );
          }),
        );
        const install = yield* local.install().pipe(Effect.forkScoped);
        yield* Queue.take(started);
        yield* Fiber.interrupt(install);
        expect(yield* stateOf(local)).toMatchObject({ installing: false });
        expect(yield* installed(local)).toBe(false);
        expect(yield* Effect.promise(() => readdir(join(root, "speech", "phonon")))).toEqual([]);
        vi.stubGlobal(
          "fetch",
          vi.fn(async () => new Response(fixture.content)),
        );
        yield* local.install();
        expect(yield* installed(local)).toBe(true);
      }).pipe(Effect.provide(layer())),
  );

  it.effect(
    "refuses inference/download on an unsupported host without a process or network request",
    () =>
      Effect.gen(function* () {
        const local = yield* LocalSpeech;
        const failure = {
          failure: { message: "Local speech requires Apple Silicon and macOS 14 or later." },
        };
        expect(yield* local.install().pipe(Effect.result)).toMatchObject(failure);
        expect(
          yield* local.synthesize({ text: "No voice." }).pipe(Stream.runDrain, Effect.result),
        ).toMatchObject(failure);
        expect(fixture.constructed).toEqual([]);
        expect(fetch).not.toHaveBeenCalled();
      }).pipe(Effect.provide(layer(null))),
  );

  it.effect("on macOS 14 installs and speaks with Pocket TTS", () =>
    Effect.gen(function* () {
      const local = yield* LocalSpeech;
      yield* local.install();
      yield* local.synthesize({ text: "Hello." }).pipe(Stream.runDrain);
      expect(yield* settings).toMatchObject({ voice: { name: "Alba" } });
      expect(fixture.requests).toEqual(["pocket-tts/alba: Hello."]);
      expect(yield* stateOf(local)).toMatchObject({ oldDownloads: [] });
      yield* local.removeOldDownloads();
      expect(yield* installed(local)).toBe(true);
    }).pipe(Effect.provide(layer("pocket-tts"))),
  );

  it.effect("on macOS 15 never speaks with an installed Pocket TTS, and can delete it", () =>
    Effect.gen(function* () {
      // What a Cake without Phonon left behind: the model and the speed.
      yield* Effect.gen(function* () {
        const local = yield* LocalSpeech;
        yield* local.install();
        yield* local.setSpeed(1.5);
      }).pipe(Effect.provide(layer("pocket-tts")));
      const zonos = join(root, "speech", "cake.zonos3", "model");
      yield* Effect.promise(async () => {
        await mkdir(zonos, { recursive: true });
        await writeFile(join(zonos, "weights.gguf"), "12345");
      });
      yield* Effect.gen(function* () {
        const local = yield* LocalSpeech;
        expect(yield* stateOf(local)).toMatchObject({
          speed: 1.5,
          model: { engine: "phonon", installed: false },
          oldDownloads: [
            { name: "Pocket TTS", bytes: expect.any(Number) },
            { name: "ZONOS3", bytes: 5 },
          ],
        });
        fixture.constructed = [];
        const silent = yield* speechOutput
          .synthesize({ text: "Who speaks?" })
          .pipe(Stream.runDrain, Effect.result);
        expect(silent).toMatchObject({
          failure: { message: "Download Phonon in Settings → Speech output first." },
        });
        expect(fixture.constructed).toEqual([]);
        yield* local.install();
        yield* local.removeOldDownloads();
        expect(yield* stateOf(local)).toMatchObject({
          speed: 1.5,
          model: { installed: true },
          oldDownloads: [],
        });
        const directory = join(root, "speech");
        expect(yield* Effect.promise(() => localSpeechInstalled(directory, "pocket-tts"))).toBe(
          false,
        );
      }).pipe(Effect.provide(layer()));
      expect(yield* settings.pipe(Effect.provide(layer()))).toMatchObject({ speed: 1.5 });
    }),
  );

  it.effect("leaves nothing behind after a damaged download or a Phonon that cannot start", () =>
    Effect.gen(function* () {
      const local = yield* LocalSpeech;
      const good = globalThis.fetch;
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("damaged weights\n")),
      );
      expect((yield* local.install().pipe(Effect.result))._tag).toBe("Failure");
      expect(yield* stateOf(local)).toMatchObject({
        installing: false,
        message: "Phonon checksum did not match: model.mil. Please retry.",
      });
      vi.stubGlobal("fetch", good);
      fixture.start = () => Promise.reject(new Error("private path"));
      expect((yield* local.install().pipe(Effect.result))._tag).toBe("Failure");
      expect((yield* stateOf(local)).message).toBe(
        "Phonon was downloaded but could not start on this Mac. Try the download again.",
      );
      // The next start must not find a Phonon that never worked.
      const directory = join(root, "speech");
      expect(yield* Effect.promise(() => localSpeechInstalled(directory, "phonon"))).toBe(false);
    }).pipe(Effect.provide(layer())),
  );

  const speak = (text: string, voice?: string) =>
    speechOutput.synthesize({ text, ...(voice && { voice }) }).pipe(Stream.runDrain);

  it.effect("gives an installed Phonon each new voice when it is first used", () =>
    Effect.gen(function* () {
      yield* Effect.gen(function* () {
        const local = yield* LocalSpeech;
        yield* local.install();
        yield* local.setSpeed(1.5);
      }).pipe(Effect.provide(layer()));
      fixture.constructed = [];
      const download = vi.fn(async (_url: string) => new Response(fixture.content));
      vi.stubGlobal("fetch", download);
      yield* Effect.gen(function* () {
        const local = yield* LocalSpeech;
        expect(yield* installed(local)).toBe(true);
        yield* speak("Everly.");
        // Hearing a voice does not choose it.
        yield* speak("Example.", "characters_Old Wizard");
        expect(yield* settings).toMatchObject({ voice: { name: "Everly" } });
        yield* speechOutput.selectVoice("en_gb_Maeve");
        expect(yield* settings).toMatchObject({ voice: { id: "en_gb_Maeve", name: "Maeve" } });
        yield* speak("Maeve.");
        expect(fixture.requests).toEqual([
          "phonon/en_us_Everly: Everly.",
          "phonon/characters_Old Wizard: Example.",
          "phonon/en_gb_Maeve: Maeve.",
        ]);
        // One file for each voice, and no second engine.
        expect(download.mock.calls.map(([url]) => url)).toEqual([
          "https://huggingface.co/fixture/phonon/resolve/pinned/remote/voices/characters_Old Wizard.safetensors",
          "https://huggingface.co/fixture/phonon/resolve/pinned/remote/voices/en_gb_Maeve.safetensors",
        ]);
        expect(fixture.constructed).toEqual(["phonon"]);
      }).pipe(Effect.provide(layer()));
      yield* Effect.gen(function* () {
        expect(yield* settings).toMatchObject({ speed: 1.5, voice: { name: "Maeve" } });
        yield* speak("After a restart.");
        expect(fixture.requests.at(-1)).toBe("phonon/en_gb_Maeve: After a restart.");
        yield* speechOutput.selectVoice(null);
        expect(yield* settings).toMatchObject({ speed: 1.5, voice: { name: "Everly" } });
      }).pipe(Effect.provide(layer()));
      expect(download).toHaveBeenCalledTimes(2);
    }),
  );

  it.effect("keeps the voice when the file of another one is damaged or unknown", () =>
    Effect.gen(function* () {
      const local = yield* LocalSpeech;
      yield* local.install();
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => new Response("damaged weights\n")),
      );
      const damaged = yield* speechOutput.selectVoice("en_gb_Maeve").pipe(Effect.result);
      expect(damaged).toMatchObject({
        failure: { message: expect.stringContaining("Voice Maeve checksum did not match") },
      });
      const unknown = yield* speechOutput.selectVoice("en_us_../LICENSE").pipe(Effect.result);
      expect(unknown).toMatchObject({
        failure: { message: "There is no voice en_us_../LICENSE." },
      });
      expect(yield* settings).toMatchObject({ voice: { name: "Everly" } });
      yield* speak("Still here.");
      expect(fixture.requests).toEqual(["phonon/en_us_Everly: Still here."]);
      const files = yield* Effect.promise(() => readdir(join(root, "speech", "phonon")));
      expect(files).toEqual(["model"]);
    }).pipe(Effect.provide(layer())),
  );

  it.effect("downloads a voice that was chosen before the model together with it", () =>
    Effect.gen(function* () {
      const local = yield* LocalSpeech;
      yield* speechOutput.selectVoice("en_gb_Maeve");
      expect(fetch).not.toHaveBeenCalled();
      yield* local.install();
      expect(fetch).toHaveBeenCalledTimes(3);
      yield* speak("Offline.");
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(fixture.requests).toEqual(["phonon/en_gb_Maeve: Offline."]);
    }).pipe(Effect.provide(layer())),
  );

  it.effect("speaks with the default voice after a saved choice of ZONOS3", () =>
    Effect.gen(function* () {
      yield* Effect.promise(async () => {
        await mkdir(join(root, "speech"), { recursive: true });
        await writeFile(join(root, "speech", "voice.json"), '{"voice":"cake.zonos3/savannah"}');
      });
      const local = yield* LocalSpeech;
      yield* local.install();
      expect(yield* settings).toMatchObject({
        voice: { name: "Everly" },
        voices: { selected: null },
      });
      yield* speak("No Savannah.");
      expect(fixture.requests).toEqual(["phonon/en_us_Everly: No Savannah."]);
    }).pipe(Effect.provide(layer())),
  );
});
