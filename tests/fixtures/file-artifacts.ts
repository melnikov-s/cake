import { expect, type Locator } from "@playwright/test";
import type { CakeArtifactV1 } from "../../src/contracts/artifacts/artifact-contract";

/** A tenth of a second of silence. */
function silence() {
  const wav = Buffer.alloc(44 + 1_600);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8_000, 24);
  wav.writeUInt32LE(16_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(1_600, 40);
  return wav.toString("base64");
}

const files = [
  {
    title: "Picture file",
    name: "picture.png",
    mimeType: "image/png",
    data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  },
  { title: "Sound file", name: "sound.wav", mimeType: "audio/wav", data: silence() },
  {
    // A blue square that Chromium recorded.
    title: "Video file",
    name: "video.webm",
    mimeType: "video/webm",
    data: "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwEAAAAAAAG/EU2bdLlNu4tTq4QVSalmU6yBbk27i1OrhBZUrmtTrIGTTbuLU6uEH0O2dVOsgcFNu4xTq4QcU7trU6yCAa3srgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBEiYRDSDcKTYCGQ2hyb21lV0GGQ2hyb21lFlSua6mup9eBAXPFhw64OQjXWnKDgQFV7oEBhoVWX1ZQOOCKsIEQuoEQU8CBAR9DtnUBAAAAAAAA4OeBAKDpob6BAAAA8AIAnQEqEAAQAAAHCIWFiJmEiAEkEBOtUB/AH9AQam9w/vjQC//dgRZUvX//uwL/+ktFeARj/9IcAHWhpqak7oEBpZ8QAgCdASoQABAAAAcIhYWImYSIASQQAGBrAP7/uoMAoLehloEAYwDRAQAAEAkgAMAAwsF/oABAAAB1oZmml+6BAaWS0QEAABAJIADAAMLBf6AAQAAA+4EAoLehloEAyADRAQAAEAkgAMAAwsF/oABAAAB1oZmml+6BAaWS0QEAABAJIADAAMLBf6AAQAAA+4FjHFO7a427i7OBALeG94EB8YHB",
  },
];

export const fileArtifacts = (sessionId: string) =>
  files.map(
    ({ title, name, mimeType, data }) =>
      ({
        protocol: "cake.artifact/v1",
        id: name.replace(".", "-"),
        sessionId,
        revision: 1,
        kind: "file",
        title,
        payload: { name, mimeType, data, byteSize: Buffer.from(data, "base64").length },
        fallback: { markdown: title },
        interaction: { mode: "present" },
      }) satisfies CakeArtifactV1,
  );

/** jsdom loads no media and enforces no content policy, so only a real page shows a blocked file. */
export async function expectFileArtifactLoads(within: Locator, mimeType: string) {
  if (mimeType.startsWith("image/")) {
    const image = within.locator('img[src^="blob:"]');
    await expect
      .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
      .toBeGreaterThan(0);
    return;
  }
  const player = within.locator("audio, video");
  const outcome = await player.evaluate(async (media: HTMLMediaElement) => {
    media.muted = true;
    try {
      await media.play();
      return "plays";
    } catch {
      return media.error?.message ?? "blocked";
    }
  });
  expect(outcome, mimeType).toBe("plays");
}
