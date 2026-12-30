import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { BrowserContext, Page } from "@playwright/test";

/** What the fixture hears while a screenshot is recorded: text, start and end in milliseconds. */
const spokenWords = [
  ["Okay,", 600, 900],
  ["these", 1000, 1200],
  ["buttons", 1250, 1700],
  ["should", 3000, 3300],
  ["move", 3350, 3600],
  ["down", 3650, 3900],
  ["here.", 3950, 4300],
  ["And", 7000, 7200],
  ["this", 7250, 7450],
  ["one", 7500, 7800],
  ["we", 9200, 9350],
  ["don't", 9400, 9600],
  ["need", 9650, 9850],
  ["anymore.", 9900, 10_400],
] as const;

/** Replace native recognition and microphone audio, not the dictation UI or workflow. */
export async function seedCaptureDictation(userData: string) {
  const model = join(userData, "dictation", "model");
  await mkdir(model, { recursive: true });
  await writeFile(
    join(userData, "dictation", "settings.json"),
    JSON.stringify({ modelPath: model }),
  );
  const helper = join(userData, "capture-dictation");
  await writeFile(
    helper,
    `#!${process.execPath}
const readline = require('node:readline');
const speech = new Set();
const received = new Map();
const spoken = ${JSON.stringify(spokenWords)};
process.stdout.write(JSON.stringify({ready:true})+'\\n');
readline.createInterface({input:process.stdin}).on('line', (line) => {
  const request = JSON.parse(line);
  if (request.operation === 'detectSpeech') {
    const pcm = Buffer.from(request.pcm, 'base64'); let voiced = 0;
    for (let offset = 0; offset < pcm.length; offset += 4) if (Math.abs(pcm.readFloatLE(offset)) >= 0.015) voiced++;
    process.stdout.write(JSON.stringify({speech: voiced > pcm.length / 8})+'\\n');
    return;
  }
  if (request.operation === 'endRound') {
    speech.clear();
    process.stdout.write(JSON.stringify({roundEnded:true})+'\\n');
    return;
  }
  const pcm = Buffer.from(request.pcm || '', 'base64');
  for (let offset = 0; offset < pcm.length; offset += 4) {
    if (Math.abs(pcm.readFloatLE(offset)) >= 0.015) speech.add(request.utteranceId);
  }
  if (request.wordTimes) {
    const heard = (received.get(request.utteranceId) || 0) + pcm.length / 64;
    received.set(request.utteranceId, heard);
    const words = spoken.filter((word) => word[2] <= heard)
      .map(([text, startMs, endMs]) => ({ text, startMs, endMs }));
    process.stdout.write(JSON.stringify({ text: words.map((word) => word.text).join(' '), words })+'\\n');
    return;
  }
  const text = speech.has(request.utteranceId) ? 'Fixture dictated annotation' : '';
  if (request.final) speech.delete(request.utteranceId);
  process.stdout.write(JSON.stringify({text})+'\\n');
});
`,
  );
  await chmod(helper, 0o755);
}

function replaceMicrophone() {
  const source = new AudioContext();
  const stream = source.createMediaStreamDestination().stream;
  navigator.mediaDevices.getUserMedia = async () => stream;
  const WorkletNode = AudioWorkletNode;
  globalThis.AudioWorkletNode = class extends WorkletNode {
    constructor(context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
      super(context, name, options);
      this.port.addEventListener("message", (event) => {
        // Suppress real microphone PCM, not the drain acknowledgement awaited by Submit.
        if (event.isTrusted && event.data !== "flushed") event.stopImmediatePropagation();
      });
      Object.assign(globalThis, { captureDictationProcessor: this });
    }
  };
}

export async function installCaptureMicrophone(page: Page) {
  await page.evaluate(replaceMicrophone);
}

/** For windows that open the microphone before a test can reach them. */
export async function installCaptureMicrophoneInNewWindows(context: BrowserContext) {
  await context.addInitScript(replaceMicrophone);
}

/** Sound as a microphone delivers it, in real time, from when the page opens one. */
export async function speakToCapture(page: Page) {
  await page.waitForFunction(() => Reflect.has(globalThis, "captureDictationProcessor"));
  await page.evaluate(() => {
    // SAFETY: installCaptureMicrophone put the page's own worklet node there.
    const processor = Reflect.get(globalThis, "captureDictationProcessor") as AudioWorkletNode;
    // test-time: process — Supply a continuous microphone waveform to the actual audio worklet.
    setInterval(() => {
      const level = 0.05 + 0.05 * Math.abs(Math.sin(performance.now() / 170));
      processor.port.dispatchEvent(
        new MessageEvent("message", { data: new Float32Array(1600).fill(level) }),
      );
    }, 100);
  });
}
