import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { devices, expect as browserExpect, webkit, type Page } from "@playwright/test";
import { Effect, Layer, Stream } from "effect";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { decodeArtifactLineageId } from "../../src/contracts/artifacts/artifact-lineage";
import { Dictation } from "../../src/services/dictation/Dictation";
import { makeDictationLive } from "../../src/services/dictation/DictationLive";
import { ParakeetWorker } from "../../src/services/dictation/local-parakeet";
import { ArtifactStorage } from "../../src/services/storage/ArtifactStorage";
import { compileInlineWidget } from "../../src/services/widgets/inline-widget-service";
import { WidgetBrowserOutputs } from "../../src/services/widgets/WidgetBrowserOutputs";
import { drawingState } from "../fixtures/drawing-state";
import { minutesWidget } from "../fixtures/minutes-widget";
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
const { defaultBrowserType: _safari, ...tablet } = devices["iPad Pro 11 landscape"];
/** A directory with @excalidraw/excalidraw@0.18.1 installed, as Cake's widget-packages has it. */
const widgetPackages = process.env.CAKE_TEST_WIDGET_PACKAGES;
const shots = ".visual-captures/phone-dictation";
// test-time: measurement — Model audio duration and network dropouts against WebKit's real capture clock.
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
// The slow model helper must not delay the next test's recordings.
afterEach(() => void vi.unstubAllEnvs());

