import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type * as NativeLibrary from "@excalidraw/excalidraw";
type ExcalidrawLibrary = typeof NativeLibrary;
import type {
  ExcalidrawElement,
  ExcalidrawFrameLikeElement,
  ExcalidrawTextElement,
} from "@excalidraw/excalidraw/element/types";
import type { AppState, BinaryFiles, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import assetBase from "@cake/assets/@excalidraw/excalidraw/dist/prod/";
import {
  useActions,
  useArtifact,
  useCake,
  useDictation,
  useView,
  useViewTools,
} from "@cake/artifact-sdk";

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH: string;
  }
}

// Ordinary skill code, not a Cake library integration. The generic compiler
// retains CSS, fonts, and runtime resources with the accepted browser output.
window.EXCALIDRAW_ASSET_PATH = assetBase;
// Native font descriptors capture their URLs during module evaluation. A static
// value import would initialize them before this assignment and leak CDN URLs
// into SVG export even though the editor CSS fonts loaded locally.
const nativeLibrary = import("@excalidraw/excalidraw");

type Scene = {
  type: "excalidraw";
  version: number;
  source: string;
  elements: readonly ExcalidrawElement[];
  appState: Partial<AppState>;
  files: BinaryFiles;
  selection?: AppState["selectedElementIds"];
  skeleton?: Parameters<ExcalidrawLibrary["convertToExcalidrawElements"]>[0];
  /** Each copy shows the whole drawing until its user zooms or pans. */
  fitToView?: boolean;
  /** Storage version this editor wrote. Any other storage version was written by an agent. */
  savedVersion?: number;
};
type StoredScene = { version: number; value: Scene };

// Empty-storage default only. New scene data and saved state arrive through the
// generic artifact SDK; do not modify renderer source to create a document.
const initialScene: Scene = {
  type: "excalidraw",
  version: 2,
  source: "artifact",
  elements: [],
  appState: { viewBackgroundColor: "#ffffff", gridSize: 20, gridModeEnabled: false },
  files: {},
};

// What Excalidraw itself exports with a drawing, plus its name. Everything else in
// appState (scroll, zoom, selection, theme, tools) belongs to one open copy.
const sharedSettings = [
  "viewBackgroundColor",
  "gridSize",
  "gridStep",
  "gridModeEnabled",
  "name",
] as const;
type SharedSettings = Partial<Pick<AppState, (typeof sharedSettings)[number]>>;

/** The stored drawing as this copy last took it in. Local edits are differences from it. */
type Shown = { elements: Map<string, ExcalidrawElement>; settings: SharedSettings };
type EditorState = {
  version: number;
  stored: Scene;
  shown: Shown;
  ready: boolean;
  /** This copy laid out or initialized the stored scene and still has to save that. */
  prepared: boolean;
  /** Version whose fonts were requested, so a missing font delays it only once. */
  fontsFor: number;
  saving: boolean;
  paused: boolean;
  mounted: boolean;
  lastChange: string;
  timer: ReturnType<typeof setTimeout> | null;
};

const toJson = <Value,>(value: Value): Value => JSON.parse(JSON.stringify(value));

// Property order is not document identity (host JSON edits can reorder keys).
function signature(value: unknown): string {
  return JSON.stringify(value, (_key, item) =>
    // This is JSON key-order normalization of SDK/library-owned scene data,
    // not a runtime domain discriminator or input parser.
    // oxlint-disable-next-line anti-slop/no-runtime-typeof
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );
}

const same = (left: unknown, right: unknown) =>
  left === right ||
  JSON.stringify(left) === JSON.stringify(right) ||
  signature(left) === signature(right);

// Agents often leave these counters alone, so they never decide whether a shape changed.
const counters = new Set(["version", "versionNonce", "updated"]);

function changedFields(from: ExcalidrawElement, to: ExcalidrawElement): string[] {
  return [...new Set([...Object.keys(from), ...Object.keys(to)])].filter(
    (key) => !counters.has(key) && !same(Reflect.get(from, key), Reflect.get(to, key)),
  );
}

/** Excalidraw raises the counters on every change it makes, which makes this check cheap. */
function locallyChangedFields(shown: ExcalidrawElement, local: ExcalidrawElement): string[] {
  return shown.version === local.version && shown.versionNonce === local.versionNonce
    ? []
    : changedFields(shown, local);
}

/** How long an erased shape stays stored, so that open copies learn that it is gone. */
const keepErasedFor = 24 * 60 * 60 * 1000;
/** Excalidraw sets `updated` when it erases a shape. */
const erasedLongAgo = (element: ExcalidrawElement, now: number) =>
  element.isDeleted && element.updated < now - keepErasedFor;

const byId = (elements: readonly ExcalidrawElement[]) =>
  new Map(elements.map((element) => [element.id, element]));

type Bindings = ExcalidrawElement["boundElements"];
function mergeBindings(shown: Bindings, local: Bindings, stored: Bindings): Bindings {
  const has = (bindings: Bindings, id: string) => bindings?.some((binding) => binding.id === id);
  return [
    ...(stored ?? []).filter(({ id }) => has(local, id) || !has(shown, id)),
    ...(local ?? []).filter(({ id }) => !has(stored, id) && !has(shown, id)),
  ];
}

/**
 * Three-way merge by shape and field. `shown` is the common ancestor, so an edit counts
 * without a raised element version. If both sides changed one field, the local value wins:
 * it is the later save. `mixed` lists the shapes that combine changes of both sides.
 */
function mergeElements(
  shown: Shown["elements"],
  stored: readonly ExcalidrawElement[],
  local: readonly ExcalidrawElement[],
  editing: ReadonlySet<string | undefined>,
  opening: boolean,
  library: ExcalidrawLibrary,
) {
  const localById = byId(local);
  const storedIds = new Set(stored.map((element) => element.id));
  const mixed = new Set<string>();
  const merged: ExcalidrawElement[] = [];
  for (const theirs of stored) {
    const mine = localById.get(theirs.id);
    const before = shown.get(theirs.id);
    if (!mine) {
      // Gone here, for example after opening a file. An edit elsewhere brings it back.
      if (!before || changedFields(before, theirs).length) merged.push(theirs);
      continue;
    }
    const theirChanges = before ? changedFields(before, theirs) : [];
    if (!before || !theirChanges.length) {
      merged.push(mine);
      continue;
    }
    const myChanges = new Set(locallyChangedFields(before, mine));
    const patch = Object.fromEntries(
      theirChanges
        .filter((key) => !myChanges.has(key))
        .map((key) => [key, Reflect.get(theirs, key)]),
    );
    if (theirChanges.includes("boundElements") && myChanges.has("boundElements"))
      patch.boundElements = mergeBindings(
        before.boundElements,
        mine.boundElements,
        theirs.boundElements,
      );
    if (!Object.keys(patch).length) merged.push(mine);
    // Excalidraw holds on to this object until the pointer or text editor is done.
    else if (editing.has(mine.id)) merged.push(library.mutateElement(mine, patch, false));
    else if (myChanges.size) {
      mixed.add(mine.id);
      const version = Math.max(mine.version, theirs.version);
      merged.push(library.newElementWith({ ...mine, version }, patch, true));
    } else
      merged.push(
        opening || theirs.version > mine.version
          ? theirs
          : library.newElementWith({ ...theirs, version: mine.version }, {}, true),
      );
  }
  for (const mine of local) {
    if (storedIds.has(mine.id)) continue;
    const before = shown.get(mine.id);
    if (!before || editing.has(mine.id) || locallyChangedFields(before, mine).length)
      merged.push(mine);
  }
  return { merged, mixed };
}

// External document edits arrive as JSON, not native editor actions. Let the
// installed library wrap/recenter labels, then persist its normalized result.
function layOutText(
  elements: readonly ExcalidrawElement[],
  needsLayout: (text: ExcalidrawTextElement) => boolean,
  library: ExcalidrawLibrary,
  editing: ReadonlySet<string | undefined> = new Set(),
): ExcalidrawElement[] {
  const sources = byId(elements);
  const restored = byId(
    library.restoreElements(
      elements.map((element) =>
        element.type === "text"
          ? { ...element, text: element.originalText ?? element.text }
          : element,
      ),
      null,
      { repairBindings: true, refreshDimensions: true },
    ),
  );
  return elements.flatMap((stored): ExcalidrawElement[] => {
    if (editing.has(stored.id)) return [stored];
    const element = restored.get(stored.id);
    // Restoration drops a stroke that has only just begun on another device.
    if (!element) return library.isInvisiblySmallElement(stored) ? [stored] : [];
    // Native restoration also normalizes unrelated defaults (for example null
    // empty bindings to []). Take only its drawing order and fields that are missing:
    // without a versionNonce, for example, Excalidraw does not notice later changes.
    const complete = Object.keys(element).every((key) => key in stored);
    const source =
      complete && stored.index === element.index
        ? stored
        : ({ ...element, ...stored, index: element.index } as ExcalidrawElement);
    if (
      element.type !== "text" ||
      source.type !== "text" ||
      element.isDeleted ||
      !needsLayout(source)
    )
      return [source];
    let text = element;
    const container = element.containerId ? sources.get(element.containerId) : undefined;
    if (
      container &&
      (container.type === "rectangle" ||
        container.type === "ellipse" ||
        container.type === "diamond" ||
        container.type === "arrow")
    ) {
      // Measure only a disposable container/label pair with the public native
      // converter. Never replace existing objects or their bindings with it.
      const measured = library
        .convertToExcalidrawElements(
          [{ ...container, boundElements: [], label: { ...element, text: element.originalText } }],
          { regenerateIds: false },
        )
        .find((candidate) => candidate.id === element.id);
      if (measured?.type === "text")
        text = {
          ...element,
          text: measured.text,
          x: measured.x,
          y: measured.y,
          width: measured.width,
          height: measured.height,
        };
    }
    const layoutChanged =
      text.text !== source.text ||
      text.x !== source.x ||
      text.y !== source.y ||
      text.width !== source.width ||
      text.height !== source.height;
    if (!layoutChanged) return [source];
    const { x, y, width, height, containerId } = text;
    return [
      library.newElementWith(source, { text: text.text, x, y, width, height, containerId }, true),
    ];
  });
}

