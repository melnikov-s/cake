import { expect, type Page, type WebSocketRoute } from "@playwright/test";
import { unframePackets } from "../../src/contracts/dictation/opus-packets.ts";
import { DETECTOR_FRAME_SAMPLES } from "../../src/contracts/speech/voice-mode-data.ts";
import { browserRail } from "../../tests/integration/fixtures/browser-navigation.ts";
import { rpcFrames } from "../../tests/integration/fixtures/rpc-frames.ts";
import { preparePhoneScreen } from "./phone-screens.ts";

/** Dictation in the browser app. The page records for real; only the microphone and the Mac are scripted. */
export const phoneDictationScenario = {
  name: "browser-phone-dictation",
  description:
    "Dictation in the browser app at phone size: the button, recording, transcribing and every problem, with a synthetic microphone and scripted answers of the Mac",
  states: [
    "default",
    "recording",
    "offline",
    "paused",
    "transcribing",
    "loading",
    "no-answer",
    "elsewhere",
    "failed",
    "empty",
    "unavailable",
    "no-access",
    "unsupported",
    "lost",
    "leaving",
  ],
} as const;

const PACKET_SAMPLES = 320;
const scripted = ["recordedDictation.", "voiceMode.listen", "voiceMode.recognize"];

type Listen = { readonly offset: number; readonly packets: string; readonly judged: number };

/** Call it before the page loads. */
export async function installPhoneDictation(page: Page, state: string) {
  await page.addInitScript((state) => {
    if (state === "unsupported") Reflect.deleteProperty(window, "AudioEncoder");
    // WebKit can recreate `navigator.mediaDevices` and forget what was set on it.
    MediaDevices.prototype.getUserMedia = async () => {
      if (state === "no-access") throw new DOMException("Denied", "NotAllowedError");
      const context = new AudioContext();
      const voice = new OscillatorNode(context, { frequency: 170, type: "sawtooth" });
      const loudness = new GainNode(context, { gain: 0 });
      // Uneven words with pauses between them.
      for (let word = 0, at = 0.05; word < 200; word++) {
        const length = 0.12 + ((word * 37) % 23) / 70;
        loudness.gain.setTargetAtTime(0.04 + ((word * 53) % 31) / 90, at, 0.03);
        loudness.gain.setTargetAtTime(0.002, at + length, 0.05);
        at += length + 0.05 + ((word * 29) % 17) / 80;
      }
      const output = context.createMediaStreamDestination();
      voice.connect(loudness).connect(output);
      voice.start();
      Object.assign(window, { testMicrophone: output.stream.getAudioTracks()[0] });
      return output.stream;
    };
  }, state);

  const sockets = new Set<WebSocketRoute>();
  let offline = false;
  const frames = rpcFrames();
  await page.routeWebSocket("**/rpc", (socket) => {
    if (offline) return void socket.close();
    const server = socket.connectToServer();
    const { fromPage } = frames.connection();
    sockets.add(socket);
    const answered = new Set<string | number | undefined>();
    const succeed = (requestId: unknown, value: unknown) =>
      socket.send(JSON.stringify({ _tag: "Exit", requestId, exit: { _tag: "Success", value } }));
    socket.onMessage((message) => {
      const [request] = fromPage(message);
      const requestId = request?.requestId ?? request?.id;
      const tag = request?.tag;
      if (!scripted.some((prefix) => tag?.startsWith(prefix))) {
        // The page acknowledges parts of a stream that the server never sent.
        if (!answered.has(requestId)) server.send(message);
        return;
      }
      answered.add(requestId);
      const { payload } = JSON.parse(String(message)) as { payload: Listen };
      if (tag === "recordedDictation.observeAvailability")
        socket.send(
          JSON.stringify({
            _tag: "Chunk",
            requestId,
            values: [
              state === "unavailable"
                ? {
                    problem:
                      "Your Mac has no speech model yet. In Cake on your Mac, open Settings → Voice & Dictation and download it.",
                  }
                : {},
            ],
          }),
        );
      if (tag === "recordedDictation.report") succeed(requestId, null);
      if (tag === "voiceMode.listen" && state === "loading")
        setTimeout(
          () =>
            succeed(requestId, {
              received: payload.offset,
              from: payload.judged,
              speech: [],
              waitingFor: "model",
            }),
          500,
        );
      else if (tag === "voiceMode.listen" && state !== "no-answer") {
        const packets = unframePackets(Buffer.from(payload.packets, "base64"))!;
        const received = payload.offset + packets.length * PACKET_SAMPLES;
        const frames = Math.floor((received - payload.judged) / DETECTOR_FRAME_SAMPLES);
        succeed(requestId, {
          received,
          from: payload.judged,
          speech: Array.from({ length: Math.max(0, frames) }, () => state !== "empty"),
        });
      }
      // Without an answer the page goes on transcribing.
      if (tag !== "voiceMode.recognize" || state === "transcribing") return;
      if (state !== "failed") succeed(requestId, { text: "Check the last three orders" });
      else
        socket.send(
          JSON.stringify({
            _tag: "Exit",
            requestId,
            exit: {
              _tag: "Failure",
              cause: [
                {
                  _tag: "Fail",
                  error: {
                    _tag: "RecordedDictationError",
                    code: "engine",
                    message: "The native speech engine stopped responding.",
                  },
                },
              ],
            },
          }),
        );
    });
  });
  return {
    disconnect: () => {
      offline = true;
      for (const socket of sockets) void socket.close();
    },
  };
}

