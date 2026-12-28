import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { devices, expect as browserExpect, webkit, type Page } from "@playwright/test";
import { Effect, Layer, Stream } from "effect";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Dictation } from "../../src/services/dictation/Dictation";
import { makeDictationLive } from "../../src/services/dictation/DictationLive";
import { ParakeetWorker } from "../../src/services/dictation/local-parakeet";
import { installedDictationState } from "../helpers/dictation";
import { phoneLayoutProblems } from "./fixtures/browser-navigation";
import { phoneNetwork } from "./fixtures/phone-network";
import { select } from "./fixtures/phone-selection";
import { remoteBrowser } from "./fixtures/remote-browser";

const model = process.env.CAKE_DICTATION_TEST_MODEL;
const helper = process.env.CAKE_DICTATION_TEST_HELPER;
const run = promisify(execFile);
// Only Chromium can play a file as the microphone.
const { defaultBrowserType: _webkit, ...phone } = devices["iPhone 15"];
const shots = ".visual-captures/phone-dictation";
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

const composerOf = (page: Page) => page.locator('[data-slot="composer-dock"] textarea').first();
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const recordedSeconds = async (page: Page) => {
  const [minutes, seconds] = (await page.getByRole("timer").innerText()).split(":").map(Number);
  return minutes! * 60 + seconds!;
};
const heardPackets = async (page: Page) =>
  Number(/heard(\d+)$/.exec(await composerOf(page).inputValue())?.[1]);

function wav(samples: Int16Array, rate = 16_000) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + samples.byteLength, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(samples.byteLength, 40);
  return Buffer.concat([header, Buffer.from(samples.buffer)]);
}

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "cake-phone-dictation-"));
  await mkdir(shots, { recursive: true });
  // Two minutes that rise and fall like words, so that the compression has something to do.
  const samples = Int16Array.from({ length: 16_000 * 120 }, (_, index) => {
    const seconds = index / 16_000;
    return Math.sin(seconds * 2 * Math.PI * 180) * Math.sin(seconds * 9) ** 2 * 9_000;
  });
  await writeFile(join(root, "tone.wav"), wav(samples));
});
afterAll(() => rm(root, { recursive: true, force: true }));

/** WebKit cannot play a file as the microphone, so the page does. Everything after it is real. */
const playAsMicrophone = async (page: Page, path: string) => {
  const file = (await readFile(path)).toString("base64");
  await page.addInitScript((sound) => {
    // WebKit can recreate `navigator.mediaDevices` and forget what was set on it.
    MediaDevices.prototype.getUserMedia = async () => {
      const context = new AudioContext();
      const bytes = Uint8Array.from(atob(sound), (character) => character.charCodeAt(0));
      const source = new AudioBufferSourceNode(context, {
        buffer: await context.decodeAudioData(bytes.buffer),
      });
      const output = context.createMediaStreamDestination();
      source.connect(output);
      source.start();
      return output.stream;
    };
  }, file);
};

/** Opens the production browser app on a phone. The microphone plays the file. */
const onPhone = (
  setup: {
    readonly microphone: string;
    readonly dictation?: () => Layer.Layer<Dictation>;
    readonly engine?: "webkit";
    readonly prepare?: (page: Page) => Promise<void>;
  },
  use: (
    context: Effect.Success<ReturnType<typeof remoteBrowser>> & {
      readonly page: Page;
      readonly network: ReturnType<typeof phoneNetwork>;
      readonly microphones: () => Promise<number>;
    },
  ) => Promise<void>,
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const network = phoneNetwork();
      const cake = yield* remoteBrowser({
        network,
        ...(setup.engine ? { engine: setup.engine } : { microphone: join(root, setup.microphone) }),
        ...(setup.dictation ? { dictation: setup.dictation() } : null),
      });
      yield* Effect.promise(async () => {
        const page = await cake.open(phone, async (opened) => {
          if (setup.engine) await playAsMicrophone(opened, join(root, setup.microphone));
          await setup.prepare?.(opened);
          await opened.addInitScript(() => {
            const media = navigator.mediaDevices;
            const open = media.getUserMedia.bind(media);
            let count = 0;
            media.getUserMedia = (constraints) => {
              document.documentElement.dataset.testMicrophones = String(++count);
              return open(constraints);
            };
          });
        });
        await browserExpect(composerOf(page)).toBeVisible();
        const microphones = async () =>
          Number((await page.locator("html").getAttribute("data-test-microphones")) ?? 0);
        await use({ ...cake, page, network, microphones }).catch(async (error: unknown) => {
          await page.screenshot({ path: `${shots}/failure.png` }).catch(() => undefined);
          throw error;
        });
      });
    }).pipe(Effect.scoped),
  );

