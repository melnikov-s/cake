import { Option, Schema } from "effect";
import {
  captureDrawingPoints,
  type CapturePoint,
  type CaptureRect,
} from "../../contracts/desktop/screen-capture-data";
import { DEFAULT_CAPTURE_ANNOTATION_COLOR } from "../../utils/capture-annotation-colors";
import { layoutCapture } from "./capture-layout";
import { captureBox, type CaptureMark } from "./capture-marks";
import { DrawingElement, markedElements } from "./marked-elements";
import { paintCapture } from "./render-capture";

export interface DrawingView extends CapturePoint {
  zoom: number;
}
export const toScene = (point: CapturePoint, view: DrawingView) => ({
  x: (point.x - view.x) / view.zoom,
  y: (point.y - view.y) / view.zoom,
});

export function paintMarks(
  context: CanvasRenderingContext2D,
  marks: readonly CaptureMark[],
  view: DrawingView,
  width: number,
  height: number,
) {
  const project = ({ x, y }: CapturePoint) => ({
    x: x * view.zoom + view.x,
    y: y * view.zoom + view.y,
  });
  const projected = marks.flatMap(({ number, drawings }) =>
    drawings.map((drawing) =>
      drawing.kind === "freehand"
        ? { ...drawing, number, points: drawing.points.map(project) }
        : { ...drawing, number, start: project(drawing.start), end: project(drawing.end) },
    ),
  );
  const layout = layoutCapture(projected, width, height, { x: 0, y: 0, width, height });
  paintCapture(context, undefined, layout, DEFAULT_CAPTURE_ANNOTATION_COLOR);
}

interface Region {
  rect: CaptureRect;
  marks: CaptureMark[];
}
const overlaps = (a: CaptureRect, b: CaptureRect) =>
  a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height;
const corner = (rect: CaptureRect) => ({ x: rect.x + rect.width, y: rect.y + rect.height });

/** Context and resolution are in scene units, never pixels of the current viewport. */
export function drawingRegions(marks: readonly CaptureMark[]) {
  const regions: Region[] = [];
  for (const mark of marks) {
    const box = captureBox(mark.drawings.flatMap(captureDrawingPoints));
    let rect = { x: box.x - 150, y: box.y - 150, width: box.width + 300, height: box.height + 300 };
    const group = [mark];
    for (let i = regions.length - 1; i >= 0; i--) {
      const other = regions[i]!;
      if (!overlaps(rect, other.rect)) continue;
      const union = captureBox([rect, corner(rect), other.rect, corner(other.rect)]);
      // Long chains of nearby marks must not shrink the whole drawing to a thumbnail.
      if (Math.max(union.width, union.height) > 2048) continue;
      rect = union;
      group.unshift(...other.marks);
      regions.splice(i, 1);
    }
    regions.push({ rect, marks: group.sort((a, b) => a.number - b.number) });
  }
  return regions
    .sort((a, b) => a.marks[0]!.number - b.marks[0]!.number)
    .map((region) => ({
      ...region,
      scale: Math.min(2, 2048 / Math.max(region.rect.width, region.rect.height)),
    }));
}

const decodeElement = Schema.decodeUnknownOption(DrawingElement);

/** The numbers let the agent tell what was picked from what only happens to be close. */
function describeMark(mark: CaptureMark, elements: readonly DrawingElement[]) {
  const { picked, nearby } = markedElements(mark, elements);
  return [
    `[${mark.number}]`,
    picked.length && `element IDs: ${picked.join(", ")}`,
    nearby.length && `${picked.length ? "" : "touches nothing, "}nearby: ${nearby.join(", ")}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** An isolated reply port per region. No URLs, text, destinations or actions from the widget. */
export async function drawingCrops(port: MessagePort, marks: readonly CaptureMark[]) {
  const regions = drawingRegions(marks);
  if (regions.length > 20) throw new Error("Send up to 20 separate regions at once.");
  const attachments = [];
  const captions = [];
  let total = 0;
  for (const { rect, marks: group, scale } of regions) {
    const width = Math.ceil(rect.width * scale);
    const height = Math.ceil(rect.height * scale);
    const { bitmap, elements } = await new Promise<{
      bitmap: ImageBitmap;
      elements: DrawingElement[];
    }>((resolve, reject) => {
      const { port1, port2 } = new MessageChannel();
      const fail = () => {
        port1.close();
        reject(new Error("Could not render the drawing. Try sending again."));
      };
      const timer = setTimeout(fail, 15000);
      port1.onmessage = ({ data }) => {
        clearTimeout(timer);
        port1.close();
        const bitmap: unknown = data?.bitmap;
        if (!(bitmap instanceof ImageBitmap)) return fail();
        if (bitmap.width !== width || bitmap.height !== height) {
          bitmap.close();
          return fail();
        }
        const reported: unknown[] = Array.isArray(data.elements)
          ? data.elements.slice(0, 2000)
          : [];
        resolve({
          bitmap,
          elements: reported.flatMap((element) => Option.toArray(decodeElement(element))),
        });
      };
      port.postMessage({ type: "crop", rect, scale }, [port2]);
    });
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    try {
      if (!context) throw new Error("Canvas rendering is unavailable.");
      context.drawImage(bitmap, 0, 0);
    } finally {
      bitmap.close();
    }
    paintMarks(
      context,
      group,
      { x: -rect.x * scale, y: -rect.y * scale, zoom: scale },
      width,
      height,
    );
    const data = canvas.toDataURL("image/png").split(",")[1];
    if (!data || data.length > 20_000_000 || (total += data.length) > 64_000_000)
      throw new Error("The marked regions are too large to send. Try fewer marks.");
    const name = `marks-${group
      .map((m) => m.number)
      .join("-")
      .slice(0, 100)}.png`;
    attachments.push({ kind: "image" as const, name, mimeType: "image/png", data });
    captions.push(`${name}: ${group.map((mark) => describeMark(mark, elements)).join("; ")}`);
  }
  return { attachments, captions };
}
