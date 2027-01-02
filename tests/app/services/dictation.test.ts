import { beforeEach, vi } from "vitest";
import { expect, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Layer, Logger, Schema, Stream } from "effect";
import { TestClock } from "effect/testing";
import type { DictationVocabulary } from "../../../src/contracts/dictation/vocabulary";
import {
  DICTATION_PREPARATION_TIMEOUT_MS,
  DictationError,
  DictationAudio,
  VoiceEnrollment,
  DictationState,
  DictationTrace,
  type SpeechEvidence,
  SpokenWord,
} from "../../../src/contracts/dictation/dictation-data";
import { RendererDocumentLifetime } from "../../../src/ipc/protocol/RendererConnectionMiddleware";
import { dictationHandlers } from "../../../src/ipc/server/DictationHandlers";
import { Dictation } from "../../../src/services/dictation/Dictation";
import { makeDictationLive } from "../../../src/services/dictation/DictationLive";

const native = vi.hoisted(() => ({
  path: "/external/model" as string | undefined,
  vocabulary: { revision: 0, entries: [] } as DictationVocabulary,
  vocabularyInstalled: false,
  available: true,
  availableChecks: vi.fn(),
  ready: () => Promise.resolve(),
  prepareVocabulary: vi.fn(async () => {}),
  enroll: vi.fn(async (): Promise<number[]> => Array(256).fill(0.75)),
  prepareSpeaker: vi.fn(async () => ({ reused: false })),
  transcribe: vi.fn(
    async (): Promise<{
      text: string;
      words?: SpokenWord[];
      evidence?: SpeechEvidence;
      speakerPassedSpeech?: boolean;
    }> => ({ text: "hello" }),
  ),
  endRound: vi.fn(async () => undefined),
  detectSpeech: vi.fn(async () => true),
  detectVoices: vi.fn(async () => ({ verdicts: [true], others: 0, undecided: false })),
  constructed: vi.fn(),
  close: vi.fn(),
  install: vi.fn<
    (root: string, signal: AbortSignal, progress: (value: unknown) => void) => Promise<void>
  >(async () => {}),
  remove: vi.fn(async () => {}),
}));
const sample = Buffer.alloc(128_000).toString("base64");
const registration = { id: "me", name: "Private name", selection: ["me"], samples: [sample] };
const me = { id: "me", name: "Private name", embedding: Array(256).fill(0.5) };
const other = {
  id: "58253b00-6df6-4036-9675-d69a26591fa4",
  name: "Other",
  embedding: Array(256).fill(0.25),
};
const selection = { voiceIds: ["me"] };
let stored: string;
const encryption = {
  available: async () => true,
  encrypt: vi.fn(async (value: string) => Buffer.from(value)),
  decrypt: async (value: Uint8Array) => Buffer.from(value).toString(),
};
vi.mock("node:fs/promises", () => ({
  rm: native.remove,
  mkdir: async () => {},
  readFile: async () => Buffer.from(stored),
  writeFile: async (_path: string, contents: Buffer) => {
    stored = contents.toString();
  },
  rename: async () => {},
}));
vi.mock("../../../src/services/dictation/local-parakeet", () => ({
  helperAvailable: async () => {
    native.availableChecks();
    return native.available;
  },
  loadVocabulary: async () => native.vocabulary,
  saveVocabulary: async (_root: string, vocabulary: DictationVocabulary) => {
    native.vocabulary = vocabulary;
  },
  vocabularyModelInstalled: async () => native.vocabularyInstalled,
  installVocabularyModel: async (
    root: string,
    signal: AbortSignal,
    progress: (value: unknown) => void,
  ) => {
    await native.install(root, signal, progress);
    native.vocabularyInstalled = true;
  },
  loadModelPath: async () => native.path,
  saveModelPath: async (_root: string, path: string) => {
    native.path = path;
  },
  validateModel: async (path: string) => {
    if (path === "/invalid") throw new Error("Invalid model folder");
  },
  installParakeet: native.install,
  ParakeetWorker: class {
    ready: Promise<void>;
    constructor(executable: string, path: string, vocabularyPath: string) {
      native.constructed(executable, path, vocabularyPath);
      this.ready = native.ready();
    }
    async prepare() {
      await this.ready;
    }
    prepareVocabulary = native.prepareVocabulary;
    enroll = native.enroll;
    prepareSpeaker = native.prepareSpeaker;
    transcribe = native.transcribe;
    endRound = native.endRound;
    detectSpeech = native.detectSpeech;
    detectVoices = native.detectVoices;
    close = native.close;
  },
}));
beforeEach(() => {
  vi.clearAllMocks();
  stored = JSON.stringify({ version: 1, voices: [me, other] });
  native.path = "/external/model";
  native.available = true;
  native.vocabulary = { revision: 0, entries: [] };
  native.vocabularyInstalled = false;
  native.ready = () => Promise.resolve();
  native.install.mockImplementation(async () => {});
  native.remove.mockImplementation(async () => {
    native.path = undefined;
  });
});
const live = (supported = true) =>
  makeDictationLive("/fixture", supported, "/bundle/cake-dictation", encryption);