const scriptedEngine = () =>
  Layer.mock(Dictation, {
    observeState: () => Stream.succeed(installedDictationState),
    engine: () =>
      Effect.succeed({
        helperPath: resolve("tests/integration/fixtures/speech-helper.mjs"),
        modelPath: "/model",
        vocabularyPath: "/vocabulary",
        vocabulary: [],
      }),
  });

describe("dictation on a phone", () => {
  it(
    "inserts dictated words only in the opted-in annotation, without submitting it",
    () =>
      onPhone(
        { microphone: "tone.wav", dictation: scriptedEngine },
        async ({ page, microphones }) => {
          await composerOf(page).fill("Question plans");
          await button(page, "Send").tap();
          await browserExpect(page.getByText(/Done plans\./).last()).toBeVisible();
          await select(page, "Done plans", "touch");
          await button(page, "Add annotation").tap();
          const dialog = page.getByRole("dialog", { name: "Add annotation" });
          const field = dialog.getByRole("textbox");
          await field.fill("Draft");
          expect(await microphones()).toBe(0);
          await dialog.getByRole("button", { name: "Dictate" }).tap();
          const insert = dialog.getByRole("button", { name: "Insert text" });
          await browserExpect(insert).toBeEnabled();
          expect(await microphones()).toBe(1);
          await browserExpect(button(page, "Transcribe and send")).toHaveCount(0);
          await page.screenshot({ path: `${shots}/annotation-recording.png` });
          await insert.tap();
          await browserExpect(field).toHaveValue(/^Draft Question heard\d+$/, { timeout: 20_000 });
          await browserExpect(composerOf(page)).toHaveValue("");
          await page.screenshot({ path: `${shots}/annotation-inserted.png` });
        },
      ),
    60_000,
  );

  it(
    "records, survives a lost connection without losing audio, and never opens the keyboard",
    () =>
      onPhone(
        { microphone: "tone.wav", dictation: scriptedEngine },
        async ({ page, network, microphones, model: chat }) => {
          // Typing and focusing never record.
          await composerOf(page).tap();
          await composerOf(page).pressSequentially("Draft");
          expect(await microphones()).toBe(0);

          await button(page, "Dictate").tap();
          const bar = page.getByRole("group", { name: "Dictation" });
          await browserExpect(bar).toHaveAttribute("data-phase", "recording");
          expect(await microphones()).toBe(1);
          await browserExpect(composerOf(page)).not.toBeFocused();
          await browserExpect.poll(() => recordedSeconds(page)).toBeGreaterThanOrEqual(3);
          expect(await phoneLayoutProblems(page)).toEqual([]);
          const heights = await bar
            .locator('[data-slot="recording-waveform"] span')
            .evaluateAll((bars) => bars.map((element) => element.getBoundingClientRect().height));
          expect(new Set(heights.map(Math.round)).size).toBeGreaterThan(3);
          await page.screenshot({ path: `${shots}/recording.png` });

          network.conditions.offline = true;
          network.cut();
          await browserExpect(page.getByText(/^Not connected\. Still recording/)).toBeVisible();
          await pause(3_000);
          const before = await recordedSeconds(page);
          await button(page, "Add text to message").tap();
          await browserExpect(page.getByText("Waiting for the connection…")).toBeVisible();
          network.conditions.offline = false;
          await browserExpect(composerOf(page)).toHaveValue(/^Draft Question heard\d+$/, {
            timeout: 20_000,
          });
          // Every packet of the outage arrived too, once.
          const heard = (await heardPackets(page)) / 50;
          expect(heard).toBeGreaterThanOrEqual(before);
          expect(heard).toBeLessThan(before + 2);
          await browserExpect(composerOf(page)).not.toBeFocused();
          await browserExpect(button(page, "Dictate")).toBeVisible();

          await composerOf(page).fill("");
          await button(page, "Dictate").tap();
          await browserExpect.poll(() => recordedSeconds(page)).toBeGreaterThanOrEqual(1);
          await button(page, "Transcribe and send").tap();
          await browserExpect(page.getByText(/Done heard\d+\./).last()).toBeVisible();
          await browserExpect(composerOf(page)).toHaveValue("");
          await browserExpect(composerOf(page)).not.toBeFocused();
          expect(chat.questions.filter((question) => question.startsWith("heard"))).toHaveLength(1);
        },
      ),
    90_000,
  );

  it(
    "does not open the microphone when Cake has no speech engine",
    () =>
      onPhone({ microphone: "tone.wav" }, async ({ page, microphones }) => {
        await button(page, "Dictate").tap();
        await browserExpect(page.getByText(/This Cake can't transcribe speech/)).toBeVisible();
        expect(await microphones()).toBe(0);
      }),
    60_000,
  );
});

/** Playwright's WebKit is the closest engine to iOS Safari. It is a separate download. */
describe.skipIf(!existsSync(webkit.executablePath()))("dictation in Safari's engine", () => {
  const barOf = (page: Page) => page.getByRole("group", { name: "Dictation" });
  const safari = { microphone: "tone.wav", dictation: scriptedEngine, engine: "webkit" } as const;

  it(
    "keeps recording when an impatient second tap lands where the microphone was",
    () =>
      onPhone(safari, async ({ page }) => {
        const { x, y, width, height } = (await button(page, "Dictate").boundingBox())!;
        const tap = () => page.touchscreen.tap(x + width / 2, y + height / 2);
        await tap();
        await browserExpect(barOf(page)).toBeVisible();
        const under = await page.evaluate(
          ([left, top]) =>
            document.elementFromPoint(left!, top!)?.closest("button")?.getAttribute("aria-label"),
          [x + width / 2, y + height / 2],
        );
        expect(under).toBe("Add text to message");
        await tap();
        await browserExpect.poll(() => recordedSeconds(page)).toBeGreaterThanOrEqual(1);
        await page.screenshot({ path: `${shots}/webkit-recording.png` });
        await tap();
        await browserExpect(composerOf(page)).toHaveValue(/^Question heard\d+$/);
        expect(await heardPackets(page)).toBeGreaterThanOrEqual(50);
      }),
    60_000,
  );

  it(
    "records at once on a page that still waits for its first data",
    () =>
      onPhone(safari, async ({ page, network }) => {
        // Page files still load. Only what Cake says over the socket is stuck behind other data.
        network.conditions.silentDown = true;
        await page.reload();
        await browserExpect(button(page, "Dictate")).toBeVisible();
        await button(page, "Dictate").tap();
        await browserExpect.poll(() => recordedSeconds(page)).toBeGreaterThanOrEqual(1);
        network.conditions.silentDown = false;
        await button(page, "Add text to message").tap();
        await browserExpect(composerOf(page)).toHaveValue(/^Question heard\d+$/);
      }),
    60_000,
  );

  it(
    "says that the Mac does not answer, and still delivers the text once it does",
    () =>
      onPhone(safari, async ({ page, network }) => {
        await button(page, "Dictate").tap();
        await browserExpect.poll(() => recordedSeconds(page)).toBeGreaterThanOrEqual(1);
        // As behind megabytes of a long chat: the socket is open, and answers do not get through.
        network.conditions.silentDown = true;
        await browserExpect.poll(() => recordedSeconds(page)).toBeGreaterThanOrEqual(3);
        await button(page, "Transcribe and send").tap();
        await browserExpect(page.getByText("Transcribing…")).toBeVisible();
        await browserExpect(page.getByText("Waiting for your Mac…")).toBeVisible({
          timeout: 10_000,
        });
        await page.screenshot({ path: `${shots}/webkit-waiting-for-mac.png` });
        network.conditions.silentDown = false;
        await browserExpect(page.getByText(/Done heard\d+\./).last()).toBeVisible();
        await browserExpect(button(page, "Dictate")).toBeVisible();
      }),
    60_000,
  );

  it("says that the model loads while it does, and can be cancelled and started again", async () => {
    vi.stubEnv("CAKE_TEST_MODEL_LOAD_MS", "9000");
    await onPhone(safari, async ({ page }) => {
      await button(page, "Dictate").tap();
      await browserExpect.poll(() => recordedSeconds(page)).toBeGreaterThanOrEqual(1);
      await button(page, "Add text to message").tap();
      await browserExpect(page.getByText("Loading the speech model…")).toBeVisible({
        timeout: 8_000,
      });
      await page.screenshot({ path: `${shots}/webkit-loading-model.png` });
      await button(page, "Cancel dictation").tap();
      await button(page, "Dictate").tap();
      await browserExpect.poll(() => recordedSeconds(page)).toBeGreaterThanOrEqual(1);
      await button(page, "Add text to message").tap();
      await browserExpect(composerOf(page)).toHaveValue(/^Question heard\d+$/);
    });
  }, 60_000);

  it(
    "recovers when Safari never starts the audio or never finishes the compression",
    () =>
      onPhone(
        {
          ...safari,
          prepare: async (page) => {
            await page.addInitScript(() => {
              const { resume } = AudioContext.prototype;
              // Never answers. The sound still starts, unless the test holds it back.
              AudioContext.prototype.resume = function () {
                if (document.documentElement.dataset.testSilent) void this.suspend();
                else void resume.call(this);
                return new Promise(() => {});
              };
              AudioEncoder.prototype.flush = () => new Promise(() => {});
            });
          },
        },
        async ({ page }) => {
          await page.evaluate(() => (document.documentElement.dataset.testSilent = "true"));
          await button(page, "Dictate").tap();
          await browserExpect(barOf(page)).toHaveAttribute("data-phase", "starting");
          await pause(4_600);
          await browserExpect(barOf(page)).toHaveAttribute("data-phase", "starting", {
            timeout: 1,
          });
          await browserExpect(page.getByText(/The microphone didn't start/)).toBeVisible({
            timeout: 10_000,
          });
          await page.screenshot({ path: `${shots}/webkit-microphone-stuck.png` });
          await page.evaluate(() => delete document.documentElement.dataset.testSilent);
          await button(page, "Dictate").tap();
          await browserExpect.poll(() => recordedSeconds(page)).toBeGreaterThanOrEqual(1);
          await button(page, "Add text to message").tap();
          await browserExpect(composerOf(page)).toHaveValue(/^Question heard\d+$/);
        },
      ),
    60_000,
  );
});

const sentences = [
  "Please rename the settings page and move the export button to the top.",
  "The list of sessions should load faster when the connection is slow.",
  "I think the second column is too narrow for long project names.",
  "Check whether the backup finished before you delete the old files.",
  "After that, write a short summary of what changed and why.",
  "The weather was cold this morning, so we stayed inside and read.",
  "Add a test that opens the page twice and compares both results.",
  "Remember to update the documentation when the button moves.",
];
const words = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z ]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
/** Word errors divided by the words that were said. */
function wordErrorRate(said: string, heard: string) {
  const [expected, actual] = [words(said), words(heard)];
  let row = actual.map((_, index) => index + 1);
  row.unshift(0);
  for (const [line, word] of expected.entries()) {
    const next = [line + 1];
    for (const [column, other] of actual.entries())
      next.push(
        Math.min(next[column]! + 1, row[column + 1]! + 1, row[column]! + (word === other ? 0 : 1)),
      );
    row = next;
  }
  return row.at(-1)! / expected.length;
}

/** Speech of about the given length, as a WAV file and as the PCM that a desktop window sends. */
async function speak(name: string, seconds: number) {
  const said: string[] = [];
  // Samantha says one of these sentences in about three and a half seconds.
  while (said.length * 3.55 < seconds) said.push(sentences[said.length % sentences.length]!);
  const text = said.join(" ");
  const [aiff, path] = [join(root, `${name}.aiff`), join(root, `${name}.wav`)];
  await run("/usr/bin/say", ["-v", "Samantha", "-o", aiff, text]);
  await run("/usr/bin/afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", aiff, path]);
  const { stdout } = await run("/usr/bin/afinfo", ["-r", path]);
  return { text, seconds: Number(/estimated duration: ([\d.]+)/.exec(stdout)![1]) };
}

