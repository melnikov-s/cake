import { expect, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Logger, Stream } from "effect";
import { TestClock } from "effect/testing";
import { framePackets, unframePackets } from "../../../src/contracts/dictation/opus-packets";
import {
  MAX_RECORDED_PACKETS,
  type RecordedDictationError,
  type RecordingReport,
} from "../../../src/contracts/dictation/recorded-dictation";
import {
  DictationError,
  type DictationAudio,
  type DictationState,
  type SpeechRecognitionSettings,
} from "../../../src/contracts/dictation/dictation-data";
import { BackendRpc } from "../../../src/ipc/protocol/BackendRpc";
import { Dictation } from "../../../src/services/dictation/Dictation";
import { RecordedDictation } from "../../../src/services/dictation/RecordedDictation";
import {
  makePageSpeechEngineLive,
  type SpeechProcess,
} from "../../../src/services/dictation/PageSpeechEngine";
import { RecordedDictationLive } from "../../../src/services/dictation/RecordedDictationLive";
import { VoiceMode } from "../../../src/services/voice-mode/VoiceMode";
import { VoiceModeLive } from "../../../src/services/voice-mode/VoiceModeLive";
import { installedDictationState } from "../../helpers/dictation";

const FIRST = "11111111-1111-4111-8111-111111111111";
const SECOND = "22222222-2222-4222-8222-222222222222";
const packets = (from: number, count: number) =>
  Array.from({ length: count }, (_, index) => new Uint8Array([(from + index) % 256, 7]));
const encoded = (from: number, count: number) =>
  Buffer.from(framePackets(packets(from, count))).toString("base64");
/** Finishing a recording of which Cake has every packet. */
const whole = (id: string, total: number) => ({ id, offset: total, packets: "", total });
const report: RecordingReport = {
  outcome: "sent",
  recordedMs: 2_000,
  sentBytes: 5_000,
  requests: 3,
  reconnects: 0,
  interruptions: 0,
  failures: 0,
  waitedMs: 120,
};

/** A speech process that answers with how many packets of the current utterance it heard. */
function fakeEngine() {
  const engine = {
    started: 0,
    closed: 0,
    /** Rejects the next recognitions. */
    failures: 0,
    ready: Promise.resolve(),
    utterances: [] as {
      id: string;
      heard: number[];
      final: boolean;
      settings: SpeechRecognitionSettings | undefined;
      discardFilters: DictationAudio["discardFilters"];
      filtered: boolean;
    }[],
    /** Allowed voices on the Mac. */
    voices: null as readonly (readonly number[])[] | null | DictationError,
    /** What each process was prepared for. */
    prepared: [] as (readonly (readonly number[])[])[],
    unprepared: false,
    create: (): SpeechProcess => {
      engine.started += 1;
      let dead = false;
      return {
        prepare: async () => {
          await engine.ready;
          if (dead) throw new Error("The speech engine is gone");
        },
        prepareVocabulary: async () => {},
        transcribe: async (audio, _vocabulary, wordTimes) => {
          if (engine.failures > 0) {
            engine.failures -= 1;
            dead = true;
            throw new Error("The speech engine stopped");
          }
          let utterance = engine.utterances.at(-1);
          if (utterance?.id !== audio.utteranceId) {
            utterance = {
              id: audio.utteranceId,
              heard: [],
              final: false,
              settings: audio.settings,
              discardFilters: audio.discardFilters,
              filtered: audio.speakerRoundId !== undefined,
            };
            engine.utterances.push(utterance);
          }
          for (const packet of unframePackets(Buffer.from(audio.opus!, "base64"))!)
            utterance.heard.push(packet[0]!);
          utterance.final = audio.final;
          return {
            text: `heard ${utterance.heard.length}`,
            ...(wordTimes && {
              words: [{ text: "heard", startMs: 0, endMs: utterance.heard.length * 20 }],
            }),
          };
        },
        decode: async () => "",
        detectSpeech: async () => false,
        detectVoices: async () => ({ verdicts: [], others: 0, undecided: false }),
        prepareSpeaker: async (voices) => {
          if (engine.unprepared) throw new Error("PRIVATE");
          engine.prepared.push(voices);
          return { reused: false };
        },
        close: () => {
          engine.closed += 1;
        },
      };
    },
  };
  return engine;
}

