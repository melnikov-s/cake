const sampleSide = 32;
const maxSourcePixels = 24_000_000;

const linear = Array.from({ length: 256 }, (_, value) => {
  const srgb = value / 255;
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
});

export function isBrightImageSample(pixels: Uint8ClampedArray): boolean {
  let total = 0;
  let highlights = 0;
  const count = Math.floor(pixels.length / 4);
  for (let i = 0; i < count * 4; i += 4) {
    const red = linear[pixels[i] ?? 0] ?? 0;
    const green = linear[pixels[i + 1] ?? 0] ?? 0;
    const blue = linear[pixels[i + 2] ?? 0] ?? 0;
    const alpha = (pixels[i + 3] ?? 0) / 255;
    const luminance = (0.2126 * red + 0.7152 * green + 0.0722 * blue) * alpha;
    total += luminance;
    if (luminance >= 0.65) highlights++;
  }
  // Shade a bright field or a substantial bright region, not small highlights on a dark image.
  return count > 0 && (total / count >= 0.38 || highlights / count >= 0.25);
}

export type ImageBrightness = "bright" | "dark" | "unknown";

export function sampleImageBrightness(image: HTMLImageElement): ImageBrightness {
  const { naturalWidth, naturalHeight } = image;
  if (naturalWidth * naturalHeight > maxSourcePixels) return "unknown";
  if (!naturalWidth || !naturalHeight) return "dark"; // Broken image: leave the alt fallback visible.
  try {
    const canvas = image.ownerDocument.createElement("canvas");
    canvas.width = Math.max(
      1,
      Math.round((naturalWidth / Math.max(naturalWidth, naturalHeight)) * sampleSide),
    );
    canvas.height = Math.max(
      1,
      Math.round((naturalHeight / Math.max(naturalWidth, naturalHeight)) * sampleSide),
    );
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return "unknown";
    // Only sample the already loaded frame; don't refetch or change the source's CORS mode.
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return isBrightImageSample(context.getImageData(0, 0, canvas.width, canvas.height).data)
      ? "bright"
      : "dark";
  } catch {
    // Tainted canvases (e.g. cross-origin Markdown images) can still have their blinders removed.
    return "unknown";
  }
}