const state = (service: Dictation["Service"]) =>
  service.observeState().pipe(
    Stream.take(1),
    Stream.runCollect,
    Effect.map((values) => values[0]!),
  );

it.effect("projects only names and IDs, and prepares the requested embeddings in order", () =>
  Effect.gen(function* () {
    const service = yield* Dictation;
    expect(yield* dictationHandlers["dictation.listVoices"]()).toEqual({
      voices: [
        { id: me.id, name: me.name },
        { id: other.id, name: other.name },
      ],
    });
    yield* service.prepare();
    yield* service.prepareSpeaker([other.id, me.id]);
    expect(native.prepareSpeaker).toHaveBeenCalledExactlyOnceWith([other.embedding, me.embedding]);
    const audio = {
      utteranceId: "a",
      pcm: "",
      final: false,
      speakerRoundId: "round",
      ...selection,
    };
    expect((yield* Effect.flip(service.transcribe(audio))).code).toBe("speaker-preparation-failed");
    expect(native.transcribe).not.toHaveBeenCalled();
  }).pipe(Effect.provide(live())),
);

it.effect("never falls back to Everyone on empty or missing selections", () =>
  Effect.gen(function* () {
    const service = yield* Dictation;
    for (const ids of [[], ["me", "bf93746c-e6ad-44e3-8562-2ce9022793cd"]]) {
      yield* service.prepare();
      expect((yield* Effect.flip(service.prepareSpeaker(ids))).code).toBe(
        "speaker-preparation-failed",
      );
    }
    expect(native.prepareSpeaker).not.toHaveBeenCalled();
    const audio = { utteranceId: "a", pcm: "", final: false };
    expect(Schema.is(DictationAudio)({ ...audio, speakerRoundId: "r" })).toBe(false);
    expect(Schema.is(DictationAudio)({ ...audio, ...selection })).toBe(false);
  }).pipe(Effect.provide(live())),
);

it.effect("tells voice mode whom to hear, and never everyone by mistake", () =>
  Effect.gen(function* () {
    const service = yield* Dictation;
    const library = (selection?: readonly string[] | null) =>
      JSON.stringify({ version: 2, voices: [me, other], selection });
    const refused = Effect.map(Effect.flip(service.allowedVoices()), ({ code }) => code);
    // Recordings of an older version, without a choice.
    expect(yield* refused).toBe("speaker-preparation-failed");
    for (const unusable of [library([]), library(["missing"]), "damaged"]) {
      stored = unusable;
      yield* refused;
    }
    stored = library(["me"]);
    const allowed = yield* service.allowedVoices();
    expect(allowed).toEqual([me.embedding]);
    // The same list until it changes, so that nobody prepares it twice.
    expect(yield* service.allowedVoices()).toBe(allowed);

    const before = (yield* state(service)).voicesRevision ?? 0;
    yield* dictationHandlers["dictation.selectVoices"]({ selection: [other.id] });
    expect((yield* state(service)).voicesRevision).toBe(before + 1);
    expect(yield* service.allowedVoices()).toEqual([other.embedding]);
    yield* dictationHandlers["dictation.selectVoices"]({ selection: null });
    expect(yield* service.allowedVoices()).toBeNull();
  }).pipe(Effect.provide(live())),
);

it.effect("finds speech of the prepared voices only", () =>
  Effect.gen(function* () {
    const service = yield* Dictation;
    const audio = { captureId: "capture", pcm: "AAAAAA==", ...selection };
    yield* service.prepare();
    expect((yield* Effect.flip(service.detectVoices(audio))).code).toBe(
      "speaker-preparation-failed",
    );
    expect(native.detectVoices).not.toHaveBeenCalled();
    yield* service.prepare();
    yield* service.prepareSpeaker(["me"]);
    expect(yield* service.detectVoices(audio)).toEqual({
      verdicts: [true],
      others: 0,
      undecided: false,
    });
    // A new recording of this voice ends the permission.
    yield* dictationHandlers["dictation.enrollVoice"](registration);
    yield* service.prepare();
    yield* Effect.flip(service.detectVoices(audio));
    expect(native.detectVoices).toHaveBeenCalledOnce();
  }).pipe(Effect.provide(live())),
);

it.effect("re-record and deletion revoke the prepared voice before more audio", () =>
  Effect.gen(function* () {
    const service = yield* Dictation;
    yield* service.prepare();
    yield* service.prepareSpeaker(["me"]);
    const result = yield* dictationHandlers["dictation.enrollVoice"](registration);
    expect(result.voices[0]).toEqual({ id: "me", name: "Private name" });
    expect(native.enroll).toHaveBeenCalledExactlyOnceWith(registration.samples);
    expect(encryption.encrypt.mock.calls[0]?.[0]).not.toContain(sample);
    expect(native.close).toHaveBeenCalledOnce();
    const audio = {
      utteranceId: "a",
      pcm: "",
      final: false,
      speakerRoundId: "round",
      ...selection,
    };
    yield* service.prepare();
    yield* Effect.flip(service.transcribe(audio));
    yield* service.prepare();
    yield* service.prepareSpeaker(["me"]);
    expect(native.prepareSpeaker).toHaveBeenLastCalledWith([Array(256).fill(0.75)]);
    expect(yield* dictationHandlers["dictation.deleteVoice"]({ id: "me", selection: [] })).toEqual({
      selection: [],
      voices: [{ id: other.id, name: other.name }],
    });
    yield* service.prepare();
    yield* Effect.flip(service.transcribe(audio));
    expect(native.transcribe).not.toHaveBeenCalled();
    yield* service.prepare();
    yield* Effect.flip(service.prepareSpeaker(["me"]));
  }).pipe(Effect.provide(live())),
);

