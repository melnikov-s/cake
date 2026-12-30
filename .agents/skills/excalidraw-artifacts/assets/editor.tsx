import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type * as NativeLibrary from "@excalidraw/excalidraw";
type ExcalidrawLibrary = typeof NativeLibrary;
import type {
  ExcalidrawElement,
  ExcalidrawTextElement,
} from "@excalidraw/excalidraw/element/types";
import type { AppState, BinaryFiles, ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import assetBase from "@cake/assets/@excalidraw/excalidraw/dist/prod/";
import { useArtifact } from "@cake/artifact-sdk";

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
    [library, schedule, takeIn],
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
      <div style={{ flex: 1, minHeight: 0, width: "100%" }}>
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
            // The sandbox's regional export adapter uses the same live scene, including unsaved edits.
            Reflect.set(window, "cakeDrawing", { api: next, library });
          }}
          onChange={onChange}
          aiEnabled={false}
          UIOptions={{ canvasActions: { export: { saveFileToDisk: true } } }}
        />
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