/** WebKit cannot play a file as the microphone, so the page does. Everything after it is real. */
const playAsMicrophone = async (page: Page, path: string) => {
  const file = (await readFile(path)).toString("base64");
  await page.addInitScript((sound) => {
    if (window !== window.top) return;
    // Decode once before capture, not at the start of each resumed recording.
    const bytes = Uint8Array.from(atob(sound), (character) => character.charCodeAt(0));
    const decoded = new OfflineAudioContext(1, 1, 48_000).decodeAudioData(bytes.buffer);
    // WebKit can recreate `navigator.mediaDevices` and forget what was set on it.
    MediaDevices.prototype.getUserMedia = async () => {
      const context = new AudioContext();
      const source = new AudioBufferSourceNode(context, { buffer: await decoded });
      const output = context.createMediaStreamDestination();
      source.connect(output);
      Object.assign(window, { testTrack: output.stream.getAudioTracks()[0] });
      source.start();
      const starts = JSON.parse(document.documentElement.dataset.testSoundStarts ?? "[]");
      document.documentElement.dataset.testSoundStarts = JSON.stringify([
        ...starts,
        performance.timeOrigin + performance.now(),
      ]);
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
    readonly device?: typeof phone;
    readonly earlierAnswer?: (turn: number) => string;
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
        ...(setup.earlierAnswer ? { earlierAnswer: setup.earlierAnswer } : null),
      });
      yield* Effect.promise(async () => {
        const page = await cake.open(setup.device ?? phone, async (opened) => {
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

type Cake = Parameters<Parameters<typeof onPhone>[1]>[0];
const widgetId = "drawing";
/** The last answer in the chat shows the widget. */
const showsWidget = (turn: number) =>
  turn === 299 ? `![Live](cake://artifact/${widgetId})` : `Earlier answer ${turn}`;
/** Publishes a widget as an agent does, and shows it in the chat. */
async function showWidget(
  { page, request, projectChatId, project }: Cake,
  widget: {
    language: "html" | "react";
    source: string;
    packageDirectory?: string;
    state?: typeof drawingState;
  },
) {
  const { language, source } = widget;
  const compiled = await compileInlineWidget(language, source, "artifact", {
    packageDirectory: widget.packageDirectory,
  });
  const lineageId = decodeArtifactLineageId(widgetId);
  await request(
    Effect.gen(function* () {
      const browser = yield* Effect.flatMap(WidgetBrowserOutputs, (outputs) =>
        outputs.retain(compiled),
      );
      yield* Effect.flatMap(ArtifactStorage, (storage) =>
        storage.publishWithLink(
          {
            lineageId,
            expectedLatestRevision: 0,
            workingDirectory: project,
            snapshot: {
              protocol: "cake.artifact/v1",
              id: widgetId,
              sessionId: projectChatId,
              revision: 1,
              kind: "widget",
              title: "Board",
              payload: {
                language,
                source,
                browser,
                brief: "Fixture",
                generationSessionId: "generated",
              },
              fallback: { markdown: "Board" },
              interaction: { mode: "present" },
            },
          },
          {
            lineageId,
            target: { type: "session", sessionId: projectChatId },
            selection: { mode: "follow-latest" },
            createdAt: new Date(0).toISOString(),
          },
        ),
      );
      const { state } = widget;
      if (state)
        yield* Effect.flatMap(ArtifactStorage, (storage) =>
          storage.replaceState({ lineageId, expectedVersion: 0, value: state }),
        );
    }),
  );
  await page.goto(new URL(`/project-chat/${projectChatId.split(":")[1]}`, page.url()).href);
  return page.locator('iframe[title="Board"]').last().contentFrame();
}
/** Opens it over the whole screen of the tablet. */
async function openWidget(cake: Cake, widget: Parameters<typeof showWidget>[1]) {
  const frame = await showWidget(cake, widget);
  await button(cake.page, "View Board fullscreen").last().tap();
  return frame;
}
const readDrawingTemplate = () =>
  readFile(resolve(".agents/skills/excalidraw-artifacts/assets/editor.tsx"), "utf8");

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
          const disconnectedAt = await recordedSeconds(page);
          await browserExpect
            .poll(() => recordedSeconds(page), { timeout: 10_000 })
            .toBeGreaterThanOrEqual(disconnectedAt + 3);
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

  it("does not open the microphone when Cake has no speech engine", async () => {
    // Before the availability report arrives the page intentionally starts recording right away.
    let received = false;
    await onPhone(
      {
        microphone: "tone.wav",
        prepare: async (page) => {
          page.on("websocket", (socket) =>
            socket.on("framereceived", ({ payload }) => {
              if (payload.toString().includes("This Cake can't transcribe speech")) received = true;
            }),
          );
        },
      },
      async ({ page, microphones }) => {
        await browserExpect.poll(() => received).toBe(true);
        await button(page, "Dictate").tap();
        await browserExpect(page.getByText(/This Cake can't transcribe speech/)).toBeVisible();
        expect(await microphones()).toBe(0);
      },
    );
  }, 60_000);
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
    "gives a widget on a tablet its words with times, across a pause and a lost microphone",
    () =>
      onPhone({ ...safari, device: tablet, earlierAnswer: showsWidget }, async (cake) => {
        const { page, model: chat } = cake;
        const frame = await openWidget(cake, { language: "html", source: minutesWidget });
        const elapsed = async () =>
          frame.locator("body").evaluate(() => Reflect.get(globalThis, "cake").dictation.timeAt());
        const spoken = () =>
          frame
            .locator("body")
            .evaluate(() => Reflect.get(globalThis, "cake").dictation.getSnapshot());
        await expect(
          frame.locator("body").evaluate(() => Reflect.get(globalThis, "cake").dictation.start()),
        ).rejects.toThrow("only right after the user clicks");
        await button(page, "Take minutes").tap();
        await browserExpect(button(page, "Stop recording in Board")).toBeVisible();
        await browserExpect.poll(elapsed).toBeGreaterThan(1_400);
        await button(page, "Mark this moment").tap();
        await page.screenshot({ path: `${shots}/webkit-tablet-widget.png` });
        await button(page, "Pause").tap();
        await browserExpect.poll(spoken).toMatchObject({ phase: "paused" });
        const pausedAt = await elapsed();
        // test-time: measurement — Verify that a real two-second pause adds no recording time.
        await pause(2_000);
        expect(await elapsed()).toBe(pausedAt);
        await button(page, "Resume").tap();
        await browserExpect.poll(elapsed).toBeGreaterThan(3_400);

        // iOS mutes the microphone of a page behind another app.
        await page.evaluate(() => {
          const { testTrack } = window as unknown as { testTrack: MediaStreamTrack };
          testTrack.dispatchEvent(new Event("mute"));
        });
        await browserExpect(page.getByText("Recording in Board paused")).toBeVisible();
        await page.screenshot({ path: `${shots}/webkit-tablet-widget-interrupted.png` });
        expect(await spoken()).toMatchObject({
          phase: "paused",
          error: expect.stringContaining("took the microphone"),
        });
        await button(page, "Resume").tap();
        const before = await elapsed();
        await browserExpect.poll(elapsed).toBeGreaterThan(before + 1_400);
        await button(page, "Mark this moment").tap();
        // The scripted engine says a word only for a whole second.
        const markedAt = await elapsed();
        await browserExpect.poll(elapsed).toBeGreaterThan(markedAt + 1_200);
        await button(page, "Send minutes").tap();
        await browserExpect(page.getByText("Sent to “", { exact: false })).toBeVisible();
        const sent = /s0 s1 [^|]*\| (\d+):(\w+), (\d+):(\w+)/.exec(chat.requests.at(-1)!)!;
        // Each second of sound is a word, so a mark must be on the word of its own second.
        for (const [time, word] of [sent.slice(1, 3), sent.slice(3, 5)])
          expect(Math.abs(Number(time) / 1_000 - (Number(word!.slice(1)) + 0.5))).toBeLessThan(1.2);
      }),
    90_000,
  );

  it.skipIf(!widgetPackages).each([
    ["tablet", tablet],
    ["phone", phone],
  ])(
    "starts Talk & Draw in full screen with one tap on the drawing in the chat of a %s",
    (name, device) =>
      onPhone({ ...safari, device, earlierAnswer: showsWidget }, async (cake) => {
        const { page } = cake;
        const place = "api.current = next;";
        const template = await readDrawingTemplate();
        expect(template.split(place)).toHaveLength(2);
        const frame = await showWidget(cake, {
          language: "react",
          source: template.replace(place, `${place} Reflect.set(globalThis, "testDrawing", next);`),
          packageDirectory: widgetPackages!,
          state: drawingState,
        });
        await browserExpect(frame.locator(".excalidraw canvas").first()).toBeVisible({
          timeout: 20_000,
        });
        const shown = () =>
          frame.locator("body").evaluate((body) => {
            const drawing = Reflect.get(globalThis, "testDrawing");
            const { scrollX, scrollY, zoom } = drawing.getAppState();
            const names = drawing.getSceneElements().map(({ id }: { id: string }) => id);
            return { scrollX, scrollY, zoom: zoom.value, names, kept: body.dataset.kept };
          });
        await browserExpect.poll(async () => (await shown()).names.length).toBe(8);
        await button(page, "Talk & Draw").last().scrollIntoViewIfNeeded();
        await browserExpect(button(page, "Talk & Draw").last()).toBeInViewport({ ratio: 0.99 });
        await page.screenshot({ path: `${shots}/webkit-${name}-drawing-in-chat.png` });

        await frame.locator("body").evaluate((body) => {
          body.dataset.kept = "the same document";
          const drawing = Reflect.get(globalThis, "testDrawing");
          const elements = drawing.getSceneElements();
          drawing.updateScene({
            elements: [...elements, { ...elements[0], id: "unsaved", x: 40, y: 240 }],
            appState: { scrollX: 35, scrollY: 60, zoom: { value: 0.6 } },
          });
        });
        const before = await shown();
        expect(before).toMatchObject({ scrollX: 35, scrollY: 60, zoom: 0.6 });
        await button(page, "Talk & Draw").last().tap();
        await browserExpect(
          page
            .getByRole("dialog", { name: "Board" })
            .getByRole("button", { name: "Stop recording in Board" }),
        ).toBeVisible();
        await browserExpect(frame.getByRole("toolbar", { name: "Mark tools" })).toBeVisible();
        expect(await shown()).toEqual(before);
        for (const label of ["Send", "Stop recording in Board"])
          await page
            .getByRole("dialog", { name: "Board" })
            .getByRole("button", { name: label, exact: true })
            .click({ trial: true });
        await page.screenshot({ path: `${shots}/webkit-${name}-drawing-recording.png` });

        if (name === "phone") {
          await button(page, "More actions of Board").tap();
          await page.getByRole("menuitem", { name: "Cancel" }).tap();
        } else await button(page, "Cancel").tap();
        await browserExpect(button(page, "Talk & Draw")).toBeInViewport({ ratio: 0.99 });
        await page.screenshot({ path: `${shots}/webkit-${name}-drawing-fullscreen.png` });
        await button(page, "Exit fullscreen Board").tap();
        expect(await shown()).toEqual(before);
      }),
    90_000,
  );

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
                if (document.documentElement.dataset.testSilent) {
                  void this.suspend();
                  document.documentElement.dataset.testResume = "pending";
                } else void resume.call(this);
                return new Promise(() => {});
              };
              AudioEncoder.prototype.flush = () => new Promise(() => {});
            });
          },
        },
        async ({ page }) => {
          const start = new Date();
          await page.clock.install({ time: start });
          await page.clock.pauseAt(new Date(start.getTime() + 1_000));
          await page.evaluate(() => (document.documentElement.dataset.testSilent = "true"));
          await button(page, "Dictate").tap();
          await browserExpect(barOf(page)).toHaveAttribute("data-phase", "starting");
          await browserExpect(page.locator("html")).toHaveAttribute("data-test-resume", "pending");
          await page.clock.fastForward(4_600);
          await browserExpect(barOf(page)).toHaveAttribute("data-phase", "starting", {
            timeout: 1,
          });
          await page.clock.fastForward(400);
          await browserExpect(page.getByText(/The microphone didn't start/)).toBeVisible({
            timeout: 10_000,
          });
          await page.screenshot({ path: `${shots}/webkit-microphone-stuck.png` });
          await page.clock.resume();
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
          // test-time: measurement — Sample five seconds of idle WebKit traffic to subtract from the capture.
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
                // test-time: measurement — Pace traffic during a real speech capture throughput measurement.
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
          // test-time: measurement — Measure end-to-end WebKit transcription latency after Done.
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

  it.skipIf(!existsSync(webkit.executablePath()) || !widgetPackages)(
    "matches words to strokes in Talk & Draw on a tablet, before and after a pause",
    async () => {
      const [aiff, spoken] = [join(root, "draw.aiff"), join(root, "draw-voice.wav")];
      await run("/usr/bin/say", [
        "-v",
        "Samantha",
        "-o",
        aiff,
        "Move this [[slnc 2500]] over here.",
      ]);
      await run("/usr/bin/afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", aiff, spoken]);
      const file = await readFile(spoken);
      const pcm = file.subarray(file.indexOf("data") + 8);
      const samples = new Int16Array(
        pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + (pcm.length & ~1)),
      );
      const lead = 1_500;
      await writeFile(
        join(root, "draw.wav"),
        wav(
          Int16Array.from(
            { length: lead * 16 + samples.length + 16_000 },
            (_, i) => samples[i - lead * 16] ?? 0,
          ),
        ),
      );
      /** When each half of the sentence becomes audible, from the start of the sound. */
      const loud = Array.from(samples, (sample) => Math.abs(sample) > 600);
      const first = loud.indexOf(true);
      const quiet = loud.findIndex(
        (_, i) => i > first && !loud.slice(i, i + 16_000).includes(true),
      );
      const second = loud.indexOf(true, quiet);
      const onset = { move: lead + first / 16, over: lead + second / 16 };
      await onPhone(
        {
          microphone: "draw.wav",
          dictation: realEngine,
          engine: "webkit",
          device: tablet,
          earlierAnswer: showsWidget,
        },
        async (cake) => {
          const { page, model: chat } = cake;
          const source = await readDrawingTemplate();
          const frame = await openWidget(cake, {
            language: "react",
            source,
            packageDirectory: widgetPackages!,
          });
          await browserExpect(frame.locator(".excalidraw canvas").first()).toBeVisible();
          const body = frame.locator("body");
          await body.evaluate(() => {
            const { dictation } = Reflect.get(globalThis, "cake");
            dictation.subscribe(() => {
              const { words } = dictation.getSnapshot();
              if (words.length) document.body.dataset.words = JSON.stringify(words);
            });
          });
          const sounds = async (): Promise<number[]> =>
            JSON.parse((await page.locator("html").getAttribute("data-test-sound-starts")) ?? "[]");
          /** The recording's time at a moment of the page. */
          const recordingTime = async (at: number) =>
            body.evaluate((_, moment) => {
              const { dictation } = Reflect.get(globalThis, "cake");
              return dictation.timeAt(moment - performance.timeOrigin);
            }, at);
          const strokeAt = async (moment: number, y: number) => {
            await pause(Math.max(0, moment - Date.now()));
            const area = (await frame.getByLabel(/^Temporary marks/).boundingBox())!;
            await page.mouse.move(area.x + 300, area.y + y);
            await page.mouse.down();
            for (let step = 1; step <= 8; step++)
              await page.mouse.move(area.x + 300 + step * 12, area.y + y + (step % 2) * 12);
            await page.mouse.up();
          };
          const expected: { word: RegExp; at: number }[] = [];
          await button(page, "Talk & Draw").tap();
          for (const [round, y] of [250, 450].entries()) {
            if (round) await button(page, "Resume").tap();
            await browserExpect.poll(async () => (await sounds()).length).toBe(round + 1);
            const started = (await sounds())[round]!;
            await strokeAt(started + onset.move + 500, y);
            await strokeAt(started + onset.over + 500, y + 80);
            expected.push(
              { word: /^move/i, at: await recordingTime(started + onset.move) },
              { word: /^over/i, at: await recordingTime(started + onset.over) },
            );
            // test-time: measurement — Record the rest of the real speech after the last stroke.
            await pause(1_200);
            if (round === 0) {
              await page.screenshot({ path: `${shots}/webkit-talk-and-draw.png` });
              await button(page, "Pause").tap();
              // test-time: measurement — A real pause must not shift the next round's word times.
              await pause(3_000);
            }
          }
          await button(page, "Send").last().tap();
          await browserExpect(page.getByText("Sent to “", { exact: false })).toBeVisible({
            timeout: 30_000,
          });
          const words: { text: string; startMs: number }[] = JSON.parse(
            (await body.getAttribute("data-words"))!,
          );
          const errors = expected.map(({ word, at }, index) => {
            const found = words.filter(({ text }) => word.test(text))[Math.floor(index / 2)]!;
            return Math.round(found.startMs - at);
          });
          const request = chat.requests.findLast((body) => body.includes("From the widget"))!;
          const narration = request
            .slice(request.lastIndexOf("From the widget"))
            .split("Marks, in scene coordinates")[0]!;
          console.log(JSON.stringify({ wordStartErrorsMs: errors, narration }));
          for (const error of errors) expect(Math.abs(error)).toBeLessThan(500);
          expect(narration).toMatch(
            /Move \[1\] this\W+n?over \[2\] here\W+n?Move \[3\] this\W+n?over \[4\] here/i,
          );
        },
      );
    },
    180_000,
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
            // test-time: measurement — Report native speech recognition wall time in the WebKit benchmark.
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