it.effect(
  "prepares every personal recording independently, but never infers ownership of a legacy UUID",
  () =>
    Effect.gen(function* () {
      const service = yield* Dictation;
      const id = "bf93746c-e6ad-44e3-8562-2ce9022793cd";
      yield* service.enrollVoice({ ...registration, id, personal: true });
      expect((yield* service.listVoices()).selection).toEqual(["me"]);
      yield* service.prepareSpeaker(["me"]);
      expect(native.prepareSpeaker).toHaveBeenLastCalledWith([me.embedding, Array(256).fill(0.75)]);
      yield* service.renameVoice({
        id: other.id,
        name: other.name,
        personal: true,
        selection: ["me"],
      });
      expect(native.close).toHaveBeenCalledOnce();
      yield* service.prepare();
      yield* service.prepareSpeaker(["me"]);
      expect(native.prepareSpeaker).toHaveBeenLastCalledWith([
        me.embedding,
        other.embedding,
        Array(256).fill(0.75),
      ]);
      yield* service.deleteVoice("me", ["me"]);
      yield* service.prepare();
      yield* service.prepareSpeaker(["me"]);
      expect(native.prepareSpeaker).toHaveBeenLastCalledWith([
        other.embedding,
        Array(256).fill(0.75),
      ]);
      yield* dictationHandlers["dictation.selectVoices"]({ selection: [] });
      expect((yield* service.listVoices()).selection).toEqual([]);
    }).pipe(Effect.provide(live())),
);

it.effect("adds, renames and disables individual samples without changing existing matches", () =>
  Effect.gen(function* () {
    const service = yield* Dictation;
    const id = "bf93746c-e6ad-44e3-8562-2ce9022793cd";
    yield* service.enrollVoice({ ...registration, id });
    yield* service.prepareSpeaker(["me", id]);
    expect(native.prepareSpeaker).toHaveBeenLastCalledWith([me.embedding, Array(256).fill(0.75)]);
    const renamed = yield* dictationHandlers["dictation.renameVoice"]({
      id,
      name: "Quiet",
      selection: ["me", id],
    });
    expect(renamed.voices.at(-1)).toEqual({ id, name: "Quiet" });
    expect(yield* service.listVoices()).toEqual(renamed);
    expect(native.close).not.toHaveBeenCalled();
    yield* service.prepareSpeaker(["me"]);
    expect(native.prepareSpeaker).toHaveBeenLastCalledWith([me.embedding]);
    yield* service.deleteVoice(id, ["me"]);
    expect(native.close).not.toHaveBeenCalled();
    expect(
      yield* service.transcribe({
        utteranceId: "a",
        pcm: "",
        final: false,
        speakerRoundId: "round",
        ...selection,
      }),
    ).toEqual({ text: "hello" });
  }).pipe(Effect.provide(live())),
);

it.effect("keeps an existing sample when native rejects a contaminated replacement", () =>
  Effect.gen(function* () {
    const service = yield* Dictation;
    const original = stored;
    native.enroll.mockRejectedValueOnce(new Error("PRIVATE"));
    const error = yield* Effect.flip(service.enrollVoice(registration));
    expect(error.message).toMatch(/one clear voice/);
    expect(error.message).not.toContain("PRIVATE");
    expect(stored).toBe(original);
    expect(encryption.encrypt).not.toHaveBeenCalled();
  }).pipe(Effect.provide(live())),
);

it.effect("rejects malformed, short, nonfinite or oversized samples before inference", () =>
  Effect.gen(function* () {
    const service = yield* Dictation;
    expect(Schema.is(VoiceEnrollment)({ ...registration, id: "unknown" })).toBe(false);
    expect(Schema.is(VoiceEnrollment)({ ...registration, samples: [sample, sample] })).toBe(false);
    for (const bad of [
      "bad",
      Buffer.alloc(127_999),
      Buffer.alloc(128_000, 255),
      Buffer.alloc(512_004),
    ]) {
      const samples = [typeof bad === "string" ? bad : bad.toString("base64")];
      yield* Effect.flip(service.enrollVoice({ ...registration, samples }));
    }
    expect(native.enroll).not.toHaveBeenCalled();
    expect(encryption.encrypt).not.toHaveBeenCalled();
  }).pipe(Effect.provide(live())),
);

