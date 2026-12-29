import {
  captureOutputSize,
  captureDrawingAnchor,
  numberedCaptureDrawings,
  type CaptureDrawing,
  type CapturePoint,
  type CaptureRect,
} from "../../contracts/desktop/screen-capture-data";

import {
  captureAnnotationInk,
  type CaptureAnnotationColor,
} from "../../utils/capture-annotation-colors";

/** Solid two-tone halo survives both light/dark imagery and PNG export/downsampling. */
function strokeAnnotation(
  context: CanvasRenderingContext2D,
  color: CaptureAnnotationColor,
  unit: number,
) {
  for (const [ink, width] of [
    ["#ffffff", 9],
    ["#000000", 6],
    [captureAnnotationInk[color], 3],
  ] as const) {
    context.strokeStyle = ink;
    context.lineWidth = width * unit;
    context.stroke();
  }
}

export function paintCaptureSelection(
  context: CanvasRenderingContext2D,
  selection: CaptureRect,
  color: CaptureAnnotationColor,
  unit: number,
) {
  context.beginPath();
  context.rect(selection.x, selection.y, selection.width, selection.height);
  context.setLineDash([12 * unit, 6 * unit]);
  strokeAnnotation(context, color, unit);
  context.setLineDash([]);
}

/** Shared by raster export and accessible marker hit targets, in screenshot pixels. */
export function captureMarker(
  point: CapturePoint,
  width: number,
  height: number,
  region?: CaptureRect,
) {
  const bounds = region ?? { x: 0, y: 0, width, height };
  const radius = Math.min(
    16 * Math.max(1, Math.max(width, height) / 1800),
    bounds.width / 2,
    bounds.height / 2,
  );
  return {
    x: Math.max(bounds.x + radius, Math.min(bounds.x + bounds.width - radius, point.x)),
    y: Math.max(bounds.y + radius, Math.min(bounds.y + bounds.height - radius, point.y)),
    radius,
  };
}

export function paintCapture(
  context: CanvasRenderingContext2D,
  image: HTMLImageElement,
  drawings: readonly CaptureDrawing[],
  color: CaptureAnnotationColor,
  region?: CaptureRect,
  pending?: CaptureDrawing,
) {
  context.clearRect(0, 0, image.naturalWidth, image.naturalHeight);
  context.drawImage(image, 0, 0);
  const unit = Math.max(1, Math.max(image.naturalWidth, image.naturalHeight) / 1800);
  context.lineWidth = 3 * unit;
  context.lineCap = "round";
  context.lineJoin = "round";
  context.font = `600 ${16 * unit}px system-ui`;
  const marks = [
    ...numberedCaptureDrawings(drawings, region),
    ...(pending ? [{ drawing: pending, number: undefined }] : []),
  ];
  for (const { drawing } of marks) {
    context.beginPath();
    if (drawing.kind === "freehand") {
      context.moveTo(drawing.points[0]!.x, drawing.points[0]!.y);
      for (const point of drawing.points.slice(1)) context.lineTo(point.x, point.y);
    } else {
      const angle = Math.atan2(drawing.end.y - drawing.start.y, drawing.end.x - drawing.start.x);
      context.moveTo(drawing.start.x, drawing.start.y);
      context.lineTo(drawing.end.x, drawing.end.y);
      context.moveTo(
        drawing.end.x - 14 * unit * Math.cos(angle - Math.PI / 6),
        drawing.end.y - 14 * unit * Math.sin(angle - Math.PI / 6),
      );
      context.lineTo(drawing.end.x, drawing.end.y);
      context.lineTo(
        drawing.end.x - 14 * unit * Math.cos(angle + Math.PI / 6),
        drawing.end.y - 14 * unit * Math.sin(angle + Math.PI / 6),
      );
    }
    strokeAnnotation(context, color, unit);
  }
  const numbered = new Set<number>();
  // Numbers go on top of every stroke.
  for (const { drawing, number } of marks) {
    // Strokes of one mark share its number, shown once.
    if (number === undefined || numbered.has(number)) continue;
    numbered.add(number);
    const { x, y, radius } = captureMarker(
      captureDrawingAnchor(drawing),
      image.naturalWidth,
      image.naturalHeight,
      region,
    );
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fillStyle = "#ffffff";
    context.fill();
    strokeAnnotation(context, color, unit);
    context.fillStyle = "#000000";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText(String(number), x, y, radius * 1.6);
  }
}

