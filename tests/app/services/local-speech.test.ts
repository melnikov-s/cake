import { it } from "@effect/vitest";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Fiber, Layer, Queue, Schema, Stream } from "effect";
import { LocalSpeechState } from "../../../src/contracts/speech/local-speech-data";
import type { SpeechOutputAudio } from "../../../src/contracts/speech/speech-output-data";
import * as speechOutput from "../../../src/domain/speech/speech-output";
import { LocalSpeech } from "../../../src/services/speech/LocalSpeech";
import { makeLocalSpeechLive } from "../../../src/services/speech/LocalSpeechLive";
import { defaultVoiceOnly } from "../../helpers/speech-voices";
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
          files: ["model.mil", "voice.safetensors"].map((path) => ({
            path,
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
    /** Runs while an engine starts; a rejection means that it could not. */
    start: undefined as ((engine: string) => Promise<void>) | undefined,
    started: undefined as (() => void) | undefined,
  };
});
vi.mock("../../../src/services/speech/phonon-manifest.json", () => fixture.manifest("phonon"));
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
      text: string,
      speed: number,
      signal: AbortSignal,
      audio: (audio: SpeechOutputAudio) => void,
    ) {
      fixture.requests.push(`${this.engine}: ${text}`);
      fixture.speeds.push(speed);
      fixture.started?.();
      if (fixture.blocked) {
        await new Promise<void>((_resolve, reject) => {
          this.reject = reject;
          signal.addEventListener("abort", () => this.close(), { once: true });
        });
      }
      audio({ encoding: "pcm_s16le", sampleRate: 24_000, pcm: "AAA=" });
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
  fixture.started = undefined;
  root = await mkdtemp(join(tmpdir(), "cake-local-speech-"));
  const bin = join(root, "bin");
  await mkdir(bin);
  helper = join(bin, "cake-speech");
  await writeFile(helper, "fixture executable");
  await chmod(helper, 0o700);
  for (const engine of ["phonon", "pocket-tts"])
    await writeFile(join(bin, `${engine}-manifest.json`), "fixture manifest");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(fixture.content)),
  );
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});
const both = ["phonon", "pocket-tts"] as const;
const layer = (engines: readonly (typeof both)[number][] = both) =>
  Layer.merge(makeLocalSpeechLive(join(root, "speech"), engines, helper), defaultVoiceOnly);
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
const installed = (state: LocalSpeechState) =>
  state.models.filter((model) => model.installed).map((model) => model.engine);