// The real browser compression, helper and model. Opt-in like dictation-native.test.ts.
describe.skipIf(!model || !helper)("dictation on a phone with the real speech engine", () => {
  const realEngine = () => {
    return makeDictationLive(join(root, "dictation"), true, helper!, {
      available: async () => true,
      encrypt: async (text) => Buffer.from(text),
      decrypt: async (data) => Buffer.from(data).toString(),
    });
  };
  beforeAll(async () => {
    await mkdir(join(root, "dictation"), { recursive: true });
    await writeFile(join(root, "dictation", "settings.json"), JSON.stringify({ modelPath: model }));
    // The first load of a helper copy can take a minute, because Core ML compiles the model for
    // this Mac. Later loads take less than a second, and these recordings measure those.
    const worker = new ParakeetWorker(helper!, model!, join(root, "dictation", "ctc"));
    await worker.prepare();
    worker.close();
  }, 180_000);

  it.each([30, 180])(
    "sends the words of a %i-second recording while desktop dictation is in use",
    async (length) => {
      const speech = await speak(`speech-${length}`, length);
      await onPhone(
        { microphone: `speech-${length}.wav`, dictation: realEngine },
        async ({ page, network, request }) => {
          const sizeOf = () => network.connections.reduce((sum, { bytesUp }) => sum + bytesUp, 0);
          // Bytes of an idle page, to tell them from the recording's.
          const idleFrom = sizeOf();
          await pause(5_000);
          const idlePerSecond = (sizeOf() - idleFrom) / 5;

          await button(page, "Dictate").tap();
          const startedAt = Date.now();
          const from = sizeOf();
          await browserExpect(page.getByRole("group", { name: "Dictation" })).toHaveAttribute(
            "data-phase",
            "recording",
          );
          // A desktop window dictates in the middle, from start to final text.
          const desktop = request(
            Effect.gen(function* () {
              const dictation = yield* Effect.serviceOption(Dictation);
              if (dictation._tag === "None") throw new Error("No desktop dictation");
              yield* dictation.value.prepare();
              yield* dictation.value.claim("desktop-window");
              const pcm = yield* Effect.promise(() => desktopPcm("Desktop words stay on the Mac."));
              const texts: string[] = [];
              for (let offset = 0; offset < pcm.length; offset += 51_200) {
                texts.push(
                  yield* dictation.value.transcribe({
                    utteranceId: "desktop",
                    pcm: pcm.subarray(offset, offset + 51_200).toString("base64"),
                    final: offset + 51_200 >= pcm.length,
                  }),
                );
                yield* Effect.sleep("800 millis");
              }
              const state = yield* dictation.value.observeState().pipe(Stream.runHead);
              return { text: texts.at(-1), state };
            }),
          );
          await pause(startedAt + speech.seconds * 1000 + 300 - Date.now());
          const seconds = await recordedSeconds(page);
          const sent = page.locator('[data-slot="message"]').filter({ hasText: "rename the" });
          const pressedAt = Date.now();
          await button(page, "Transcribe and send").tap();
          await browserExpect(sent.last()).toBeVisible({ timeout: 60_000 });
          const textMs = Date.now() - pressedAt;
          const bytes = sizeOf() - from - idlePerSecond * ((pressedAt - startedAt) / 1000);
          const heard = await sent.last().innerText();
          const errorRate = wordErrorRate(speech.text, heard.replace(/^You\n+/, ""));
          console.log(
            JSON.stringify({
              recordedSeconds: seconds,
              kilobytesPerMinute: Math.round((bytes / seconds) * 60) / 1000,
              textAfterSendMs: textMs,
              wordErrorRate: Math.round(errorRate * 1000) / 1000,
              idleBytesPerSecond: Math.round(idlePerSecond),
            }),
          );
          const { text, state } = await desktop;
          expect(text).toMatch(/desktop words stay on the mac/i);
          expect(state).toMatchObject({
            value: { captureOwner: "desktop-window", muted: false, status: "ready" },
          });
          expect(errorRate).toBeLessThan(0.08);
          expect((bytes / seconds) * 60).toBeLessThan(300_000);
        },
      );
    },
    420_000,
  );

  it.skipIf(!existsSync(webkit.executablePath()))(
    "writes what was said into the message in Safari's engine",
    async () => {
      const speech = await speak("speech-safari", 8);
      await onPhone(
        { microphone: "speech-safari.wav", dictation: realEngine, engine: "webkit" },
        async ({ page }) => {
          await button(page, "Dictate").tap();
          await browserExpect
            .poll(() => recordedSeconds(page), { timeout: 30_000 })
            .toBeGreaterThanOrEqual(Math.ceil(speech.seconds));
          const pressedAt = Date.now();
          await button(page, "Add text to message").tap();
          await browserExpect(composerOf(page)).not.toHaveValue("");
          const heard = await composerOf(page).inputValue();
          console.log(
            JSON.stringify({ engine: "webkit", textAfterDoneMs: Date.now() - pressedAt, heard }),
          );
          expect(wordErrorRate(speech.text, heard)).toBeLessThan(0.08);
          await page.screenshot({ path: `${shots}/webkit-real-model.png` });
        },
      );
    },
    120_000,
  );

  async function desktopPcm(text: string) {
    const [aiff, path] = [join(root, "desktop.aiff"), join(root, "desktop.raw.wav")];
    await run("/usr/bin/say", ["-v", "Daniel", "-o", aiff, text]);
    await run("/usr/bin/afconvert", ["-f", "WAVE", "-d", "LEF32@16000", "-c", "1", aiff, path]);
    const file = await readFile(path);
    return file.subarray(file.indexOf("data") + 8);
  }
});