/** Marks the badge of the selected mark, so that it is found among others. */
export function paintSelectedMark(
  context: CanvasRenderingContext2D,
  drawings: readonly CaptureDrawing[],
  number: number,
  width: number,
  height: number,
) {
  const drawing = drawings.find((candidate) => candidate.number === number);
  if (!drawing) return;
  const { x, y, radius } = captureMarker(captureDrawingAnchor(drawing), width, height);
  const unit = Math.max(1, Math.max(width, height) / 1800);
  for (const [ink, line] of [
    ["#000000", 8],
    ["#ffffff", 4],
  ] as const) {
    context.beginPath();
    context.arc(x, y, radius + 8 * unit, 0, Math.PI * 2);
    context.strokeStyle = ink;
    context.lineWidth = line * unit;
    context.stroke();
  }
}

export function loadCaptureImage(data: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The screenshot could not be loaded"));
    image.src = data;
  });
}

/** Flatten only screenshot, drawings and numbers; prose and Cake controls stay out of pixels. */
export async function renderCaptureImage(
  data: string,
  drawings: readonly CaptureDrawing[],
  rect: CaptureRect | undefined,
  maxDimension: number,
  color: CaptureAnnotationColor,
): Promise<string> {
  const image = await loadCaptureImage(data);
  const source = document.createElement("canvas");
  source.width = image.naturalWidth;
  source.height = image.naturalHeight;
  const context = source.getContext("2d");
  if (!context) throw new Error("Canvas rendering is unavailable");
  paintCapture(context, image, drawings, color, rect);
  const region = rect ?? { x: 0, y: 0, width: source.width, height: source.height };
  const output = document.createElement("canvas");
  const size = captureOutputSize(region.width, region.height, maxDimension);
  output.width = size.width;
  output.height = size.height;
  const result = output.getContext("2d");
  if (!result) throw new Error("Canvas rendering is unavailable");
  result.imageSmoothingQuality = "high";
  result.drawImage(
    source,
    region.x,
    region.y,
    region.width,
    region.height,
    0,
    0,
    output.width,
    output.height,
  );
  return output.toDataURL("image/png");
}

const SHEET_COLUMNS = 2;
const SHEET_CLOSE_UPS = 6;
/** Two columns stay under the size to which models reduce an image. */
const CELL = { width: 760, height: 480, caption: 32, gap: 16 };

/** Enlarged parts of the screenshot, up to six on a sheet, each under the number of its mark. */
export async function renderCaptureCloseUps(
  data: string,
  drawings: readonly CaptureDrawing[],
  closeUps: readonly { readonly number: number; readonly rect: CaptureRect }[],
  color: CaptureAnnotationColor,
): Promise<{ marks: number[]; image: string }[]> {
  const image = await loadCaptureImage(data);
  const source = document.createElement("canvas");
  source.width = image.naturalWidth;
  source.height = image.naturalHeight;
  const painter = source.getContext("2d");
  if (!painter) throw new Error("Canvas rendering is unavailable");
  const sheets: { marks: number[]; image: string }[] = [];
  for (let from = 0; from < closeUps.length; from += SHEET_CLOSE_UPS) {
    const tiles = closeUps.slice(from, from + SHEET_CLOSE_UPS);
    const columns = Math.min(SHEET_COLUMNS, tiles.length);
    const rows = Math.ceil(tiles.length / columns);
    const sheet = document.createElement("canvas");
    sheet.width = columns * CELL.width + (columns + 1) * CELL.gap;
    sheet.height = rows * (CELL.height + CELL.caption) + (rows + 1) * CELL.gap;
    const context = sheet.getContext("2d");
    if (!context) throw new Error("Canvas rendering is unavailable");
    context.fillStyle = "#e5e5e7";
    context.fillRect(0, 0, sheet.width, sheet.height);
    context.imageSmoothingQuality = "high";
    context.font = "600 22px system-ui";
    context.textBaseline = "middle";
    tiles.forEach(({ number, rect }, index) => {
      const x = CELL.gap + (index % columns) * (CELL.width + CELL.gap);
      const y = CELL.gap + Math.floor(index / columns) * (CELL.height + CELL.caption + CELL.gap);
      // Painted for this part only, so that every number in it stays inside its edges.
      paintCapture(painter, image, drawings, color, rect);
      const scale = Math.min(CELL.width / rect.width, CELL.height / rect.height, 2);
      context.fillStyle = "#1d1d1f";
      context.fillText(`Mark ${number}`, x, y + CELL.caption / 2);
      context.drawImage(
        source,
        rect.x,
        rect.y,
        rect.width,
        rect.height,
        x,
        y + CELL.caption,
        rect.width * scale,
        rect.height * scale,
      );
    });
    sheets.push({ marks: tiles.map(({ number }) => number), image: sheet.toDataURL("image/png") });
  }
  return sheets;
}
