import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { waitingSound } from "../../src/renderer/speech/waiting-sound";
import { voiceProfiles } from "../../src/services/dictation/voice-profiles";
import vadManifest from "../../native/dictation/vad-manifest.json";
import { framePackets } from "../../src/contracts/dictation/opus-packets";
import {
  RECORDED_BITS_PER_SECOND,
  RECORDED_SAMPLE_RATE,
} from "../../src/contracts/dictation/recorded-dictation";
import type { SpokenWord } from "../../src/contracts/dictation/dictation-data";
import type { VocabularyEntry } from "../../src/contracts/dictation/vocabulary";
import { describe, expect, test } from "vitest";
import { ParakeetWorker, validateModel } from "../../src/services/dictation/local-parakeet";

const model = process.env.CAKE_DICTATION_TEST_MODEL;
const helper = process.env.CAKE_DICTATION_TEST_HELPER;
const ctc = process.env.CAKE_DICTATION_TEST_CTC;
const librispeech = process.env.CAKE_DICTATION_TEST_LIBRISPEECH;

const run = promisify(execFile);

async function syntheticSpeech(root: string, name: string, text: string) {
  const aiff = join(root, `${name}.aiff`),
    wavPath = join(root, `${name}.wav`);
  await run("/usr/bin/say", ["-v", "Samantha", "-o", aiff, text]);
  return convertSpeech(aiff, wavPath);
}
async function convertSpeech(source: string, wavPath: string) {
  await run("/usr/bin/afconvert", ["-f", "WAVE", "-d", "LEF32@16000", "-c", "1", source, wavPath]);
  const wav = await readFile(wavPath);
  for (let offset = 12; offset + 8 <= wav.length;) {
    const size = wav.readUInt32LE(offset + 4);
    if (wav.toString("ascii", offset, offset + 4) === "data")
      return wav.subarray(offset + 8, offset + 8 + size);
    offset += 8 + size + (size % 2);
  }
  throw new Error("Converted WAV is missing PCM audio");
}
/** Speech as the browser app sends it, compressed by the encoder of macOS. */
async function opusSpeech(root: string, name: string, text: string) {
  const aiff = join(root, `${name}.aiff`),
    path = join(root, `${name}.caf`);
  await run("/usr/bin/say", ["-v", "Samantha", "-o", aiff, text]);
  await run("/usr/bin/afconvert", [
    ...["-f", "caff", "-d", `opus@${RECORDED_SAMPLE_RATE}`, "-c", "1"],
    ...["-b", String(RECORDED_BITS_PER_SECOND), aiff, path],
  ]);
  const caf = await readFile(path);
  const chunks = new Map<string, Buffer>();
  for (let offset = 8; offset + 12 <= caf.length;) {
    const size = Number(caf.readBigInt64BE(offset + 4));
    chunks.set(
      caf.toString("ascii", offset, offset + 4),
      caf.subarray(offset + 12).subarray(0, size),
    );
    offset += 12 + size;
  }
  const table = chunks.get("pakt")!;
  const audio = chunks.get("data")!.subarray(4);
  const packets: Uint8Array[] = [];
  let entry = 24;
  let start = 0;
  while (packets.length < Number(table.readBigInt64BE(0))) {
    let size = 0;
    let byte: number;
    do {
      byte = table[entry++]!;
      size = (size << 7) | (byte & 0x7f);
    } while (byte & 0x80);
    packets.push(audio.subarray(start, start + size));
    start += size;
  }
  return packets;
}
function recordedSpeech(root: string, source: string, id: string) {
  const [speaker, chapter] = id.split("-");
  return convertSpeech(join(source, speaker!, chapter!, `${id}.flac`), join(root, `${id}.wav`));
}
const normal = "6930-75918-0006";
const competitor = "1320-122617-0003";

async function enroll(worker: ParakeetWorker, root: string, id: string) {
  if (!librispeech) throw new Error("CAKE_DICTATION_TEST_LIBRISPEECH is required");
  const clip = await recordedSpeech(root, librispeech, id);
  return worker.enroll([clip.toString("base64")]);
}

function mix(a: Buffer, b: Buffer) {
  return generatedPcm(
    Math.max(a.length, b.length) / 4,
    (i) =>
      ((i * 4 < a.length ? a.readFloatLE(i * 4) : 0) +
        (i * 4 < b.length ? b.readFloatLE(i * 4) : 0)) /
      2,
  );
}

