import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { framePackets, unframePackets } from "../../../src/contracts/dictation/opus-packets";
import type { SpeechOutputAudio } from "../../../src/contracts/speech/speech-output-data";
import {
  DETECTOR_FRAME_SAMPLES,
  KEPT_SOUND_SAMPLES,
  STREAM_STEP_SAMPLES,
} from "../../../src/contracts/speech/voice-mode-data";
import { DictationError } from "../../../src/contracts/dictation/dictation-data";
import { Dictation } from "../../../src/services/dictation/Dictation";
import {
  makePageSpeechEngineLive,
  type SpeechProcess,
} from "../../../src/services/dictation/PageSpeechEngine";
import { VoiceMode } from "../../../src/services/voice-mode/VoiceMode";
import { VoiceModeLive } from "../../../src/services/voice-mode/VoiceModeLive";
import { installedDictationState } from "../../helpers/dictation";

const SOUND = "11111111-1111-4111-8111-111111111111";
const OTHER_SOUND = "22222222-2222-4222-8222-222222222222";
const FIRST = "33333333-3333-4333-8333-333333333333";
const SECOND = "44444444-4444-4444-8444-444444444444";
const PACKET = 320;
const STEP_PACKETS = STREAM_STEP_SAMPLES / PACKET;
const thresholds = { start: 0.6, continuation: 0.4 };

/** Packet number `n` sounds like `n + 1`, so the fake engine tells exactly what it was given. */
const encoded = (from: number, count: number) =>
  Buffer.from(
    framePackets(
      Array.from({ length: count }, (_, index) => {
        const number = from + index + 1;
        return new Uint8Array([number >> 8, number & 255]);
      }),
    ),
  ).toString("base64");
const listen = (from: number, count: number, judged = 0, id = SOUND) => ({
  id,
  offset: from * PACKET,
  packets: encoded(from, count),
  judged,
  thresholds,
});

const packetsIn = (pcm: string) => {
  const bytes = Buffer.from(pcm, "base64");
  return Array.from({ length: Math.ceil(bytes.length / 4 / PACKET) }, (_, index) =>
    bytes.readFloatLE(index * PACKET * 4),
  );
};

function fakeEngine() {
  const engine = {
    started: 0,
    /** Crashes at the next of these. */
    crash: undefined as
      | "decode"
      | "detectSpeech"
      | "detectVoices"
      | "prepareSpeaker"
      | "transcribe"
      | undefined,
    recognizing: Promise.resolve(),
    judged: 0,
    requests: [] as { utteranceId: string; packets: number[]; final: boolean; flush: boolean }[],
    /** Allowed voices on the Mac. */
    voices: null as readonly (readonly number[])[] | null | DictationError,
    /** What each process was prepared for. */
    prepared: [] as (readonly (readonly number[])[])[],
    /** Packets with the voice of somebody who is not allowed. */
    others: [] as number[],
    create: (): SpeechProcess => {
      engine.started += 1;
      let dead = false;
      const heard = new Map<string, number[]>();
      const waiting = new Map<string, number[]>();
      const finished = new Map<string, string>();
      let filtered = false;
      const maybeCrash = (at?: typeof engine.crash) => {
        if (at && engine.crash === at) {
          engine.crash = undefined;
          dead = true;
        }
        if (dead) throw new Error("The speech engine stopped");
      };
      return {
        prepare: async () => maybeCrash(),
        prepareVocabulary: async () => {},
        decode: async ({ opus }) => {
          maybeCrash("decode");
          const samples = unframePackets(Buffer.from(opus, "base64"))!.flatMap((packet) =>
            Array.from({ length: PACKET }, () => (packet[0]! << 8) | packet[1]!),
          );
          return Buffer.from(new Float32Array(samples).buffer).toString("base64");
        },
        detectSpeech: async ({ pcm }) => {
          maybeCrash("detectSpeech");
          engine.judged += 1;
          // Speech is everything from the second detector frame on.
          return Buffer.from(pcm, "base64").readFloatLE(0) > 1;
        },
        prepareSpeaker: async (voices) => {
          maybeCrash("prepareSpeaker");
          engine.prepared.push(voices);
          filtered = true;
          return { reused: false };
        },
        // A voice is known two frames after it spoke.
        detectVoices: async ({ captureId, pcm }) => {
          maybeCrash("detectVoices");
          if (!filtered) throw new Error("No voices were prepared");
          const [packet] = packetsIn(pcm);
          const frames = [...(waiting.get(captureId) ?? []), packet!];
          const known = frames.splice(0, frames[0]! > 1 ? Math.max(0, frames.length - 2) : 1);
          waiting.set(captureId, frames);
          const verdicts = known.map((value) => value > 1 && !engine.others.includes(value));
          return {
            verdicts,
            others: known.filter((value) => engine.others.includes(value)).length,
            undecided: frames.length > 0,
          };
        },
        transcribe: async ({
          utteranceId,
          pcm,
          final,
          flush = false,
          continues,
          resumable,
          speakerRoundId,
        }) => {
          await engine.recognizing;
          maybeCrash("transcribe");
          if (speakerRoundId && !filtered) throw new Error("No voices were prepared");
          const packets = packetsIn(pcm).filter(
            (packet) => !speakerRoundId || !engine.others.includes(packet),
          );
          engine.requests.push({ utteranceId, packets, final, flush });
          const all = [...(heard.get(utteranceId) ?? []), ...packets];
          heard.clear();
          heard.set(utteranceId, all);
          const before = continues && finished.get(continues);
          const text = `heard ${all[0]} to ${all.at(-1)}`;
          if (final && resumable) finished.set(utteranceId, text);
          return {
            text,
            ...(before && { earlier: before }),
            // Too little sound to be sure.
            ...(all.length < 10 && { evidence: { confidence: 0.2, speech: 0.01 } }),
          };
        },
        close: () => {},
      };
    },
  };
  return engine;
}