// Every copy must give a repeated ID the same new name, or each would save its own duplicate.
function withUniqueIds(elements: readonly ExcalidrawElement[]): ExcalidrawElement[] {
  const seen = new Set<string>();
  return elements.map((element) => {
    let id = element.id;
    while (seen.has(id)) id += "-copy";
    seen.add(id);
    return id === element.id ? element : { ...element, id };
  });
}

/** Completes an agent's JSON edit: text layout and drawing order, only where something changed. */
function prepareElements(
  stored: readonly ExcalidrawElement[],
  shown: Shown["elements"],
  library: ExcalidrawLibrary,
) {
  const unique = withUniqueIds(stored);
  const sources = byId(unique);
  const changed = (id: string | null) => {
    const element = id ? sources.get(id) : undefined;
    const before = id ? shown.get(id) : undefined;
    return Boolean(element && (!before || changedFields(before, element).length));
  };
  const elements = layOutText(
    unique,
    (text) => changed(text.id) || changed(text.containerId),
    library,
  ).map((element) => {
    const before = shown.get(element.id);
    // An agent may erase a shape without setting `updated`.
    return element.isDeleted && before && !before.isDeleted
      ? { ...element, updated: Date.now() }
      : element;
  });
  const original = byId(stored);
  const prepared = elements.some((element) => {
    const source = original.get(element.id);
    return !source || changedFields(source, element).length > 0;
  });
  return { elements, prepared };
}

/** Text measured before its font has loaded would be stored with the wrong size. */
function missingFonts(elements: readonly ExcalidrawElement[], library: ExcalidrawLibrary) {
  return elements.flatMap((element) => {
    if (element.type !== "text" || element.isDeleted) return [];
    const family = Object.entries(library.FONT_FAMILY).find(
      ([, id]) => id === element.fontFamily,
    )?.[0];
    const text = element.originalText ?? element.text;
    // Xiaolai is Excalidraw's fallback for Chinese, Japanese and Korean.
    const font = `16px "${family}", Xiaolai`;
    return family && !document.fonts.check(font, text) ? [{ font, text }] : [];
  });
}

function pickSettings(appState: Partial<AppState>, present: object = appState): SharedSettings {
  return Object.fromEntries(
    sharedSettings
      .filter((key) => Reflect.get(present, key) !== undefined)
      .map((key) => [key, appState[key]]),
  );
}

type Fitted = { width: number; height: number; scrollX: number; scrollY: number; zoom: number };

/** Room for Excalidraw's own buttons and hints around a fitted drawing, in screen pixels. */
const fitMargin = { x: 40, y: 84 };

/** The view that shows all of the bounds in the middle, never enlarged. */
function fitBounds(
  [left, top, right, bottom]: readonly [number, number, number, number],
  width: number,
  height: number,
): Fitted {
  const zoom = Math.min(
    (width - 2 * fitMargin.x) / (right - left),
    (height - 2 * fitMargin.y) / (bottom - top),
    1,
  );
  // Excalidraw's own smallest zoom.
  const shown = Math.max(zoom, 0.1);
  return {
    width,
    height,
    scrollX: width / 2 / shown - (left + right) / 2,
    scrollY: height / 2 / shown - (top + bottom) / 2,
    zoom: shown,
  };
}

/** Returns the scene to store, or null when this copy has nothing to add to it. */
function unsavedScene(state: EditorState, api: ExcalidrawImperativeAPI): Scene | null {
  const canvas = api.getSceneElementsIncludingDeleted();
  const { stored, shown } = state;
  // Excalidraw keeps deleted shapes, so an empty canvas here means it was torn down.
  if (!canvas.length && shown.elements.size) return null;
  const now = Date.now();
  const settings = Object.fromEntries(
    Object.entries(pickSettings(api.getAppState())).filter(
      ([key, value]) => !same(value, Reflect.get(shown.settings, key)),
    ),
  );
  const files = api.getFiles();
  // Shapes erased long ago stay on this canvas for a while after a save dropped them. That alone is
  // no edit.
  const present = new Set(canvas.map((element) => element.id));
  const edited =
    [...shown.elements.keys()].some((id) => !present.has(id)) ||
    canvas.some((element) => {
      const before = shown.elements.get(element.id);
      return before
        ? locallyChangedFields(before, element).length > 0
        : !erasedLongAgo(element, now);
    });
  if (
    !state.prepared &&
    !edited &&
    !Object.keys(settings).length &&
    Object.keys(files).every((id) => stored.files?.[id])
  )
    return null;
  // The selection of older drawings is stale once somebody edits, and it would mislead agents.
  // Their scroll and zoom stay as the view in which the drawing opens.
  const { skeleton: _skeleton, selection: _selection, ...document } = stored;
  const {
    selectedElementIds: _selected,
    selectedGroupIds: _groups,
    editingGroupId: _group,
    ...appState
  } = stored.appState ?? {};
  // Native elements may have own undefined fields, which postMessage would keep.
  return toJson({
    ...document,
    elements: canvas.filter((element) => !erasedLongAgo(element, now)),
    files: { ...files, ...stored.files },
    appState: { ...appState, ...settings },
    savedVersion: state.version + 1,
  });
}

// Talk & Draw: numbered marks over the drawing, spoken words with their times, and one message with
// both. Marks live in scene coordinates in this copy only. They never become part of the drawing.

export type Point = { x: number; y: number };
type Rect = Point & { width: number; height: number };
/** Where the scene's origin is on the canvas, and how large a scene unit is there. */
type View = Point & { zoom: number };
/** Times are milliseconds of the recording. */
export type Stroke = { points: readonly Point[]; start: number; end: number };
/** What the user sees as one mark, such as the two strokes of an X. */
export type Mark = { number: number; strokes: readonly Stroke[]; start: number; end: number };
export type Word = { text: string; startMs: number; endMs: number };

/** Lifting the pen between two strokes of one mark takes well under a second. */
const strokePause = 1_000;
const strokeGap = 40;
const outlinePoints = 64;

export function boxOf(points: readonly Point[]): Rect {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { x, y } of points) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}
const pointsOf = (mark: Mark) => mark.strokes.flatMap(({ points }) => points);

const segments = (points: readonly Point[]) =>
  points.length === 1
    ? [[points[0]!, points[0]!] as const]
    : points.slice(1).map((point, index) => [points[index]!, point] as const);
function pointDistance(point: Point, from: Point, to: Point) {
  const x = to.x - from.x;
  const y = to.y - from.y;
  const length = x * x + y * y;
  const at = length
    ? Math.max(0, Math.min(1, ((point.x - from.x) * x + (point.y - from.y) * y) / length))
    : 0;
  return Math.hypot(point.x - from.x - at * x, point.y - from.y - at * y);
}
const side = (a: Point, b: Point, c: Point) =>
  Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
const crosses = (a: Point, b: Point, c: Point, d: Point) =>
  side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
function lineDistance(left: readonly Point[], right: readonly Point[]) {
  let nearest = Infinity;
  for (const [a, b] of segments(left))
    for (const [c, d] of segments(right)) {
      if (crosses(a, b, c, d)) return 0;
      nearest = Math.min(
        nearest,
        pointDistance(a, c, d),
        pointDistance(b, c, d),
        pointDistance(c, a, b),
        pointDistance(d, a, b),
      );
    }
  return nearest;
}

/** The end comes back to the beginning. Hands overshoot, so compare the outer quarters. */
function isLoop(points: readonly Point[]) {
  const { width, height } = boxOf(points);
  if (Math.min(width, height) < 0.15 * Math.max(width, height)) return false;
  const length = segments(points).reduce(
    (sum, [from, to]) => sum + Math.hypot(to.x - from.x, to.y - from.y),
    0,
  );
  if (length > 5 * (width + height)) return false;
  const quarter = Math.max(1, Math.floor(points.length / 4));
  const gap = lineDistance(points.slice(0, quarter), points.slice(-quarter));
  return gap <= 0.15 * Math.hypot(width, height);
}

