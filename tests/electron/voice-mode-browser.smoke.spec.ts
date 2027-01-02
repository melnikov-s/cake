import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { constants, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { devices, expect, test, webkit, type FrameLocator, type Page } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";
import { boardSessionId } from "../../scripts/visual-capture/widget-voice-mode";
import { openBrowserSession } from "../integration/fixtures/browser-navigation";
import { openSession } from "./fixtures/workspace-navigation";

/**
 * Voice mode between two real processes: a hidden Cake and Safari's engine at iPad size, with the
 * real recognizer and voice. jsdom has no sound, no network and no second device, and only the
 * desktop app has the voices, the settings and the sharing that a page needs. Opt-in, because it
 * needs the models: a directory with both native helpers, and the two installed models.
 */
const helpers = process.env.CAKE_VOICE_TEST_HELPERS;
const recognizer = process.env.CAKE_DICTATION_TEST_MODEL;
const voice = process.env.CAKE_SPEECH_TEST_MODEL;
const repositoryRoot = resolve(import.meta.dirname, "../..");
const shots = join(repositoryRoot, ".visual-captures/voice-mode-browser");
const { defaultBrowserType: _, ...tablet } = devices["iPad Pro 11 landscape"];
const run = promisify(execFile);
const sessionTitle = "Explain how Cake";

const clips = {
  left: "What is the box on the left for?",
  right: "And what does the right box do?",
  long: "Please explain the arrow in more detail.",
  interruption: "No, I mean the other box instead.",
  board: "Move this box down a little.",
  mac: "What is the arrow for?",
} as const;
type Clip = keyof typeof clips;
/** What the agent says, by a word of the question. It writes a sentence every 700 ms. */
const answers: readonly (readonly [RegExp, readonly string[]])[] = [
  [/other box/i, ["Sorry, the other box is the interface."]],
  [/left/i, ["The left box is the client.", "It sends every request."]],
  [/right/i, ["The right box is the interface.", "It answers the client."]],
  [
    /detail/i,
    [
      "The arrow shows the direction of the requests.",
      "Each request begins in the client and travels over the network.",
      "The interface checks who is asking before it does anything.",
      "After that it reads the stored data and prepares the answer.",
      "The answer goes back the same way, although the picture leaves that out.",
    ],
  ],
  [/move/i, ["Done, the box is lower now."]],
  [/arrow/i, ["The arrow is the request."]],
];

interface Reply {
  readonly question: string;
  readonly receivedAt: number;
  firstTextAt?: number;
}

/** An agent that answers by script and writes down when it was asked. */
async function scriptedAgent() {
  const replies: Reply[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const receivedAt = Date.now();
    const { messages } = JSON.parse(body) as {
      messages: { role: string; content: string | { text?: string }[] }[];
    };
    const { content } = messages.findLast(({ role }) => role === "user")!;
    const question =
      typeof content === "string" ? content : content.map(({ text }) => text ?? "").join("\n");
    const said = question.split("-->\n\n").at(-1)!.split("\n\n<")[0]!.trim();
    const answer = answers.find(([word]) => word.test(said))?.[1] ?? ["I see."];
    const reply: Reply = { question: said, receivedAt };
    replies.push(reply);
    response.writeHead(200, { "content-type": "text/event-stream" });
    await write(response, answer, reply);
  });
  const write = async (response: ServerResponse, sentences: readonly string[], reply: Reply) => {
    const send = (delta: object, finish: string | null = null) =>
      response.write(
        `data: ${JSON.stringify({ id: "a", object: "chat.completion.chunk", created: 0, model: "visual-fixture", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
      );
    for (const sentence of sentences) {
      if (response.destroyed) return;
      reply.firstTextAt ??= Date.now();
      send({ content: `${sentence} ` });
      // test-time: process — A model writes its sentences over time, and the voice starts with the first.
      await new Promise((done) => setTimeout(done, 700));
    }
    send({}, "stop");
    response.end("data: [DONE]\n\n");
  };
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    replies,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

interface Heard {
  readonly at: number;
  readonly seconds: number;
  stoppedAt?: number;
}
interface VoiceTest {
  echo: number;
  readonly open: number;
  readonly opened: number;
  readonly heard: Heard[];
  say(sound: string): Promise<{ from: number; to: number }>;
}

/**
 * Runs in the page before Cake. The microphone hears what the test plays into it, and with `echo`
 * also Cake's own voice, as from the speaker of the same device. Nothing reaches the real speakers.
 */
function simulateAudio() {
  if (window !== window.top) return;
  const now = () => performance.timeOrigin + performance.now();
  let microphone: { context: AudioContext; output: MediaStreamAudioDestinationNode } | undefined;
  let voice: { context: AudioContext; tap: MediaStreamAudioDestinationNode } | undefined;
  let echoGain: GainNode | undefined;
  let echo = 0;
  let open = 0;
  let opened = 0;
  const heard: Heard[] = [];
  const loud = (data: Float32Array, from: number, step: number) => {
    for (let index = from; index >= 0 && index < data.length; index += step)
      if (Math.abs(data[index]!) > 0.01) return index;
    return -1;
  };
  const connectEcho = () => {
    if (!microphone || !voice) return;
    echoGain = new GainNode(microphone.context, { gain: echo });
    microphone.context
      .createMediaStreamSource(voice.tap.stream)
      .connect(echoGain)
      .connect(microphone.output);
  };
  MediaDevices.prototype.getUserMedia = async () => {
    const context = new AudioContext();
    const output = context.createMediaStreamDestination();
    microphone = { context, output };
    connectEcho();
    open++;
    opened++;
    const track = output.stream.getAudioTracks()[0]!;
    const stop = track.stop.bind(track);
    track.stop = () => {
      if (track.readyState === "live") open--;
      stop();
    };
    return output.stream;
  };
  const create = AudioContext.prototype.createBufferSource;
  AudioContext.prototype.createBufferSource = function () {
    const node = create.call(this);
    const context = this;
    if (voice?.context !== context) {
      voice = { context, tap: context.createMediaStreamDestination() };
      connectEcho();
    }
    const { tap } = voice;
    const silent = new GainNode(context, { gain: 0 });
    silent.connect(context.destination);
    const connect = node.connect.bind(node) as (target: AudioNode) => AudioNode;
    node.connect = ((target: AudioNode) => {
      if (target !== context.destination) return connect(target);
      connect(tap);
      return connect(silent);
    }) as typeof node.connect;
    const start = node.start.bind(node);
    let sound: Heard | undefined;
    node.start = (at = 0) => {
      const first = loud(node.buffer!.getChannelData(0), 0, 1);
      if (first >= 0) {
        const wait = Math.max(0, at - context.currentTime) + first / node.buffer!.sampleRate;
        sound = { at: now() + wait * 1_000, seconds: node.buffer!.duration };
        heard.push(sound);
      }
      start(at);
    };
    const stop = node.stop.bind(node);
    node.stop = () => {
      if (sound) sound.stoppedAt = now();
      stop();
    };
    return node;
  };
  const api: VoiceTest = {
    heard,
    get open() {
      return open;
    },
    get opened() {
      return opened;
    },
    get echo() {
      return echo;
    },
    set echo(gain) {
      echo = gain;
      if (echoGain) echoGain.gain.value = gain;
    },
    async say(sound) {
      const { context, output } = microphone!;
      const bytes = Uint8Array.from(atob(sound), (character) => character.charCodeAt(0));
      const buffer = await context.decodeAudioData(bytes.buffer);
      const data = buffer.getChannelData(0);
      const source = new AudioBufferSourceNode(context, { buffer });
      source.connect(output);
      const from = now();
      source.start();
      return {
        from: from + (loud(data, 0, 1) / buffer.sampleRate) * 1_000,
        to: from + (loud(data, data.length - 1, -1) / buffer.sampleRate) * 1_000,
      };
    },
  };
  Object.assign(window, { voiceTest: api });
}

interface Devices {
  readonly mac: Page;
  readonly ipad: Page;
  readonly agent: Awaited<ReturnType<typeof scriptedAgent>>;
  enter(page: Page): Promise<void>;
  say(page: Page, clip: Clip): Promise<{ from: number; to: number }>;
  turn(
    page: Page,
    clip: Clip,
  ): Promise<{ question: string; speechEndToAskedMs: number; firstTextToSoundMs: number }>;
}

/** A hidden Cake that shares itself, and an iPad in the same chat. */
async function onMacAndIpad(use: (devices: Devices) => Promise<void>) {
  test.skip(!helpers || !recognizer || !voice, "Needs the native helpers and both models");
  test.skip(!existsSync(webkit.executablePath()), "Needs Playwright's WebKit");
  test.setTimeout(10 * 60_000);
  const root = await mkdtemp(join(tmpdir(), "cake-voice-browser-"));
  const paths = {
    cakeHome: join(root, "cake-home"),
    project: join(root, "project"),
    userData: join(root, "user-data"),
  };
  await mkdir(shots, { recursive: true });
  const sounds = new Map<Clip, string>();
  for (const [name, text] of Object.entries(clips)) {
    const [aiff, wav] = [join(root, `${name}.aiff`), join(root, `${name}.wav`)];
    await run("/usr/bin/say", ["-v", "Samantha", "-o", aiff, text]);
    await run("/usr/bin/afconvert", ["-f", "WAVE", "-d", "LEI16@48000", "-c", "1", aiff, wav]);
    sounds.set(name as Clip, (await readFile(wav)).toString("base64"));
  }
  const agent = await scriptedAgent();
  await findVisualCaptureScenario("widget-voice-mode")!.seed(paths, "light");
  const models = join(paths.cakeHome, "pi", "models.json");
  const configured = JSON.parse(await readFile(models, "utf8"));
  Object.assign(configured.providers.anthropic, { baseUrl: agent.url, api: "openai-completions" });
  await writeFile(models, JSON.stringify(configured));
  await writeFile(
    join(paths.userData, "dictation", "settings.json"),
    JSON.stringify({ modelPath: recognizer }),
  );
  const installed = join(paths.userData, "speech-output", "phonon", "model");
  await rm(installed, { recursive: true, force: true });
  await cp(voice!, installed, { recursive: true, mode: constants.COPYFILE_FICLONE });
  await writeFile(
    join(paths.userData, "desktop-sharing.json"),
    JSON.stringify({ version: 1, preferences: { bind: "127.0.0.1", port: 0 } }),
  );

  const application = await electron.launch({
    args: [repositoryRoot, "--autoplay-policy=no-user-gesture-required"],
    cwd: repositoryRoot,
    env: {
      ...process.env,
      ELECTRON_RENDERER_URL: "",
      CAKE_SMOKE_DICTATION_HELPER: join(helpers!, "cake-dictation"),
      CAKE_ELECTRON_USER_DATA: paths.userData,
      CAKE_HOME: paths.cakeHome,
      PI_CODING_AGENT_DIR: join(paths.cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  const browser = await webkit.launch();
  const consoleLines: string[] = [];
  try {
    const mac = await application.firstWindow();
    mac.setDefaultTimeout(20_000);
    await openSession(mac, sessionTitle);
    await mac.evaluate(simulateAudio);
    await mac
      .getByRole("button", { name: /^Browser sharing: Offline/ })
      .first()
      .click();
    const panel = mac.getByRole("dialog", { name: "Browser sharing" });
    await panel.getByRole("button", { name: "Go online", exact: true }).click();
    await expect(panel).toContainText(/http:\/\/127\.0\.0\.1:\d+/, { timeout: 20_000 });
    const url = /http:\/\/127\.0\.0\.1:\d+\//.exec(await panel.innerText())![0];
    await mac.keyboard.press("Escape");

    const profile = await browser.newContext(tablet);
    const ipad = await profile.newPage();
    ipad.setDefaultTimeout(20_000);
    ipad.on("console", (message) => consoleLines.push(message.text()));
    // What Cake heard. The app itself never logs words.
    ipad.on("websocket", (socket) =>
      socket.on("framereceived", ({ payload }) => {
        const heard = /"value":\{"text":"([^"]*)"/.exec(payload.toString());
        if (heard) consoleLines.push(`${new Date().toISOString()} heard ${heard[1]}`);
      }),
    );
    await ipad.addInitScript(simulateAudio);
    await ipad.goto(url);
    await openBrowserSession(ipad, boardSessionId, { tap: true });

    const enter = async (page: Page) => {
      const voiceMode = page.getByRole("button", { name: "Enter voice mode" });
      // On the Mac, the rail stays open over the composer while its button has the focus.
      if (page === mac) await voiceMode.press("Enter");
      else await voiceMode.tap();
      await expect(page.getByRole("button", { name: "Mute input" })).toBeVisible({
        timeout: 120_000,
      });
    };
    const say = (page: Page, clip: Clip) =>
      page.evaluate(
        (sound) => (window as unknown as { voiceTest: VoiceTest }).voiceTest.say(sound),
        sounds.get(clip)!,
      );
    /** One question and its answer, with the two times that make it feel like a conversation. */
    const turn = async (page: Page, clip: Clip) => {
      const asked = agent.replies.length;
      const before = (await state(page)).heard.length;
      const { to } = await say(page, clip);
      await expect.poll(() => agent.replies.length, { timeout: 30_000 }).toBe(asked + 1);
      await expect
        .poll(async () => (await state(page)).heard.length, { timeout: 30_000 })
        .toBeGreaterThan(before);
      const reply = agent.replies[asked]!;
      const first = (await state(page)).heard[before]!;
      return {
        question: reply.question,
        speechEndToAskedMs: Math.round(reply.receivedAt - to),
        firstTextToSoundMs: Math.round(first.at - reply.firstTextAt!),
      };
    };
    await use({ mac, ipad, agent, enter, say, turn });
  } catch (error) {
    await browser
      .contexts()[0]
      ?.pages()[0]
      ?.screenshot({ path: join(shots, "failure.png") });
    await application.windows()[0]?.screenshot({ path: join(shots, "failure-mac.png") });
    console.log(consoleLines.slice(-90).join("\n"));
    console.log(JSON.stringify(agent.replies));
    throw error;
  } finally {
    await browser.close();
    await application.close();
    agent.close();
    await rm(root, { recursive: true, force: true });
  }
}

const state = (page: Page) =>
  page.evaluate(() => {
    const { heard, open, opened } = (window as unknown as { voiceTest: VoiceTest }).voiceTest;
    return { heard, open, opened, now: performance.timeOrigin + performance.now() };
  });
/** Nothing is scheduled or being made any more. */
const silent = async (page: Page) => {
  let last = 0;
  await expect
    .poll(
      async () => {
        const { heard, now } = await state(page);
        last = Math.max(
          0,
          ...heard.map(({ at, seconds, stoppedAt }) => stoppedAt ?? at + seconds * 1_000),
        );
        return now - last;
      },
      { timeout: 60_000 },
    )
    .toBeGreaterThan(1_500);
};
test("a spoken conversation in a chat on an iPad", () =>
  onMacAndIpad(async ({ mac, ipad, agent, enter, say, turn }) => {
    const measure = async (page: Page, device: string) => {
      const turns = [];
      for (const clip of ["left", "right", "left", "right", "left"] as const) {
        turns.push(await turn(page, clip));
        await silent(page);
      }
      console.log(JSON.stringify({ device, turns }, null, 1));
      return turns;
    };

    await enter(ipad);
    expect((await state(mac)).open).toBe(0);
    await ipad.screenshot({ path: join(shots, "chat-listening.png") });
    for (const { question } of await measure(ipad, "ipad"))
      expect(question).toMatch(/what (is|does) the (box on the left|right box)/i);
    // The Mac made the sound, and stays silent itself.
    expect((await state(mac)).heard).toEqual([]);

    // Its own voice comes back through the microphone.
    await ipad.evaluate(() => {
      (window as unknown as { voiceTest: VoiceTest }).voiceTest.echo = 0.4;
    });
    const asked = agent.replies.length;
    await turn(ipad, "long");
    await ipad.screenshot({ path: join(shots, "chat-answering.png") });
    await silent(ipad);
    expect(agent.replies.length).toBe(asked + 1);
    expect((await state(ipad)).heard.filter(({ stoppedAt }) => stoppedAt)).toEqual([]);
    await expect(ipad.getByRole("combobox", { name: "Message" })).toHaveValue("");

    // Words said over the answer wait for Send, with the echo still there.
    await turn(ipad, "long");
    const interruption = await say(ipad, "interruption");
    const send = ipad.getByRole("button", { name: "Send now" });
    await expect(send).toBeVisible();
    await expect.poll(async () => (await state(ipad)).now).toBeGreaterThan(interruption.to + 300);
    expect((await state(ipad)).heard.filter(({ stoppedAt }) => stoppedAt)).toEqual([]);
    const pressed = (await state(ipad)).now;
    await send.tap();
    await expect
      .poll(async () => (await state(ipad)).heard.some(({ stoppedAt }) => stoppedAt))
      .toBe(true);
    const stopped = (await state(ipad)).heard.find(({ stoppedAt }) => stoppedAt)!.stoppedAt!;
    console.log(
      JSON.stringify({
        interruptedAfterMs: Math.round(stopped - pressed),
        interruptionLastsMs: Math.round(interruption.to - interruption.from),
      }),
    );
    await expect.poll(() => agent.replies.length, { timeout: 20_000 }).toBe(asked + 3);
    expect(agent.replies.at(-1)!.question).toMatch(/I mean the other box/i);
    await silent(ipad);

    // The Mac takes over, and gives it back.
    await enter(mac);
    await expect(ipad.getByText("Voice mode ended because it started on your Mac.")).toBeVisible();
    expect((await state(ipad)).open).toBe(0);
    await ipad.screenshot({ path: join(shots, "chat-taken-over.png") });
    const heardOnIpad = (await state(ipad)).heard.length;
    await turn(mac, "mac");
    await silent(mac);
    expect((await state(ipad)).heard).toHaveLength(heardOnIpad);
    await measure(mac, "mac");
    await enter(ipad);
    await expect(mac.getByText("Voice mode ended because it started on your iPad.")).toBeVisible();
    expect((await state(mac)).open).toBe(0);
    await ipad.getByRole("button", { name: "Exit voice mode" }).tap();
    await expect.poll(async () => (await state(ipad)).open).toBe(0);
  }));

test("a spoken conversation on a board with the Pencil of an iPad", () =>
  onMacAndIpad(async ({ ipad, agent, say }) => {
    await ipad
      .getByRole("button", { name: /^(View Board fullscreen|Fullscreen)$/ })
      .last()
      .tap();
    const board = ipad.getByRole("dialog", { name: "Board" });
    await board.getByRole("button", { name: "Voice mode", exact: true }).tap();
    const status = board.getByRole("status");
    await expect(status).toHaveText("Listening", { timeout: 60_000 });
    await ipad.screenshot({ path: join(shots, "board-listening.png") });
    const frame = ipad.locator('iframe[title="Board"]').last().contentFrame();
    const questions = agent.replies.length;
    const spoken = await say(ipad, "board");
    await stroke(frame);
    await expect.poll(() => agent.replies.length, { timeout: 30_000 }).toBe(questions + 1);
    const drawn = agent.replies.at(-1)!;
    console.log(
      JSON.stringify({
        board: drawn.question,
        speechEndToAskedMs: Math.round(drawn.receivedAt - spoken.to),
      }),
    );
    expect(drawn.question).toMatch(/\[\^1\]/);
    expect(drawn.question.replaceAll(/ ?\[\^1\]/g, "")).toMatch(/move this box down a little/i);
    await expect(status).toHaveText("Answering");
    await ipad.screenshot({ path: join(shots, "board-answering.png") });
    await silent(ipad);
    await board.getByRole("button", { name: "Mute" }).tap();
    await expect(status).toHaveText("Muted");
    // An iPad plays a page's sound only while the page has a microphone.
    expect((await state(ipad)).open).toBe(1);
    await ipad.screenshot({ path: join(shots, "board-muted.png") });
    await board.getByRole("button", { name: "End voice mode" }).tap();
    await expect.poll(async () => (await state(ipad)).open).toBe(0);
  }));

/** One stroke of the Pencil. Playwright has no pen. */
async function stroke(frame: FrameLocator) {
  const board = frame.locator("#board");
  const pen = { pointerType: "pen", pointerId: 7, isPrimary: true, bubbles: true, pressure: 0.5 };
  await board.dispatchEvent("pointerdown", { ...pen, clientX: 200, clientY: 200 });
  await board.dispatchEvent("pointermove", { ...pen, clientX: 260, clientY: 240 });
  await board.dispatchEvent("pointerup", { ...pen, clientX: 300, clientY: 260 });
}