const layer = (engine: ReturnType<typeof fakeEngine>) =>
  Layer.fresh(VoiceModeLive).pipe(
    Layer.provide(makePageSpeechEngineLive(engine.create)),
    Layer.provide(
      // Nothing but these: a page must never claim, mute or release the desktop's dictation.
      Layer.mock(Dictation, {
        observeState: () => Stream.succeed(installedDictationState),
        allowedVoices: () =>
          Effect.suspend(() =>
            engine.voices instanceof DictationError
              ? Effect.fail(engine.voices)
              : Effect.succeed(engine.voices),
          ),
        engine: () =>
          Effect.succeed({
            helperPath: "/helper",
            modelPath: "/model",
            vocabularyPath: "/vocabulary",
            vocabulary: [],
          }),
      }),
    ),
  );
const settle = Effect.promise(() => new Promise((resolve) => setImmediate(resolve)));

it.effect("judges each piece of sound once, also when the page sends it again", () => {
  const engine = fakeEngine();
  return Effect.gen(function* () {
    const voice = yield* VoiceMode;
    // 40 packets are three detector frames and a rest.
    const first = yield* voice.listen(listen(0, 40));
    expect(first).toEqual({ received: 40 * PACKET, from: 0, speech: [false, true, true] });
    // The answer got lost on the way.
    expect(yield* voice.listen(listen(0, 40))).toEqual(first);
    // The sound goes on inside the fourth frame.
    expect(yield* voice.listen(listen(40, 12, 3 * DETECTOR_FRAME_SAMPLES))).toEqual({
      received: 52 * PACKET,
      from: 3 * DETECTOR_FRAME_SAMPLES,
      speech: [true],
    });
    expect(engine.judged).toBe(4);
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("recognizes only the asked part, continues it, and answers a repeated request", () => {
  const engine = fakeEngine();
  return Effect.gen(function* () {
    const voice = yield* VoiceMode;
    yield* voice.listen(listen(0, 100));
    const utterance = { id: SOUND, utteranceId: FIRST, start: 10 * PACKET };
    expect(yield* voice.recognize({ ...utterance, to: 50 * PACKET, final: false })).toEqual({
      text: "heard 11 to 50",
    });
    const last = voice.recognize({ ...utterance, to: 80 * PACKET, final: true });
    expect(yield* last).toEqual({ text: "heard 11 to 80" });
    expect(yield* last).toEqual({ text: "heard 11 to 80" });
    expect(engine.requests.map(({ packets }) => [packets[0], packets.at(-1)])).toEqual([
      [11, 50],
      [51, 80],
    ]);
    // It never guesses about sound that has not arrived.
    const early = yield* Effect.flip(
      voice.recognize({ ...utterance, utteranceId: SECOND, to: 101 * PACKET, final: true }),
    );
    expect(early.code).toBe("incomplete");
  }).pipe(Effect.provide(layer(engine)));
});

/** The packet that detector frame `index` begins in. */
const packetOfFrame = (index: number) => Math.floor((index * DETECTOR_FRAME_SAMPLES) / PACKET) + 1;
const MINE = [[0.5]];

it.effect("hears only the voices that the Mac allows, whatever the page asks for", () => {
  const engine = fakeEngine();
  engine.voices = MINE;
  engine.others = [packetOfFrame(2), 30, 31, 32];
  return Effect.gen(function* () {
    const voice = yield* VoiceMode;
    // Three frames: silence is known at once, speech only later.
    expect(yield* voice.listen(listen(0, 40))).toEqual({
      received: 40 * PACKET,
      from: 0,
      speech: [false],
      undecided: true,
      voices: expect.any(String),
    });
    const answer = {
      received: 64 * PACKET,
      from: DETECTOR_FRAME_SAMPLES,
      speech: [true, false],
      others: 1,
      undecided: true,
      voices: expect.any(String),
    };
    expect(yield* voice.listen(listen(40, 24, DETECTOR_FRAME_SAMPLES))).toEqual(answer);
    // The answer got lost on the way.
    expect(yield* voice.listen(listen(40, 24, DETECTOR_FRAME_SAMPLES))).toEqual(answer);
    yield* voice.recognize({
      id: SOUND,
      utteranceId: FIRST,
      start: 28 * PACKET,
      to: 34 * PACKET,
      final: true,
    });
    expect(engine.requests.at(-1)!.packets).toEqual([29, 33, 34]);
    // The voices are prepared once.
    expect(engine.prepared).toEqual([MINE]);
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("follows a change of the allowed voices in an open microphone", () => {
  const engine = fakeEngine();
  engine.others = [30, 31, 32];
  return Effect.gen(function* () {
    const voice = yield* VoiceMode;
    yield* voice.listen(listen(0, 64));
    const request = { id: SOUND, utteranceId: FIRST, start: 28 * PACKET, final: false };
    yield* voice.recognize({ ...request, to: 34 * PACKET });
    expect(engine.requests.at(-1)!.packets).toEqual([29, 30, 31, 32, 33, 34]);
    engine.voices = MINE;
    // The words of everybody are heard again, now from the allowed voices only.
    yield* voice.recognize({ ...request, to: 36 * PACKET });
    expect(engine.requests.at(-1)!.packets).toEqual([29, 33, 34, 35, 36]);
    const other = [[0.25]];
    engine.voices = other;
    yield* voice.recognize({ ...request, to: 37 * PACKET });
    expect(engine.prepared).toEqual([MINE, other]);
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("says that it can't check the voices, and hears nobody then", () => {
  const engine = fakeEngine();
  engine.voices = new DictationError({
    code: "speaker-preparation-failed",
    message: "Record or select voices.",
  });
  return Effect.gen(function* () {
    const voice = yield* VoiceMode;
    const utterance = { id: SOUND, utteranceId: FIRST, start: 0, to: 40 * PACKET, final: true };
    const problem = {
      code: "unavailable",
      message: "Cake on your Mac can't check whose voice it hears. Record or select voices.",
    };
    expect(yield* Effect.flip(voice.listen(listen(0, 40)))).toMatchObject(problem);
    expect(yield* Effect.flip(voice.recognize(utterance))).toMatchObject(problem);
    expect(engine.judged).toBe(0);
    expect(engine.requests).toEqual([]);
  }).pipe(Effect.provide(layer(engine)));
});

it.effect.each(["prepareSpeaker", "detectVoices", "transcribe"] as const)(
  "prepares the voices again after a crash in %s",
  (crash) => {
    const engine = fakeEngine();
    engine.voices = MINE;
    engine.others = [30];
    engine.crash = crash;
    return Effect.gen(function* () {
      const voice = yield* VoiceMode;
      const heard = yield* voice.listen(listen(0, 64));
      expect(heard.speech).toEqual([false, true, true]);
      yield* voice.recognize({
        id: SOUND,
        utteranceId: FIRST,
        start: 28 * PACKET,
        to: 32 * PACKET,
        final: true,
      });
      expect(engine.requests.at(-1)!.packets).toEqual([29, 31, 32]);
      expect(engine.started).toBe(2);
      expect(engine.prepared.at(-1)).toEqual(MINE);
    }).pipe(Effect.provide(layer(engine)));
  },
);

it.effect("flushes the last word without repeating audio or ending the page's utterance", () => {
  const engine = fakeEngine();
  return Effect.gen(function* () {
    const voice = yield* VoiceMode;
    yield* voice.listen(listen(0, 100));
    const request = { id: SOUND, utteranceId: FIRST, start: 0, to: 50 * PACKET, final: false };
    yield* voice.recognize(request);
    // The same sound, now at a pause, must not return the cached progressive transcript.
    const pause = voice.recognize({ ...request, flush: true });
    yield* pause;
    yield* pause; // the reply was lost
    yield* voice.recognize({ ...request, to: 100 * PACKET, final: true });
    expect(
      engine.requests.map(({ packets, final, flush }) => [packets.length, final, flush]),
    ).toEqual([
      [50, false, false],
      [0, false, true],
      [50, true, false],
    ]);
    expect(new Set(engine.requests.map(({ utteranceId }) => utteranceId)).size).toBe(1);
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("tells the page how sure the engine is that somebody spoke", () => {
  const engine = fakeEngine();
  return Effect.gen(function* () {
    const voice = yield* VoiceMode;
    yield* voice.listen(listen(0, 64));
    const utterance = { id: SOUND, utteranceId: FIRST, start: 0, final: false };
    expect(yield* voice.recognize({ ...utterance, to: 5 * PACKET })).toEqual({
      text: "heard 1 to 5",
      evidence: { confidence: 0.2, speech: 0.01 },
    });
    expect(yield* voice.recognize({ ...utterance, to: 64 * PACKET })).toEqual({
      text: "heard 1 to 64",
    });
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("goes on recognizing when the page that asked loses its connection", () => {
  const engine = fakeEngine();
  const slow = Promise.withResolvers<void>();
  engine.recognizing = slow.promise;
  return Effect.gen(function* () {
    const voice = yield* VoiceMode;
    yield* voice.listen(listen(0, 20));
    const request = voice.recognize({
      id: SOUND,
      utteranceId: FIRST,
      start: 0,
      to: 20 * PACKET,
      final: true,
    });
    const lost = yield* Effect.forkChild(request);
    yield* settle;
    yield* Fiber.interrupt(lost);
    const again = yield* Effect.forkChild(request);
    slow.resolve();
    expect(yield* Fiber.join(again)).toEqual({ text: "heard 1 to 20" });
    expect(engine.requests).toHaveLength(1);
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("asks for the kept sound after a restart, from where a packet and a frame begin", () => {
  const engine = fakeEngine();
  return Effect.gen(function* () {
    const voice = yield* VoiceMode;
    const judged = 90 * DETECTOR_FRAME_SAMPLES;
    const at = 20 * STEP_PACKETS + 7;
    expect(yield* voice.listen(listen(at, 3, judged))).toEqual({
      received: 20 * STREAM_STEP_SAMPLES,
      from: judged,
      speech: [],
    });
    const kept = yield* voice.listen(listen(20 * STEP_PACKETS, 10, judged));
    expect(kept).toEqual({
      received: 20 * STREAM_STEP_SAMPLES + 10 * PACKET,
      from: 100 * DETECTOR_FRAME_SAMPLES,
      speech: [],
    });
    const incomplete = yield* Effect.flip(
      voice.recognize({ id: SOUND, utteranceId: FIRST, start: 0, to: PACKET, final: true }),
    );
    expect(incomplete.code).toBe("incomplete");
  }).pipe(Effect.provide(layer(engine)));
});

it.effect.each(["decode", "detectSpeech", "transcribe"] as const)(
  "loses nothing when the engine crashes in %s",
  (crash) => {
    const engine = fakeEngine();
    return Effect.gen(function* () {
      const voice = yield* VoiceMode;
      yield* voice.listen(listen(0, 40));
      const utterance = { id: SOUND, utteranceId: FIRST, start: 0 };
      yield* voice.recognize({ ...utterance, to: 40 * PACKET, final: false });
      engine.crash = crash;
      const heard = yield* voice.listen(listen(40, 24, 3 * DETECTOR_FRAME_SAMPLES));
      expect(heard).toEqual({
        received: 64 * PACKET,
        from: 3 * DETECTOR_FRAME_SAMPLES,
        speech: [true, true],
      });
      expect(yield* voice.recognize({ ...utterance, to: 64 * PACKET, final: true })).toEqual({
        text: "heard 1 to 64",
      });
      expect(engine.started).toBe(2);
    }).pipe(Effect.provide(layer(engine)));
  },
);

it.effect("keeps one minute of sound, and forgets a microphone that nobody uses", () => {
  const engine = fakeEngine();
  return Effect.gen(function* () {
    const voice = yield* VoiceMode;
    const minute = KEPT_SOUND_SAMPLES / PACKET;
    for (let from = 0; from < minute + 500; from += 500)
      yield* voice.listen(listen(from, 500, from * PACKET));
    const last = { id: SOUND, utteranceId: FIRST, to: (minute + 500) * PACKET, final: true };
    expect(
      (yield* Effect.flip(voice.recognize({ ...last, start: 499 * PACKET, final: false }))).code,
    ).toBe("incomplete");
    expect(yield* voice.recognize({ ...last, start: 500 * PACKET })).toEqual({
      text: `heard 501 to ${minute + 500}`,
    });
    yield* TestClock.adjust("3 minutes");
    expect(
      (yield* Effect.flip(voice.recognize({ ...last, utteranceId: SECOND, start: 500 * PACKET })))
        .code,
    ).toBe("incomplete");
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("takes the last words of a closed microphone while the next one is open", () => {
  const engine = fakeEngine();
  return Effect.gen(function* () {
    const voice = yield* VoiceMode;
    yield* voice.listen(listen(0, 30));
    const { thresholds: _, ...closed } = listen(30, 10);
    yield* voice.listen(listen(0, 30, 0, OTHER_SOUND));
    // Nobody waits for verdicts about the closed one.
    const { judged } = engine;
    yield* voice.listen(closed);
    expect(engine.judged).toBe(judged);
    expect(
      yield* voice.recognize({
        id: SOUND,
        utteranceId: FIRST,
        start: 0,
        to: 40 * PACKET,
        final: true,
      }),
    ).toEqual({ text: "heard 1 to 40" });
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("starts an utterance over after the engine heard another page", () => {
  const engine = fakeEngine();
  return Effect.gen(function* () {
    const voice = yield* VoiceMode;
    yield* voice.listen(listen(0, 40));
    yield* voice.listen(listen(0, 20, 0, OTHER_SOUND));
    const utterance = { id: SOUND, utteranceId: FIRST, start: 0 };
    yield* voice.recognize({ ...utterance, to: 30 * PACKET, final: false });
    const other = { id: OTHER_SOUND, utteranceId: SECOND, start: 0, to: 20 * PACKET };
    expect(yield* voice.recognize({ ...other, final: true })).toEqual({ text: "heard 1 to 20" });
    expect(yield* voice.recognize({ ...utterance, to: 40 * PACKET, final: true })).toEqual({
      text: "heard 1 to 40",
    });
    expect(engine.started).toBe(1);
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("goes on from an earlier utterance, unless a new process does not know it", () => {
  const engine = fakeEngine();
  return Effect.gen(function* () {
    const voice = yield* VoiceMode;
    yield* voice.listen(listen(0, 90));
    const say = (utteranceId: string, from: number, continues?: string) =>
      voice.recognize({
        id: SOUND,
        utteranceId,
        start: from * PACKET,
        to: (from + 30) * PACKET,
        final: true,
        resumable: true,
        ...(continues && { continues }),
      });
    expect(yield* say(FIRST, 0)).toEqual({ text: "heard 1 to 30" });
    expect(yield* say(SECOND, 30, FIRST)).toEqual({
      text: "heard 31 to 60",
      earlier: "heard 1 to 30",
    });
    engine.crash = "transcribe";
    expect(yield* say(OTHER_SOUND, 60, SECOND)).toEqual({ text: "heard 61 to 90" });
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("names the voices that count, so that a page notices a change", () => {
  const engine = fakeEngine();
  return Effect.gen(function* () {
    const voice = yield* VoiceMode;
    const name = (from: number) =>
      Effect.map(voice.listen(listen(from, 10)), ({ voices }) => voices);
    expect(yield* name(0)).toBeUndefined();
    engine.voices = MINE;
    yield* voice.listen(listen(10, 10));
    const mine = yield* name(20);
    expect(mine).toMatch(/^[0-9a-f]{16}$/);
    engine.voices = [[0.25]];
    yield* voice.listen(listen(30, 10));
    expect(yield* name(40)).not.toBe(mine);
    // The same people again, also after Cake restarted.
    engine.voices = [[0.5]];
    yield* voice.listen(listen(50, 10));
    expect(yield* name(60)).toBe(mine);
  }).pipe(Effect.provide(layer(engine)));
});

const chunk = (pcm: string): SpeechOutputAudio => ({
  encoding: "pcm_s16le",
  sampleRate: 24_000,
  pcm,
});

it.effect("continues a phrase after a lost connection, and makes it only once", () => {
  const engine = fakeEngine();
  let made = 0;
  return Effect.gen(function* () {
    const voice = yield* VoiceMode;
    const engineOutput = yield* Queue.unbounded<string>();
    const synthesize = Stream.suspend(() => {
      made += 1;
      return Stream.fromQueue(engineOutput).pipe(Stream.take(4), Stream.map(chunk));
    });
    yield* Queue.offerAll(engineOutput, ["AAAA", "BBBB"]);
    const before = yield* voice
      .speak({ id: FIRST, from: 0 }, synthesize)
      .pipe(Stream.take(2), Stream.runCollect);
    expect(before.map(({ pcm }) => pcm)).toEqual(["AAAA", "BBBB"]);
    // The voice goes on while nobody is there.
    yield* Queue.offerAll(engineOutput, ["CCCC", "DDDD"]);
    yield* TestClock.adjust("10 seconds");
    const after = yield* voice.speak({ id: FIRST, from: 2 }, synthesize).pipe(Stream.runCollect);
    expect(after.map(({ pcm }) => pcm)).toEqual(["CCCC", "DDDD"]);
    expect(made).toBe(1);
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("sends all sound that is ready in few messages, because each waits for the page", () => {
  const engine = fakeEngine();
  return Effect.gen(function* () {
    const voice = yield* VoiceMode;
    const pieces = Array.from({ length: 40 }, (_, index) => `AA${String(index).padStart(2, "0")}`);
    const made = yield* Deferred.make<void>();
    const confirmed = yield* Queue.unbounded<void>();
    const messages: string[][] = [];
    const speaking = yield* voice
      .speak(
        { id: FIRST, from: 0 },
        Stream.concat(
          Stream.fromArray(pieces.slice(0, 4).map(chunk)),
          Stream.fromIterable(pieces.slice(4).map(chunk)).pipe(Stream.rechunk(1)),
        ).pipe(Stream.ensuring(Deferred.succeed(made, undefined))),
      )
      .pipe(
        Stream.runForEachArray((audio) => {
          messages.push(audio.map(({ pcm }) => pcm));
          return Queue.take(confirmed);
        }),
        Effect.forkScoped,
      );
    yield* Deferred.await(made);
    yield* Queue.offerAll(
      confirmed,
      pieces.map(() => undefined),
    );
    yield* Fiber.join(speaking);
    // What the engine gave at once to begin with stays together.
    expect(messages[0]!.slice(0, 4)).toEqual(pieces.slice(0, 4));
    expect(messages.flat()).toEqual(pieces);
    // One piece in each would take 37.
    expect(messages.length).toBeLessThanOrEqual(6);
  }).pipe(Effect.scoped, Effect.provide(layer(engine)));
});

it.effect("stops making a phrase that nobody listens to any more", () => {
  const engine = fakeEngine();
  let stopped = 0;
  const endless = Stream.concat(Stream.make(chunk("AAAA")), Stream.never).pipe(
    Stream.ensuring(Effect.sync(() => void (stopped += 1))),
  );
  return Effect.gen(function* () {
    const voice = yield* VoiceMode;
    const hearOne = (id: string) =>
      voice.speak({ id, from: 0 }, endless).pipe(Stream.take(1), Stream.runDrain);
    yield* hearOne(FIRST);
    yield* TestClock.adjust("16 seconds");
    expect(stopped).toBe(1);
    yield* hearOne(SECOND);
    expect(stopped).toBe(1);
    // The user interrupted it, and the next answer begins.
    yield* hearOne(SOUND);
    expect(stopped).toBe(2);
  }).pipe(Effect.provide(layer(engine)));
});