it.effect(
  "ending a round only clears its own state; losing the active document drops the worker",
  () =>
    Effect.gen(function* () {
      const service = yield* Dictation;
      yield* service.prepare();
      yield* service.prepareSpeaker(selection.voiceIds);
      const first = new AbortController();
      const second = new AbortController();
      const input = { ...selection, utteranceId: "utterance", pcm: "", final: false };
      yield* service.transcribe({ ...input, speakerRoundId: "first" }, first.signal);
      yield* service.endRound("first");
      expect(native.endRound).toHaveBeenCalledExactlyOnceWith("first");
      first.abort();
      expect(native.close).not.toHaveBeenCalled();
      yield* service.transcribe({ ...input, speakerRoundId: "second" }, second.signal);
      yield* service.endRound("first");
      expect(native.endRound).toHaveBeenCalledTimes(1);
      second.abort();
      expect(native.close).toHaveBeenCalledOnce();
      yield* service.prepare();
      const before = native.transcribe.mock.calls.length;
      yield* service.transcribe({ ...input, speakerRoundId: "second" }, second.signal);
      expect(native.transcribe).toHaveBeenCalledTimes(before);
    }).pipe(Effect.provide(live())),
);

it.effect(
  "losing the document during stalled speaker warmup releases the worker for unfiltered capture",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      native.prepareSpeaker.mockImplementationOnce(() => {
        Deferred.doneUnsafe(started, Effect.void);
        return new Promise<never>(() => {});
      });
      const service = yield* Dictation;
      yield* service.prepare();
      const document = new AbortController();
      const filtered = yield* dictationHandlers["dictation.prepareSpeaker"](selection).pipe(
        Effect.provideService(RendererDocumentLifetime, document.signal),
        Effect.flip,
        Effect.forkChild,
      );
      yield* Deferred.await(started);
      document.abort();
      expect((yield* Fiber.join(filtered)).code).toBe("stopped");
      expect(native.close).toHaveBeenCalledOnce();
      yield* service.prepare();
      const unfiltered = { utteranceId: "unfiltered", pcm: "", final: false };
      expect(yield* service.transcribe(unfiltered)).toEqual({ text: "hello" });
      expect(native.constructed).toHaveBeenCalledTimes(2);
      expect(native.prepareSpeaker).toHaveBeenCalledOnce();
    }).pipe(Effect.provide(live())),
);

it.effect("reports actionable speaker preparation errors without exposing native details", () =>
  Effect.gen(function* () {
    native.prepareSpeaker.mockRejectedValueOnce(
      new DictationError({ code: "engine-timeout", message: "PRIVATE" }),
    );
    const service = yield* Dictation;
    yield* service.prepare();
    const error = yield* Effect.flip(service.prepareSpeaker(selection.voiceIds));
    expect(error.code).toBe("speaker-preparation-timeout");
    expect(error.message).toMatch(/Voice filter preparation timed out.*selected voices/);
    expect(error.message).not.toContain("PRIVATE");
    expect(native.close).toHaveBeenCalledOnce();
  }).pipe(Effect.provide(live())),
);

it.effect("logs only whether each filtered round passed speech, never recognition content", () => {
  const logs: unknown[] = [];
  return Effect.gen(function* () {
    const service = yield* Dictation;
    yield* service.prepare();
    yield* service.prepareSpeaker(selection.voiceIds);
    const audio = { utteranceId: "span", pcm: "AAAAAA==", final: false };
    const send = (id: string, passed: boolean) => {
      native.transcribe.mockResolvedValueOnce({ text: "PRIVATE", speakerPassedSpeech: passed });
      return service.transcribe({ ...audio, ...selection, speakerRoundId: id });
    };
    yield* send("roundA01", false);
    yield* send("roundA01", true);
    yield* send("roundA01", true);
    yield* service.endRound("roundA01");
    yield* send("roundB01", false);
    yield* service.endRound("roundB01");
    expect(logs).toContainEqual([
      "Dictation speaker filter result",
      { speakerRound: "roundA01", passedSpeech: true },
    ]);
    expect(logs).toContainEqual([
      "Dictation speaker filter result",
      { speakerRound: "roundB01", passedSpeech: false },
    ]);
    const summary = logs.filter((entry) => JSON.stringify(entry).includes("speaker filter result"));
    expect(summary).toHaveLength(2);
    expect(JSON.stringify(logs)).not.toMatch(/PRIVATE|AAAAAA==/);
  }).pipe(
    Effect.provide([
      live(),
      Logger.layer([
        Logger.make((entry) => {
          logs.push(entry.message);
        }),
      ]),
    ]),
  );
});