describe("native local speech Service", () => {
  it.effect("is inert until explicit installation/inference and keeps a serial warm engine", () =>
    Effect.gen(function* () {
      const local = yield* LocalSpeech;
      expect(yield* stateOf(local)).toMatchObject({
        engineAvailable: true,
        models: [
          { engine: "phonon", installed: false },
          { engine: "pocket-tts", installed: false },
        ],
      });
      const encoded = yield* Schema.encodeEffect(LocalSpeechState)(yield* stateOf(local)).pipe(
        Effect.result,
      );
      expect(encoded._tag).toBe("Success");
      expect(fixture.constructed).toEqual([]);
      expect(fetch).not.toHaveBeenCalled();
      yield* local.install();
      expect(installed(yield* stateOf(local))).toEqual(["phonon"]);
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
      expect(fixture.requests).toEqual(["phonon: First phrase.", "phonon: Second phrase."]);
      expect(fixture.speeds).toEqual([1, 2]);
      for (const speed of [0.9, 2.01, NaN]) {
        const invalid = yield* local.setSpeed(speed).pipe(Effect.result);
        expect(invalid._tag).toBe("Failure");
      }
      expect(fixture.requests).toEqual(["phonon: First phrase.", "phonon: Second phrase."]);
      yield* local.remove("phonon");
      expect(fixture.closed).toEqual(["phonon", "phonon"]);
      expect(installed(yield* stateOf(local))).toEqual([]);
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
          expect(fixture.requests).toEqual(["phonon: Local reply."]);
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
        yield* local.remove("phonon");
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
        expect(fixture.requests).toEqual(["phonon: Interrupted phrase."]);
        fixture.blocked = false;
        yield* local.synthesize({ text: "Fresh phrase." }).pipe(Stream.runDrain);
        expect(fixture.constructed).toEqual(["phonon", "phonon", "phonon"]);
        expect(fixture.requests).toEqual(["phonon: Interrupted phrase.", "phonon: Fresh phrase."]);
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
        expect(installed(yield* stateOf(local))).toEqual([]);
        expect(yield* Effect.promise(() => readdir(join(root, "speech", "phonon")))).toEqual([]);
        vi.stubGlobal(
          "fetch",
          vi.fn(async () => new Response(fixture.content)),
        );
        yield* local.install();
        expect(installed(yield* stateOf(local))).toEqual(["phonon"]);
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
      }).pipe(Effect.provide(layer([]))),
  );

  const pocketOnly = Effect.fn("LocalSpeechTest.pocketOnly")(function* () {
    // What a Cake without Phonon left behind: the model and the speed.
    yield* Effect.gen(function* () {
      const local = yield* LocalSpeech;
      yield* local.install();
      yield* local.setSpeed(1.5);
    }).pipe(Effect.provide(layer(["pocket-tts"])));
    fixture.constructed = [];
    fixture.closed = [];
  });

  it.effect("on macOS 14 installs and speaks with Pocket TTS", () =>
    Effect.gen(function* () {
      yield* pocketOnly();
      yield* Effect.gen(function* () {
        const local = yield* LocalSpeech;
        yield* local.synthesize({ text: "Hello." }).pipe(Stream.runDrain);
        expect((yield* stateOf(local)).models).toMatchObject([
          { engine: "pocket-tts", installed: true },
        ]);
        expect(fixture.requests).toEqual(["pocket-tts: Hello."]);
      }).pipe(Effect.provide(layer(["pocket-tts"])));
    }),
  );

  it.effect("keeps an installed Pocket TTS speaking until Phonon has loaded, then switches", () =>
    Effect.gen(function* () {
      yield* pocketOnly();
      yield* Effect.gen(function* () {
        const local = yield* LocalSpeech;
        // Nothing is downloaded without the user's action.
        expect(yield* stateOf(local)).toMatchObject({ speed: 1.5 });
        expect(installed(yield* stateOf(local))).toEqual(["pocket-tts"]);
        expect(fetch).toHaveBeenCalledTimes(2);
        yield* local.synthesize({ text: "Before." }).pipe(Stream.runDrain);

        const starting = yield* Queue.unbounded<void>();
        let loaded = () => {};
        fixture.start = async (engine) => {
          if (engine !== "phonon") return;
          Queue.offerUnsafe(starting, undefined);
          await new Promise<void>((resolve) => {
            loaded = resolve;
          });
        };
        const install = yield* local.install().pipe(Effect.forkScoped);
        yield* Queue.take(starting);
        expect(yield* stateOf(local)).toMatchObject({ installing: true });
        yield* local.synthesize({ text: "Meanwhile." }).pipe(Stream.runDrain);
        expect(installed(yield* stateOf(local))).toEqual(["pocket-tts"]);
        fixture.start = undefined;
        loaded();
        yield* Fiber.join(install);

        // The old engine's process, and the memory it holds, went without another phrase.
        expect(fixture.closed).toEqual(["phonon", "pocket-tts"]);
        yield* local.synthesize({ text: "After." }).pipe(Stream.runDrain);
        expect(fixture.requests).toEqual([
          "pocket-tts: Before.",
          "pocket-tts: Meanwhile.",
          "phonon: After.",
        ]);
        expect(fixture.speeds).toEqual([1.5, 1.5, 1.5]);
        // The old model stays until the user removes it.
        expect(installed(yield* stateOf(local))).toEqual(["phonon", "pocket-tts"]);
        yield* local.remove("pocket-tts");
        yield* local.synthesize({ text: "Alone." }).pipe(Stream.runDrain);
        expect(fixture.requests.at(-1)).toBe("phonon: Alone.");
        expect(yield* stateOf(local)).toMatchObject({ speed: 1.5 });
      }).pipe(Effect.provide(layer()));
    }),
  );

  it.effect(
    "keeps Pocket TTS speaking after a damaged download or a Phonon that cannot start",
    () =>
      Effect.gen(function* () {
        yield* pocketOnly();
        yield* Effect.gen(function* () {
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
          fixture.start = (engine) =>
            engine === "phonon" ? Promise.reject(new Error("private path")) : Promise.resolve();
          expect((yield* local.install().pipe(Effect.result))._tag).toBe("Failure");
          expect((yield* stateOf(local)).message).toBe(
            "Phonon was downloaded but could not start on this Mac. Try the download again.",
          );
          yield* local.synthesize({ text: "Still here." }).pipe(Stream.runDrain);
          expect(fixture.requests).toEqual(["pocket-tts: Still here."]);
          // The next start must not find a Phonon that never worked.
          const directory = join(root, "speech");
          expect(yield* Effect.promise(() => localSpeechInstalled(directory, "phonon"))).toBe(
            false,
          );
        }).pipe(Effect.provide(layer()));
      }),
  );

  it.effect("falls back to an installed Pocket TTS when Phonon is removed", () =>
    Effect.gen(function* () {
      yield* pocketOnly();
      yield* Effect.gen(function* () {
        const local = yield* LocalSpeech;
        yield* local.install();
        yield* local.synthesize({ text: "One." }).pipe(Stream.runDrain);
        yield* local.remove("phonon");
        yield* local.synthesize({ text: "Two." }).pipe(Stream.runDrain);
        expect(fixture.requests).toEqual(["phonon: One.", "pocket-tts: Two."]);
        yield* local.remove("pocket-tts");
        const none = yield* local
          .synthesize({ text: "Three." })
          .pipe(Stream.runDrain, Effect.result);
        expect(none).toMatchObject({
          failure: { message: "Download Phonon in Settings → Speech output first." },
        });
      }).pipe(Effect.provide(layer()));
    }),
  );
});