export async function preparePhoneDictation(
  page: Page,
  state: string,
  { disconnect }: Awaited<ReturnType<typeof installPhoneDictation>>,
) {
  await preparePhoneScreen(page, "default");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const bar = page.getByRole("group", { name: "Dictation" });
  const notice = page.locator('[data-slot="recording-notice"]');
  await expect(button("Dictate")).toBeVisible();
  if (state === "default") return;
  if (state === "leaving") {
    await page.getByRole("combobox", { name: "Message" }).fill("/schedule");
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Schedule a message" });
    await dialog.getByRole("button", { name: "Dictate" }).tap();
    await expect(page.getByRole("timer")).toHaveText("0:02", { timeout: 15_000 });
    await dialog.getByRole("button", { name: "Cancel", exact: true }).tap();
    await expect(page.getByRole("alertdialog", { name: "Discard dictation?" })).toBeVisible();
    return;
  }
  await button("Dictate").tap();
  if (["unavailable", "no-access", "unsupported"].includes(state)) {
    await expect(notice).toBeVisible();
    return;
  }
  await expect(page.getByRole("timer")).toHaveText("0:07", { timeout: 15_000 });
  if (state === "offline") {
    disconnect();
    await expect(notice).toBeVisible();
  }
  if (state === "paused") {
    await page.evaluate(() => {
      const { testMicrophone } = window as unknown as { testMicrophone: MediaStreamTrack };
      testMicrophone.dispatchEvent(new Event("ended"));
    });
    await expect(button("Resume")).toBeVisible();
  }
  if (state === "elsewhere") {
    await (
      await browserRail(page)
    )
      .getByRole("button", { name: /^Open Project Chat for orchard-web/ })
      .click();
    await expect(button("Go to the chat you are dictating in")).toBeVisible();
  }
  if (state === "lost") {
    await page.reload();
    await expect(notice).toBeVisible();
  }
  if (["transcribing", "loading", "no-answer", "failed", "empty"].includes(state)) {
    await button("Transcribe and send").tap();
    if (state === "transcribing") await expect(bar).toHaveAttribute("data-phase", "transcribing");
    else if (state === "no-answer")
      await expect(bar.getByText("Waiting for your Mac…")).toBeVisible({ timeout: 10_000 });
    else await expect(notice).toBeVisible();
  }
}
