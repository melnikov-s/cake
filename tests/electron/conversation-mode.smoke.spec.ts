import { chmod, cp, mkdir, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import phononManifest from "../../src/services/speech/phonon-manifest.json" with { type: "json" };
import pocketManifest from "../../src/services/speech/pocket-tts-manifest.json" with { type: "json" };
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import {
  emitInvalidSpeechPcm,
  emitSpeechPcm,
  installSpeechHttpFixture,
  speechHttpRequests,
} from "./main-harness";
import { windowState } from "../fixtures/window-state";
import { openSession, openSettings } from "./fixtures/workspace-navigation";
import { defaultCakePrompts } from "../../src/contracts/application/cake-prompt-defaults";
import { withSystemClipboard } from "./clipboard-harness";

const repositoryRoot = resolve(import.meta.dirname, "../..");
// Identify cleanup requests by the shipped default prompt, not a copy of its wording.
const dictationCleanupMarker = defaultCakePrompts().dictationCleanup.split("\n")[0]!;
async function launch({
  reasoning = false,
  recognizeSpeech = false,
  detectionProbability = 0.9,
  recognitionTexts = [],
  secondSession = false,
  foreground = false,
  localInstalled = false,
  nativeSpeech,
  postProcessedText,
  holdFirstRecognition = false,
}: {
  reasoning?: boolean;
  recognizeSpeech?: boolean;
  detectionProbability?: number;
  recognitionTexts?: string[];
  secondSession?: boolean;
  foreground?: boolean;
  localInstalled?: boolean;
  /** The real speech helper, and an installed Pocket TTS `model` to start with. */
  nativeSpeech?: { helper: string; pocketTts: string };
  postProcessedText?: string;
  holdFirstRecognition?: boolean;
} = {}) {
  const directory = await mkdtemp(join(tmpdir(), "cake-conversation-"));
  const userData = join(directory, "user-data"),
    project = join(directory, "project"),
    cakeHome = join(directory, "cake-home");
  const sessionId = "conversation-session",
    timestamp = new Date(0).toISOString();
  const sessions = cakeWorkspaceSessionDirectory(project, join(cakeHome, "pi", "sessions"));
  const model = join(userData, "dictation", "model");
  await Promise.all([
    mkdir(sessions, { recursive: true }),
    mkdir(model, { recursive: true }),
    mkdir(join(cakeHome, "state"), { recursive: true }),
  ]);
  const responses: ServerResponse[] = [];
  const utilityRequests: string[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = Buffer.concat(chunks).toString("utf8");
    if (postProcessedText !== undefined && body.includes(dictationCleanupMarker)) {
      utilityRequests.push(body);
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        `data: ${JSON.stringify({ id: "utility", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta: { content: JSON.stringify({ text: postProcessedText }) }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
      );
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.flushHeaders();
    responses.push(response);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as AddressInfo).port;
  await writeFile(
    join(cakeHome, "pi", "models.json"),
    JSON.stringify({
      providers: {
        fixture: {
          name: "Fixture",
          baseUrl: `http://127.0.0.1:${port}/v1`,
          apiKey: "fixture",
          api: "openai-completions",
          models: [
            {
              id: "fixture",
              name: "Fixture",
              reasoning,
              input: ["text"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 4096,
              maxTokens: 1024,
            },
          ],
        },
      },
    }),
  );
  await writeFile(
    join(userData, "dictation", "settings.json"),
    JSON.stringify({ modelPath: model }),
  );
  const helper = join(directory, "dictation");
  const modelStarts = join(directory, "model-starts.jsonl");
  await writeFile(modelStarts, "");
  const recognitionGate = join(directory, "release-recognition");
  const recognitionRequests = join(directory, "recognition-requests.jsonl");
  const detectionRequests = join(directory, "detection-requests.jsonl");
  await writeFile(recognitionRequests, "");
  await writeFile(detectionRequests, "");
  await writeFile(
    helper,
    `#!${process.execPath}
const readline = require('node:readline');
const fs = require('node:fs');
const texts = ${JSON.stringify(recognitionTexts)};
const utterances = new Map();
const recognition = new Map();
const speaking = new Map();
let heldRecognition = false;
fs.appendFileSync(${JSON.stringify(modelStarts)}, JSON.stringify({ pid: process.pid }) + '\\n');
process.stdout.write(JSON.stringify({ready:true})+'\\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line);
  if (request.operation === 'detectSpeech') {
    const pcm = Buffer.from(request.pcm, 'base64'); let voiced = 0;
    for (let offset = 0; offset < pcm.length; offset += 4) if (Math.abs(pcm.readFloatLE(offset)) >= 0.015) voiced++;
    const probability = voiced > pcm.length / 8 ? ${JSON.stringify(detectionProbability)} : 0.01;
    const thresholds = request.thresholds ?? { start: 0.6, continuation: 0.4 };
    const speech = probability >= (speaking.get(request.captureId) ? thresholds.continuation : thresholds.start);
    speaking.set(request.captureId, speech);
    fs.appendFileSync(${JSON.stringify(detectionRequests)}, JSON.stringify({thresholds: request.thresholds, speech}) + '\\n');
    process.stdout.write(JSON.stringify({ speech }) + '\\n');
    return;
  }
  fs.appendFileSync(${JSON.stringify(recognitionRequests)}, JSON.stringify({utteranceId: request.utteranceId, final: request.final, settings: request.settings}) + '\\n');
  if (!utterances.has(request.utteranceId)) {
    utterances.set(request.utteranceId, utterances.size);
    recognition.set(request.utteranceId, { samples: 0, accepted: false });
  }
  const pcm = Buffer.from(request.pcm, 'base64'); let voiced = 0;
  for (let offset = 0; offset < pcm.length; offset += 4) if (Math.abs(pcm.readFloatLE(offset)) >= 0.015) voiced++;
  const state = recognition.get(request.utteranceId);
  const threshold = state.accepted ? request.settings?.thresholds.continuation ?? 0.4 : request.settings?.thresholds.start ?? 0.6;
  if (voiced && ${JSON.stringify(detectionProbability)} >= threshold) {
    state.samples += voiced;
    if (state.samples >= (request.settings?.minimumSpeechMs ?? 200) * 16) state.accepted = true;
  } else if (!state.accepted) state.samples = 0;
  const index = utterances.get(request.utteranceId);
  const text = state.accepted ? texts[index] ?? (${recognizeSpeech} && request.final ? 'Spoken request ' + (index + 1) : '') : '';
  const reply = () => process.stdout.write(JSON.stringify({text})+'\\n');
  if (${holdFirstRecognition} && !heldRecognition) {
    heldRecognition = true;
    const watcher = fs.watch(${JSON.stringify(directory)}, () => {
      if (fs.existsSync(${JSON.stringify(recognitionGate)})) {
        watcher.close();
        reply();
      }
    });
  } else reply();
});
`,
  );
  await chmod(helper, 0o755);
  // Fake only the external native inference/model assets, keeping real installation
  // inspection, provider selection, RPC, Store, Chat, capture and playback.
  const speechHelper = join(directory, "cake-speech");
  const localRequests = join(directory, "local-requests.jsonl");
  await writeFile(localRequests, "");
  await writeFile(
    speechHelper,
    `#!${process.execPath}
const readline = require('node:readline');
const fs = require('node:fs');
process.stdout.write(JSON.stringify({ ready: true }) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line);
  fs.appendFileSync(${JSON.stringify(localRequests)}, JSON.stringify(request) + '\\n');
  process.stdout.write(JSON.stringify({ pcm: Buffer.alloc(4800).toString('base64') }) + '\\n');
  process.stdout.write(JSON.stringify({ done: true }) + '\\n');
});
`,
  );
  await chmod(speechHelper, 0o755);
  await writeFile(join(directory, "phonon-manifest.json"), JSON.stringify(phononManifest));
  await writeFile(join(directory, "pocket-tts-manifest.json"), JSON.stringify(pocketManifest));
  if (nativeSpeech) {
    await cp(nativeSpeech.helper, speechHelper);
    await cp(nativeSpeech.pocketTts, join(userData, "speech-output", "pocket-tts", "model"), {
      recursive: true,
    });
  }
  if (localInstalled) {
    const localModel = join(userData, "speech-output", "phonon", "model");
    for (const file of phononManifest.files) {
      const path = join(localModel, phononManifest.modelDirectory, file.path);
      await mkdir(dirname(path), { recursive: true });
      const handle = await open(path, "w");
      await handle.truncate(file.bytes);
      await handle.close();
    }
    await writeFile(
      join(localModel, "installation.sha256"),
      createHash("sha256").update(JSON.stringify(phononManifest)).digest("hex"),
    );
  }
  // Silence keeps the real worklet/capture path active without artificially barging into output.
  const wav = Buffer.alloc(44 + 16000 * 2 * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  const wavPath = join(directory, "silence.wav");
  await writeFile(wavPath, wav);
  await writeFile(
    join(userData, "window-state.json"),
    windowState({ project, sessionId, theme: "dark" }),
  );
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      schemaVersion: 1,
      projects: [{ path: project, name: "Project", addedAt: timestamp, lastOpenedAt: timestamp }],
      ...(postProcessedText !== undefined
        ? { utilityModel: { provider: "fixture", modelId: "fixture", thinkingLevel: "off" } }
        : {}),
    }),
  );
  await writeFile(
    join(sessions, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
    [
      { type: "session", version: 3, id: sessionId, timestamp, cwd: project },
      {
        type: "model_change",
        id: "model",
        parentId: null,
        timestamp,
        provider: "fixture",
        modelId: "fixture",
      },
      {
        type: "message",
        id: "history",
        parentId: "model",
        timestamp,
        message: { role: "user", content: "Fixture history", timestamp: 0 },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n") + "\n",
  );
  if (secondSession)
    await writeFile(
      join(sessions, "1970-01-01T00-00-00-000Z_second-session.jsonl"),
      [
        { type: "session", version: 3, id: "second-session", timestamp, cwd: project },
        {
          type: "model_change",
          id: "model",
          parentId: null,
          timestamp,
          provider: "fixture",
          modelId: "fixture",
        },
        {
          type: "message",
          id: "history",
          parentId: "model",
          timestamp,
          message: { role: "user", content: "Second session", timestamp: 0 },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n") + "\n",
    );
  const application = await electron.launch({
    foreground,
    args: [
      repositoryRoot,
      "--use-fake-ui-for-media-stream",
      "--use-fake-device-for-media-stream",
      `--use-file-for-fake-audio-capture=${wavPath}`,
    ],
    cwd: repositoryRoot,
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_SMOKE_DICTATION_HELPER: helper,
      CAKE_ELECTRON_USER_DATA: userData,
      CAKE_HOME: cakeHome,
      PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  const page = await application.firstWindow();
  // Launch starts in global Cake Chat; open the seeded Session explicitly.
  await openSession(page, "Fixture history");
  await expect(
    page
      .getByRole("navigation", { name: "Conversation identity" })
      .getByRole("button", { name: "Fixture history", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Enter conversation mode" })).toBeVisible({
    timeout: 20000,
  });
  await expect
    .poll(() =>
      application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((window) => !window.isVisible() && !window.isFocused()),
      ),
    )
    .toBe(true);
  await installSpeechHttpFixture(application);
  await page.evaluate(() => {
    const tracks: MediaStreamTrack[] = [];
    const contexts: AudioContext[] = [];
    const resume = AudioContext.prototype.resume;
    AudioContext.prototype.resume = function () {
      if (!contexts.includes(this)) contexts.push(this);
      return resume.call(this);
    };
    const nodes: AudioBufferSourceNode[] = [];
    const endedNodes: AudioBufferSourceNode[] = [];
    const processors: AudioWorkletNode[] = [];
    const WorkletNode = AudioWorkletNode;
    globalThis.AudioWorkletNode = class extends WorkletNode {
      constructor(context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
        super(context, name, options);
        processors.push(this);
      }
    };
    const getUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      const stream = await getUserMedia(constraints);
      tracks.push(...stream.getTracks());
      return stream;
    };
    const create = AudioContext.prototype.createBufferSource;
    AudioContext.prototype.createBufferSource = function () {
      const node = create.call(this);
      nodes.push(node);
      node.addEventListener("ended", () => endedNodes.push(node), { once: true });
      return node;
    };
    Object.assign(globalThis, {
      conversationAudioFixture: { tracks, contexts, nodes, endedNodes, processors },
    });
  });
  const configure = async (processingMode: "raw" | "utility" = "raw") => {
    await expect(async () => {
      const section = page.getByRole("button", { name: /Voice & Dictation/ });
      if (!(await section.isVisible())) await openSettings(page);
      await section.click({ timeout: 1000 });
      await expect(page.getByLabel("ElevenLabs API key")).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 10_000 });
    const key = page.getByLabel("ElevenLabs API key");
    await key.fill("fixture-private-key");
    await page.getByRole("button", { name: "Save key", exact: true }).click();
    await expect(key).toHaveValue("");
    await page.getByRole("button", { name: "Refresh voices" }).click();
    await expect(
      page.getByLabel("Voice", { exact: true }).locator("option", { hasText: "Fixture voice" }),
    ).toHaveCount(1);
    await page.getByLabel("Voice", { exact: true }).selectOption("fixture-voice");
    await expect(page.getByLabel("Voice", { exact: true })).toHaveValue("fixture-voice");
    await page.getByLabel("Text processing", { exact: true }).selectOption(processingMode);
    if (processingMode === "utility") {
      // Short fixture transcripts clean up only below the minimum-length gate (94aea93e).
      const minimum = page.getByRole("spinbutton", {
        name: "Minimum characters for speech cleanup",
      });
      await minimum.fill("0");
      await expect(minimum).toHaveValue("0");
    }
    await page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await openSession(page, "Fixture history");
  };
  return {
    application,
    page,
    responses,
    utilityRequests,
    configure,
    userData,
    localRequests,
    modelStarts,
    recognitionRequests,
    detectionRequests,
    async releaseRecognition() {
      await writeFile(recognitionGate, "release");
    },
    async frames(chunks: [number, number][]) {
      await page.evaluate((chunks) => {
        const fixture = Reflect.get(globalThis, "conversationAudioFixture") as {
          processors: AudioWorkletNode[];
        };
        const processor = fixture.processors.at(-1)!;
        for (const [value, count] of chunks)
          for (let i = 0; i < count; i++)
            processor.port.dispatchEvent(
              new MessageEvent("message", { data: new Float32Array(1600).fill(value) }),
            );
      }, chunks);
    },
    sendText(text: string, finish = false) {
      const response = responses.at(-1);
      if (!response) throw new Error("No Pi request opened");
      response.write(
        `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta: { content: text }, finish_reason: finish ? "stop" : null }] })}\n\n`,
      );
      if (finish) {
        response.write("data: [DONE]\n\n");
        response.end();
      }
    },
    async close() {
      try {
        if (!foreground)
          await expect
            .poll(() =>
              application.evaluate(({ BrowserWindow }) =>
                BrowserWindow.getAllWindows().every(
                  (window) => !window.isVisible() && !window.isFocused(),
                ),
              ),
            )
            .toBe(true);
      } finally {
        for (const response of responses) response.destroy();
        await application.close();
        await new Promise<void>((done) => server.close(() => done()));
        await rm(directory, { recursive: true, force: true });
      }
    },
  };
}
test.beforeEach(() => {
  test.skip(
    process.platform !== "darwin" || process.arch !== "arm64",
    "Native Parakeet requires Apple Silicon/macOS 14+",
  );
  test.setTimeout(60000);
});

test("speech input sliders support keyboard input, scope labels, persistence and native detection", async () => {
  const f = await launch({ recognitionTexts: ["Recognized speech"] });
  try {
    await f.configure();
    await openSettings(f.page);
    await f.page.getByRole("button", { name: /Voice & Dictation/ }).click();
    await f.page.getByRole("button", { name: "Advanced speech input" }).click();
    const sensitivity = f.page.getByRole("slider", { name: "Speech detection sensitivity" });
    await sensitivity.focus();
    await sensitivity.press("End");
    await expect(sensitivity).toBeFocused();
    await expect(sensitivity).toHaveValue("0.95");
    await sensitivity.press("ArrowLeft");
    await sensitivity.press("ArrowLeft");
    await expect(sensitivity).toHaveValue("0.85");
    await expect(sensitivity).toHaveAttribute("aria-valuetext", "85%");
    await expect(sensitivity).toHaveAccessibleDescription(/Dictation and voice mode/);
    await expect(
      f.page.getByRole("slider", { name: "Maximum utterance length" }),
    ).toHaveAccessibleDescription(/Dictation and voice mode/);
    await expect(
      f.page.getByRole("slider", { name: "Pause before automatic send" }),
    ).toHaveAccessibleDescription(/Voice mode only/);
    await expect(
      f.page.getByRole("switch", { name: "Allow short interruption commands" }),
    ).toHaveAccessibleDescription(/Voice mode only/);
    const continuation = f.page.getByRole("slider", { name: "Speech continuation threshold" });
    await continuation.press("ArrowRight");
    await continuation.press("ArrowRight");
    await expect(continuation).toHaveValue("0.5");
    await f.page.getByRole("slider", { name: "Pause before automatic send" }).press("Home");
    const countdown = f.page.getByRole("slider", { name: "Countdown display delay" });
    await expect(countdown).toHaveValue("0.75");
    await countdown.press("Home");
    await countdown.press("ArrowRight");
    await f.page.getByRole("slider", { name: "Minimum speech duration" }).press("End");
    await f.page.getByRole("slider", { name: "Audio lookback" }).press("Home");
    await f.page.getByRole("slider", { name: "Maximum utterance length" }).press("Home");
    await f.page.getByRole("slider", { name: "Words required to interrupt" }).press("End");
    await f.page.getByRole("slider", { name: "Interruption recognition window" }).press("Home");
    await f.page.getByRole("switch", { name: "Allow short interruption commands" }).click();
    await expect
      .poll(async () => {
        const document = JSON.parse(await readFile(join(f.userData, "window-state.json"), "utf8"));
        return document.data?.children?.speechInputSettingsStore?.state?.preferences;
      })
      .toEqual({
        speechStartThreshold: 0.85,
        speechContinueThreshold: 0.5,
        minimumSpeechMs: 1000,
        prerollMs: 0,
        sendPauseSeconds: 1,
        countdownDelaySeconds: 0.25,
        dictationVoiceSend: false,
        dictationSendPhrase: "send it",
        // Whole-utterance discard filters persist with speech input (6b950882).
        dictationDiscardFilters: [],
        dictationVoiceIds: null,
        maximumUtteranceSeconds: 5,
        interruptionWords: 10,
        interruptionWindowMs: 500,
        shortCommands: false,
      });
    await f.page.getByRole("button", { name: "Back to chat", exact: true }).click();
    const composer = f.page.getByRole("combobox", { name: "Message" });
    await composer.click();
    await composer.pressSequentially("Typed prefix:");
    await expect(composer).toBeFocused();
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    await expect(f.page.getByRole("button", { name: "Mute input" })).toBeVisible();
    await f.frames([[0.1, 20]]);
    await expect(composer).toHaveValue("Typed prefix: Recognized speech");
    await expect(f.page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await expect
      .poll(async () =>
        (await readFile(f.detectionRequests, "utf8"))
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
          .some(
            (request) =>
              request.speech &&
              request.thresholds?.start === 0.85 &&
              request.thresholds?.continuation === 0.5,
          ),
      )
      .toBe(true);
    await f.frames([[0, 11]]);
    await expect.poll(() => f.responses.length).toBe(1);
  } finally {
    await f.close();
  }
});

test("shared sensitivity rejects ambiguous noise in both workflows and lowering it restores dictation on restart", async () => {
  const f = await launch({
    detectionProbability: 0.7,
    recognitionTexts: ["Recognized speech", "Recognized speech"],
  });
  try {
    await f.configure();
    await openSettings(f.page);
    await f.page.getByRole("button", { name: /Voice & Dictation/ }).click();
    await f.page.getByRole("button", { name: "Advanced speech input" }).click();
    const sensitivity = f.page.getByRole("slider", { name: "Speech detection sensitivity" });
    await sensitivity.press("End");
    await sensitivity.press("ArrowLeft");
    await sensitivity.press("ArrowLeft");
    await expect(sensitivity).toHaveValue("0.85");
    await f.page.getByRole("button", { name: "Back to chat", exact: true }).click();
    const composer = f.page.getByRole("combobox", { name: "Message" });
    await composer.click();
    await composer.pressSequentially("Typed prefix:");
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    await expect(f.page.getByRole("button", { name: "Mute input" })).toBeVisible();
    await f.frames([
      [0.8, 20],
      [0, 35],
    ]);
    await expect
      .poll(
        async () =>
          (await readFile(f.detectionRequests, "utf8")).split("\n").filter(Boolean).length,
      )
      .toBeGreaterThanOrEqual(18);
    expect(await readFile(f.recognitionRequests, "utf8")).toBe("");
    await expect(composer).toHaveValue("Typed prefix:");
    await expect(f.page.getByRole("button", { name: "Cancel automatic send" })).toHaveCount(0);
    expect(f.responses).toHaveLength(0);
    await f.page.getByRole("button", { name: "Exit conversation mode" }).click();
    await openSettings(f.page);
    await f.page.getByRole("button", { name: /Voice & Dictation/ }).click();
    await f.page.getByRole("switch", { name: "Dictation mode" }).click();
    await f.page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await composer.click();
    await expect(composer).toBeFocused();
    await expect
      .poll(() =>
        f.page.evaluate(
          () =>
            (
              Reflect.get(globalThis, "conversationAudioFixture") as {
                processors: AudioWorkletNode[];
              }
            ).processors.length,
        ),
      )
      .toBe(2);
    await f.frames([[0.1, 20]]);
    await expect
      .poll(
        async () =>
          (await readFile(f.recognitionRequests, "utf8")).split("\n").filter(Boolean).length,
      )
      .toBeGreaterThan(0);
    await expect(composer).toHaveValue("Typed prefix:");
    await expect
      .poll(async () =>
        (await readFile(f.recognitionRequests, "utf8"))
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
          .every((request) => request.settings.thresholds.start === 0.85),
      )
      .toBe(true);
    // Composer dictation keeps its current capture while Settings covers the chat.
    // A new capture adopts the changed threshold without submitting the draft.
    await openSettings(f.page);
    await f.page.getByRole("button", { name: /Voice & Dictation/ }).click();
    await sensitivity.focus();
    await sensitivity.press("Home");
    for (let i = 0; i < 10; i++) await sensitivity.press("ArrowRight");
    await expect(sensitivity).toHaveValue("0.6");
    await f.page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await composer.click();
    await expect(composer).toBeFocused();
    await expect
      .poll(() =>
        f.page.evaluate(
          () =>
            (
              Reflect.get(globalThis, "conversationAudioFixture") as {
                processors: AudioWorkletNode[];
              }
            ).processors.length,
        ),
      )
      .toBe(2);
    const indicator = f.page.locator('[data-slot="dictation-indicator"]');
    await expect(indicator).toHaveText("Listening");
    await openSettings(f.page);
    await f.page.getByRole("button", { name: /Voice & Dictation/ }).click();
    const dictation = f.page.getByRole("switch", { name: "Dictation mode" });
    await dictation.click();
    await expect(dictation).not.toBeChecked();
    await dictation.click();
    await expect(dictation).toBeChecked();
    await f.page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await composer.click();
    await expect(indicator).toHaveText("Listening");
    await f.frames([[0.1, 20]]);
    await expect(composer).toHaveValue("Typed prefix: Recognized speech");
    await expect(f.page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await expect
      .poll(async () =>
        (await readFile(f.detectionRequests, "utf8"))
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line))
          .some((request) => request.speech && request.thresholds.start === 0.6),
      )
      .toBe(true);
    expect(f.responses).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test("utility post-processing cleans voice input through real RPC and Pi completion before sending", async () => {
  const f = await launch({
    recognizeSpeech: true,
    recognitionTexts: ["Um, we need to. Do that."],
    postProcessedText: "We need to do that.",
  });
  try {
    await f.configure("utility");
    const composer = f.page.getByRole("combobox", { name: "Message" });
    await composer.click();
    await composer.pressSequentially("Typed prefix:");
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    await expect(f.page.getByRole("button", { name: "Mute input" })).toBeVisible();
    await composer.click();
    await expect(composer).toBeFocused();
    await f.frames([[0.1, 10]]);
    await expect(composer).toHaveValue("Typed prefix: Um, we need to. Do that.");
    const raw = f.page.locator('[data-slot="provisional-text"]');
    await expect(raw).toHaveText("Um, we need to. Do that.");
    await expect(raw).toHaveClass(/text-muted-foreground/);
    const colors = await raw.evaluate((element) => ({
      raw: getComputedStyle(element).color,
      typed: getComputedStyle(element.parentElement!).color,
    }));
    expect(colors.raw).not.toBe(colors.typed);
    await expect(f.page.locator('[data-slot="textarea-provisional-overlay"]')).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    await expect(composer).toBeFocused();
    await f.frames([[0, 40]]);
    await expect.poll(() => f.utilityRequests.length).toBe(1);
    await expect(
      f.page.getByRole("article").filter({ hasText: "Typed prefix: We need to do that." }),
    ).toBeVisible();
    await expect(composer).toHaveValue("");
    await expect(raw).toHaveCount(0);
    expect(f.utilityRequests[0]).toContain("Um, we need to. Do that.");
    expect(f.utilityRequests[0]).not.toContain("Typed prefix:");
    await expect(composer).toBeFocused();
    await composer.pressSequentially("Still editable");
    await expect(composer).toHaveValue("Still editable");
    await expect(f.page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  } finally {
    await f.close();
  }
});

test("provisional speech wraps and scrolls with the native composer without taking focus", async () => {
  const rawText = "We need to. Do that. ".repeat(140);
  const f = await launch({ recognizeSpeech: true, recognitionTexts: [rawText] });
  try {
    await f.configure("utility");
    const composer = f.page.getByRole("combobox", { name: "Message" });
    await composer.fill("Typed prefix:\n");
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    await expect(f.page.getByRole("button", { name: "Mute input" })).toBeVisible();
    await composer.click();
    await f.frames([[0.1, 10]]);
    await expect(composer).toHaveValue("Typed prefix:\n" + rawText.trim());
    await expect(f.page.locator('[data-slot="provisional-text"]')).toBeVisible();
    const layout = await composer.evaluate((element) => {
      const overlay = element.parentElement!.querySelector(
        '[data-slot="textarea-provisional-overlay"]',
      )!;
      const mirror = overlay.firstElementChild!;
      const native = getComputedStyle(element),
        mirrored = getComputedStyle(mirror);
      const frame = overlay.getBoundingClientRect(),
        input = element.getBoundingClientRect();
      element.scrollTop = element.scrollHeight;
      element.dispatchEvent(new Event("scroll"));
      return {
        scrollable: element.scrollHeight > element.clientHeight,
        width: frame.width,
        inputWidth: element.clientWidth,
        top: frame.top,
        inputTop: input.top + element.clientTop,
        font: [native.fontFamily, native.fontSize, native.lineHeight],
        mirrorFont: [mirrored.fontFamily, mirrored.fontSize, mirrored.lineHeight],
        padding: [native.paddingLeft, native.paddingRight, native.textIndent],
        mirrorPadding: [mirrored.paddingLeft, mirrored.paddingRight, mirrored.textIndent],
      };
    });
    expect(layout.scrollable).toBe(true);
    expect(layout.width).toBe(layout.inputWidth);
    expect(layout.top).toBe(layout.inputTop);
    expect(layout.font).toEqual(layout.mirrorFont);
    expect(layout.padding).toEqual(layout.mirrorPadding);
    await expect
      .poll(() =>
        composer.evaluate((element) => {
          const mirror = element.parentElement!.querySelector(
            '[data-slot="textarea-provisional-overlay"]',
          )!.firstElementChild!;
          return new DOMMatrixReadOnly(getComputedStyle(mirror).transform).m42 + element.scrollTop;
        }),
      )
      .toBe(0);
    await expect(composer).toBeFocused();
    await composer.pressSequentially(" edited");
    await expect(f.page.locator('[data-slot="provisional-text"]')).toHaveCount(0);
    await expect(f.page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  } finally {
    await f.close();
  }
});

test("conversation controls enter, mute and exit with real capture and streaming playback", async () => {
  const f = await launch();
  try {
    await f.configure();
    // Hold only the external microphone boundary so loading geometry is deterministic.
    await f.page.evaluate(() => {
      const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      let release!: () => void;
      const ready = new Promise<void>((resolve) => {
        release = resolve;
      });
      navigator.mediaDevices.getUserMedia = async (constraints) => {
        await ready;
        return open(constraints);
      };
      Object.assign(globalThis, { releaseConversationMicrophone: release });
    });
    const composer = f.page.getByRole("combobox", { name: "Message", exact: true });
    await composer.focus();
    await composer.pressSequentially("Typed while loading.");
    const layout = () =>
      composer.evaluate((element) => {
        const field = element.getBoundingClientRect();
        const frame = element.closest("form")!.getBoundingClientRect();
        return { inputHeight: field.height, frameHeight: frame.height };
      });
    const restingLayout = await layout();
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    const preparing = f.page.getByRole("button", { name: "Preparing conversation mode" });
    await expect(preparing).toHaveAttribute("aria-busy", "true");
    await expect(preparing).toBeDisabled();
    await expect(preparing.locator('[role="status"]')).toBeVisible();
    const preparingSize = await preparing.boundingBox();
    expect(preparingSize!.width).toBe(28);
    expect(preparingSize!.height).toBe(28);
    expect(await layout()).toEqual(restingLayout);
    await composer.focus();
    await composer.press("End");
    await composer.pressSequentially(" Still typing.");
    await expect(composer).toHaveValue("Typed while loading. Still typing.");
    await expect(composer).toBeFocused();
    await expect(f.page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await f.page.evaluate(() => {
      const release = Reflect.get(globalThis, "releaseConversationMicrophone") as () => void;
      release();
    });
    const earControl = f.page.getByRole("button", { name: "Mute input" });
    await expect(earControl).toHaveAttribute("aria-pressed", "true");
    const activeSize = await earControl.boundingBox();
    await expect(earControl).toHaveText("Mic on");
    expect(activeSize!.height).toBe(preparingSize!.height);
    expect(await layout()).toEqual(restingLayout);
    await expect
      .poll(() =>
        f.page.evaluate(
          () =>
            (
              Reflect.get(globalThis, "conversationAudioFixture") as { tracks: MediaStreamTrack[] }
            ).tracks.filter((track) => track.readyState === "live").length,
        ),
      )
      .toBe(1);
    await composer.fill("Speak a response");
    await f.page.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => f.responses.length).toBe(1);
    f.sendText("A streaming spoken sentence. ");
    await expect(f.page.getByText("A streaming spoken sentence.", { exact: true })).toBeVisible();
    await expect
      .poll(() => speechHttpRequests(f.application))
      .toEqual(["A streaming spoken sentence."]);
    await emitSpeechPcm(f.application);
    await expect
      .poll(() =>
        f.page.evaluate(
          () =>
            (
              Reflect.get(globalThis, "conversationAudioFixture") as {
                nodes: AudioBufferSourceNode[];
              }
            ).nodes.length,
        ),
      )
      .toBe(1);
    // Output is already scheduled while both the provider and Pi responses remain open.
    const ear = f.page.getByRole("button", { name: "Mute input", exact: true });
    await expect(ear.locator("svg")).toBeVisible();
    await expect(ear).toHaveText("Mic on");
    await ear.hover();
    await expect(f.page.getByRole("tooltip")).toHaveText("Listening — mute input");
    await ear.click();
    const mutedEar = f.page.getByRole("button", { name: "Unmute input", exact: true });
    await expect(mutedEar).toHaveAttribute("aria-pressed", "false");
    await expect(mutedEar.locator("svg")).toBeVisible();
    await f.page.mouse.move(1, 1);
    await mutedEar.hover();
    await expect(f.page.getByRole("tooltip")).toHaveText("Input muted — unmute input");
    await mutedEar.click();
    await expect(ear).toHaveAttribute("aria-pressed", "true");
    await emitSpeechPcm(f.application, true);
    f.sendText("", true);
    await f.page.getByRole("button", { name: "Exit conversation mode" }).click();
    await expect(f.page.getByRole("button", { name: "Enter conversation mode" })).toBeVisible();
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    await expect(f.page.getByRole("button", { name: "Mute input" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  } finally {
    await f.close();
  }
});

test("unmute captures new speech while stale native recognition drains", async () => {
  const f = await launch({
    holdFirstRecognition: true,
    recognitionTexts: ["Discarded old speech", "Speech after unmute"],
  });
  const diagnostics: string[] = [];
  f.page.on("console", (message) => {
    if (message.text().startsWith("[cake.voice]")) diagnostics.push(message.text());
  });
  try {
    await f.configure();
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    await expect(f.page.getByRole("button", { name: "Mute input" })).toBeVisible();
    await f.frames([[0.1, 8]]);
    await expect
      .poll(async () => (await readFile(f.recognitionRequests, "utf8")).trim().length)
      .toBeGreaterThan(0);
    await f.page.getByRole("button", { name: "Mute input", exact: true }).click();
    await f.page.getByRole("button", { name: "Unmute input", exact: true }).click();
    // The recognizer is deliberately still busy. Reopening the microphone must
    // not wait behind it, otherwise the first words after unmute are lost.
    await expect
      .poll(() =>
        f.page.evaluate(() => {
          const fixture = Reflect.get(globalThis, "conversationAudioFixture") as {
            processors: AudioWorkletNode[];
            tracks: MediaStreamTrack[];
          };
          return {
            processors: fixture.processors.length,
            live: fixture.tracks.filter((track) => track.readyState === "live").length,
          };
        }),
      )
      .toEqual({ processors: 2, live: 1 });
    await f.frames([[0.1, 8]]);
    await f.releaseRecognition();
    const composer = f.page.getByRole("combobox", { name: "Message", exact: true });
    await expect(composer).toHaveValue("Speech after unmute");
    await f.frames([[0, 33]]);
    await expect.poll(() => f.responses.length).toBe(1);
    await expect(composer).toHaveValue("");
    expect((await readFile(f.modelStarts, "utf8")).trim().split("\n")).toHaveLength(1);
    expect(diagnostics.filter((entry) => entry.includes('"event":"capture-ready"'))).toHaveLength(
      2,
    );
    expect(diagnostics.some((entry) => entry.includes('"event":"input-audio"'))).toBe(true);
    expect(diagnostics.some((entry) => entry.includes('"event":"input-speech"'))).toBe(true);
    expect(diagnostics.some((entry) => entry.includes('"state":"discarded"'))).toBe(true);
    expect(diagnostics.join("\n")).not.toContain("Discarded old speech");
    expect(diagnostics.join("\n")).not.toContain("Speech after unmute");
  } finally {
    await f.close();
  }
});

test("a fast reply reuses the ready output context and produces copyable voice diagnostics", async () => {
  const f = await launch();
  try {
    await f.configure();
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    await expect(f.page.getByRole("button", { name: "Mute input" })).toBeVisible();
    await f.page
      .getByRole("combobox", { name: "Message", exact: true })
      .fill("Speak a fast response");
    await f.page.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => f.responses.length).toBe(1);
    f.sendText("A fast spoken answer.", true);
    await expect.poll(() => speechHttpRequests(f.application)).toEqual(["A fast spoken answer."]);
    await emitSpeechPcm(f.application, true);
    await expect
      .poll(() =>
        f.page.evaluate(() => {
          const fixture = Reflect.get(globalThis, "conversationAudioFixture") as {
            nodes: AudioBufferSourceNode[];
          };
          return fixture.nodes.length;
        }),
      )
      .toBe(1);
    expect(
      await f.page.evaluate(() => {
        const fixture = Reflect.get(globalThis, "conversationAudioFixture") as {
          contexts: AudioContext[];
        };
        return fixture.contexts.filter((context) => context.sampleRate === 24000).length;
      }),
    ).toBe(1);
    await openSettings(f.page);
    await f.page.getByRole("button", { name: /Voice & Dictation/ }).click();
    await withSystemClipboard(f.application, async () => {
      await f.page.getByRole("button", { name: "Copy voice diagnostics", exact: true }).click();
      await expect(
        f.page.getByRole("button", { name: "Voice diagnostics copied", exact: true }),
      ).toBeVisible();
      const report = await f.application.evaluate(({ clipboard }) => clipboard.readText());
      expect(report).toContain('"playback-ready"');
      expect(report).toContain('"playback-chunk"');
      expect(report).toContain('"first-audio"');
      expect(report).not.toContain("A fast spoken answer");
      expect(report).not.toContain("fixture-private-key");
      expect(report).not.toContain('"pcm"');
    });
  } finally {
    await f.close();
  }
});

test("suspended output reports an error with copyable diagnostics instead of silent voice mode", async () => {
  const f = await launch();
  try {
    await f.configure();
    await f.page.evaluate(() => {
      const resume = AudioContext.prototype.resume;
      AudioContext.prototype.resume = function () {
        // Electron may start a new context automatically. Hold the real output
        // context suspended to model a device that cannot resume.
        return this.sampleRate === 24000 ? this.suspend() : resume.call(this);
      };
    });
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    const toast = f.page.getByRole("alert");
    await expect(toast).toContainText("Speech audio is suspended");
    await toast.getByRole("button", { name: "Technical details" }).click();
    await withSystemClipboard(f.application, async () => {
      await toast.getByRole("button", { name: "Copy full error details" }).click();
      await expect(toast.getByRole("button", { name: "Copied full error details" })).toBeVisible();
      const details = await f.application.evaluate(({ clipboard }) => clipboard.readText());
      expect(details).toContain('"playback-start"');
      expect(details).toContain('"state": "suspended"');
    });
    expect(await speechHttpRequests(f.application)).toEqual([]);
    const composer = f.page.getByRole("combobox", { name: "Message", exact: true });
    await composer.focus();
    await composer.pressSequentially("Text still works");
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue("Text still works");
    await expect(f.page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  } finally {
    await f.close();
  }
});

test("@foreground conversation capture goes on when another app has focus", async () => {
  test.skip(
    process.env.CAKE_ELECTRON_FOREGROUND_TESTS !== "1",
    "Native OS focus changes require explicit opt-in; ordinary microphone tests stay hidden.",
  );
  const f = await launch({ foreground: true });
  try {
    await f.configure();
    await f.application.evaluate(({ BrowserWindow }) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.show();
      window.focus();
    });
    await expect
      .poll(() =>
        f.application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0]!.isFocused(),
        ),
      )
      .toBe(true);
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    await expect(f.page.getByRole("button", { name: "Mute input" })).toBeVisible();
    await expect
      .poll(() =>
        f.page.evaluate(() =>
          (
            Reflect.get(globalThis, "conversationAudioFixture") as { tracks: MediaStreamTrack[] }
          ).tracks.some((track) => track.readyState === "live"),
        ),
      )
      .toBe(true);
    await f.application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.blur());
    await expect
      .poll(() =>
        f.application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0]!.isFocused(),
        ),
      )
      .toBe(false);
    await expect(f.page.getByRole("button", { name: "Mute input" })).toHaveText("Mic on");
    expect(
      await f.page.evaluate(() =>
        (
          Reflect.get(globalThis, "conversationAudioFixture") as { tracks: MediaStreamTrack[] }
        ).tracks.some((track) => track.readyState === "live"),
      ),
    ).toBe(true);
  } finally {
    await f.close();
  }
});

test("voice mode survives a focus change, and a locked screen ends it with a reason that stays", async ({}, testInfo) => {
  const f = await launch();
  try {
    await f.configure();
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    const microphone = f.page.getByRole("button", { name: "Mute input" });
    await expect(microphone).toHaveText("Mic on");
    const live = () =>
      f.page.evaluate(() =>
        (
          Reflect.get(globalThis, "conversationAudioFixture") as { tracks: MediaStreamTrack[] }
        ).tracks.some((track) => track.readyState === "live"),
      );
    await expect.poll(live).toBe(true);
    // The window is hidden, so the native events are raised where Electron would raise them.
    await f.application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.emit("blur"),
    );
    await f.page.evaluate(() => window.dispatchEvent(new Event("blur")));
    await f.page.waitForTimeout(500);
    await expect(microphone).toHaveText("Mic on");
    expect(await live()).toBe(true);
    await f.page.screenshot({ path: testInfo.outputPath("voice-mic-on.png") });

    await f.application.evaluate(({ powerMonitor }) => powerMonitor.emit("lock-screen"));
    await expect(f.page.getByRole("button", { name: "Enter conversation mode" })).toBeVisible();
    await expect.poll(live).toBe(false);
    const notice = f.page.getByText("Voice mode ended because the screen was locked.");
    await expect(notice).toBeVisible();
    await f.page.screenshot({ path: testInfo.outputPath("voice-ended.png") });
    await f.page.getByRole("button", { name: "Dismiss" }).click();
    await expect(notice).toBeHidden();
  } finally {
    await f.close();
  }
});

test("voice countdown ignores empty noise recognition, preserves typed text and still accepts a genuine yeah", async () => {
  const f = await launch({ recognitionTexts: ["", "yeah"] });
  try {
    await f.configure();
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    await expect(f.page.getByRole("button", { name: "Mute input" })).toBeVisible();
    const composer = f.page.getByRole("combobox", { name: "Message", exact: true });
    await composer.focus();
    await composer.pressSequentially("Typed draft stays");
    await f.frames([
      [0.1, 8],
      [0, 20],
    ]);
    // Wait for the external recognizer to consume the silence, rather than
    // asserting absence before the asynchronous detector/recognizer have run.
    const requests = async () =>
      (await readFile(f.recognitionRequests, "utf8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { final: boolean });
    await expect.poll(async () => (await requests()).length).toBeGreaterThanOrEqual(3);
    // Do not retry an absence assertion until a wrongly-started timer expires.
    expect(await f.page.getByRole("button", { name: "Cancel automatic send" }).count()).toBe(0);
    await expect(composer).toHaveValue("Typed draft stays");
    await f.frames([[0, 15]]);
    await expect.poll(async () => (await requests()).some((request) => request.final)).toBe(true);
    await expect(f.page.getByRole("button", { name: "Cancel automatic send" })).toHaveCount(0);
    expect(f.responses).toHaveLength(0);
    await f.frames([[0.1, 8]]);
    await expect(composer).toHaveValue("Typed draft stays yeah");
    await f.frames([[0, 20]]);
    await expect(f.page.getByRole("button", { name: "Cancel automatic send" })).toBeVisible();
    await f.page.getByRole("button", { name: "Cancel automatic send" }).click();
    await f.frames([[0, 15]]);
    await expect(composer).toHaveValue("Typed draft stays yeah");
    await composer.focus();
    await composer.press("End");
    await composer.pressSequentially(" edited");
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue("Typed draft stays yeah edited");
    await expect(f.page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    expect(f.responses).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test("live words appear in the focused composer, countdown cancellation retains them, and resumed speech sends the complete draft", async () => {
  const f = await launch({ recognitionTexts: ["First thought", "and more"] });
  try {
    await f.configure();
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    await expect(f.page.getByRole("button", { name: "Mute input" })).toBeVisible();
    const input = f.page.getByRole("combobox", { name: "Message", exact: true });
    await input.click();
    await input.pressSequentially("Typed prefix ");
    await expect(input).toBeFocused();
    await f.frames([[0.1, 8]]);
    await expect(input).toHaveValue("Typed prefix First thought");
    await expect(f.page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await f.frames([[0, 5]]);
    await expect(f.page.getByRole("button", { name: "Cancel automatic send" })).toHaveCount(0);
    await expect(f.page.getByRole("button", { name: "Mute input" }).locator("circle")).toHaveCount(
      0,
    );
    await f.frames([[0, 5]]);
    await f.page.getByRole("button", { name: "Cancel automatic send" }).click();
    await f.frames([[0, 30]]);
    await expect(input).toHaveValue("Typed prefix First thought");
    expect(f.responses).toHaveLength(0);
    await f.frames([[0.1, 8]]);
    await expect(input).toHaveValue("Typed prefix First thought and more");
    await f.frames([[0, 30]]);
    await expect.poll(() => f.responses.length).toBe(1);
    await expect(input).toHaveValue("");
    await expect(
      f.page.getByRole("article").filter({ hasText: "Typed prefix First thought and more" }),
    ).toBeVisible();
  } finally {
    await f.close();
  }
});

test("dictation stays enabled through voice mode and immediately works after switching sessions", async () => {
  const f = await launch({
    secondSession: true,
    recognitionTexts: Array(10).fill("Dictated words"),
  });
  try {
    await f.configure();
    await openSettings(f.page);
    await f.page.getByRole("button", { name: /Voice & Dictation/ }).click();
    const toggle = f.page.getByRole("switch", { name: "Dictation mode" });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await f.page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await openSession(f.page, "Fixture history");
    const input = f.page.getByRole("combobox", { name: "Message", exact: true });
    await input.click();
    await expect(f.page.locator('[data-slot="dictation-indicator"]')).toHaveText("Listening");
    await f.frames([[0.1, 8]]);
    await expect(input).toHaveValue("Dictated words");
    const starts = await readFile(f.modelStarts, "utf8");
    expect(starts.trim().split("\n")).toHaveLength(1);
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    await expect(f.page.getByRole("button", { name: "Mute input" })).toBeVisible();
    await input.click();
    await expect(f.page.locator('[data-slot="dictation-indicator"]')).toHaveCount(0);
    await openSession(f.page, "Second session");
    await expect(f.page.getByRole("button", { name: "Enter conversation mode" })).toBeVisible();
    await input.click();
    await expect(input).toBeFocused();
    await expect(f.page.locator('[data-slot="dictation-indicator"]')).toHaveText("Listening");
    await f.frames([[0.1, 8]]);
    await expect(input).toHaveValue("Dictated words");
    expect(await readFile(f.modelStarts, "utf8")).toBe(starts);
    await input.pressSequentially(" Typed too.");
    await expect(input).toHaveValue("Dictated words Typed too.");
    await expect(input).toBeFocused();
    await expect(f.page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await openSettings(f.page);
    await f.page.getByRole("button", { name: /Voice & Dictation/ }).click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
  } finally {
    await f.close();
  }
});

test("local speech provider uses native selection, persists, and speaks without an ElevenLabs key", async () => {
  const f = await launch({ localInstalled: true });
  try {
    await f.configure();
    await openSettings(f.page);
    await f.page.getByRole("button", { name: /Voice & Dictation/ }).click();
    await f.page.getByRole("button", { name: "Remove key" }).click();
    await expect(f.page.getByText(/Will be encrypted/)).toBeVisible();
    const provider = f.page.getByLabel("Speech provider");
    await provider.focus();
    await provider.selectOption("local");
    await expect(provider).toHaveValue("local");
    const slider = f.page.getByRole("slider", { name: "Speaking speed" });
    await slider.focus();
    await slider.press("End");
    await expect(slider).toHaveValue("2");
    await expect(f.page.getByText("2.00×", { exact: true })).toBeVisible();
    await expect(slider).toHaveAttribute("max", "2");
    await expect
      .poll(async () => {
        const saved = JSON.parse(
          await readFile(join(f.userData, "speech-output", "pocket-tts", "settings.json"), "utf8"),
        );
        return saved.speed;
      })
      .toBe(2);
    await provider.selectOption("elevenlabs");
    await expect(slider).toHaveValue("1");
    await expect(slider).toHaveAttribute("max", "1.2");
    await slider.focus();
    await slider.press("End");
    await expect(slider).toHaveValue("1.2");
    await expect
      .poll(
        async () =>
          JSON.parse(await readFile(join(f.userData, "speech-output", "settings.json"), "utf8"))
            .speed,
      )
      .toBe(1.2);
    await provider.selectOption("local");
    await expect(slider).toHaveValue("2");
    await expect(f.page.getByText("Installed. Needs no API key.")).toBeVisible();
    await expect
      .poll(async () =>
        JSON.parse(
          await readFile(join(f.userData, "speech-output", "pocket-tts", "settings.json"), "utf8"),
        ),
      )
      .toEqual({ selected: true, speed: 2 });
    await f.page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    await expect(f.page.getByRole("button", { name: "Mute input" })).toBeVisible();
    const composer = f.page.getByRole("combobox", { name: "Message", exact: true });
    await composer.click();
    await composer.pressSequentially("Speak locally");
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue("Speak locally");
    const send = f.page.getByRole("button", { name: "Send", exact: true });
    await expect(send).toBeEnabled();
    await expect(f.page.getByRole("button", { name: "Mute input" })).toBeVisible();
    await send.click();
    await expect.poll(() => f.responses.length).toBe(1);
    await expect(composer).toHaveValue("");
    // Finish in the same provider event: no 50ms streaming projection is needed
    // for live completed text to speak. Commas and contractions stay together.
    const reply = "This isn’t broken, and it’s spoken as one sentence.";
    f.sendText(reply, true);
    await expect(f.page.getByText(reply, { exact: true })).toBeVisible();
    await expect
      .poll(async () => (await readFile(f.localRequests, "utf8")).trim())
      .toBe(JSON.stringify({ text: reply, voice: "en_us_Everly", speed: 2 }));
    await expect
      .poll(() =>
        f.page.evaluate(
          () =>
            (
              Reflect.get(globalThis, "conversationAudioFixture") as {
                nodes: AudioBufferSourceNode[];
              }
            ).nodes.length,
        ),
      )
      .toBeGreaterThan(0);
    expect(await speechHttpRequests(f.application)).toEqual([]);
    await f.page.getByRole("button", { name: "Exit conversation mode" }).click();
  } finally {
    await f.close();
  }
});

/** Opt-in: real engines, a real 134 MB download and muted output. See local-speech-output.md. */
test("moves from an installed Pocket TTS to Phonon and answers with it in voice mode", async ({}, testInfo) => {
  const helper = process.env.CAKE_SPEECH_TEST_HELPER;
  const pocketTts = process.env.CAKE_TEST_POCKET_TTS_DIR;
  test.skip(
    !helper || !pocketTts,
    "Set CAKE_SPEECH_TEST_HELPER and CAKE_TEST_POCKET_TTS_DIR to use real local speech",
  );
  if (!helper || !pocketTts) return;
  test.setTimeout(600_000);
  const f = await launch({ nativeSpeech: { helper, pocketTts: join(pocketTts, "model") } });
  const settings = async () => {
    await openSettings(f.page);
    await f.page.getByRole("button", { name: /Voice & Dictation/ }).click();
  };
  const screenshot = async (name: string) => {
    await f.page.getByRole("button", { name: /voice diagnostics/ }).scrollIntoViewIfNeeded();
    await f.page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  };
  const voiceMode = async () => {
    await f.page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    await expect(f.page.getByRole("button", { name: "Mute input" })).toBeVisible();
  };
  /** Sends a message, streams `reply`, waits until it has played, and keeps what was played. */
  const answer = async (name: string, reply: string) => {
    const before = await f.page.evaluate(
      () => Reflect.get(globalThis, "conversationAudioFixture").endedNodes.length as number,
    );
    const turn = f.responses.length;
    const composer = f.page.getByRole("combobox", { name: "Message", exact: true });
    await composer.click();
    await composer.pressSequentially(`Ask for ${name}`);
    await f.page.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => f.responses.length).toBe(turn + 1);
    f.sendText(reply, true);
    const played = () =>
      f.page.evaluate((from) => {
        const { nodes, endedNodes } = Reflect.get(globalThis, "conversationAudioFixture") as {
          nodes: AudioBufferSourceNode[];
          endedNodes: AudioBufferSourceNode[];
        };
        if (endedNodes.length <= from || endedNodes.length < nodes.length) return null;
        return nodes
          .slice(from)
          .flatMap((node) => [...(node.buffer?.getChannelData(0) ?? [])])
          .map((sample) => Math.round(sample * 32_767));
      }, before);
    await expect.poll(async () => (await played()) !== null, { timeout: 60_000 }).toBe(true);
    // A later phrase can still be on its way when the first one ends.
    await f.page.waitForTimeout(1_500);
    const samples = (await played()) ?? [];
    await writeFile(
      testInfo.outputPath(`${name}.s16le`),
      Buffer.from(Int16Array.from(samples).buffer),
    );
    expect(samples.some((sample) => Math.abs(sample) > 1_000)).toBe(true);
  };
  try {
    await f.application.evaluate(({ webContents }) => {
      for (const contents of webContents.getAllWebContents()) contents.setAudioMuted(true);
    });
    await settings();
    await f.page.getByLabel("Speech provider").selectOption("local");
    const download = f.page.getByRole("button", { name: "Download Phonon (134 MB)" });
    await expect(download).toBeEnabled();
    await screenshot("1-pocket-tts-installed");
    await download.click();
    await expect(f.page.getByText(/^Downloading Phonon…/)).toBeVisible();
    await screenshot("2-downloading");
    await voiceMode();
    await answer("during-download", "Pocket TTS is still speaking.");
    await f.page.getByRole("button", { name: "Exit conversation mode" }).click();

    await settings();
    await expect(f.page.getByText("No longer used. Phonon speaks instead.")).toBeVisible({
      timeout: 480_000,
    });
    await screenshot("3-phonon-installed");
    await voiceMode();
    await answer("phonon-short", "Found it.");
    await answer("phonon-long", "Two of the three checks passed. The last one is still running.");
    expect(await speechHttpRequests(f.application)).toEqual([]);
    await f.page.getByRole("button", { name: "Exit conversation mode" }).click();

    await settings();
    await f.page.getByRole("button", { name: "Remove Pocket TTS (370 MB)" }).click();
    await expect(f.page.getByText(/Pocket TTS/)).toHaveCount(0);
    await expect(
      readFile(join(f.userData, "speech-output", "pocket-tts", "model", "installation.sha256")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await screenshot("4-only-phonon");
    await voiceMode();
    await answer("phonon-after-removal", "All set.");
  } finally {
    await f.close();
  }
});

test("uninstalled local output offers one download button and never falls back to configured cloud speech", async () => {
  const f = await launch();
  try {
    await f.configure();
    await openSettings(f.page);
    await f.page.getByRole("button", { name: /Voice & Dictation/ }).click();
    await f.page.getByLabel("Speech provider").selectOption("local");
    await expect(f.page.getByRole("button", { name: "Download Phonon (134 MB)" })).toBeEnabled();
    await f.page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    await expect(
      f.page.getByText(
        "Download Phonon in Settings → Voice & Dictation before entering voice mode.",
      ),
    ).toBeVisible();
    expect(await speechHttpRequests(f.application)).toEqual([]);
    const composer = f.page.getByRole("combobox", { name: "Message", exact: true });
    await composer.click();
    await composer.pressSequentially("Text still works");
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue("Text still works");
    await expect(f.page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  } finally {
    await f.close();
  }
});

test("settings slider saves a faster speed alongside the persisted voice list", async () => {
  const f = await launch();
  try {
    await f.configure();
    await openSettings(f.page);
    await f.page.getByRole("button", { name: /Voice & Dictation/ }).click();
    const slider = f.page.getByRole("slider", { name: "Speaking speed" });
    await slider.focus();
    await slider.press("End");
    await expect(slider).toHaveValue("1.2");
    await expect(f.page.getByText("1.20×", { exact: true })).toBeVisible();
    await expect(slider).toBeEnabled();
    // Service tests cover reacquisition from this file without provider requests.
    // Electron verifies native keyboard input and the real atomic persistence boundary.
    await expect
      .poll(async () => {
        const saved = JSON.parse(
          await readFile(join(f.userData, "speech-output", "settings.json"), "utf8"),
        );
        return { speed: saved.speed, voices: saved.voices };
      })
      .toEqual({ speed: 1.2, voices: [{ id: "fixture-voice", name: "Fixture voice" }] });
    await expect(
      f.page.getByLabel("Voice", { exact: true }).locator("option", { hasText: "Fixture voice" }),
    ).toHaveCount(1);
  } finally {
    await f.close();
  }
});

test("quieter follow-up speech with syllable gaps is accepted after a spoken reply without restarting capture", async () => {
  const f = await launch({ recognizeSpeech: true });
  try {
    await f.configure();
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    await expect(f.page.getByRole("button", { name: "Mute input" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await f.frames([
      [0.1, 8],
      [0, 30],
    ]);
    await expect.poll(() => f.responses.length).toBe(1);
    f.sendText("First answer. ");
    await expect.poll(() => speechHttpRequests(f.application)).toEqual(["First answer."]);
    await emitSpeechPcm(f.application, true);
    f.sendText("", true);
    await expect
      .poll(() =>
        f.page.evaluate(
          () =>
            (
              Reflect.get(globalThis, "conversationAudioFixture") as {
                endedNodes: AudioBufferSourceNode[];
              }
            ).endedNodes.length,
        ),
      )
      .toBe(1);
    await f.frames([
      [0.02, 2],
      [0, 1],
      [0.02, 2],
      [0, 1],
      [0.02, 2],
      [0, 30],
    ]);
    await expect(f.page.getByRole("article").filter({ hasText: "Spoken request 2" })).toBeVisible();
    await expect.poll(() => f.responses.length).toBe(2);
    await expect
      .poll(() =>
        f.page.evaluate(
          () =>
            (
              Reflect.get(globalThis, "conversationAudioFixture") as {
                tracks: MediaStreamTrack[];
                processors: AudioWorkletNode[];
              }
            ).processors.length,
        ),
      )
      .toBe(1);
    await f.page.getByRole("button", { name: "Exit conversation mode" }).click();
  } finally {
    await f.close();
  }
});

for (const betweenSentences of [false, true]) {
  test(`empty recognition while ${betweenSentences ? "between spoken sentences" : "waiting for a reply"} does not suppress speech`, async () => {
    const f = await launch({ recognitionTexts: [""] });
    const diagnostics: string[] = [];
    f.page.on("console", (message) => {
      if (message.text().startsWith("[cake.voice]")) diagnostics.push(message.text());
    });
    try {
      await f.configure();
      await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
      await expect(f.page.getByRole("button", { name: "Mute input" })).toBeVisible();
      const composer = f.page.getByRole("combobox", { name: "Message", exact: true });
      await composer.fill("First request");
      await f.page.getByRole("button", { name: "Send", exact: true }).click();
      await expect.poll(() => f.responses.length).toBe(1);
      if (betweenSentences) {
        f.sendText("First sentence. ");
        await expect.poll(() => speechHttpRequests(f.application)).toEqual(["First sentence."]);
        await emitSpeechPcm(f.application, true);
        await expect
          .poll(() => diagnostics.some((event) => event.includes('"event":"output-complete"')))
          .toBe(true);
      }
      // The detector sees speech, but Parakeet returns no words. There is no
      // active output to interrupt and no new input to restore eligibility.
      await f.frames([
        [0.1, 8],
        [0, 30],
      ]);
      await expect(composer).toHaveValue("");
      f.sendText("The answer must still be spoken. ", true);
      await expect
        .poll(() => speechHttpRequests(f.application))
        .toEqual(
          betweenSentences
            ? ["First sentence.", "The answer must still be spoken."]
            : ["The answer must still be spoken."],
        );
      await emitSpeechPcm(f.application, true);
      await expect
        .poll(() =>
          f.page.evaluate(() => {
            const fixture = Reflect.get(globalThis, "conversationAudioFixture") as {
              nodes: AudioBufferSourceNode[];
            };
            return fixture.nodes.length;
          }),
        )
        .toBe(betweenSentences ? 2 : 1);
      expect(f.responses).toHaveLength(1);
    } finally {
      await f.close();
    }
  });
}

for (const { text, frames } of [
  // Capture emits 100ms frames, while native VAD processes 4096-sample
  // (256ms) batches. Three voiced frames deliver a complete short-speech batch.
  { text: "Wait.", frames: 3 },
  { text: "Actually change that approach", frames: 8 },
]) {
  test(`background acknowledgment leaves speech running, but ${text} interrupts through recognition`, async () => {
    const f = await launch({ recognitionTexts: ["all right", text] });
    try {
      await f.configure();
      await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
      await expect(f.page.getByRole("button", { name: "Mute input" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await f.page.getByRole("combobox", { name: "Message", exact: true }).fill("First request");
      await f.page.getByRole("button", { name: "Send", exact: true }).click();
      await expect.poll(() => f.responses.length).toBe(1);
      f.sendText("First answer. ");
      await expect.poll(() => speechHttpRequests(f.application)).toEqual(["First answer."]);
      await emitSpeechPcm(f.application);
      await f.frames([
        [0.1, 8],
        [0, 30],
      ]);
      // The first provider stream is still open: a rejected snippet must not cancel it.
      f.sendText("Still speaking. ");
      await emitSpeechPcm(f.application, true);
      await expect
        .poll(() => speechHttpRequests(f.application))
        .toEqual(["First answer.", "Still speaking."]);
      await expect(f.page.getByRole("list", { name: "Queued prompts" })).toHaveCount(0);
      await emitSpeechPcm(f.application);
      await expect
        .poll(() =>
          f.page.evaluate(
            () =>
              (
                Reflect.get(globalThis, "conversationAudioFixture") as {
                  nodes: AudioBufferSourceNode[];
                }
              ).nodes.length,
          ),
        )
        .toBe(3);
      await f.frames([
        [0.1, frames],
        [0, 30],
      ]);
      await expect
        .poll(() =>
          f.page.evaluate(
            () =>
              (
                Reflect.get(globalThis, "conversationAudioFixture") as {
                  nodes: AudioBufferSourceNode[];
                }
              ).nodes.at(-1)?.context.state,
          ),
        )
        .toBe("closed");
      await expect(
        f.page.getByRole("button", { name: `View queued message: ${text}`, exact: true }),
      ).toBeVisible();
      // Confirmed speech is ordinary queued input, not an abort of the active agent.
      expect(f.responses).toHaveLength(1);
      await f.page.getByRole("button", { name: "Exit conversation mode" }).click();
    } finally {
      await f.close();
    }
  });
}

test("barge-in keeps the interrupted reply silent and speaks the next turn from its beginning", async () => {
  const f = await launch({ reasoning: true, recognitionTexts: ["Wait."] });
  try {
    await f.configure();
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    await expect(f.page.getByRole("button", { name: "Mute input" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const composer = f.page.getByRole("combobox", { name: "Message", exact: true });
    await composer.fill("First request");
    await f.page.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => f.responses.length).toBe(1);
    f.sendText("First answer. ");
    await expect.poll(() => speechHttpRequests(f.application)).toEqual(["First answer."]);
    await emitSpeechPcm(f.application);
    // Drive barge-in through the real microphone port/VAD, not a Store method.
    await f.frames([[0.1, 8]]);
    await expect
      .poll(() =>
        f.page.evaluate(
          () =>
            (
              Reflect.get(globalThis, "conversationAudioFixture") as {
                nodes: AudioBufferSourceNode[];
              }
            ).nodes[0]?.context.state,
        ),
      )
      .toBe("closed");
    await f.page.getByRole("button", { name: "Mute input" }).click();
    // A configuration operation refreshes the authoritative snapshot while Pi
    // still generates the old reply, replacing its live user ID with an entry ID.
    await f.page.getByRole("button", { name: "Model configuration", exact: true }).click();
    await f.page.getByLabel("Effort", { exact: true }).selectOption("low");
    await f.page.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(
      f.page.getByRole("button", { name: "Model configuration", exact: true }),
    ).toContainText("Low");
    await composer.fill("Next request");
    await f.page.getByRole("button", { name: "Send", exact: true }).click();
    f.sendText("Interrupted remainder. ", true);
    await expect.poll(() => f.responses.length).toBe(2);
    f.sendText("Next answer starts here. ");
    await expect
      .poll(() => speechHttpRequests(f.application))
      .toEqual(["First answer.", "Next answer starts here."]);
    await expect(f.page.getByText("Next answer starts here.", { exact: true })).toBeVisible();
    await emitSpeechPcm(f.application, true);
    f.sendText("", true);
    await f.page.getByRole("button", { name: "Exit conversation mode" }).click();
  } finally {
    await f.close();
  }
});

test("invalid provider PCM reaches a dismissible toast through native RPC and leaves the composer usable", async () => {
  const f = await launch();
  try {
    await f.configure();
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    await expect(f.page.getByRole("button", { name: "Mute input" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const composer = f.page.getByRole("combobox", { name: "Message", exact: true });
    await composer.fill("Speak a response");
    await f.page.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => f.responses.length).toBe(1);
    f.sendText("A visible answer. ");
    await expect.poll(() => speechHttpRequests(f.application)).toEqual(["A visible answer."]);
    await emitInvalidSpeechPcm(f.application);
    const toast = f.page.getByRole("alert").filter({ hasText: "Conversation mode unavailable" });
    await expect(toast).toContainText(
      "ElevenLabs returned invalid PCM audio. No automatic retry was made.",
    );
    await expect(
      f.page
        .locator(".workbench-composer")
        .getByText("ElevenLabs returned invalid PCM audio. No automatic retry was made.", {
          exact: true,
        }),
    ).toHaveCount(0);
    await expect(f.page.getByRole("button", { name: "Enter conversation mode" })).toBeVisible();
    await expect
      .poll(() =>
        f.page.evaluate(() =>
          (
            Reflect.get(globalThis, "conversationAudioFixture") as { tracks: MediaStreamTrack[] }
          ).tracks.every((track) => track.readyState === "ended"),
        ),
      )
      .toBe(true);
    await toast.getByRole("button", { name: "Dismiss notification" }).click();
    await expect(toast).toHaveCount(0);
    f.sendText("", true);
    await composer.click();
    await composer.pressSequentially("Continue in text");
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue("Continue in text");
    await expect(f.page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await expect(f.page.getByText("A visible answer.", { exact: true })).toBeVisible();
    expect(await speechHttpRequests(f.application)).toEqual(["A visible answer."]);
  } finally {
    await f.close();
  }
});

test("typed composer retains focus, actual input value and enabled submission across voice-mode transitions", async () => {
  const f = await launch();
  try {
    await f.configure();
    const composer = f.page.getByRole("combobox", { name: "Message", exact: true });
    await composer.click();
    await composer.pressSequentially("Typed draft survives");
    await expect(composer).toHaveValue("Typed draft survives");
    await expect(composer).toBeFocused();
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    await expect(f.page.getByRole("button", { name: "Mute input" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await composer.click();
    await composer.pressSequentially(" and typing works");
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue("Typed draft survives and typing works");
    await expect(f.page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await f.page.getByRole("button", { name: "Exit conversation mode" }).click();
    await composer.click();
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue("Typed draft survives and typing works");
    await expect(f.page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    expect(await speechHttpRequests(f.application)).toEqual([]);
  } finally {
    await f.close();
  }
});

test("speech error toast opens settings and speech can be hidden and re-enabled without affecting text input", async () => {
  const f = await launch();
  try {
    await f.page.getByRole("button", { name: "Enter conversation mode" }).click();
    const toast = f.page.getByRole("alert").filter({ hasText: "Conversation mode unavailable" });
    await expect(toast).toBeVisible();
    await toast.getByText("Configure an ElevenLabs key and voice", { exact: false }).click();
    await expect(f.page.getByRole("region", { name: "Speech output", exact: true })).toBeVisible();
    await expect(toast).toHaveCount(0);
    const enabled = f.page.getByRole("switch", { name: "Enable speech", exact: true });
    await enabled.click();
    await expect(enabled).not.toBeChecked();
    await f.page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await openSession(f.page, "Fixture history");
    await expect(f.page.getByRole("button", { name: "Enter conversation mode" })).toHaveCount(0);
    const composer = f.page.getByRole("combobox", { name: "Message", exact: true });
    await composer.click();
    await composer.pressSequentially("Text chat still works");
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue("Text chat still works");
    await expect(f.page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await openSettings(f.page);
    await f.page.getByRole("button", { name: /Voice & Dictation/ }).click();
    await enabled.click();
    await expect(enabled).toBeChecked();
    await f.page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await openSession(f.page, "Fixture history");
    await expect(f.page.getByRole("button", { name: "Enter conversation mode" })).toBeVisible();
    await expect(composer).toHaveValue("Text chat still works");
    expect(await speechHttpRequests(f.application)).toEqual([]);
  } finally {
    await f.close();
  }
});

test("speech settings accept a masked key and voice selection through native input and select controls", async () => {
  const f = await launch();
  try {
    await f.configure();
    await openSettings(f.page);
    await f.page.getByRole("button", { name: /Voice & Dictation/ }).click();
    const key = f.page.getByLabel("ElevenLabs API key");
    await expect(key).toHaveAttribute("type", "password");
    await expect(key).toHaveValue("");
    await expect(key).toHaveAttribute("placeholder", "••••••••••••••••");
    await expect(f.page.getByRole("button", { name: "Save key", exact: true })).toBeDisabled();
    await expect(f.page.getByText(/Saved and encrypted/)).toBeVisible();
    await expect(f.page.getByLabel("Voice", { exact: true })).toHaveValue("fixture-voice");
    await f.page.reload();
    // Reload starts in global Cake Chat (40566199); reopen Settings explicitly.
    await openSettings(f.page);
    await f.page.getByRole("button", { name: /Voice & Dictation/ }).click();
    await expect(key).toHaveAttribute("placeholder", "••••••••••••••••");
    await key.focus();
    await key.pressSequentially("replacement-fixture-key");
    await expect(key).toBeFocused();
    await expect(key).toHaveValue("replacement-fixture-key");
    await expect(f.page.getByRole("button", { name: "Save key", exact: true })).toBeEnabled();
    await f.page.getByRole("button", { name: "Save key", exact: true }).click();
    await expect(key).toHaveValue("");
    await expect(key).toHaveAttribute("placeholder", "••••••••••••••••");
    expect(await speechHttpRequests(f.application)).toEqual([]);
    await f.page.getByRole("button", { name: "Remove key" }).click();
    await expect(f.page.getByText(/Will be encrypted/)).toBeVisible();
    await expect(key).not.toHaveAttribute("placeholder", "••••••••••••••••");
  } finally {
    await f.close();
  }
});