it.effect(
  "vocabulary edits serialize with CAS, project revisions and reach the raw worker only after explicit encoder installation",
  () =>
    Effect.gen(function* () {
      const service = yield* Dictation;
      expect(yield* service.listVocabulary({})).toMatchObject({ revision: 0, entries: [] });
      const attempts = yield* Effect.all(
        [
          service
            .changeVocabulary({
              action: "add",
              expectedRevision: 0,
              text: "Binks",
              aliases: ["Banks"],
            })
            .pipe(Effect.result),
          service
            .changeVocabulary({
              action: "add",
              expectedRevision: 0,
              text: "Cake Labs",
              aliases: [],
            })
            .pipe(Effect.result),
        ],
        { concurrency: "unbounded" },
      );
      expect(attempts.filter((result) => result._tag === "Success")).toHaveLength(1);
      expect(attempts.filter((result) => result._tag === "Failure")).toHaveLength(1);
      expect((yield* state(service)).vocabularyCount).toBe(1);
      expect((yield* state(service)).vocabularyRevision).toBe(1);
      yield* service.prepare();
      const audio = { utteranceId: "raw", pcm: "", final: true };
      yield* service.transcribe(audio);
      expect(native.transcribe).toHaveBeenLastCalledWith(audio, [], true);
      expect(native.install).not.toHaveBeenCalled();
      expect(native.prepareVocabulary).not.toHaveBeenCalled();
      yield* service.installVocabulary();
      expect((yield* state(service)).vocabularyInstalled).toBe(true);
      yield* service.prepare();
      expect(native.prepareVocabulary).toHaveBeenCalledTimes(1);
      const checks = native.availableChecks.mock.calls.length;
      yield* service.prepare();
      yield* service.prepare();
      expect(native.prepareVocabulary).toHaveBeenCalledTimes(1);
      expect(native.availableChecks).toHaveBeenCalledTimes(checks);
      yield* service.transcribe(audio);
      expect(native.transcribe).toHaveBeenLastCalledWith(audio, native.vocabulary.entries, true);
      const saved = yield* service.listVocabulary({});
      yield* service.changeVocabulary({
        action: "remove",
        expectedRevision: 1,
        id: saved.entries[0]!.id,
      });
      yield* service.transcribe(audio);
      expect(native.transcribe).toHaveBeenLastCalledWith(audio, [], true);
      yield* service.remove();
      expect(native.remove).not.toHaveBeenCalledWith("/fixture/vocabulary.json", expect.anything());
      expect(yield* service.listVocabulary({})).toMatchObject({ revision: 2, entries: [] });
    }).pipe(Effect.provide(live())),
);

it.effect("projects RPC-encodable state with independently bundled engine availability", () =>
  Effect.gen(function* () {
    const service = yield* Dictation;
    const encoded = yield* Schema.encodeEffect(DictationState)(yield* state(service));
    expect(encoded).toMatchObject({
      status: "installed",
      modelPath: "/external/model",
      engineAvailable: true,
    });
    yield* service.remove();
    const removed = yield* state(service);
    yield* Schema.encodeEffect(DictationState)(removed);
    expect(removed).toMatchObject({
      status: "missing",
      modelPath: undefined,
      engineAvailable: true,
    });
  }).pipe(Effect.provide(live())),
);

it.effect("concurrent prepare calls acquire one bundled worker and wait for warmup", () =>
  Effect.gen(function* () {
    const ready = yield* Deferred.make<void>(),
      started = yield* Deferred.make<void>();
    native.ready = () => {
      Deferred.doneUnsafe(started, Effect.void);
      return Effect.runPromise(Deferred.await(ready));
    };
    const service = yield* Dictation;
    const first = yield* service.prepare().pipe(Effect.forkChild);
    yield* Deferred.await(started);
    const second = yield* service.prepare().pipe(Effect.forkChild);
    expect((yield* state(service)).status).toBe("loading");
    yield* Deferred.succeed(ready, undefined);
    yield* Fiber.join(first);
    yield* Fiber.join(second);
    expect(native.constructed).toHaveBeenCalledExactlyOnceWith(
      "/bundle/cake-dictation",
      "/external/model",
      "/fixture/ctc",
    );
    expect((yield* state(service)).status).toBe("ready");
    const focused = { utteranceId: "focus-1", pcm: "", final: true };
    expect(yield* service.transcribe(focused)).toEqual({ text: "hello" });
    expect(yield* service.detectSpeech({ captureId: "capture-1", pcm: "AAAAAA==" })).toBe(true);
    expect(native.detectSpeech).toHaveBeenLastCalledWith({
      captureId: "capture-1",
      pcm: "AAAAAA==",
    });
    const tuned = {
      captureId: "voice-capture",
      pcm: "AAAAAA==",
      thresholds: { start: 0.85, continuation: 0.65 },
    };
    expect(yield* service.detectSpeech(tuned)).toBe(true);
    expect(native.detectSpeech).toHaveBeenLastCalledWith(tuned);
    const configuredAudio = {
      utteranceId: "dictation-shared",
      pcm: "",
      final: true,
      settings: {
        thresholds: tuned.thresholds,
        minimumSpeechMs: 1000,
        prerollMs: 300,
        maximumUtteranceSeconds: 5,
      },
    };
    const words = [{ text: "hello", startMs: 40, endMs: 380 }];
    native.transcribe.mockResolvedValueOnce({ text: "hello", words, speakerPassedSpeech: true });
    expect(yield* service.transcribe(configuredAudio)).toEqual({ text: "hello", words });
    expect(native.transcribe).toHaveBeenLastCalledWith(configuredAudio, [], true);
    // All that is known about the words reaches the page, except what is only for the log.
    const heard = {
      text: "hello",
      earlier: "Well,",
      words,
      evidence: { confidence: 0.2, speech: 0.01 },
      discarded: true as const,
    };
    native.transcribe.mockResolvedValueOnce({ ...heard, speakerPassedSpeech: false });
    expect(yield* service.transcribe(configuredAudio)).toEqual(heard);
    // An engine that can't time words still gives the text.
    expect(yield* service.transcribe(configuredAudio)).toEqual({ text: "hello" });
    yield* service.release();
    expect(native.close).toHaveBeenCalledTimes(1);
    expect((yield* state(service)).status).toBe("installed");
  }).pipe(Effect.provide(live())),
);