function joins(group: readonly Stroke[], next: Stroke) {
  const last = group.at(-1)!;
  if (next.start - last.end > strokePause) return false;
  // "These [circle] go there [arrow]" is two marks, however quickly the arrow leaves the circle.
  if (isLoop(last.points)) {
    const { width, height } = boxOf(last.points);
    const reach = Math.max(width, height, 2 * strokeGap);
    if (next.points.some((point) => lineDistance([point], last.points) > reach)) return false;
  }
  return group.some(({ points }) => lineDistance(points, next.points) <= strokeGap);
}

/** The form of a stroke in few points: strokes are compared with each other for every new point. */
function outline(stroke: Stroke): Stroke {
  const { points } = stroke;
  const last = points.length - 1;
  if (last < outlinePoints) return stroke;
  const at = (index: number) => points[Math.round((index * last) / (outlinePoints - 1))]!;
  return { ...stroke, points: Array.from({ length: outlinePoints }, (_, index) => at(index)) };
}

export function groupMarks(strokes: readonly Stroke[]): Mark[] {
  const groups: { strokes: Stroke[]; outlines: Stroke[] }[] = [];
  for (const stroke of strokes) {
    const outlined = outline(stroke);
    const group = groups.at(-1);
    if (group && joins(group.outlines, outlined)) {
      group.strokes.push(stroke);
      group.outlines.push(outlined);
    } else groups.push({ strokes: [stroke], outlines: [outlined] });
  }
  return groups.map(({ strokes: group }, index) => ({
    number: index + 1,
    strokes: group,
    start: group[0]!.start,
    end: group.at(-1)!.end,
  }));
}

const overlap = (a: Rect, b: Rect) =>
  a.x <= b.x + b.width && b.x <= a.x + a.width && a.y <= b.y + b.height && b.y <= a.y + a.height;
const corners = ({ x, y, width, height }: Rect) => [
  { x, y },
  { x: x + width, y: y + height },
];

