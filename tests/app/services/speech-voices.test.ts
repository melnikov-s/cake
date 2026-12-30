import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "@effect/vitest";
import { Effect, Fiber, Stream } from "effect";
import { expect } from "vitest";
import { makeIntegrationRegistry } from "../../../src/services/integrations/IntegrationRegistry";
import { loadIntegration } from "../../../src/services/integrations/plugins/loadIntegration";
import { SpeechVoices } from "../../../src/services/speech/SpeechVoices";
import { makeSpeechVoicesLive } from "../../../src/services/speech/SpeechVoicesLive";

/** Speaks "wait" as one chunk and then waits, "fail" as an error, and anything else as 1 second. */
const source = `
export default {
  id: "tone",
  name: "Tone",
  voices: {
    list: async () => [{ id: "low", name: "Low" }],
    async *speak({ text, signal }) {
      if (text === "fail") throw new Error("Tone has no credit left.");
      const samples = Float32Array.from({ length: 4800 }, (_, i) => Math.sin(i / 20) / 2);
      if (text === "wait") {
        yield { samples, sampleRate: 48000 };
        await new Promise((resolve) => signal.addEventListener("abort", resolve));
        globalThis.toneStopped = true;
        return;
      }
      for (let i = 0; i < 10; i++) yield { samples, sampleRate: 48000 };
    },
  },
};`;

const temporary = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "cake-voices-"))),
  (path) => Effect.promise(() => rm(path, { recursive: true, force: true })),
);
const seconds = (audio: readonly { readonly pcm: string; readonly sampleRate: number }[]) =>
  audio.reduce((sum, { pcm, sampleRate }) => {
    return sum + Buffer.from(pcm, "base64").length / 2 / sampleRate;
  }, 0);

const crossings = (audio: readonly { readonly pcm: string }[]) => {
  const pcm = Buffer.concat(audio.map((part) => Buffer.from(part.pcm, "base64")));
  let count = 0;
  for (let at = 2; at < pcm.length; at += 2)
    if (pcm.readInt16LE(at) < 0 !== pcm.readInt16LE(at - 2) < 0) count++;
  return count;
};

it.live("speaks with the voice of an installed integration that has no agent", () =>
  Effect.gen(function* () {
    const root = yield* temporary;
    const registry = makeIntegrationRegistry({
      id: "pi",
      name: "Pi",
      open: () => Promise.reject(new Error("unused")),
    });
    yield* registry.register(yield* loadIntegration(source));
    // It adds voices, not an agent that sessions could use.
    expect((yield* registry.list()).map(({ id }) => id)).toEqual(["pi"]);
    expect((yield* Effect.flip(registry.get("tone"))).message).toContain("only offers voices");

    // Another integration, whose voice needs a download first.
    const model = { installed: false };
    yield* registry.register({
      id: "model",
      name: "Model",
      voicesOnly: true,
      open: () => Promise.reject(new Error("unused")),
      voices: {
        list: async () => [
          { id: "one", name: "One", download: { bytes: 5_000_000, installed: model.installed } },
        ],
        async *speak() {
          yield { samples: Int16Array.from({ length: 2400 }, () => 1000), sampleRate: 24_000 };
        },
        async download({ voice, progress }) {
          expect(voice).toBe("one");
          progress(5_000_000);
          model.installed = true;
        },
        async remove() {
          model.installed = false;
        },
      },
    });
    yield* Effect.gen(function* () {
      const voices = yield* SpeechVoices;
      const ready = yield* voices.observeState().pipe(
        Stream.filter((state) => state.voices.length === 2),
        Stream.take(1),
        Stream.runCollect,
      );
      expect(ready[0]).toMatchObject({
        selected: null,
        voices: [
          { id: "tone/low", integration: "Tone", installed: true },
          { id: "model/one", installed: false, totalBytes: 5_000_000 },
        ],
      });
      yield* voices.select("tone/low");
      expect(
        JSON.parse(yield* Effect.promise(() => readFile(join(root, "voice.json"), "utf8"))),
      ).toEqual({ voice: "tone/low" });
      const say = (text: string, speed = 1, voice = "tone/low") =>
        voices.synthesize(voice, { text }, speed);
      expect(seconds(yield* Stream.runCollect(say("hello")))).toBeCloseTo(1, 5);
      const fast = yield* Stream.runCollect(say("hello", 2));
      expect(seconds(fast)).toBeCloseTo(0.5, 1);
      // Twice as fast, at the same pitch: the tone crosses zero 48000 / 20π times a second.
      expect(crossings(fast) / seconds(fast) / 764).toBeCloseTo(1, 1);
      expect((yield* Effect.flip(Stream.runDrain(say("fail")))).message).toBe(
        "Tone has no credit left.",
      );
      expect((yield* Effect.flip(Stream.runDrain(say("hi", 1, "model/one")))).message).toContain(
        "Download Model",
      );
      yield* voices.download("model/one");
      expect(seconds(yield* Stream.runCollect(say("hi", 1, "model/one")))).toBeCloseTo(0.1, 5);
      yield* voices.remove("model/one");
      expect((yield* voices.state()).voices[1]).toMatchObject({ installed: false });

      // The first audio arrives while the rest is still being made, and an interruption stops it.
      const heard: number[] = [];
      const speaking = yield* say("wait").pipe(
        Stream.runForEach(({ sampleRate }) => Effect.sync(() => heard.push(sampleRate))),
        Effect.forkChild,
      );
      yield* Effect.promise(() => expect.poll(() => heard).toEqual([48_000]));
      yield* Fiber.interrupt(speaking);
      yield* Effect.promise(() =>
        expect.poll(() => Reflect.get(globalThis, "toneStopped")).toBe(true),
      );
    }).pipe(Effect.provide(makeSpeechVoicesLive(root, registry.voiceSources())));
  }),
);