it.effect(
  "bounds missing model readiness, closes the worker, ignores late completion and permits retry",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      let complete = () => {};
      native.ready = () =>
        new Promise<void>((resolve) => {
          complete = resolve;
          Deferred.doneUnsafe(started, Effect.void);
        });
      const service = yield* Dictation;
      const loading = yield* service.prepare().pipe(Effect.result, Effect.forkChild);
      yield* Deferred.await(started);
      yield* TestClock.adjust(DICTATION_PREPARATION_TIMEOUT_MS);
      expect(yield* Fiber.join(loading)).toMatchObject({
        _tag: "Failure",
        failure: { code: "engine-timeout" },
      });
      expect(native.close).toHaveBeenCalled();
      expect(yield* state(service)).toMatchObject({
        status: "error",
        message: expect.stringContaining("timed out"),
      });
      yield* Effect.promise(async () => {
        complete();
        await Promise.resolve();
      });
      expect((yield* state(service)).status).toBe("error");
      native.ready = () => Promise.resolve();
      yield* service.prepare();
      yield* service.prepare();
      expect(native.constructed).toHaveBeenCalledTimes(2);
      expect((yield* state(service)).status).toBe("ready");
    }).pipe(Effect.provide(live())),
);

it.effect(
  "bounds model and vocabulary preparation together instead of allowing two full startup waits",
  () =>
    Effect.gen(function* () {
      const modelStarted = yield* Deferred.make<void>();
      const modelReady = yield* Deferred.make<void>();
      const vocabularyStarted = yield* Deferred.make<void>();
      native.ready = () => {
        Deferred.doneUnsafe(modelStarted, Effect.void);
        return Effect.runPromise(Deferred.await(modelReady));
      };
      native.prepareVocabulary.mockImplementationOnce(() => {
        Deferred.doneUnsafe(vocabularyStarted, Effect.void);
        return new Promise<void>(() => {});
      });
      const service = yield* Dictation;
      yield* service.changeVocabulary({
        action: "add",
        expectedRevision: 0,
        text: "Cake",
        aliases: [],
      });
      yield* service.installVocabulary();
      const loading = yield* service.prepare().pipe(Effect.result, Effect.forkChild);
      yield* Deferred.await(modelStarted);
      yield* TestClock.adjust(DICTATION_PREPARATION_TIMEOUT_MS / 2);
      yield* Deferred.succeed(modelReady, undefined);
      yield* Deferred.await(vocabularyStarted);
      yield* TestClock.adjust(DICTATION_PREPARATION_TIMEOUT_MS / 2);
      expect(yield* Fiber.join(loading)).toMatchObject({
        _tag: "Failure",
        failure: { code: "engine-timeout" },
      });
      expect((yield* state(service)).status).toBe("error");
      yield* service.prepare();
      expect(native.constructed).toHaveBeenCalledTimes(2);
    }).pipe(Effect.provide(live())),
);

it.effect(
  "interrupted pending preparation releases the lock without filesystem refresh and cannot revive",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      let complete = () => {};
      native.ready = () =>
        new Promise<void>((resolve) => {
          complete = resolve;
          Deferred.doneUnsafe(started, Effect.void);
        });
      const service = yield* Dictation;
      const loading = yield* service.prepare().pipe(Effect.forkChild);
      yield* Deferred.await(started);
      const checks = native.availableChecks.mock.calls.length;
      yield* Fiber.interrupt(loading);
      expect(native.availableChecks).toHaveBeenCalledTimes(checks);
      expect((yield* state(service)).status).toBe("installed");
      yield* Effect.promise(async () => {
        complete();
        await Promise.resolve();
      });
      expect((yield* state(service)).status).toBe("installed");
      native.ready = () => Promise.resolve();
      yield* service.prepare();
      expect(native.constructed).toHaveBeenCalledTimes(2);
      expect((yield* state(service)).status).toBe("ready");
    }).pipe(Effect.provide(live())),
);

it.effect("a startup disconnect publishes an error and the next prepare replaces the worker", () =>
  Effect.gen(function* () {
    native.ready = () =>
      Promise.reject(new DictationError({ code: "engine-exit", message: "Connection closed" }));
    const service = yield* Dictation;
    expect(yield* service.prepare().pipe(Effect.result)).toMatchObject({
      _tag: "Failure",
      failure: { code: "engine-exit" },
    });
    expect((yield* state(service)).status).toBe("error");
    native.ready = () => Promise.resolve();
    yield* service.prepare();
    expect(native.constructed).toHaveBeenCalledTimes(2);
    expect((yield* state(service)).status).toBe("ready");
  }).pipe(Effect.provide(live())),
);