const layer = (
  engine: ReturnType<typeof fakeEngine>,
  dictation: Partial<Dictation["Service"]> = {},
) =>
  Layer.fresh(Layer.mergeAll(RecordedDictationLive, VoiceModeLive)).pipe(
    Layer.provide(makePageSpeechEngineLive(engine.create)),
    Layer.provide(
      // Nothing but these: a phone must never claim, mute, prepare or release desktop dictation.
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
        ...dictation,
      }),
    ),
  );
const settle = Effect.promise(() => new Promise((resolve) => setImmediate(resolve)));
const availabilityOf = (state: Partial<DictationState>) =>
  Effect.gen(function* () {
    const service = yield* RecordedDictation;
    return yield* service.observeAvailability().pipe(Stream.runHead);
  }).pipe(
    Effect.provide(
      layer(fakeEngine(), {
        observeState: () => Stream.succeed({ ...installedDictationState, ...state }),
      }),
    ),
  );

it.effect("recognizes while the recording grows, so finishing only reads the rest", () => {
  const engine = fakeEngine();
  return Effect.gen(function* () {
    const service = yield* RecordedDictation;
    expect(yield* service.append({ id: FIRST, offset: 0, packets: "" })).toMatchObject({
      received: 0,
    });
    yield* service.append({ id: FIRST, offset: 0, packets: encoded(0, 100) });
    yield* settle;
    expect(engine.utterances.map(({ heard }) => heard.length)).toEqual([100]);
    // The same part again, with new packets behind it: a repeated request adds only the new ones.
    expect(yield* service.append({ id: FIRST, offset: 50, packets: encoded(50, 80) })).toEqual({
      received: 130,
    });
    const finish = service.finish(whole(FIRST, 130));
    expect(yield* finish).toEqual({ text: "heard 130" });
    // An answer that got lost on the way is asked for again.
    expect(yield* finish).toEqual({ text: "heard 130" });
    expect(engine.utterances).toHaveLength(1);
    expect(engine.utterances[0]).toMatchObject({
      final: true,
      heard: Array.from({ length: 130 }, (_, index) => index),
    });
    expect(engine.started).toBe(1);
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("times the words of a recording only when the page asks for it", () => {
  const engine = fakeEngine();
  return Effect.gen(function* () {
    const service = yield* RecordedDictation;
    yield* service.append({ id: FIRST, offset: 0, packets: encoded(0, 100) });
    const finish = service.finish({ ...whole(FIRST, 100), wordTimes: true });
    const timed = { text: "heard 100", words: [{ text: "heard", startMs: 0, endMs: 2_000 }] };
    expect(yield* finish).toEqual(timed);
    expect(yield* finish).toEqual(timed);
    yield* service.append({ id: SECOND, offset: 0, packets: encoded(0, 100) });
    expect(yield* service.finish(whole(SECOND, 100))).toEqual({ text: "heard 100" });
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("hears only the voices that the Mac allows, and follows a change of them", () => {
  const engine = fakeEngine();
  const mine = [[0.5]];
  engine.voices = mine;
  return Effect.gen(function* () {
    const service = yield* RecordedDictation;
    yield* service.append({ id: FIRST, offset: 0, packets: encoded(0, 20) });
    yield* settle;
    expect(engine.utterances).toMatchObject([{ filtered: true }]);
    yield* service.append({ id: FIRST, offset: 20, packets: encoded(20, 10) });
    yield* settle;
    expect(engine.prepared).toEqual([mine]);
    // Its words were chosen for the old list, so the whole recording is read again.
    const others = [[0.25]];
    engine.voices = others;
    expect(yield* service.finish(whole(FIRST, 30))).toEqual({ text: "heard 30" });
    expect(engine.prepared).toEqual([mine, others]);
    expect(engine.utterances).toHaveLength(2);

    engine.voices = null;
    yield* service.append({ id: SECOND, offset: 0, packets: encoded(0, 5) });
    expect(yield* service.finish(whole(SECOND, 5))).toEqual({ text: "heard 5" });
    expect(engine.utterances.at(-1)).toMatchObject({ filtered: false });
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("says that it can't check the voices, and keeps the recording until it can", () => {
  const engine = fakeEngine();
  engine.voices = new DictationError({
    code: "speaker-preparation-failed",
    message: "Record or select voices.",
  });
  return Effect.gen(function* () {
    const service = yield* RecordedDictation;
    yield* service.append({ id: FIRST, offset: 0, packets: encoded(0, 20) });
    yield* settle;
    expect(yield* Effect.flip(service.finish(whole(FIRST, 20)))).toMatchObject({
      code: "unavailable",
      message: "Cake on your Mac can't check whose voice it hears. Record or select voices.",
    });
    engine.voices = [[0.5]];
    engine.unprepared = true;
    expect(yield* Effect.flip(service.finish(whole(FIRST, 20)))).toMatchObject({
      message: "Cake on your Mac could not prepare the check of allowed voices.",
    });
    expect(engine.utterances).toEqual([]);
    engine.unprepared = false;
    expect(yield* service.finish(whole(FIRST, 20))).toEqual({ text: "heard 20" });
    expect(engine.utterances).toMatchObject([{ filtered: true }]);
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("recognizes with the detection settings of the desktop app, as voice mode does", () => {
  const engine = fakeEngine();
  return Effect.gen(function* () {
    const service = yield* RecordedDictation;
    const voice = yield* VoiceMode;
    yield* voice.setSettings({
      enabled: true,
      tuning: { speechStartThreshold: 0.8, minimumSpeechMs: 400 },
      interruptions: true,
      shortCommands: true,
      textProcessingMode: "raw",
      discardFilters: [{ text: "Thank you", matchCase: false }],
    });
    yield* service.append({ id: FIRST, offset: 0, packets: encoded(0, 5) });
    yield* service.finish(whole(FIRST, 5));
    expect(engine.utterances[0]!.settings).toMatchObject({
      thresholds: { start: 0.8, continuation: 0.4 },
      minimumSpeechMs: 400,
    });
    expect(engine.utterances[0]!.discardFilters).toEqual([{ text: "Thank you", matchCase: false }]);
    // They are the user's own words, so no page gets them.
    const [known] = yield* Stream.runCollect(Stream.take(voice.observeSettings(), 1));
    expect(known).not.toHaveProperty("discardFilters");
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("collects audio while the model loads and catches up afterwards", () => {
  const engine = fakeEngine();
  const loaded = Promise.withResolvers<void>();
  engine.ready = loaded.promise;
  return Effect.gen(function* () {
    const service = yield* RecordedDictation;
    for (let part = 0; part < 7; part++)
      expect(
        yield* service.append({ id: FIRST, offset: part * 100, packets: encoded(part * 100, 100) }),
      ).toEqual({ received: (part + 1) * 100 });
    const finishing = yield* Effect.forkChild(service.finish(whole(FIRST, 700)));
    yield* settle;
    expect(engine.utterances).toEqual([]);
    loaded.resolve();
    expect(yield* Fiber.join(finishing)).toEqual({ text: "heard 700" });
  }).pipe(Effect.provide(layer(engine)));
});

it.effect(
  "starts over from the kept audio when the engine fails, and reports a second failure",
  () => {
    const engine = fakeEngine();
    return Effect.gen(function* () {
      const service = yield* RecordedDictation;
      yield* service.append({ id: FIRST, offset: 0, packets: encoded(0, 100) });
      yield* settle;
      engine.failures = 1;
      yield* service.append({ id: FIRST, offset: 100, packets: encoded(100, 50) });
      yield* settle;
      expect(yield* service.finish(whole(FIRST, 150))).toEqual({ text: "heard 150" });
      expect(engine.started).toBe(2);

      yield* service.append({ id: SECOND, offset: 0, packets: encoded(0, 20) });
      yield* settle;
      engine.failures = 2;
      const failure = yield* service.finish(whole(SECOND, 20)).pipe(Effect.flip);
      expect(failure).toMatchObject({ code: "engine", message: "The speech engine stopped" });
      // Trying again works with the audio that is still here.
      expect(yield* service.finish(whole(SECOND, 20))).toEqual({ text: "heard 20" });
    }).pipe(Effect.provide(layer(engine)));
  },
);

it.effect("takes the end of the recording along with the question for its text", () => {
  const engine = fakeEngine();
  return Effect.gen(function* () {
    const service = yield* RecordedDictation;
    // The only request of a short recording that arrived: its start was lost on the way.
    expect(
      yield* service.finish({ id: FIRST, offset: 0, packets: encoded(0, 90), total: 90 }),
    ).toEqual({ text: "heard 90" });
    yield* service.append({ id: SECOND, offset: 0, packets: encoded(0, 100) });
    expect(
      yield* service.finish({ id: SECOND, offset: 40, packets: encoded(40, 90), total: 130 }),
    ).toEqual({ text: "heard 130" });
    expect(engine.utterances.at(-1)!.heard).toEqual(
      Array.from({ length: 130 }, (_, index) => index),
    );
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("says every few seconds what the text waits for, and keeps a failure until asked", () => {
  const engine = fakeEngine();
  const loaded = Promise.withResolvers<void>();
  engine.ready = loaded.promise;
  return Effect.gen(function* () {
    const service = yield* RecordedDictation;
    yield* service.append({ id: FIRST, offset: 0, packets: encoded(0, 40) });
    const ask = Effect.gen(function* () {
      const asking = yield* Effect.forkChild(Effect.exit(service.finish(whole(FIRST, 40))));
      yield* settle;
      yield* TestClock.adjust("3 seconds");
      return yield* yield* Fiber.join(asking);
    });
    expect(yield* ask).toEqual({ waitingFor: "model" });
    expect(yield* ask).toEqual({ waitingFor: "model" });
    // While streaming, then both attempts to finish, all while no page asks.
    engine.failures = 3;
    loaded.resolve();
    yield* settle;
    yield* settle;
    expect(yield* ask.pipe(Effect.flip)).toMatchObject({ code: "engine" });
    expect(yield* ask).toEqual({ text: "heard 40" });
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("gives up on a model that never loads, once, and loads it anew on the next try", () => {
  const engine = fakeEngine();
  engine.ready = new Promise(() => {});
  return Effect.gen(function* () {
    const service = yield* RecordedDictation;
    yield* service.append({ id: FIRST, offset: 0, packets: encoded(0, 40) });
    yield* settle;
    let answer = yield* service.finish(whole(FIRST, 40)).pipe(Effect.forkChild);
    let waited = 0;
    const next = Effect.gen(function* () {
      yield* settle;
      yield* TestClock.adjust("3 seconds");
      waited += 3;
      return yield* Fiber.join(answer).pipe(Effect.result);
    });
    let result = yield* next;
    while (result._tag === "Success") {
      expect(result.success).toEqual({ waitingFor: "model" });
      answer = yield* service.finish(whole(FIRST, 40)).pipe(Effect.forkChild);
      result = yield* next;
    }
    expect(result.failure).toMatchObject({
      code: "model",
      message: "The speech model on your Mac did not load.",
    });
    expect(waited).toBeLessThanOrEqual(123);
    // The stuck process is gone, and did not start another one by itself.
    expect(engine).toMatchObject({ started: 1, closed: 1 });
    engine.ready = Promise.resolve();
    expect(yield* service.finish(whole(FIRST, 40))).toEqual({ text: "heard 40" });
    expect(engine.started).toBe(2);
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("loads the model when a page opens and keeps it while one may dictate", () => {
  const engine = fakeEngine();
  return Effect.gen(function* () {
    const service = yield* RecordedDictation;
    const open = service.observeAvailability().pipe(Stream.runDrain, Effect.forkChild);
    const page = yield* open;
    // The page's fiber starts first, then the one that loads.
    yield* settle;
    yield* settle;
    expect(engine).toMatchObject({ started: 1, closed: 0 });
    yield* TestClock.adjust("2 hours");
    yield* settle;
    expect(engine.closed).toBe(0);

    // The phone loses its connection for a while, as phones do.
    yield* Fiber.interrupt(page);
    yield* TestClock.adjust("20 minutes");
    yield* settle;
    const again = yield* open;
    yield* settle;
    yield* TestClock.adjust("20 minutes");
    yield* settle;
    expect(engine).toMatchObject({ started: 1, closed: 0 });

    yield* Fiber.interrupt(again);
    yield* TestClock.adjust("31 minutes");
    yield* settle;
    expect(engine).toMatchObject({ started: 1, closed: 1 });
  }).pipe(
    Effect.provide(
      layer(engine, {
        observeState: () => Stream.concat(Stream.succeed(installedDictationState), Stream.never),
      }),
    ),
  );
});

it.effect("does not load a model again and again that failed to load ahead", () => {
  const engine = fakeEngine();
  engine.ready = Promise.reject(new Error("Core ML refused the model"));
  engine.ready.catch(() => {});
  return Effect.gen(function* () {
    const service = yield* RecordedDictation;
    for (let page = 0; page < 3; page++) {
      yield* service.observeAvailability().pipe(Stream.runDrain);
      yield* settle;
    }
    expect(engine).toMatchObject({ started: 1, closed: 1 });
    // A recording still tries, and says why it failed.
    yield* service.append({ id: FIRST, offset: 0, packets: encoded(0, 40) });
    yield* settle;
    expect(yield* service.finish(whole(FIRST, 40)).pipe(Effect.flip)).toMatchObject({
      message: "Core ML refused the model",
    });
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("asks for audio it does not have, and refuses what is not a recording", () => {
  const engine = fakeEngine();
  return Effect.gen(function* () {
    const service = yield* RecordedDictation;
    expect(
      yield* service.append({ id: FIRST, offset: 300, packets: encoded(0, 10) }),
    ).toMatchObject({ received: 0 });
    const code = <A>(effect: Effect.Effect<A, RecordedDictationError>) =>
      effect.pipe(
        Effect.flip,
        Effect.map((error) => error.code),
      );
    expect(yield* code(service.finish(whole(FIRST, 310)))).toBe("incomplete");
    yield* service.append({ id: FIRST, offset: 0, packets: encoded(0, 10) });
    expect(yield* code(service.finish(whole(FIRST, 11)))).toBe("incomplete");
    for (const invalid of [
      { offset: 0, packets: Buffer.from([0, 9, 1]).toString("base64") },
      { offset: 0, packets: encoded(0, 501) },
      { offset: MAX_RECORDED_PACKETS - 1, packets: encoded(0, 2) },
    ])
      expect(yield* code(service.append({ id: FIRST, ...invalid }))).toBe("invalid");
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("finishes after the page that asked is gone, and keeps two recordings apart", () => {
  const engine = fakeEngine();
  const loaded = Promise.withResolvers<void>();
  engine.ready = loaded.promise;
  return Effect.gen(function* () {
    const service = yield* RecordedDictation;
    yield* service.append({ id: FIRST, offset: 0, packets: encoded(0, 40) });
    yield* service.append({ id: SECOND, offset: 0, packets: encoded(0, 60) });
    const asking = yield* Effect.forkChild(service.finish(whole(FIRST, 40)));
    yield* settle;
    yield* Fiber.interrupt(asking);
    loaded.resolve();
    expect(yield* service.finish(whole(SECOND, 60))).toEqual({ text: "heard 60" });
    expect(yield* service.finish(whole(FIRST, 40))).toEqual({ text: "heard 40" });
  }).pipe(Effect.provide(layer(engine)));
});

it.effect(
  "forgets audio on close and after a while, frees the engine, and logs only metadata",
  () => {
    const engine = fakeEngine();
    const lines: string[] = [];
    const logger = Logger.make(({ message }) => void lines.push(JSON.stringify(message)));
    return Effect.gen(function* () {
      const service = yield* RecordedDictation;
      yield* service.append({ id: FIRST, offset: 0, packets: encoded(0, 100) });
      yield* service.finish(whole(FIRST, 100));
      yield* service.close({ id: FIRST, report });
      expect(
        yield* service.append({ id: FIRST, offset: 100, packets: encoded(0, 1) }),
      ).toMatchObject({
        received: 0,
      });
      yield* service.append({ id: SECOND, offset: 0, packets: encoded(0, 100) });
      yield* settle;
      yield* TestClock.adjust("16 minutes");
      yield* settle;
      expect(engine.closed).toBe(0);
      expect(yield* service.finish(whole(SECOND, 100)).pipe(Effect.flip)).toMatchObject({
        code: "incomplete",
      });
      yield* TestClock.adjust("15 minutes");
      yield* settle;
      expect(engine.closed).toBe(1);

      const log = lines.join("\n");
      expect(log).toContain('"outcome":"sent"');
      expect(log).toContain('"waitedMs":120');
      expect(log).toContain("Phone dictation abandoned");
      expect(log).not.toContain("heard");
      expect(log).not.toContain(encoded(0, 100).slice(0, 40));
    }).pipe(Effect.provide(layer(engine).pipe(Layer.provideMerge(Logger.layer([logger])))));
  },
);

it.effect("says why this Mac cannot transcribe", () =>
  Effect.gen(function* () {
    expect(yield* availabilityOf({})).toMatchObject({ value: {} });
    const problem = (state: Partial<DictationState>) =>
      availabilityOf(state).pipe(
        Effect.map((found) => (found._tag === "Some" ? found.value.problem : undefined)),
      );
    expect(yield* problem({ modelPath: undefined })).toMatch(/no speech model/);
    expect(yield* problem({ engineAvailable: false })).toMatch(/no speech engine/);
    expect(yield* problem({ supported: false })).toMatch(/Apple silicon/);
    // A server without the desktop app has no dictation at all.
    const service = yield* RecordedDictation;
    expect(yield* service.observeAvailability().pipe(Stream.runHead)).toMatchObject({
      value: { problem: expect.stringMatching(/Open the Cake app on a Mac/) },
    });
  }).pipe(
    Effect.provide(
      Layer.fresh(RecordedDictationLive).pipe(
        Layer.provide(makePageSpeechEngineLive(fakeEngine().create)),
      ),
    ),
  ),
);

it("opens only recordings to web clients, no other dictation operation", () => {
  // `BackendRpc` is what the network endpoint serves to signed-in clients.
  expect([...BackendRpc.requests.keys()].filter((tag) => /dictation/i.test(tag)).sort()).toEqual([
    "recordedDictation.append",
    "recordedDictation.close",
    "recordedDictation.finish",
    "recordedDictation.observeAvailability",
    // Text cleanup, which web clients could already use.
    "workspaces.post-process-dictation",
    "workspaces.set-dictation-cleanup-minimum-characters",
  ]);
});

it.effect("tells the page when the model disappeared after the recording began", () =>
  Effect.gen(function* () {
    const service = yield* RecordedDictation;
    yield* service.append({ id: FIRST, offset: 0, packets: encoded(0, 10) });
    yield* settle;
    expect(yield* service.finish(whole(FIRST, 10)).pipe(Effect.flip)).toMatchObject({
      code: "engine",
      message: "No local speech model",
    });
  }).pipe(
    Effect.provide(
      layer(fakeEngine(), {
        engine: () =>
          Effect.fail(
            new DictationError({ code: "configuration", message: "No local speech model" }),
          ),
      }),
    ),
  ),
);
