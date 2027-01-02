import { expect, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Stream } from "effect";
import { TestClock } from "effect/testing";
import { framePackets, unframePackets } from "../../../src/contracts/dictation/opus-packets";
import {
  DictationError,
  type DictationAudio,
  type DictationState,
} from "../../../src/contracts/dictation/dictation-data";
import { BackendRpc } from "../../../src/ipc/protocol/BackendRpc";
import { Dictation } from "../../../src/services/dictation/Dictation";
import {
  makePageSpeechEngineLive,
  type SpeechProcess,
} from "../../../src/services/dictation/PageSpeechEngine";
import { VoiceMode } from "../../../src/services/voice-mode/VoiceMode";
import { VoiceModeLive } from "../../../src/services/voice-mode/VoiceModeLive";
import { installedDictationState } from "../../helpers/dictation";

const SOUND = "11111111-1111-4111-8111-111111111111";
const UTTERANCE = "22222222-2222-4222-8222-222222222222";
const PACKET = 320;
const COUNT = 40;
const sound = {
  id: SOUND,
  offset: 0,
  packets: Buffer.from(framePackets(Array.from({ length: COUNT }, () => new Uint8Array([72])))) //
    .toString("base64"),
  judged: 0,
  thresholds: { start: 0.6, continuation: 0.4 },
};
const heard = { received: COUNT * PACKET, from: 0, speech: [true, true, true] };
const words = {
  id: SOUND,
  utteranceId: UTTERANCE,
  start: 0,
  to: COUNT * PACKET,
  final: true,
};