/** One close-up for marks near each other. Its size and context are scene units, not screen pixels. */
export function markRegions(marks: readonly Mark[]) {
  const regions: { rect: Rect; marks: Mark[] }[] = [];
  for (const mark of marks) {
    const box = boxOf(pointsOf(mark));
    let rect = { x: box.x - 150, y: box.y - 150, width: box.width + 300, height: box.height + 300 };
    const group = [mark];
    for (let index = regions.length - 1; index >= 0; index--) {
      const other = regions[index]!;
      if (!overlap(rect, other.rect)) continue;
      const union = boxOf([...corners(rect), ...corners(other.rect)]);
      // Long chains of nearby marks must not shrink the whole drawing to a thumbnail.
      if (Math.max(union.width, union.height) > 2048) continue;
      rect = union;
      group.unshift(...other.marks);
      regions.splice(index, 1);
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

/** The part of an Excalidraw element that says where it is. */
export type Shape = Rect & {
  id: string;
  type: string;
  angle?: number;
  points?: readonly (readonly [number, number])[];
};

/** Scene units. A hand-drawn line this close to an edge is meant to touch it. */
const touching = 4;
const nearbyDistance = 60;
const nearbyLimit = 3;

function outlineOf(shape: Shape) {
  const { type, x, y, width, height, angle = 0, points } = shape;
  const line = points?.length ? points : undefined;
  const turns = Array.from({ length: 24 }, (_, index) => (index * Math.PI) / 12);
  const form: (readonly [number, number])[] =
    type === "ellipse"
      ? turns.map((turn) => [
          (width / 2) * (1 + Math.cos(turn)),
          (height / 2) * (1 + Math.sin(turn)),
        ])
      : type === "diamond"
        ? [
            [width / 2, 0],
            [width, height / 2],
            [width / 2, height],
            [0, height / 2],
          ]
        : [
            [0, 0],
            [width, 0],
            [width, height],
            [0, height],
          ];
  const local = (line ?? [...form, form[0]!]).map(([px, py]) => ({ x: x + px, y: y + py }));
  const box = boxOf(local);
  const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return {
    shape,
    size: Math.abs(width * height),
    // A mark inside is on it. Not so for a line, or for a frame around other shapes.
    filled: !line && type !== "frame" && type !== "magicframe",
    points: local.map((point) => {
      const dx = point.x - middle.x;
      const dy = point.y - middle.y;
      return { x: middle.x + dx * cos - dy * sin, y: middle.y + dx * sin + dy * cos };
    }),
  };
}
function inside({ x, y }: Point, polygon: readonly Point[]) {
  let within = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [a, b] = [polygon[i]!, polygon[j]!];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) within = !within;
  }
  return within;
}

/**
 * What a mark points out. A loop picks what it goes around, even if its line runs over a neighbour.
 * Any other mark picks what it crosses or touches. The rest is only near it, closest first.
 */
export function markedShapes<Element extends Shape>(mark: Mark, shapes: readonly Element[]) {
  const lines = mark.strokes.map(({ points }) => points);
  const loops = lines.filter(isLoop);
  const outlines = shapes.map((shape) => ({ ...outlineOf(shape), shape }));
  const enclosed = outlines.filter(({ points }) =>
    loops.some((loop) => points.filter((point) => inside(point, loop)).length > points.length / 2),
  );
  const others = outlines
    .filter((outline) => !enclosed.includes(outline))
    .map((outline) => ({
      ...outline,
      distance: Math.min(
        ...lines.map((line) =>
          outline.filled && line.some((point) => inside(point, outline.points))
            ? 0
            : lineDistance(line, outline.points),
        ),
      ),
    }))
    .sort((a, b) => a.distance - b.distance);
  const touched = enclosed.length ? [] : others.filter(({ distance }) => distance <= touching);
  // The shape itself comes before the panel that it is on.
  const smallestFirst = [...touched].sort((a, b) => a.size - b.size);
  const picked = [...enclosed, ...smallestFirst].map(({ shape }) => shape);
  const nearby = others
    .slice(touched.length)
    .filter(({ distance }, index) => distance <= nearbyDistance || (!picked.length && index === 0))
    .slice(0, nearbyLimit)
    .map(({ shape }) => shape);
  return { picked, nearby };
}

const linePause = 2_000;
/** A mark further than this from any words stands on a line of its own. */
const spokenNearby = 3_000;
const middleOf = (word: Word) => (word.startMs + word.endMs) / 2;

/**
 * The spoken sentences with each mark where its drawing began. A mark between two sentences joins
 * the nearer one, because people say "this here" before or after they circle it.
 */
export function narrate(words: readonly Word[], untimed: string, marks: readonly Mark[]) {
  const lines: { from: number; to: number; at: number; marks: Map<number, Mark[]> }[] = [];
  let from = 0;
  words.forEach((word, index) => {
    const next = words[index + 1];
    if (next && !/[.?!…]["'”’)]*$/.test(word.text) && next.startMs - word.endMs < linePause) return;
    lines.push({ from, to: index + 1, at: words[from]!.startMs, marks: new Map() });
    from = index + 1;
  });
  const written: { at: number; text: string }[] = [];
  for (const mark of [...marks].sort((a, b) => a.start - b.start || a.number - b.number)) {
    const following = words.findIndex((word) => middleOf(word) > mark.start);
    const gap = following < 0 ? words.length : following;
    const within = lines.find((line) => line.from < gap && gap < line.to);
    const before = lines.find((line) => line.to === gap);
    const after = lines.find((line) => line.from === gap);
    const sinceBefore = before ? mark.start - words[gap - 1]!.endMs : Infinity;
    const untilAfter = after ? words[gap]!.startMs - mark.end : Infinity;
    const line = within ?? (Math.max(0, sinceBefore) <= Math.max(0, untilAfter) ? before : after);
    if (!line || (!within && Math.min(sinceBefore, untilAfter) > spokenNearby))
      written.push({ at: mark.start, text: `[${mark.number}]` });
    else line.marks.set(gap, [...(line.marks.get(gap) ?? []), mark]);
  }
  for (const line of lines) {
    let text = "";
    let ending = "";
    const add = (gap: number) => {
      for (const { number } of line.marks.get(gap) ?? []) text += `${text && " "}[${number}]`;
    };
    for (let index = line.from; index < line.to; index++) {
      add(index);
      // The full stop goes after a mark that ends the sentence.
      const [, word = "", punctuation = ""] =
        /^(.*?)([.,;:?!…]*["'”’)]*)$/.exec(words[index]!.text) ?? [];
      text += `${ending}${text && " "}${word}`;
      ending = punctuation;
    }
    add(line.to);
    const first = line.marks.get(line.from)?.[0];
    written.push({ at: Math.min(line.at, first?.start ?? line.at), text: `${text}${ending}` });
  }
  const spoken = written.sort((a, b) => a.at - b.at).map(({ text }) => text);
  // Without word times, don't imply that a particular phrase refers to a mark.
  return (
    untimed && !words.length && spoken.length
      ? [untimed, `Marks: ${spoken.join(" ")}`]
      : [untimed, ...spoken]
  )
    .filter(Boolean)
    .join("\n");
}

type DrawnShape = Shape & {
  text?: string;
  containerId?: string | null;
  name?: string | null;
  isDeleted?: boolean;
};
const round = (value: number) => Math.round(value * 10) / 10;
const roundBox = ({ x, y, width, height }: Rect) => ({
  x: round(x),
  y: round(y),
  width: round(width),
  height: round(height),
});

/** Each mark as data: where it is, what it is on, what is only close, and what was said meanwhile. */
export function describeMarks(
  marks: readonly Mark[],
  elements: readonly DrawnShape[],
  words: readonly Word[],
) {
  const present = elements.filter(({ isDeleted }) => !isDeleted);
  const ids = new Set(present.map(({ id }) => id));
  // A label belongs to its shape and is no shape of its own.
  const shapes = present.filter(({ containerId }) => !containerId || !ids.has(containerId));
  const describe = (shape: DrawnShape) => {
    const text =
      shape.text ?? shape.name ?? present.find(({ containerId }) => containerId === shape.id)?.text;
    return { id: shape.id, type: shape.type, ...(text ? { text } : null), ...roundBox(shape) };
  };
  return marks.map((mark) => {
    const { picked, nearby } = markedShapes(mark, shapes);
    return {
      number: mark.number,
      ...roundBox(boxOf(pointsOf(mark))),
      startMs: Math.round(mark.start),
      endMs: Math.round(mark.end),
      shapes: picked.slice(0, 32).map(describe),
      nearby: nearby.map(describe),
      words: words
        .filter(({ startMs, endMs }) => endMs >= mark.start && startMs <= mark.end)
        .map(({ text }) => text)
        .join(" "),
    };
  });
}
export type MarkData = ReturnType<typeof describeMarks>[number];

type ReadOptions = { numbers?: readonly number[]; strokes?: boolean; shapes?: boolean };

/** What an agent reads: the facts of a message, and on request the lines and the shapes themselves. */
export function readMarks<Element extends DrawnShape>(
  marks: readonly Mark[],
  elements: readonly Element[],
  words: readonly Word[],
  { numbers, strokes, shapes }: ReadOptions = {},
) {
  const chosen = marks.filter(({ number }) => !numbers || numbers.includes(number));
  const facts = describeMarks(chosen, elements, words);
  const named = new Set(
    facts.flatMap((fact) => [...fact.shapes, ...fact.nearby]).map(({ id }) => id),
  );
  return {
    marks: facts.map((fact, index) => ({
      ...fact,
      ...(strokes && {
        strokes: chosen[index]!.strokes.map(({ start, end, points }) => ({
          startMs: Math.round(start),
          endMs: Math.round(end),
          points: points.map(({ x, y }) => [round(x), round(y)]),
        })),
      }),
    })),
    ...(shapes && {
      elements: elements.filter(
        ({ id, containerId, isDeleted }) =>
          !isDeleted && (named.has(id) || (containerId && named.has(containerId))),
      ),
    }),
  };
}

/** The marks of a message, as they were when it was sent. */
type SentMarks = {
  message: string;
  marks: readonly Mark[];
  elements: readonly ExcalidrawElement[];
  words: readonly Word[];
};
const keptMessages = 10;

const box = {
  x: { type: "number" },
  y: { type: "number" },
  width: { type: "number" },
  height: { type: "number" },
};
const shapeList = {
  type: "array",
  items: {
    type: "object",
    required: ["id", "type", ...Object.keys(box)],
    properties: {
      id: { type: "string" },
      type: { type: "string" },
      text: { type: "string" },
      ...box,
    },
  },
};
const readMarksTool = {
  name: "marks.read",
  description:
    "Reads the temporary Talk & Draw marks as data, in scene coordinates: position and size, the shapes that each mark encloses, crosses or touches (shapes), those only close to it (nearby), and the words spoken during it. Without `message` it reads the marks on the drawing now; with it, those of a message from this view, as they were when it was sent. `strokes` adds the points of each line, `shapes` the full Excalidraw elements. Marks are never part of the saved drawing.",
  inputSchema: {
    type: "object",
    additionalProperties: false,
    properties: {
      message: { type: "string", description: "The message ID that a Talk & Draw message names." },
      numbers: { type: "array", items: { type: "integer" }, description: "Only these marks." },
      strokes: { type: "boolean" },
      shapes: { type: "boolean" },
    },
  },
  outputSchema: {
    type: "object",
    required: ["message", "messages", "marks"],
    properties: {
      message: { type: ["string", "null"] },
      messages: {
        type: "array",
        items: { type: "string" },
        description: "Messages of this view whose marks can still be read, oldest first.",
      },
      marks: {
        type: "array",
        items: {
          type: "object",
          required: [
            "number",
            ...Object.keys(box),
            "startMs",
            "endMs",
            "shapes",
            "nearby",
            "words",
          ],
          properties: {
            number: { type: "integer" },
            ...box,
            startMs: { type: "number" },
            endMs: { type: "number" },
            shapes: shapeList,
            nearby: shapeList,
            words: { type: "string" },
            strokes: { type: "array" },
          },
        },
      },
      elements: { type: "array", items: { type: "object" } },
      interruptions: {
        type: "array",
        items: { type: "object" },
        description:
          "How the system cut the first strokes of this view short, if it did. The strokes stay.",
      },
    },
  },
};

/** The same facts in the message, so that it stays clear after the marks are gone. */
export function markLine({ number, x, y, width, height, shapes, nearby, words }: MarkData) {
  const name = ({ id, type, text }: MarkData["shapes"][number]) => {
    const label = text?.replace(/\s+/g, " ").trim().slice(0, 60);
    return `${id} (${type}${label ? ` “${label}”` : ""})`;
  };
  return [
    `[${number}] ${shapes.length ? `on ${shapes.map(name).join(", ")}` : "on nothing"}`,
    nearby.length > 0 && `near ${nearby.map(name).join(", ")}`,
    `at x ${x}, y ${y}, ${width} × ${height}`,
    words && `while saying “${words}”`,
  ]
    .filter(Boolean)
    .join(" · ");
}

const paint = (context: CanvasRenderingContext2D, unit: number) => {
  // The two outer lines keep the ink visible on light and dark drawings.
  for (const [ink, width] of [
    ["#ffffff", 9],
    ["#000000", 6],
    ["#ffdf00", 3],
  ] as const) {
    context.strokeStyle = ink;
    context.lineWidth = width * unit;
    context.stroke();
  }
};
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const boxDistance = (point: Point, box: Rect) =>
  distance(point, {
    x: clamp(point.x, box.x, box.x + box.width),
    y: clamp(point.y, box.y, box.y + box.height),
  });

/** Ink and numbers, on screen and in the pictures. A number stays beside a small mark, not on it. */
function paintMarks(
  context: CanvasRenderingContext2D,
  marks: readonly Mark[],
  view: View,
  width: number,
  height: number,
) {
  const unit = Math.max(1, Math.max(width, height) / 1800);
  const canvas = { x: 0, y: 0, width, height };
  const shown = marks
    .map((mark) => ({
      number: mark.number,
      lines: mark.strokes.map(({ points }) =>
        points.map(({ x, y }) => ({ x: x * view.zoom + view.x, y: y * view.zoom + view.y })),
      ),
    }))
    .map((mark) => ({ ...mark, points: mark.lines.flat(), box: boxOf(mark.lines.flat()) }))
    .filter(({ box }) => overlap(box, canvas));
  context.lineCap = "round";
  context.lineJoin = "round";
  for (const line of shown.flatMap(({ lines }) => lines)) {
    context.beginPath();
    context.moveTo(line[0]!.x, line[0]!.y);
    // A dot is a line to its own start.
    for (const { x, y } of line.length > 1 ? line.slice(1) : line) context.lineTo(x, y);
    paint(context, unit);
  }
  const radius = Math.min(14 * unit, Math.min(width, height) / 2 - 3 * unit);
  if (radius <= 0) return;
  const inset = Math.min(radius + 9 * unit, width / 2, height / 2);
  const placed: Point[] = [];
  for (const mark of shown) {
    const place = (at: Point, from?: Point) => ({
      x: clamp(at.x, inset, width - inset),
      y: clamp(at.y, inset, height - inset),
      from,
    });
    const small = Math.max(mark.box.width, mark.box.height) <= 150 * unit;
    const start = place(mark.points[0]!);
    const offset = radius + 14 * unit;
    const beside = (
      [
        [1, 0],
        [-1, 0],
        [0, -1],
        [0, 1],
      ] as const
    ).flatMap(([dx, dy]) => {
      const edge = mark.points.reduce((best, point) =>
        (point.x - best.x) * dx + (point.y - best.y) * dy > 0 ? point : best,
      );
      const at = place({ x: edge.x + dx * offset, y: edge.y + dy * offset }, edge);
      return boxDistance(edge, canvas) > 0 || boxDistance(at, mark.box) < radius + 8 * unit
        ? []
        : [at];
    });
    const candidates = small ? beside : [start, ...beside];
    const free = (at: Point) =>
      placed.every((other) => distance(at, other) >= 2 * radius + 14 * unit) &&
      shown.every((other) => other === mark || boxDistance(at, other.box) >= radius + 8 * unit);
    const badge = candidates.find(free) ?? candidates[0] ?? start;
    placed.push(badge);
    if (badge.from) {
      context.beginPath();
      context.moveTo(badge.from.x, badge.from.y);
      context.lineTo(badge.x, badge.y);
      paint(context, unit / 2);
    }
    context.beginPath();
    context.arc(badge.x, badge.y, radius, 0, Math.PI * 2);
    context.fillStyle = "#ffffff";
    context.fill();
    paint(context, unit / 2);
    context.fillStyle = "#000000";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.font = `700 ${16 * unit}px system-ui`;
    context.fillText(String(mark.number), badge.x, badge.y, radius * 1.3);
  }
}

export type MarkTool = "Draw" | "Move" | "Erase" | "Pan";
type Drag = { tool: MarkTool; start: Point; time: number; before: readonly Stroke[]; hit: number };

/** The marks of one open copy, and what the pen does to them. */
export class MarkLayer {
  strokes: readonly Stroke[] = [];
  tool: MarkTool = "Draw";
  private history: (readonly Stroke[])[] = [];
  private drag?: Drag;
  constructor(
    private readonly canvas: {
      view(): View;
      navigate(view: View): void;
      /** The recording's time for an event. */
      time(timeStamp: number): number;
      changed(): void;
    },
  ) {}

  get canUndo() {
    return (
      this.history.length > 0 || (this.drag !== undefined && this.strokes !== this.drag.before)
    );
  }
  choose(tool: MarkTool) {
    this.end();
    this.tool = tool;
    this.canvas.changed();
  }
  undo() {
    this.end();
    this.strokes = this.history.pop() ?? this.strokes;
    this.canvas.changed();
  }
  clear() {
    this.drag = undefined;
    this.history = [];
    this.strokes = [];
    this.tool = "Draw";
    this.canvas.changed();
  }
  private toScene({ x, y }: Point) {
    const view = this.canvas.view();
    return { x: (x - view.x) / view.zoom, y: (y - view.y) / view.zoom };
  }
  /** The top stroke under the pen. */
  private hit(point: Point) {
    const reach = 10 / this.canvas.view().zoom;
    return this.strokes.findLastIndex(({ points }) => lineDistance([point], points) <= reach);
  }
  begin(point: Point, timeStamp: number, tool = this.tool) {
    // The end of the last gesture may never have arrived. Its marks are still the user's.
    this.end();
    const start = this.toScene(point);
    const time = this.canvas.time(timeStamp);
    this.drag = { tool, start, time, before: this.strokes, hit: this.hit(start) };
    this.move(point, timeStamp);
  }
  move(point: Point, timeStamp: number) {
    if (!this.drag) return;
    const { tool, start, time, before, hit } = this.drag;
    const scene = this.toScene(point);
    if (tool === "Pan") {
      const { zoom } = this.canvas.view();
      this.canvas.navigate({ x: point.x - start.x * zoom, y: point.y - start.y * zoom, zoom });
    } else if (tool === "Draw") {
      const points = [...(this.strokes[before.length]?.points ?? []), scene];
      const end = Math.max(time, this.canvas.time(timeStamp));
      this.strokes = [...before, { points, start: time, end }];
    } else if (tool === "Move" && hit >= 0) {
      const by = { x: scene.x - start.x, y: scene.y - start.y };
      this.strokes = before.map((stroke, index) =>
        index === hit
          ? { ...stroke, points: stroke.points.map(({ x, y }) => ({ x: x + by.x, y: y + by.y })) }
          : stroke,
      );
    } else if (tool === "Erase") {
      const erased = this.hit(scene);
      if (erased >= 0) this.strokes = this.strokes.filter((_, index) => index !== erased);
    }
    this.canvas.changed();
  }
  /**
   * Finishes a gesture as one step for Undo, also when the system interrupted it. What the user
   * already sees stays: the stroke so far, a mark where it was moved to, marks that were erased.
   */
  end() {
    if (!this.drag) return;
    const { before } = this.drag;
    this.drag = undefined;
    if (this.strokes !== before) this.history.push(before);
    this.canvas.changed();
  }
  /** Takes the gesture back, because the user never meant it. */
  drop() {
    if (!this.drag) return;
    this.strokes = this.drag.before;
    this.drag = undefined;
    this.canvas.changed();
  }
  wheel(point: Point, dx: number, dy: number, zooming: boolean) {
    if (this.drag) return;
    const { x, y, zoom } = this.canvas.view();
    if (!zooming) return this.canvas.navigate({ x: x - dx, y: y - dy, zoom });
    const next = clamp(zoom * Math.exp(-dy / 300), 0.1, 30);
    this.canvas.navigate({
      x: point.x + ((x - point.x) * next) / zoom,
      y: point.y + ((y - point.y) * next) / zoom,
      zoom: next,
    });
  }
}

/** How the system cut a gesture short. Never where it was or what was said. */
export type Interruption = {
  event: string;
  from: string;
  to: string;
  idChanged: boolean;
  captureLost: boolean;
  buttons: number;
  durationMs: number;
};
const keptInterruptions = 5;

/**
 * Chromium on macOS decides for each event whether it is a pen or the mouse. One stroke of an Apple
 * Pencil through Sidecar can go on, or end, as the mouse with another ID, or lose its end. So a
 * stroke follows the pressed pointer in the whole window, and only its end finishes it.
 */
export function followPen(
  canvas: HTMLCanvasElement,
  layer: Pick<MarkLayer, "begin" | "move" | "end" | "drop">,
  panning: () => boolean,
  interrupted: (interruption: Interruption) => void,
) {
  let active:
    | { id: number; type: string; since: number; idChanged: boolean; lost: boolean }
    | undefined;
  const at = (event: PointerEvent) => {
    const { left, top } = canvas.getBoundingClientRect();
    return { x: event.clientX - left, y: event.clientY - top };
  };
  const capture = (id: number) => {
    try {
      canvas.setPointerCapture(id);
    } catch {
      // The pointer is gone already. The window still hears what follows.
    }
  };
  const belongs = (event: PointerEvent) => {
    if (!active || event.pointerId === active.id) return active !== undefined;
    // A second finger or a resting hand never continues a stroke.
    if (event.pointerType === "touch" || active.type === "touch") return false;
    active.id = event.pointerId;
    active.idChanged = true;
    capture(event.pointerId);
    return true;
  };
  const finish = (event: PointerEvent) => {
    if (!active) return;
    const { type, since, idChanged, lost } = active;
    active = undefined;
    layer.end();
    if (event.type === "pointerup" && !idChanged && !lost) return;
    interrupted({
      event: event.type,
      from: type,
      to: event.pointerType,
      idChanged,
      captureLost: lost,
      buttons: event.buttons,
      durationMs: Math.round(event.timeStamp - since),
    });
  };
  const down = (event: PointerEvent) => {
    if (event.button > 1) return;
    if (active?.type === "touch" && event.pointerType === "pen") {
      // The hand came to rest before the pen did.
      active = undefined;
      layer.drop();
    }
    if (active?.type === "pen" && event.pointerType === "touch") return;
    if (active && !active.lost && !belongs(event)) return;
    finish(event);
    event.preventDefault();
    canvas.focus();
    active = {
      id: event.pointerId,
      type: event.pointerType,
      since: event.timeStamp,
      idChanged: false,
      lost: false,
    };
    capture(event.pointerId);
    layer.begin(at(event), event.timeStamp, panning() || event.button === 1 ? "Pan" : undefined);
  };
  const move = (event: PointerEvent) => {
    if (!belongs(event)) return;
    // Nothing is pressed any more, so the end of the stroke was missed.
    if (event.buttons === 0) return finish(event);
    // A busy page gets several positions in one event.
    const merged = event.getCoalescedEvents?.() ?? [];
    for (const each of merged.length ? merged : [event]) layer.move(at(each), each.timeStamp);
  };
  const up = (event: PointerEvent) => {
    if (!belongs(event)) return;
    layer.move(at(event), event.timeStamp);
    finish(event);
  };
  const cancel = (event: PointerEvent) => {
    if (event.pointerId === active?.id) finish(event);
  };
  // Capture only says where events go. The stroke goes on until something else ends it.
  const lost = (event: PointerEvent) => {
    if (event.pointerId === active?.id) active.lost = true;
  };
  // iPadOS can take the pen for a gesture of its own, which cancels the pointer. WebKit asks only the
  // touch events whether it may: neither touch-action nor a prevented pointer event is enough.
  const keepTouch = (event: TouchEvent) => event.preventDefault();
  canvas.addEventListener("touchstart", keepTouch, { passive: false });
  canvas.addEventListener("touchmove", keepTouch, { passive: false });
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("lostpointercapture", lost);
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", up, true);
  window.addEventListener("pointercancel", cancel, true);
  return () => {
    canvas.removeEventListener("touchstart", keepTouch);
    canvas.removeEventListener("touchmove", keepTouch);
    canvas.removeEventListener("pointerdown", down);
    canvas.removeEventListener("lostpointercapture", lost);
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", up, true);
    window.removeEventListener("pointercancel", cancel, true);
  };
}

const viewOf = (api: ExcalidrawImperativeAPI): View => {
  const { scrollX, scrollY, zoom } = api.getAppState();
  return { x: scrollX * zoom.value, y: scrollY * zoom.value, zoom: zoom.value };
};

/** Each region of the drawing with its marks, at a size at which small text is readable. */
async function closeUps(
  marks: readonly Mark[],
  api: ExcalidrawImperativeAPI,
  library: ExcalidrawLibrary,
) {
  const regions = markRegions(marks);
  if (regions.length > 20) throw new Error("Send marks in up to 20 separate places at once.");
  const { viewBackgroundColor, theme } = api.getAppState();
  const pictures: { file: File; marks: readonly Mark[] }[] = [];
  for (const { rect, marks: group, scale } of regions) {
    const width = Math.ceil(rect.width * scale);
    const height = Math.ceil(rect.height * scale);
    const elements = api.getSceneElements().filter((element) => {
      const [left, top, right, bottom] = library.getCommonBounds([element]);
      return overlap({ x: left, y: top, width: right - left, height: bottom - top }, rect);
    });
    // A frame of its own exports only this region. Excalidraw leaves out children of other frames.
    const picture = await library.exportToCanvas({
      elements: structuredClone(elements.map((element) => ({ ...element, frameId: null }))),
      files: api.getFiles(),
      appState: {
        exportBackground: true,
        viewBackgroundColor,
        exportWithDarkMode: theme === "dark",
      },
      exportingFrame: {
        ...rect,
        id: "talk-and-draw-region",
        type: "frame",
        angle: 0,
      } as unknown as ExcalidrawFrameLikeElement,
      getDimensions: () => ({ width, height, scale }),
    });
    const context = picture.getContext("2d");
    if (!context) throw new Error("This drawing could not be turned into a picture.");
    context.setTransform(1, 0, 0, 1, 0, 0);
    paintMarks(
      context,
      group,
      { x: -rect.x * scale, y: -rect.y * scale, zoom: scale },
      width,
      height,
    );
    const blob = await new Promise<Blob | null>((resolve) => picture.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("The marked part of the drawing is too large to send.");
    const name = `marks-${group
      .map(({ number }) => number)
      .join("-")
      .slice(0, 60)}.png`;
    pictures.push({ file: new File([blob], name, { type: "image/png" }), marks: group });
  }
  return pictures;
}

const toolIcons: Record<MarkTool, string> = {
  Draw: "M4 20l4-1L19 8l-3-3L5 16l-1 4z",
  Move: "M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3",
  Erase: "M8 20h12M5 15l9-10 6 5-9 10H8l-3-5z",
  Pan: "M8 12V6a1.5 1.5 0 013 0v5V4.5a1.5 1.5 0 013 0V11V6a1.5 1.5 0 013 0v8c0 4-2 7-6 7-3 0-4-1-6-5l-1.5-3A1.5 1.5 0 016 12l2 2",
};
const talkStyles = `
.talk-ink { position: absolute; inset: 0; width: 100%; height: 100%; touch-action: none; user-select: none; -webkit-user-select: none; outline: none; }
.talk-bar { position: absolute; display: flex; align-items: center; gap: 4px; padding: 4px; border: 1px solid var(--border); border-radius: 8px; background: var(--popover); color: var(--popover-foreground); box-shadow: 0 2px 8px rgb(0 0 0 / 0.15); user-select: none; -webkit-user-select: none; }
.talk-bar button { display: grid; place-items: center; min-width: 32px; height: 32px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: inherit; font: inherit; }
.talk-bar button:hover { background: var(--muted); }
.talk-bar button[aria-pressed="true"] { background: var(--primary); color: var(--primary-foreground); }
.talk-bar button:disabled { opacity: 0.45; }
.talk-active .layer-ui__wrapper, .talk-active .App-menu, .talk-active .App-top-bar, .talk-active .App-bottom-bar { display: none; }
`;

/** The buttons on Cake's toolbar, and while the user talks, the marks above the inert drawing. */
function TalkAndDraw({
  api,
  library,
}: {
  api: ExcalidrawImperativeAPI;
  library: ExcalidrawLibrary;
}) {
  const cake = useCake();
  const { id: view, surface, chat, canOpenFullscreen } = useView();
  const dictation = useDictation();
  const { phase } = dictation;
  // Cake keeps the recording until it is sent or discarded, so it says whether marks are possible.
  const active = phase !== "idle";
  const [, setChange] = useState(0);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [layer] = useState(
    () =>
      new MarkLayer({
        view: () => viewOf(api),
        navigate: ({ x, y, zoom }) =>
          api.updateScene({
            appState: {
              scrollX: x / zoom,
              scrollY: y / zoom,
              zoom: { value: zoom },
            } as AppState,
            captureUpdate: library.CaptureUpdateAction.NEVER,
          }),
        time: cake.dictation.timeAt,
        changed: () => setChange((count) => count + 1),
      }),
  );
  const ink = useRef<HTMLCanvasElement>(null);
  const space = useRef(false);
  const locked = useRef(false);
  /** The chat that the user started for, and the message that a retry must repeat. */
  const session = useRef<{ chat: string; title: string } | null>(null);
  const message = useRef({ id: "", content: "" });
  const sentMarks = useRef<readonly SentMarks[]>([]);
  const interruptions = useRef<Interruption[]>([]);
  const marks = useMemo(() => groupMarks(layer.strokes), [layer.strokes]);

  useEffect(() => {
    if (active) return;
    layer.clear();
    session.current = null;
    // The next recording is a new message, also when it says the same.
    message.current = { id: "", content: "" };
    setFailed(false);
  }, [active, layer]);

  const talk = async () => {
    if (chat) session.current = { chat: chat.sessionId, title: chat.title };
    // The small copy in the chat has no room for marks. The same click opens it and starts.
    if (surface === "chat") await cake.view.openFullscreen();
    await dictation.start();
  };
  const send = async () => {
    if (locked.current) return;
    locked.current = true;
    layer.end();
    setSending(true);
    try {
      const { words, untimed } = await dictation.stop();
      const sent = groupMarks(layer.strokes);
      const narration = narrate(words, untimed, sent);
      if (!narration) throw new Error("Nothing was said or marked yet.");
      const pictures = await closeUps(sent, api, library);
      const elements = api.getSceneElements();
      const facts = describeMarks(sent, elements, words);
      const body = [
        narration,
        facts.length > 0 && "\nMarks, in scene coordinates:",
        ...facts.map(markLine),
        ...pictures.map(
          ({ file, marks }) => `${file.name} shows ${marks.map((m) => `[${m.number}]`).join(" ")}`,
        ),
      ]
        .filter(Boolean)
        .join("\n");
      // The same message keeps its ID, so a retry can't deliver it twice.
      const content = JSON.stringify([body, layer.strokes]);
      if (message.current.content !== content)
        message.current = { id: `talk-${Date.now()}-${Math.random()}`, content };
      const { id } = message.current;
      const text = facts.length
        ? `${body}\nWhile this view stays open, artifacts.call with view "${view}", name "marks.read" and input {"message":"${id}","strokes":true,"shapes":true} reads the lines and shapes as data.`
        : body;
      // Kept before the answer arrives: a message whose answer got lost was delivered all the same.
      sentMarks.current = [
        ...sentMarks.current.filter((kept) => kept.message !== id),
        { message: id, marks: sent, elements: toJson(elements), words },
      ].slice(-keptMessages);
      const images = pictures.map(({ file }) => file);
      await cake.chat.send({ id, text, images });
      layer.clear();
      await dictation.cancel();
    } catch (error) {
      setFailed(true);
      throw error;
    } finally {
      locked.current = false;
      setSending(false);
    }
  };

  useViewTools([
    {
      ...readMarksTool,
      handler: ({ message: asked, ...options }: ReadOptions & { message?: string }) => {
        const kept = sentMarks.current.find((candidate) => candidate.message === asked);
        if (asked && !kept)
          throw new Error(`This view has no marks of ${asked}. The message itself describes them.`);
        const { marks, elements, words } = kept ?? {
          marks: groupMarks(layer.strokes),
          elements: api.getSceneElements(),
          words: cake.dictation.getSnapshot().words,
        };
        return {
          message: kept?.message ?? null,
          messages: sentMarks.current.map((candidate) => candidate.message),
          ...readMarks<ExcalidrawElement>(marks, elements, words, options),
          ...(interruptions.current.length > 0 && { interruptions: interruptions.current }),
        };
      },
    },
  ]);

  const wrongChat =
    session.current && chat?.sessionId !== session.current.chat
      ? `This was recorded for “${session.current.title}”. Open the drawing there to send it.`
      : undefined;
  const listening = phase === "starting" || phase === "recording";
  useActions(
    active
      ? [
          listening
            ? {
                id: "pause",
                label: "Pause",
                icon: "pause",
                description: "Pause (P)",
                disabled: sending,
                onSelect: dictation.pause,
              }
            : {
                id: "resume",
                label: "Resume",
                icon: "microphone",
                disabled: sending || phase === "finishing",
                onSelect: dictation.resume,
              },
          {
            id: "undo",
            label: "Undo mark",
            icon: "undo",
            disabled: sending || !layer.canUndo,
            onSelect: () => layer.undo(),
          },
          { id: "cancel", label: "Cancel", disabled: sending, onSelect: dictation.cancel },
          {
            id: "send",
            label: sending ? "Sending…" : failed ? "Retry send" : "Send",
            icon: "send",
            prominent: true,
            description: chat ? `Send to “${chat.title}”` : undefined,
            disabled: sending || (chat ? (wrongChat ?? false) : "Open the drawing from a chat."),
            onSelect: send,
          },
        ]
      : chat && surface && (surface !== "chat" || canOpenFullscreen)
        ? [
            {
              id: "talk",
              label: "Talk & Draw",
              icon: "microphone",
              description: `Talk and mark the drawing for “${chat.title}”`,
              disabled: dictation.unavailable ?? false,
              onSelect: talk,
            },
          ]
        : [],
  );

  // The canvas follows every scroll and zoom of the drawing, whoever caused it.
  useLayoutEffect(() => {
    const canvas = ink.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    let last = "";
    const draw = () => {
      const { clientWidth: width, clientHeight: height } = canvas;
      const view = viewOf(api);
      const key = JSON.stringify([view, width, height, devicePixelRatio]);
      if (key === last) return;
      last = key;
      canvas.width = Math.round(width * devicePixelRatio);
      canvas.height = Math.round(height * devicePixelRatio);
      context.scale(devicePixelRatio, devicePixelRatio);
      paintMarks(context, marks, view, width, height);
      setChange((count) => count + 1);
    };
    draw();
    const stop = api.onChange(draw);
    const resize = new ResizeObserver(draw);
    resize.observe(canvas);
    return () => {
      stop();
      resize.disconnect();
    };
  }, [active, api, marks]);

  useEffect(() => {
    const canvas = ink.current;
    if (!active || !canvas || sending) return;
    canvas.focus();
    const key = (event: KeyboardEvent) => {
      if (event.altKey || event.isComposing) return;
      if (event.code === "Space" && event.target === canvas) {
        event.preventDefault();
        space.current = true;
      }
      if (event.repeat) return;
      if (event.metaKey || event.ctrlKey) {
        if (event.code !== "KeyZ" || event.shiftKey) return;
        event.preventDefault();
        layer.undo();
      } else if (event.code === "KeyP") {
        event.preventDefault();
        // Only a button of Cake can start the microphone again.
        void cake.dictation.pause();
      }
    };
    const release = (event: KeyboardEvent | FocusEvent) => {
      if (!(event instanceof KeyboardEvent) || event.code === "Space") space.current = false;
    };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const { left, top } = canvas.getBoundingClientRect();
      const at = { x: event.clientX - left, y: event.clientY - top };
      layer.wheel(at, event.deltaX, event.deltaY, event.ctrlKey || event.metaKey);
    };
    const unfollow = followPen(
      canvas,
      layer,
      () => space.current,
      (interruption) => {
        interruptions.current = [...interruptions.current, interruption].slice(-keptInterruptions);
        console.warn("A Talk & Draw stroke was interrupted", interruption);
      },
    );
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", release);
    window.addEventListener("blur", release);
    canvas.addEventListener("wheel", wheel, { passive: false });
    return () => {
      unfollow();
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", release);
      window.removeEventListener("blur", release);
      canvas.removeEventListener("wheel", wheel);
    };
  }, [active, cake, layer, sending]);

  if (!active) return null;
  const zoom = (direction: number) => {
    const canvas = ink.current!;
    const middle = { x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 };
    layer.wheel(middle, 0, -direction * 70, true);
  };
  const cursor = { Draw: "crosshair", Move: "move", Erase: "crosshair", Pan: "grab" }[layer.tool];
  return (
    <>
      <canvas
        ref={ink}
        className="talk-ink"
        aria-label={`Temporary marks: ${marks.length}`}
        tabIndex={-1}
        style={{ cursor }}
      />
      <div
        className="talk-bar"
        role="toolbar"
        aria-label="Mark tools"
        style={{ top: 12, left: "50%", transform: "translateX(-50%)" }}
      >
        {(Object.keys(toolIcons) as MarkTool[]).map((tool) => (
          <button
            key={tool}
            type="button"
            aria-label={`${tool} marks`}
            title={tool === "Pan" ? "Pan (Space + drag)" : `${tool} marks`}
            aria-pressed={layer.tool === tool}
            disabled={sending}
            onClick={() => layer.choose(tool)}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d={toolIcons[tool]} />
            </svg>
          </button>
        ))}
      </div>
      <div className="talk-bar" role="group" aria-label="Zoom" style={{ bottom: 12, left: 12 }}>
        <button type="button" aria-label="Zoom out" disabled={sending} onClick={() => zoom(-1)}>
          −
        </button>
        <span style={{ minWidth: 44, textAlign: "center", fontSize: 12 }}>
          {Math.round(viewOf(api).zoom * 100)}%
        </span>
        <button type="button" aria-label="Zoom in" disabled={sending} onClick={() => zoom(1)}>
          +
        </button>
      </div>
    </>
  );
}

export default function ExcalidrawArtifact() {
  const [library, setLibrary] = useState<ExcalidrawLibrary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  useEffect(() => {
    let mounted = true;
    nativeLibrary.then(
      (loaded) => {
        if (mounted) setLibrary(loaded);
      },
      (cause) => {
        if (mounted) setLoadError(String(cause));
      },
    );
    return () => {
      mounted = false;
    };
  }, []);
  if (loadError) return <p role="alert">Cannot load drawing editor: {loadError}</p>;
  if (!library) return <p role="status">Loading drawing editor…</p>;
  return <ExcalidrawEditor library={library} />;
}

function ExcalidrawEditor({ library }: { library: ExcalidrawLibrary }) {
  const { CaptureUpdateAction, Excalidraw } = library;
  const cake = useCake();
  const { value: storedValue, hydrated, version, error, replace, read } = useArtifact();
  // Native converters can leave own customData: undefined. postMessage preserves
  // it; normalize the seed as well as snapshots before crossing the JSON boundary.
  const [jsonInitialScene] = useState<Scene>(() => toJson(initialScene));
  const stored: Scene = version === 0 ? jsonInitialScene : storedValue;
  // Only new documents contain skeleton input. Saved native elements are never
  // reconverted: manual edits, IDs, bindings and unknown metadata remain intact.
  const toNative = useCallback(
    (scene: Scene): Scene => {
      if (!scene.skeleton) return scene;
      const { skeleton, ...rest } = scene;
      return toJson({
        ...jsonInitialScene,
        ...rest,
        elements: library.convertToExcalidrawElements(skeleton, { regenerateIds: false }),
      });
    },
    [jsonInitialScene, library],
  );
  const value = useMemo(() => toNative(stored), [stored, toNative]);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const api = useRef<ExcalidrawImperativeAPI | null>(null);
  const [drawing, setDrawing] = useState<ExcalidrawImperativeAPI | null>(null);
  const talking = useDictation().phase !== "idle";
  const latest = useRef<StoredScene>({ version: -1, value: jsonInitialScene });
  const state = useRef<EditorState>({
    version: -1,
    stored: jsonInitialScene,
    shown: { elements: new Map(), settings: {} },
    ready: false,
    prepared: false,
    fontsFor: -1,
    saving: false,
    paused: false,
    mounted: true,
    lastChange: "",
    timer: null,
  });
  const flushRef = useRef<() => Promise<void>>(async () => undefined);
  const following = useRef(true);
  const fitted = useRef<Fitted | null>(null);

  /** Fits a drawing that asks for it, when it opens and when its view changes size. */
  const keepFitted = useCallback(() => {
    const canvas = api.current;
    if (!canvas || !state.current.ready || !following.current) return;
    const appState = canvas.getAppState();
    const { width, height, scrollX, scrollY } = appState;
    const zoom = appState.zoom.value;
    const last = fitted.current;
    // Any other view than the fitted one is the user's own.
    const moved =
      last && (last.scrollX !== scrollX || last.scrollY !== scrollY || last.zoom !== zoom);
    if (moved || latest.current.value.fitToView !== true) {
      following.current = false;
      return;
    }
    if (!width || !height || (last?.width === width && last.height === height)) return;
    // The next change after the stroke, the text or the recording catches up.
    const busy =
      appState.cursorButton === "down" || appState.multiElement || appState.editingTextElement;
    if (busy || cake.dictation.getSnapshot().phase !== "idle") return;
    const elements = canvas.getSceneElements();
    const next = elements.length
      ? fitBounds(library.getCommonBounds(elements), width, height)
      : { width, height, scrollX, scrollY, zoom };
    fitted.current = next;
    canvas.updateScene({
      appState: {
        scrollX: next.scrollX,
        scrollY: next.scrollY,
        zoom: { value: next.zoom },
      } as AppState,
      captureUpdate: CaptureUpdateAction.NEVER,
    });
  }, [CaptureUpdateAction, cake, library]);
  useEffect(() => {
    if (!talking) keepFitted();
  }, [keepFitted, talking]);

  const schedule = useCallback(() => {
    const current = state.current;
    if (current.timer !== null) clearTimeout(current.timer);
    current.timer =
      current.paused || !current.mounted ? null : setTimeout(() => void flushRef.current(), 200);
  }, []);

  /** Merges the newest stored drawing into the canvas. */
  const takeIn = useCallback((): void => {
    const current = state.current;
    const canvas = api.current;
    const { version: nextVersion, value: raw } = latest.current;
    // During a save it is unknown whether a newer version already contains it.
    if (!canvas || !current.ready || current.saving || nextVersion <= current.version) return;
    const opening = current.version < 0;
    const scene = toNative(raw);
    const incoming = toJson(scene.elements ?? []);
    // Text that an editor laid out stays as it is. Devices measure text slightly
    // differently and would otherwise keep correcting each other.
    const savedByEditor = raw.savedVersion === nextVersion;
    if (!savedByEditor && current.fontsFor !== nextVersion) {
      current.fontsFor = nextVersion;
      const fonts = missingFonts(incoming, library);
      if (fonts.length) {
        const loading = fonts.map(({ font, text }) => document.fonts.load(font, text));
        // Excalidraw drops its measurements of the fallback font in the same turn.
        void Promise.allSettled(loading).then(() => setTimeout(takeIn));
        return;
      }
    }
    const { elements: theirs, prepared } = savedByEditor
      ? { elements: incoming, prepared: false }
      : prepareElements(incoming, opening ? new Map() : current.shown.elements, library);
    const appState = canvas.getAppState();
    // A shape that a save dropped is still erased on this canvas. Merging it would erase the shape
    // again if it was restored elsewhere.
    const now = Date.now();
    const local = canvas
      .getSceneElementsIncludingDeleted()
      .filter((element) => current.shown.elements.has(element.id) || !erasedLongAgo(element, now));
    const editing = new Set([
      appState.newElement?.id,
      appState.multiElement?.id,
      appState.resizingElement?.id,
      appState.editingTextElement?.id,
    ]);
    // The canvas changes its elements in place, so the ancestor needs its own objects.
    const shownElements = byId(toJson(theirs));
    const { merged, mixed } = mergeElements(
      current.shown.elements,
      theirs,
      local,
      editing,
      opening,
      library,
    );
    // With one side already merged, Excalidraw's own reconciliation settles the drawing order.
    const ordered = library.reconcileElements(merged, [], appState);
    const elements = mixed.size
      ? layOutText(
          ordered,
          (text) => mixed.has(text.id) || Boolean(text.containerId && mixed.has(text.containerId)),
          library,
          editing,
        )
      : ordered;

    const settings = pickSettings(appState);
    const shownSettings = current.shown.settings;
    const theirSettings = pickSettings(
      library.restoreAppState(scene.appState, null),
      scene.appState ?? {},
    );
    const newSettings = Object.fromEntries(
      Object.entries(theirSettings).filter(
        ([key, next]) =>
          !same(next, Reflect.get(shownSettings, key)) &&
          same(Reflect.get(settings, key), Reflect.get(shownSettings, key)),
      ),
    );

    current.version = nextVersion;
    current.stored = scene;
    current.shown = {
      elements: shownElements,
      settings: { ...shownSettings, ...theirSettings },
    };
    current.prepared = prepared || Boolean(raw.skeleton);
    current.paused = false;
    setSaveError(null);
    canvas.addFiles(Object.values(scene.files ?? {}));
    // Undo stays local: it must not take back what another device or an agent did.
    canvas.updateScene({
      elements,
      ...(Object.keys(newSettings).length ? { appState: newSettings as AppState } : {}),
      captureUpdate: CaptureUpdateAction.NEVER,
    });
    schedule();
  }, [CaptureUpdateAction, library, schedule, toNative]);

  flushRef.current = async () => {
    const current = state.current;
    if (current.timer !== null) clearTimeout(current.timer);
    current.timer = null;
    if (!api.current || current.version < 0 || current.saving) return;
    const settings = pickSettings(api.current.getAppState());
    const scene = unsavedScene(current, api.current);
    if (!scene) {
      current.paused = false;
      setSaveError(null);
      return;
    }
    current.saving = true;
    setSaving(true);
    try {
      const saved = await replace(scene, current.version);
      current.version = saved.version;
      current.stored = scene;
      current.shown = { elements: byId(scene.elements), settings };
      current.prepared = false;
      current.paused = false;
      if (current.mounted) setSaveError(null);
    } catch (cause) {
      const newest: StoredScene | null = await read().catch(() => null);
      if (newest && newest.version > current.version) {
        // Somebody else saved first. Merge that drawing below, then save again.
        if (newest.version > latest.current.version) latest.current = newest;
      } else {
        // Keep the edits on the canvas for an explicit retry, without a retry loop.
        current.paused = true;
        if (current.mounted) setSaveError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      current.saving = false;
      if (current.mounted) {
        setSaving(false);
        takeIn();
        schedule();
      }
    }
  };

  useLayoutEffect(() => {
    if (!hydrated || version < latest.current.version) return;
    latest.current = { version, value: stored };
    takeIn();
  }, [hydrated, stored, version, takeIn]);

  const onChange = useCallback(
    (elements: readonly ExcalidrawElement[], appState: AppState, files: BinaryFiles) => {
      const current = state.current;
      if (!current.ready) {
        // Excalidraw reports changes only after it loaded initialData, which replaces the canvas.
        current.ready = true;
        current.shown = {
          elements: byId(toJson(elements)),
          settings: pickSettings(appState),
        };
        takeIn();
      }
      keepFitted();
      // Runs for every pointer move, so compare counters here and contents only when saving.
      const change = JSON.stringify([
        elements.length,
        library.hashElementsVersion(elements),
        Object.keys(files).length,
        pickSettings(appState),
      ]);
      if (change === current.lastChange) return;
      current.lastChange = change;
      schedule();
    },
    [keepFitted, library, schedule, takeIn],
  );

  useEffect(() => {
    const current = state.current;
    current.mounted = true;
    // Best effort only: closing a frame/app cannot guarantee a host reply.
    // Normal persistence and explicit retry happen while the frame is live.
    const onPageHide = () => void flushRef.current();
    window.addEventListener("pagehide", onPageHide);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      current.mounted = false;
      if (current.timer !== null) clearTimeout(current.timer);
    };
  }, []);

  const reconnect = async () => {
    try {
      await read();
    } catch (cause) {
      setSaveError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  // Gate the first mount, but do not destroy a user's unsaved native scene when
  // an established connection temporarily fails.
  if (!hydrated && !state.current.ready)
    return (
      <main>
        <p role="status">
          {error ? `Could not load drawing: ${String(error)}` : "Loading drawing…"}
        </p>
        {error && (
          <button type="button" onClick={() => void reconnect()}>
            Retry loading drawing
          </button>
        )}
      </main>
    );
  const hasSavedView = value.appState?.scrollX !== undefined;
  return (
    <main style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 360 }}>
      {/* The host pads widget pages; a canvas should reach the edges of its frame. */}
      <style>{"body { padding: 0 }"}</style>
      <style>{talkStyles}</style>
      <div style={{ position: "relative", flex: 1, minHeight: 0, width: "100%" }}>
        <div
          className={talking ? "talk-active" : undefined}
          // Excalidraw stacks its own layers, which would cover the marks.
          style={{ height: "100%", isolation: "isolate" }}
          inert={talking}
        >
          <Excalidraw
            initialData={{
              ...value,
              appState: {
                ...value.appState,
                selectedElementIds: value.selection || value.appState?.selectedElementIds || {},
              },
              scrollToContent: !hasSavedView,
            }}
            excalidrawAPI={(next) => {
              api.current = next;
              // Excalidraw calls this while it renders.
              queueMicrotask(() => setDrawing(next));
            }}
            onChange={onChange}
            aiEnabled={false}
            UIOptions={{ canvasActions: { export: { saveFileToDisk: true } } }}
          />
        </div>
        {drawing && <TalkAndDraw api={drawing} library={library} />}
      </div>
      {saveError && (
        <button
          type="button"
          disabled={saving || !hydrated || Boolean(error)}
          onClick={() => void flushRef.current()}
        >
          Retry saving drawing
        </button>
      )}
      {(!hydrated || error) && (
        <button type="button" onClick={() => void reconnect()}>
          Reconnect drawing
        </button>
      )}
      {(error || saveError) && (
        <p role="alert">Could not save drawing: {String(saveError || error)}</p>
      )}
    </main>
  );
}