it.effect(
  "cancels model download at the boundary and permits retry without changing the active selection",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      let cancelled = false;
      native.install.mockImplementation(
        (_root, signal) =>
          new Promise<void>((_resolve, reject) => {
            signal.addEventListener(
              "abort",
              () => {
                cancelled = true;
                reject(new Error("cancelled"));
              },
              { once: true },
            );
            Deferred.doneUnsafe(started, Effect.void);
          }),
      );
      const service = yield* Dictation;
      const installation = yield* service.install().pipe(Effect.forkChild);
      yield* Deferred.await(started);
      expect((yield* state(service)).status).toBe("installing");
      yield* Fiber.interrupt(installation);
      expect(cancelled).toBe(true);
      expect(yield* state(service)).toMatchObject({
        status: "installed",
        modelPath: "/external/model",
      });
      native.install.mockImplementation(async () => {});
      yield* service.install();
      expect(yield* state(service)).toMatchObject({
        status: "installed",
        modelPath: "/fixture/model",
      });
    }).pipe(Effect.provide(live())),
);

it.effect(
  "selecting a local Core ML model needs no download and removal only touches Cake's model data",
  () =>
    Effect.gen(function* () {
      const service = yield* Dictation;
      yield* service.setModelPath("/external/another-model");
      yield* service.prepare();
      expect(native.install).not.toHaveBeenCalled();
      expect(native.constructed).toHaveBeenCalledWith(
        "/bundle/cake-dictation",
        "/external/another-model",
        "/fixture/ctc",
      );
      yield* service.remove();
      expect(native.remove).toHaveBeenCalledWith("/fixture/model", {
        recursive: true,
        force: true,
      });
      expect(native.remove).toHaveBeenCalledWith("/fixture/settings.json", { force: true });
      expect(yield* state(service)).toMatchObject({ status: "missing", engineAvailable: true });
    }).pipe(Effect.provide(live())),
);

it.effect("invalid local folders leave the previous selection intact", () =>
  Effect.gen(function* () {
    const service = yield* Dictation;
    expect((yield* service.setModelPath("/invalid").pipe(Effect.result))._tag).toBe("Failure");
    expect((yield* state(service)).message).toBe("Invalid model folder");
    expect(native.path).toBe("/external/model");
  }).pipe(Effect.provide(live())),
);

it.effect(
  "unsupported macOS or architecture explains the requirement without starting a download",
  () =>
    Effect.gen(function* () {
      const service = yield* Dictation;
      expect((yield* state(service)).supported).toBe(false);
      expect((yield* service.install().pipe(Effect.result))._tag).toBe("Failure");
      expect(native.install).not.toHaveBeenCalled();
      expect(native.constructed).not.toHaveBeenCalled();
      expect((yield* state(service)).message).toContain("macOS 14");
    }).pipe(Effect.provide(live(false))),
);

it.effect("a missing bundled helper is a repairable app error, not a runtime installation", () =>
  Effect.gen(function* () {
    native.available = false;
    const service = yield* Dictation;
    expect((yield* service.prepare().pipe(Effect.result))._tag).toBe("Failure");
    expect((yield* state(service)).message).toContain("Reinstall or update Cake");
    expect(native.install).not.toHaveBeenCalled();
  }).pipe(Effect.provide(live())),
);

it.effect("speech detection and recognition share the serialized worker", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    let detecting = false;
    native.detectSpeech.mockImplementationOnce(async () => {
      detecting = true;
      Deferred.doneUnsafe(started, Effect.void);
      await Effect.runPromise(Deferred.await(finish));
      detecting = false;
      return false;
    });
    native.transcribe.mockImplementationOnce(async () => {
      expect(detecting).toBe(false);
      return { text: "Quiet speech" };
    });
    const service = yield* Dictation;
    yield* service.prepare();
    const detection = yield* service
      .detectSpeech({ captureId: "capture-1", pcm: "AAAAAA==" })
      .pipe(Effect.forkChild);
    yield* Deferred.await(started);
    const transcription = yield* service
      .transcribe({ utteranceId: "field-1", pcm: "", final: true })
      .pipe(Effect.forkChild);
    yield* Deferred.succeed(finish, undefined);
    expect(yield* Fiber.join(detection)).toBe(false);
    expect(yield* Fiber.join(transcription)).toEqual({ text: "Quiet speech" });
    expect(native.constructed).toHaveBeenCalledTimes(1);
  }).pipe(Effect.provide(live())),
);

it.effect("interrupted speech detection discards the worker and allows re-preparation", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    native.detectSpeech.mockImplementationOnce(() => {
      Deferred.doneUnsafe(started, Effect.void);
      return new Promise<boolean>(() => {});
    });
    const service = yield* Dictation;
    yield* service.prepare();
    const detection = yield* service
      .detectSpeech({ captureId: "abandoned", pcm: "AAAAAA==" })
      .pipe(Effect.forkChild);
    yield* Deferred.await(started);
    yield* Fiber.interrupt(detection);
    expect((yield* state(service)).status).toBe("installed");
    yield* service.prepare();
    expect(native.constructed).toHaveBeenCalledTimes(2);
  }).pipe(Effect.provide(live())),
);