function fakeEngine() {
  const engine = {
    started: 0,
    closed: 0,
    ready: Promise.resolve(),
    requests: [] as DictationAudio[],
    create: (): SpeechProcess => {
      engine.started += 1;
      return {
        prepare: () => engine.ready,
        prepareVocabulary: async () => {},
        decode: async ({ opus }) => {
          const packets = unframePackets(Buffer.from(opus, "base64"))!;
          return Buffer.alloc(packets.length * PACKET * 4).toString("base64");
        },
        transcribe: async (audio) => {
          engine.requests.push(audio);
          return { text: "Recognized." };
        },
        detectSpeech: async () => true,
        detectVoices: async () => ({ verdicts: [], others: 0, undecided: false }),
        prepareSpeaker: async () => ({ reused: false }),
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
  Layer.fresh(VoiceModeLive).pipe(
    Layer.provide(makePageSpeechEngineLive(engine.create)),
    Layer.provide(
      // Nothing but these: a page must never claim, mute, prepare or release desktop dictation.
      Layer.mock(Dictation, {
        observeState: () => Stream.succeed(installedDictationState),
        allowedVoices: () => Effect.succeed(null),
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
    const service = yield* VoiceMode;
    return yield* service.observeAvailability().pipe(Stream.runHead);
  }).pipe(
    Effect.provide(
      layer(fakeEngine(), {
        observeState: () => Stream.succeed({ ...installedDictationState, ...state }),
      }),
    ),
  );
/** What a page hears within three seconds. */
const ask = Effect.gen(function* () {
  const service = yield* VoiceMode;
  const asking = yield* Effect.forkChild(Effect.exit(service.listen(sound)));
  yield* settle;
  yield* TestClock.adjust("3 seconds");
  return yield* yield* Fiber.join(asking);
});

it.effect("recognizes with the detection settings and filters of the desktop app", () => {
  const engine = fakeEngine();
  return Effect.gen(function* () {
    const voice = yield* VoiceMode;
    yield* voice.setSettings({
      enabled: true,
      tuning: { speechStartThreshold: 0.8, minimumSpeechMs: 400 },
      interruptions: true,
      shortCommands: true,
      textProcessingMode: "raw",
      discardFilters: [{ text: "Thank you", matchCase: false }],
    });
    yield* voice.listen(sound);
    yield* voice.recognize(words);
    expect(engine.requests[0]!.settings).toMatchObject({
      thresholds: { start: 0.8, continuation: 0.4 },
      minimumSpeechMs: 400,
    });
    expect(engine.requests[0]!.discardFilters).toEqual([{ text: "Thank you", matchCase: false }]);
    // They are the user's own words, so no page gets them.
    const [known] = yield* Stream.runCollect(Stream.take(voice.observeSettings(), 1));
    expect(known).not.toHaveProperty("discardFilters");
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("says every few seconds that the model still loads, and takes the sound after it", () => {
  const engine = fakeEngine();
  const loaded = Promise.withResolvers<void>();
  engine.ready = loaded.promise;
  return Effect.gen(function* () {
    const waiting = { received: 0, from: 0, speech: [], waitingFor: "model" };
    expect(yield* ask).toEqual(waiting);
    expect(yield* ask).toEqual(waiting);
    loaded.resolve();
    yield* settle;
    expect(yield* ask).toEqual(heard);
    expect(engine.started).toBe(1);
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("keeps a failure to load until a page has heard of it, and then tries again", () => {
  const engine = fakeEngine();
  const loading = Promise.withResolvers<void>();
  engine.ready = loading.promise;
  return Effect.gen(function* () {
    expect(yield* ask).toMatchObject({ waitingFor: "model" });
    // It fails while no page asks.
    loading.reject(new Error("Core ML refused the model"));
    yield* settle;
    engine.ready = Promise.resolve();
    expect(yield* ask.pipe(Effect.flip)).toMatchObject({
      code: "engine",
      message: "Core ML refused the model",
    });
    expect(yield* ask).toEqual(heard);
    expect(engine.started).toBe(2);
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("gives up on a model that never loads, once, and loads it anew on the next try", () => {
  const engine = fakeEngine();
  engine.ready = new Promise(() => {});
  return Effect.gen(function* () {
    let waited = 3;
    let result = yield* Effect.result(ask);
    while (result._tag === "Success") {
      expect(result.success).toMatchObject({ waitingFor: "model" });
      waited += 3;
      result = yield* Effect.result(ask);
    }
    expect(result.failure).toMatchObject({
      code: "model",
      message: "The speech model on your Mac did not load.",
    });
    expect(waited).toBeLessThanOrEqual(123);
    // The stuck process is gone, and did not start another one by itself.
    expect(engine).toMatchObject({ started: 1, closed: 1 });
    engine.ready = Promise.resolve();
    expect(yield* ask).toEqual(heard);
    expect(engine.started).toBe(2);
  }).pipe(Effect.provide(layer(engine)));
});

it.effect("loads the model when a page opens and keeps it while one may dictate", () => {
  const engine = fakeEngine();
  return Effect.gen(function* () {
    const service = yield* VoiceMode;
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
    const service = yield* VoiceMode;
    for (let page = 0; page < 3; page++) {
      yield* service.observeAvailability().pipe(Stream.runDrain);
      yield* settle;
    }
    expect(engine).toMatchObject({ started: 1, closed: 1 });
    // Somebody who talks still gets another try, and learns why it failed.
    expect(yield* ask.pipe(Effect.flip)).toMatchObject({ message: "Core ML refused the model" });
  }).pipe(Effect.provide(layer(engine)));
});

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
    const service = yield* VoiceMode;
    expect(yield* service.observeAvailability().pipe(Stream.runHead)).toMatchObject({
      value: { problem: expect.stringMatching(/Open the Cake app on a Mac/) },
    });
  }).pipe(
    Effect.provide(
      Layer.fresh(VoiceModeLive).pipe(Layer.provide(makePageSpeechEngineLive(fakeEngine().create))),
    ),
  ),
);

it("opens only recordings to web clients, no other dictation operation", () => {
  // `BackendRpc` is what the network endpoint serves to signed-in clients.
  expect([...BackendRpc.requests.keys()].filter((tag) => /dictation/i.test(tag)).sort()).toEqual([
    "recordedDictation.observeAvailability",
    "recordedDictation.report",
    // Text cleanup, which web clients could already use.
    "workspaces.post-process-dictation",
    "workspaces.set-dictation-cleanup-minimum-characters",
  ]);
});

it.effect("tells the page when the model disappeared after the recording began", () =>
  Effect.gen(function* () {
    expect(yield* ask.pipe(Effect.flip)).toMatchObject({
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