function generatedPcm(samples: number, sample: (index: number) => number) {
  const pcm = Buffer.alloc(samples * 4);
  for (let i = 0; i < samples; i++) pcm.writeFloatLE(sample(i), i * 4);
  return pcm;
}
/** A breath or a cough made by a formula: noise through two resonances of a throat, with a pause around it. */
function throatNoise(seed: number, milliseconds: number, [low, high]: readonly [number, number]) {
  let state = seed;
  const random = () => {
    state = (state * 48_271) % 2_147_483_647;
    return (state / 2_147_483_647) * 2 - 1;
  };
  const resonance = (frequency: number, width: number) => {
    const radius = Math.exp((-Math.PI * frequency) / width / 16_000);
    let last = 0;
    let before = 0;
    return (input: number) => {
      const output =
        input +
        2 * radius * Math.cos((2 * Math.PI * frequency) / 16_000) * last -
        radius * radius * before;
      before = last;
      last = output;
      return output;
    };
  };
  const [first, second] = [resonance(low, 3), resonance(high, 4)];
  const length = milliseconds * 16;
  const noise = Array.from({ length }, (_, index) => {
    const input = random();
    return (first(input) + second(input)) * Math.sin((Math.PI * index) / length) ** 2;
  });
  const loudest = Math.max(...noise.map(Math.abs));
  return generatedPcm(
    length + 48_000,
    (index) => ((noise[index - 24_000] ?? 0) / loudest) * 0.4 + random() * 0.001,
  );
}
async function stream(
  worker: ParakeetWorker,
  id: string,
  pcm: Buffer,
  vocabulary: readonly VocabularyEntry[] = [],
  speakerRoundId?: string,
  voiceIds: readonly string[] = ["me"],
) {
  const partials: string[] = [];
  for (let offset = 0; offset < pcm.length; offset += 51_200)
    partials.push(
      (
        await worker.transcribe(
          {
            utteranceId: id,
            pcm: pcm.subarray(offset, offset + 51_200).toString("base64"),
            final: false,
            ...(speakerRoundId && { speakerRoundId, voiceIds }),
          },
          vocabulary,
        )
      ).text,
    );
  return partials;
}
async function fixture({
  withoutSpeakerModels = false,
}: {
  withoutSpeakerModels?: boolean;
} = {}) {
  if (!model) throw new Error("CAKE_DICTATION_TEST_MODEL is required");
  if (!helper)
    throw new Error("Set CAKE_DICTATION_TEST_HELPER to a native helper staged outside out/.");
  await validateModel(model);
  const root = await mkdtemp(join(tmpdir(), "cake-native-dictation-"));
  let executable = helper;
  if (withoutSpeakerModels) {
    executable = join(root, basename(helper));
    await cp(helper, executable);
    await cp(join(dirname(helper), vadManifest.model), join(root, vadManifest.model), {
      recursive: true,
    });
  }
  const worker = new ParakeetWorker(executable, model, ctc ?? join(root, "ctc"));
  return {
    root,
    worker,
    transcribe: async (...args: Parameters<ParakeetWorker["transcribe"]>) =>
      (await worker.transcribe(...args)).text,
    async [Symbol.asyncDispose]() {
      worker.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

// Real bundled Core ML models, explicit opt-in. Synthetic or labeled recorded speech; no live mic.
// See docs/development/dictation.md for staging the helper and supplying the model.
describe.skipIf(process.platform !== "darwin" || process.arch !== "arm64" || !model)(
  "native speech input",
  () => {
    test("prepares and transcribes without any bundled speaker models", async () => {
      await using f = await fixture({ withoutSpeakerModels: true });
      await f.worker.ready;
      const pcm = await syntheticSpeech(f.root, "unfiltered", "Please review the new design.");
      await stream(f.worker, "unfiltered", pcm);
      const text = await f.transcribe({ utteranceId: "unfiltered", pcm: "", final: true });
      expect(text).toMatch(/review the new design/i);
    }, 90_000);

    test("tells words that it made of a noise from short answers, also quiet ones", async () => {
      await using f = await fixture();
      await f.worker.ready;
      const hear = async (utteranceId: string, pcm: Buffer) => {
        await stream(f.worker, utteranceId, pcm);
        return f.worker.transcribe({ utteranceId, pcm: "", final: true });
      };
      let invented = 0;
      for (const seed of [1, 2, 3, 4])
        for (const [low, high] of [
          [500, 1_500],
          [400, 2_000],
        ] as const)
          for (const milliseconds of [150, 300, 500]) {
            const id = `noise-${seed}-${low}-${milliseconds}`;
            const { text, evidence } = await hear(id, throatNoise(seed, milliseconds, [low, high]));
            // Without evidence it made no words at all.
            if (evidence) invented += 1;
            expect({ id, text }).toEqual({ id, text: "" });
          }
      expect(invented).toBeGreaterThan(0);

      for (const answer of ["Yeah", "Yes", "No", "Okay", "Stop"]) {
        const speech = await syntheticSpeech(f.root, `answer-${answer}`, answer);
        for (const loudness of [1, 0.05]) {
          const pcm = generatedPcm(speech.length / 4 + 48_000, (index) =>
            index >= 24_000 && index * 4 - 96_000 < speech.length
              ? speech.readFloatLE(index * 4 - 96_000) * loudness
              : 0,
          );
          const { text } = await hear(`${answer}-${loudness}`, pcm);
          expect(text.replace(".", "")).toBe(answer);
        }
      }
      const sentence = await syntheticSpeech(f.root, "sentence", "Please review the new design.");
      expect(await hear("sentence", sentence)).not.toHaveProperty("evidence");
    }, 90_000);

    test("transcribes the compressed packets of the browser app, one recording after another", async () => {
      await using f = await fixture();
      await f.worker.ready;
      const [first, second] = await Promise.all([
        opusSpeech(f.root, "opus-first", "Please move the export button to the top of the page."),
        opusSpeech(f.root, "opus-second", "Then rename the settings screen."),
      ]);
      const recognize = async (utteranceId: string, packets: readonly Uint8Array[]) => {
        const send = (batch: readonly Uint8Array[], final: boolean) =>
          f.worker.transcribe(
            { utteranceId, opus: Buffer.from(framePackets(batch)).toString("base64"), final },
            [],
          );
        for (let sent = 0; sent < packets.length; sent += 100)
          await send(packets.slice(sent, sent + 100), false);
        return (await send([], true)).text;
      };
      expect(await recognize("opus-first", first)).toMatch(/export button to the top of the page/i);
      const text = await recognize("opus-second", second);
      expect(text).toMatch(/rename the settings screen/i);
      expect(text).not.toMatch(/export/i);
    }, 90_000);

    test.skipIf(!librispeech)(
      "enrolled voice survives a helper restart, rejects the first speaker and extracts overlap",
      async () => {
        if (!librispeech) throw new Error("CAKE_DICTATION_TEST_LIBRISPEECH is required");
        await using f = await fixture();
        await f.worker.ready;
        const embedding = await enroll(f.worker, f.root, normal);
        expect(embedding).toHaveLength(256);
        // Use the real file store, but keep the test independent of the user's Keychain.
        const codec = {
          available: async () => true,
          encrypt: async (text: string) => Buffer.from(text),
          decrypt: async (data: Uint8Array) => Buffer.from(data).toString(),
        };
        const user = { id: "me", name: "Reader", embedding };
        await voiceProfiles(f.root, codec).save([user], ["me"]);
        f.worker.close();
        await using restarted = await fixture();
        const { worker } = restarted;
        await worker.ready;
        const stored = await voiceProfiles(f.root, codec).load();
        expect(stored).toEqual({ voices: [user], selection: ["me"] });
        const prepare = () => worker.prepareSpeaker(stored.voices.map((v) => v.embedding));
        expect(await prepare()).toEqual({ reused: false });
        expect(
          await worker.transcribe({
            utteranceId: "warmup-is-not-speech",
            speakerRoundId: "round-A",
            voiceIds: ["me"],
            pcm: "",
            final: true,
          }),
        ).toEqual({ text: "", speakerPassedSpeech: false });
        const [a, b, aAgain] = await Promise.all([
          recordedSpeech(f.root, librispeech, "6930-75918-0000"),
          recordedSpeech(f.root, librispeech, "1320-122617-0022"),
          recordedSpeech(f.root, librispeech, "6930-75918-0002"),
        ]);
        const gap = Buffer.alloc(8_000 * 4);
        const finish = (utteranceId: string, speakerRoundId: string) =>
          restarted.transcribe({
            utteranceId,
            speakerRoundId,
            voiceIds: ["me"],
            pcm: "",
            final: true,
          });
        const noLeak = (texts: string[]) => {
          for (const text of texts)
            expect(text).not.toMatch(/delawares|tortoise|outstrip|deer|children/i);
        };
        const partials = await stream(
          worker,
          "first-span",
          Buffer.concat([b, gap, a, gap, b, gap, aAgain]),
          [],
          "round-A",
        );
        expect(partials.some((text) => /concord returned/i.test(text))).toBe(true);
        const text = await finish("first-span", "round-A");
        expect(text).toMatch(/^concord returned to its place/i);
        expect(text).toMatch(/congratulations were poured/i);
        noLeak([...partials, text]);
        expect(await prepare()).toEqual({ reused: true });
        expect((await stream(worker, "next-span", b, [], "round-A")).every((t) => t === "")).toBe(
          true,
        );
        expect(await finish("next-span", "round-A")).toBe("");

        // Cancel incomplete speech. A delayed stop for another round cannot cancel the new span.
        await stream(worker, "cancelled", a.subarray(0, 51200), [], "round-A");
        await worker.endRound("round-A");
        // Reuse the original public separator regression's enrollment (0002), not
        // the scored 0000 recording. Keep the original timing and unscaled ratio.
        const overlapReference = await worker.enroll([aAgain.toString("base64")]);
        await worker.prepareSpeaker([overlapReference]);
        const mixed = await stream(
          worker,
          "overlap",
          Buffer.concat([mix(a, b), Buffer.alloc(16000 * 4)]),
          [],
          "round-A",
        );
        await worker.endRound("obsolete-round");
        const extracted = await finish("overlap", "round-A");
        expect(extracted).toMatch(/returned to its place/i);
        noLeak([...mixed, extracted]);
        await worker.endRound("round-A");

        await stream(worker, "unfiltered", Buffer.concat([a, gap, b]));
        const unfiltered = await restarted.transcribe({
          utteranceId: "unfiltered",
          pcm: "",
          final: true,
        });
        expect(unfiltered).toMatch(/concord returned/i);
        expect(unfiltered).toMatch(/delawares are children/i);
        await prepare();
        await stream(worker, "back-on", a, [], "round-A");
        expect(await finish("back-on", "round-A")).toMatch(/concord returned/i);
        await worker.endRound("round-A");

        // An independent allowed sample admits B without requiring agreement with A.
        const second = {
          id: "bf81321a-91ba-4bd2-88aa-9c9297a654cb",
          name: "Other reader",
          embedding: await enroll(worker, f.root, competitor),
        };
        const profiles = voiceProfiles(f.root, codec);
        await profiles.save([...stored.voices, second], ["me", second.id]);
        const { voices: both } = await profiles.load();
        await worker.prepareSpeaker(both.map((v) => v.embedding));
        const voiceIds = both.map((v) => v.id);
        for (const [id, pcm, phrase] of [
          ["allowed-a", a, /concord returned/i],
          ["allowed-b", b, /delawares are children/i],
        ] as const) {
          await stream(worker, id, pcm, [], id, voiceIds);
          expect(
            await restarted.transcribe({
              utteranceId: id,
              speakerRoundId: id,
              voiceIds,
              pcm: "",
              final: true,
            }),
          ).toMatch(phrase);
          await worker.endRound(id);
        }
        await prepare();
        expect((await stream(worker, "disabled", b, [], "disabled")).every((t) => t === "")).toBe(
          true,
        );
        expect(await finish("disabled", "disabled")).toBe("");
        await worker.endRound("disabled");
        await profiles.save(
          both.filter((v) => v.id !== second.id),
          ["me"],
        );
        expect(await voiceProfiles(f.root, codec).load()).toEqual(stored);
      },
      180_000,
    );

    test.skipIf(!librispeech).each(["speaker-change", "overlapping-speech"])(
      "rejects enrolled voice contamination: %s",
      async (kind) => {
        if (!librispeech) throw new Error("CAKE_DICTATION_TEST_LIBRISPEECH is required");
        await using f = await fixture();
        await f.worker.ready;
        const a = await recordedSpeech(f.root, librispeech, normal);
        const b = await recordedSpeech(f.root, librispeech, competitor);
        const contaminated =
          kind === "speaker-change"
            ? Buffer.concat([a.subarray(0, 3 * 16000 * 4), b.subarray(0, 3 * 16000 * 4)])
            : mix(a, b);
        await expect(f.worker.enroll([contaminated.toString("base64")])).rejects.toThrow(
          /could not process/i,
        );
        // A rejected attempt must not poison a clean retry in the same helper.
        expect(await f.worker.enroll([a.toString("base64")])).toHaveLength(256);
      },
      90_000,
    );

    test.skipIf(!librispeech)(
      "gives voice mode one verdict for each frame, and speech only for the allowed voice",
      async () => {
        if (!librispeech) throw new Error("CAKE_DICTATION_TEST_LIBRISPEECH is required");
        await using f = await fixture();
        await f.worker.ready;
        const [user, other] = await Promise.all(
          ["6930-75918-0000", "1320-122617-0022"].map((id) =>
            recordedSpeech(f.root, librispeech, id),
          ),
        );
        await f.worker.prepareSpeaker([await enroll(f.worker, f.root, normal)]);
        const quiet = generatedPcm(3 * 16_000, () => 0);
        const frame = 4_096 * 4;
        const parts = [quiet, other!, quiet, user!, quiet];
        const room = Buffer.concat(parts);
        const starts = parts.map((_, index) =>
          Math.ceil(Buffer.concat(parts.slice(0, index)).length / frame),
        );
        const verdicts: boolean[] = [];
        let others = 0;
        let asked = 0;
        let undecided = false;
        for (let offset = 0; offset + frame <= room.length; offset += frame) {
          const heard = await f.worker.detectVoices({
            captureId: "room",
            pcm: room.subarray(offset, offset + frame).toString("base64"),
          });
          asked += 1;
          verdicts.push(...heard.verdicts);
          others += heard.others;
          ({ undecided } = heard);
          expect(undecided).toBe(verdicts.length < asked);
        }
        expect(undecided).toBe(false);
        expect(verdicts).toHaveLength(asked);
        expect(verdicts.slice(0, starts[3]).some(Boolean)).toBe(false);
        expect(others).toBeGreaterThan(((other!.length / frame) * 2) / 3);
        const own = verdicts.slice(starts[3], starts[4]);
        expect(own.filter(Boolean).length).toBeGreaterThan((own.length * 2) / 3);
        expect(verdicts.slice(starts[4]! + 2).some(Boolean)).toBe(false);
      },
      90_000,
    );

    test.skipIf(!librispeech)(
      "keeps an enrolled voice across pauses over a quieter voice that goes on after it",
      async () => {
        if (!librispeech) throw new Error("CAKE_DICTATION_TEST_LIBRISPEECH is required");
        await using f = await fixture();
        await f.worker.ready;
        const [a, aAgain, b, bAgain] = await Promise.all(
          ["6930-75918-0000", "6930-75918-0002", "1320-122617-0022", "1320-122617-0024"].map((id) =>
            recordedSpeech(f.root, librispeech, id),
          ),
        );
        await f.worker.prepareSpeaker([await enroll(f.worker, f.root, normal)]);
        const pause = Buffer.alloc(24_000 * 4);
        const user = Buffer.concat([a!, pause, aAgain!]);
        const other = Buffer.concat([b!, bAgain!, b!, bAgain!, b!]);
        const length = user.length / 4 + 6 * 16_000;
        const room = generatedPcm(
          length,
          (i) =>
            0.7 * (i * 4 < user.length ? user.readFloatLE(i * 4) : 0) +
            0.15 * (i * 4 < other.length ? other.readFloatLE(i * 4) : 0),
        );
        const partials = await stream(f.worker, "room", room, [], "room");
        const { text } = await f.worker.transcribe({
          utteranceId: "room",
          speakerRoundId: "room",
          voiceIds: ["me"],
          pcm: "",
          final: true,
        });
        // Shown while the user is still in the first sentence, not after it.
        expect(partials.slice(0, 3).some((partial) => /concord/i.test(partial))).toBe(true);
        expect(text).toMatch(/concord returned to its place amidst the tents/i);
        expect(text).toMatch(/congratulations were poured in/i);
        expect(text).toMatch(/journey/i);
        // Six more seconds of the other voice add no more than a few words.
        const tail = text.split(/journey\W*/i).at(-1)!;
        expect(tail.split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(4);

        await stream(f.worker, "alone", Buffer.concat([b!, bAgain!]), [], "alone");
        const alone = await f.worker.transcribe({
          utteranceId: "alone",
          speakerRoundId: "alone",
          voiceIds: ["me"],
          pcm: "",
          final: true,
        });
        expect(alone).toEqual({ text: "", speakerPassedSpeech: false });
      },
      90_000,
    );

    test.skipIf(!librispeech)(
      "retains a short word after a pause without carrying a different voice through it",
      async () => {
        if (!librispeech) throw new Error("CAKE_DICTATION_TEST_LIBRISPEECH is required");
        await using f = await fixture();
        await f.worker.ready;
        const [a, aAgain, b] = await Promise.all([
          recordedSpeech(f.root, librispeech, "6930-75918-0000"),
          recordedSpeech(f.root, librispeech, "6930-75918-0002"),
          recordedSpeech(f.root, librispeech, "1320-122617-0022"),
        ]);
        // 'place' from A and 'children' from B. Use the same PCM and timing with
        // the filter off and on; no speech synthesis or edits to the model inputs.
        const place = a.subarray(32_000 * 4, 36_800 * 4);
        const children = b.subarray(15_760 * 4, 20_800 * 4);
        const pause = Buffer.alloc(24_000 * 4);
        const tail = Buffer.alloc(12_800 * 4);
        const word = (samples: Buffer) => Buffer.concat([samples, tail]).toString("base64");

        const unfilteredWord = await f.transcribe({
          utteranceId: "other-word-control",
          pcm: Buffer.concat([pause, children, tail]).toString("base64"),
          final: true,
        });
        expect(unfilteredWord).toMatch(/\bchildren\b/i);

        await f.worker.prepareSpeaker([await enroll(f.worker, f.root, normal)]);
        for (const [position, prefix, expected] of [
          ["opening", pause, /^place\b/i],
          ["after-target", Buffer.concat([aAgain, pause]), /journey[. ]+place\b/i],
        ] as const) {
          for (const filtered of [false, true]) {
            const utteranceId = `${position}-${filtered ? "filtered" : "unfiltered"}`;
            const speakerRoundId = filtered ? utteranceId : undefined;
            await stream(f.worker, utteranceId, prefix, [], speakerRoundId);
            const result = await f.worker.transcribe({
              utteranceId,
              ...(speakerRoundId && { speakerRoundId, voiceIds: ["me"] }),
              pcm: word(place),
              final: true,
            });
            expect(result.text, utteranceId).toMatch(expected);
            if (filtered) expect(result.speakerPassedSpeech).toBe(true);
          }
        }

        // A's same lead-in must not admit B's short word. At this point the native
        // gate has already emitted A, so a false result means no new PCM reached ASR.
        await stream(f.worker, "short-other", Buffer.concat([aAgain, pause]), [], "competing");
        const other = await f.worker.transcribe({
          utteranceId: "short-other",
          speakerRoundId: "competing",
          voiceIds: ["me"],
          pcm: word(children),
          final: true,
        });
        expect(other).toEqual({
          text: expect.stringMatching(/congratulations were poured.*journey/i),
          speakerPassedSpeech: false,
        });
        expect(other.text).not.toMatch(/children/i);

        // This neighboring slice is not a clean word. Parakeet can return no
        // tokens at the endpoint even though the earlier phrase was recognized.
        await stream(f.worker, "empty-decode", Buffer.concat([aAgain, pause]), [], "endpoint");
        const endpoint = await f.worker.transcribe({
          utteranceId: "empty-decode",
          speakerRoundId: "endpoint",
          voiceIds: ["me"],
          pcm: word(a.subarray(33_600 * 4, 38_720 * 4)),
          final: true,
        });
        expect(endpoint.speakerPassedSpeech).toBe(true);
        expect(endpoint.text).toMatch(/congratulations were poured.*journey/i);
      },
      90_000,
    );

    // Both model paths are explicit opt-ins. This test never downloads or changes user data.
    test.skipIf(!ctc)(
      "acoustically corrects a known name while preserving legitimate banks, live revisions and raw finalization",
      async () => {
        await using f = await fixture();
        await f.worker.ready;
        const vocabulary = [{ id: "review-agent", text: "Binks", aliases: ["Banks", "Vinx"] }];
        const pcm = await syntheticSpeech(f.root, "known-name", "Ask Binks to review the changes.");
        await stream(f.worker, "default", pcm);
        const baseline = await f.transcribe({
          utteranceId: "default",
          pcm: "",
          final: true,
        });
        await f.worker.prepareVocabulary();
        const partials = await stream(f.worker, "boosted", pcm, vocabulary);
        expect(partials.some((text) => /\bBinks\b/.test(text))).toBe(true);
        // A settings change during this utterance must not discard its captured vocabulary.
        const final = await f.transcribe({ utteranceId: "boosted", pcm: "", final: true }, []);
        expect(final.match(/\bBinks\b/g)).toHaveLength(1);
        expect(final.match(/review/g)).toHaveLength(1);
        expect(final).not.toBe(baseline);
        const banks = await syntheticSpeech(
          f.root,
          "ordinary-banks",
          "The banks are closed on Sunday. The river banks are covered with flowers.",
        );
        await stream(f.worker, "banks", banks, vocabulary);
        const ordinary = await f.transcribe(
          { utteranceId: "banks", pcm: "", final: true },
          vocabulary,
        );
        expect(ordinary.match(/\bbanks\b/gi)).toHaveLength(2);
        expect(ordinary).not.toMatch(/\bBinks\b/i);
        await stream(f.worker, "empty-again", pcm);
        expect(await f.transcribe({ utteranceId: "empty-again", pcm: "", final: true })).toBe(
          baseline,
        );
      },
      180_000,
    );

    test("times words by the audio they were spoken in, also after a long silence", async () => {
      await using f = await fixture();
      await f.worker.ready;
      const first = await syntheticSpeech(f.root, "first", "These buttons should move down here.");
      const second = await syntheticSpeech(f.root, "second", "We do not need this one anymore.");
      /** Milliseconds until a clip becomes audible. */
      const onset = (pcm: Buffer) => {
        for (let i = 0; i < pcm.length; i += 4)
          if (Math.abs(pcm.readFloatLE(i)) > 0.02) return i / 64;
        return 0;
      };
      const silence = (ms: number) => Buffer.alloc(ms * 64);
      const pcm = Buffer.concat([silence(2_000), first, silence(9_000), second, silence(500)]);
      let words: readonly SpokenWord[] = [];
      for (let offset = 0; offset < pcm.length; offset += 51_200) {
        const audio = {
          utteranceId: "timed",
          pcm: pcm.subarray(offset, offset + 51_200).toString("base64"),
          final: offset + 51_200 >= pcm.length,
        };
        words = (await f.worker.transcribe(audio, [], true)).words ?? [];
      }
      const start = (text: RegExp) => words.find((word) => text.test(word.text))!.startMs;
      expect(Math.abs(start(/^these/i) - (2_000 + onset(first)))).toBeLessThan(400);
      expect(Math.abs(start(/^we/i) - (11_000 + first.length / 64 + onset(second)))).toBeLessThan(
        400,
      );
      for (const [index, word] of words.entries())
        expect(word.startMs).toBeGreaterThanOrEqual(words[index - 1]?.startMs ?? 0);
    }, 180_000);

    test("warms offline, revises streaming words, finalizes and isolates new focus", async () => {
      await using f = await fixture();
      await f.worker.ready;
      const pcm = await syntheticSpeech(
        f.root,
        "speech",
        "The quick brown fox jumps over the lazy dog. This is local voice input in Cake.",
      );
      const partials = await stream(f.worker, "first-focus", pcm);
      expect(partials.some((text) => /quick brown fox/i.test(text))).toBe(true);
      const final = await f.transcribe({ utteranceId: "first-focus", pcm: "", final: true });
      expect(final).toMatch(/quick brown fox jumps over the lazy dog/i);
      // The real recognizer can hear synthesized "in" as "and". Both retain the final word;
      // this is an endpoint regression, not a claim of zero transcription word error.
      expect(final).toMatch(/local voice input (?:in|and) cake/i);
      await f.transcribe({
        utteranceId: "abandoned",
        pcm: pcm.subarray(0, 51_200).toString("base64"),
        final: false,
      });
      expect(await f.transcribe({ utteranceId: "new-focus", pcm: "", final: true })).toBe("");
    }, 180_000);

    test("silence, hum, steady noise and isolated clicks do not produce words or voice activity", async () => {
      await using f = await fixture();
      await f.worker.ready;
      let seed = 42;
      const noises = [
        generatedPcm(6 * 16000, () => 0),
        generatedPcm(6 * 16000, (i) => 0.08 * Math.sin((2 * Math.PI * 120 * i) / 16000)),
        generatedPcm(6 * 16000, () => {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          return ((seed / 4294967296) * 2 - 1) * 0.1;
        }),
        generatedPcm(6 * 16000, (i) => (i % 16000 < 80 ? 0.3 * Math.sin(i) : 0)),
      ];
      for (const [index, noise] of noises.entries()) {
        const id = `noise-${index}`;
        expect((await stream(f.worker, id, noise)).every((text) => text === "")).toBe(true);
        expect(await f.transcribe({ utteranceId: id, pcm: "", final: true })).toBe("");
        const detections: boolean[] = [];
        for (let offset = 0; offset < noise.length; offset += 4096 * 4)
          detections.push(
            await f.worker.detectSpeech({
              captureId: id,
              pcm: noise.subarray(offset, offset + 4096 * 4).toString("base64"),
            }),
          );
        expect(detections.some(Boolean), `Noise case ${index} must not trigger voice mode`).toBe(
          false,
        );
      }
    }, 180_000);

    test("pauses do not create noise transcripts and resumed speech is assembled exactly once", async () => {
      await using f = await fixture();
      await f.worker.ready;
      const first = await syntheticSpeech(
        f.root,
        "first",
        "The quick brown fox jumps over the lazy dog.",
      );
      const second = await syntheticSpeech(f.root, "second", "This is local voice input in Cake.");
      await stream(f.worker, "same-field", first);
      const pause = generatedPcm(
        4 * 16000,
        (i) => 0.08 * Math.sin((2 * Math.PI * 120 * i) / 16000),
      );
      const duringPause = await stream(f.worker, "same-field", pause);
      const sealed = duringPause.at(-1);
      expect(sealed).toMatch(/quick brown fox jumps over the lazy dog/i);
      expect(duringPause.slice(-2)).toEqual([sealed, sealed]);
      await stream(f.worker, "same-field", second);
      const final = await f.transcribe({ utteranceId: "same-field", pcm: "", final: true });
      expect(final.match(/quick brown fox/gi)).toHaveLength(1);
      expect(final.match(/local voice input in cake/gi)).toHaveLength(1);
    }, 180_000);

    test("a browser pause flushes the last word and its drawing time from streaming Opus", async () => {
      await using f = await fixture();
      await f.worker.ready;
      const packets = await opusSpeech(f.root, "board", "Please move the table to the kitchen.");
      const utteranceId = "board";
      for (let start = 0; start < packets.length; start += 32) {
        const pcm = await f.worker.decode({
          streamId: "page",
          opus: Buffer.from(framePackets(packets.slice(start, start + 32))).toString("base64"),
        });
        await f.transcribe({ utteranceId, pcm, final: false });
      }
      const pause = await f.worker.transcribe(
        { utteranceId, pcm: Buffer.alloc(4096 * 4).toString("base64"), final: false, flush: true },
        [],
        true,
      );
      expect(pause.text).toMatch(/table to the kitchen/i);
      expect(pause.words?.at(-1)?.text).toMatch(/kitchen/i);
      expect(pause.words?.at(-1)?.endMs).toBeGreaterThan(0);
      const final = await f.transcribe({ utteranceId, pcm: "", final: true });
      expect(final.match(/kitchen/gi)).toHaveLength(1);
    }, 90_000);

    test("an utterance after a pause goes on from an earlier one, past a noise", async () => {
      await using f = await fixture();
      await f.worker.ready;
      const say = async (utteranceId: string, pcm: Buffer, continues?: string) => {
        const request = { utteranceId, resumable: true, ...(continues && { continues }) };
        for (let offset = 0; offset < pcm.length; offset += 51_200)
          await f.worker.transcribe({
            ...request,
            pcm: pcm.subarray(offset, offset + 51_200).toString("base64"),
            final: false,
          });
        return f.worker.transcribe({ ...request, pcm: "", final: true });
      };
      // As Cake cuts it: the pause belongs to the utterance before it, except for its last moment.
      const quiet = (samples: number) => generatedPcm(samples, () => 0);
      const first = Buffer.concat([
        await syntheticSpeech(f.root, "first", "Please move the table to"),
        quiet(24_000),
      ]);
      const second = Buffer.concat([
        quiet(4_096),
        await syntheticSpeech(f.root, "second", "the kitchen after lunch"),
      ]);
      const before = await say("first", first);
      expect(before.text).toMatch(/move the table to/i);
      expect(before.earlier).toBeUndefined();
      for (const id of ["noise", "another-noise"]) {
        const noise = await say(id, quiet(16_000), "first");
        expect(noise).toMatchObject({ text: "", earlier: before.text });
      }
      const after = await say("second", second, "first");
      // One sentence again: without the full stop that the pause had made.
      expect(after.earlier).toMatch(/move the table to$/i);
      expect(after.text).toMatch(/^the kitchen after lunch/i);
      const unknown = await say("third", second, "gone");
      expect(unknown.earlier).toBeUndefined();
      expect(unknown.text).toMatch(/kitchen after lunch/i);
    });
    test("a pause shows the last words at once and leaves the utterance open", async () => {
      await using f = await fixture();
      await f.worker.ready;
      const frame = 4096 * 4;
      const cut = (pcm: Buffer) => {
        let end = pcm.length;
        while (end > 4 && Math.abs(pcm.readFloatLE(end - 4)) < 0.003) end -= 4;
        const speech = Buffer.alloc(Math.ceil(end / frame) * frame);
        pcm.copy(speech, 0, 0, end);
        return speech;
      };
      const say = async (speech: Buffer, utteranceId = "paused") => {
        for (let offset = 0; offset < speech.length; offset += frame)
          await f.transcribe({
            utteranceId,
            pcm: speech.subarray(offset, offset + frame).toString("base64"),
            final: false,
          });
        return f.transcribe({
          utteranceId,
          pcm: Buffer.alloc(frame).toString("base64"),
          final: false,
          flush: true,
        });
      };
      const first = cut(
        await syntheticSpeech(f.root, "first", "Please move the table to the kitchen"),
      );
      expect(await say(first)).toMatch(/table to the kitchen/i);
      const second = cut(await syntheticSpeech(f.root, "second", "and the lamp to the bedroom"));
      expect(await say(second)).toMatch(/table to the kitchen.*lamp to the bedroom/i);
      const final = await f.transcribe({ utteranceId: "paused", pcm: "", final: true });
      expect(final.match(/kitchen/gi)).toHaveLength(1);
      expect(final).toMatch(/lamp to the bedroom/i);

      // Read with an endpoint's lookahead, this word is not heard at all.
      const lead = Buffer.alloc(8_000 * 4);
      const word = cut(Buffer.concat([lead, await syntheticSpeech(f.root, "word", "Two.")]));
      expect(await say(word, "word")).toMatch(/two|2/i);
      expect(await f.transcribe({ utteranceId: "word", pcm: "", final: true })).toMatch(/two|2/i);
    }, 180_000);

    test("re-decodes a sentence across a long thinking pause without freezing a false sentence ending", async () => {
      await using f = await fixture();
      await f.worker.ready;
      const first = await syntheticSpeech(f.root, "question-start", "Could you take a look at");
      const second = await syntheticSpeech(
        f.root,
        "question-end",
        "how we put together the different parts of streaming transcription?",
      );
      const partials = await stream(f.worker, "thinking-pause", first);
      expect(partials.some((text) => /take a look/i.test(text))).toBe(true);
      const silence = await stream(
        f.worker,
        "thinking-pause",
        generatedPcm(4 * 16000, () => 0),
      );
      expect(silence.slice(-2)[0]).toBe(silence.at(-1));
      await stream(f.worker, "thinking-pause", second);
      const final = await f.transcribe({
        utteranceId: "thinking-pause",
        pcm: "",
        final: true,
      });
      expect(final).toMatch(/could you take a look at how we put together/i);
      expect(final.match(/take a look/gi)).toHaveLength(1);
      expect(final).toMatch(/different parts of streaming transcription\?/i);
    }, 180_000);

    test("retains every passage across rolling-window seams during long continuous speech", async () => {
      await using f = await fixture();
      await f.worker.ready;
      const sentences = [
        "The quick brown fox jumps over the lazy dog.",
        "We need more context for the recognition model to understand the sentence.",
        "Recent words should change as the speaker continues talking about the implementation.",
        "The older passage should remain stable while the final question is still being spoken.",
        "Can you explain how the different parts of streaming transcription fit together?",
      ];
      const pcm = await syntheticSpeech(f.root, "long-speech", sentences.join(" "));
      expect(pcm.length / 4 / 16000).toBeGreaterThan(20);
      await stream(f.worker, "long-speech", pcm);
      const final = await f.transcribe({ utteranceId: "long-speech", pcm: "", final: true });
      for (const phrase of [
        "quick brown fox",
        "recognition model",
        "recent words",
        "older passage",
        "different parts",
      ])
        expect(final.match(new RegExp(phrase, "gi")), phrase).toHaveLength(1);
      expect(final).toMatch(/fit together\?/i);
    }, 180_000);

    test("finalizes a short spoken command even when submitted immediately", async () => {
      await using f = await fixture();
      await f.worker.ready;
      const stop = await syntheticSpeech(f.root, "stop", "Stop!");
      await stream(f.worker, "short-command", stop);
      expect(await f.transcribe({ utteranceId: "short-command", pcm: "", final: true })).toMatch(
        /\bstop\b/i,
      );
    }, 180_000);

    test("does not detect the unfinished-sentence sound as speech", async () => {
      await using f = await fixture();
      await f.worker.ready;
      const cue = waitingSound(16000);
      // Even direct loopback, without acoustic echo cancellation, at different frame boundaries.
      for (const delay of [0, 1024, 2048, 3072]) {
        const audio = new Float32Array(4096 * 4);
        audio.set(cue, delay);
        for (let offset = 0; offset < audio.length; offset += 4096) {
          expect(
            await f.worker.detectSpeech({
              captureId: `cue-${delay}`,
              pcm: Buffer.from(audio.buffer, offset * 4, 4096 * 4).toString("base64"),
            }),
          ).toBe(false);
        }
      }
    }, 180_000);

    test("detects and transcribes quieter speech without changing words or clipping endpoints", async () => {
      await using f = await fixture();
      await f.worker.ready;
      const original = await syntheticSpeech(
        f.root,
        "quiet",
        "The quick brown fox jumps over the lazy dog.",
      );
      const quiet = generatedPcm(original.length / 4, (i) => original.readFloatLE(i * 4) * 0.1);
      const detections: boolean[] = [];
      for (let offset = 0; offset < quiet.length; offset += 4096 * 4)
        detections.push(
          await f.worker.detectSpeech({
            captureId: "quiet",
            pcm: quiet.subarray(offset, offset + 4096 * 4).toString("base64"),
          }),
        );
      expect(detections.some(Boolean)).toBe(true);
      await stream(f.worker, "quiet", quiet);
      expect(await f.transcribe({ utteranceId: "quiet", pcm: "", final: true })).toMatch(
        /quick brown fox jumps over the lazy dog/i,
      );
      // A new capture must not inherit speech hysteresis or recurrent state.
      expect(
        await f.worker.detectSpeech({
          captureId: "new-capture",
          pcm: Buffer.alloc(4096 * 4).toString("base64"),
        }),
      ).toBe(false);
    }, 180_000);
  },
);