it.effect(
  "preserves typed transient codes, replaces failed workers, and logs metadata without raw native errors",
  () => {
    const logs: unknown[] = [];
    return Effect.gen(function* () {
      const service = yield* Dictation;
      yield* service.prepare();
      native.transcribe.mockRejectedValueOnce(
        new DictationError({ code: "engine-timeout", message: "SECRET speech /private/model" }),
      );
      const failed = yield* service
        .transcribe({ utteranceId: "SECRET-ID", pcm: "AAAAAA==", final: false })
        .pipe(Effect.result);
      expect(failed).toMatchObject({ _tag: "Failure", failure: { code: "engine-timeout" } });
      expect((yield* state(service)).status).toBe("error");
      yield* service.prepare();
      expect(native.constructed).toHaveBeenCalledTimes(2);
      expect((yield* state(service)).status).toBe("ready");
      const report = JSON.stringify(logs);
      expect(report).toContain("engine-timeout");
      expect(report).not.toContain("SECRET");
      expect(report).not.toContain("AAAAAA==");
    }).pipe(
      Effect.provide(
        live().pipe(
          Layer.provideMerge(
            Logger.layer([
              Logger.make((entry) => {
                logs.push(entry.message);
              }),
            ]),
          ),
        ),
      ),
    );
  },
);

it.effect("logs one model load with its duration; warm preparation adds no lines", () => {
  const logs: Array<{ message: unknown; level: string }> = [];
  return Effect.gen(function* () {
    const service = yield* Dictation;
    yield* service.prepare();
    yield* service.prepare();
    const messages = logs.map(({ message }) => JSON.stringify(message));
    expect(messages.filter((line) => line.includes("Dictation model load started"))).toHaveLength(
      1,
    );
    const ready = logs.filter(({ message }) => JSON.stringify(message).includes("engine ready"));
    expect(ready).toHaveLength(1);
    expect(ready[0]!.message).toEqual(["Dictation engine ready", { loadMs: expect.any(Number) }]);
  }).pipe(
    Effect.provide(
      live().pipe(
        Layer.provideMerge(
          Logger.layer([
            Logger.make((entry) => {
              logs.push({ message: entry.message, level: entry.logLevel });
            }),
          ]),
        ),
      ),
    ),
  );
});

it.effect(
  "writes renderer capture and command steps to the desktop log, warning only on failure",
  () => {
    const logs: Array<{ message: unknown; level: string }> = [];
    const step = { attempt: "a1b2c3d4", step: "model-load-finished", elapsedMs: 12 } as const;
    const failed = {
      attempt: "a1b2c3d4",
      step: "failed",
      stage: "startup",
      code: "unknown",
    } as const;
    const command = {
      attempt: "a1b2c3d4",
      step: "voice-final",
      utterance: "e5f6a7b8",
      quietMs: 1536,
      reason: "command",
    } as const;
    return Effect.gen(function* () {
      yield* dictationHandlers["dictation.trace"](step);
      yield* dictationHandlers["dictation.trace"](failed);
      yield* dictationHandlers["dictation.trace"](command);
      expect(logs).toEqual([
        { message: ["Dictation step", step], level: "Info" },
        { message: ["Dictation step", failed], level: "Warn" },
        { message: ["Dictation step", command], level: "Info" },
      ]);
      const decode = Schema.decodeUnknownResult(DictationTrace);
      expect(decode(command)._tag).toBe("Success");
      expect(decode({ ...command, quietMs: -1 })._tag).toBe("Failure");
      expect(decode({ ...command, utterance: "x".repeat(65) })._tag).toBe("Failure");
      expect(decode({ attempt: "a", step: "transcript" })._tag).toBe("Failure");
      expect(decode({ attempt: "a", step: "failed", code: "x".repeat(65) })._tag).toBe("Failure");
    }).pipe(
      Effect.provide(
        Logger.layer([
          Logger.make((entry) => {
            logs.push({ message: entry.message, level: entry.logLevel });
          }),
        ]),
      ),
    );
  },
);

it.effect("interrupting inference discards the worker and permits a fresh warmup", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    native.transcribe.mockImplementationOnce(() => {
      Deferred.doneUnsafe(started, Effect.void);
      return new Promise<never>(() => {});
    });
    const service = yield* Dictation;
    yield* service.prepare();
    const transcription = yield* service
      .transcribe({ utteranceId: "abandoned", pcm: "", final: false })
      .pipe(Effect.forkChild);
    yield* Deferred.await(started);
    yield* Fiber.interrupt(transcription);
    expect((yield* state(service)).status).toBe("installed");
    yield* service.prepare();
    expect(native.constructed).toHaveBeenCalledTimes(2);
  }).pipe(Effect.provide(live())),
);
