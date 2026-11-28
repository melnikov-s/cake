import { expect, it } from "vitest";
import {
  isBrightImageSample,
  sampleImageBrightness,
} from "../../../src/renderer/lib/image-brightness";

const white = [255, 255, 255, 255];
const black = [0, 0, 0, 255];

it("shades bright fields and large bright regions but not dark images, tiny highlights, or transparency", () => {
  for (const [pixels, expected] of [
    [white, true],
    [[...white, ...black, ...black, ...black], true],
    [[...white, ...black, ...black, ...black, ...black], false],
    [black, false],
    [[255, 255, 255, 0], false],
  ] as const) {
    expect(isBrightImageSample(new Uint8ClampedArray(pixels))).toBe(expected);
  }
});

it("does not sample oversized images and leaves broken-image fallback text visible", () => {
  const image = (naturalWidth: number, naturalHeight: number) =>
    ({ naturalWidth, naturalHeight }) as HTMLImageElement;
  expect(sampleImageBrightness(image(5_000, 5_000))).toBe("unknown");
  expect(sampleImageBrightness(image(0, 0))).toBe("dark");
});
