import type { CaptureRect } from "../../contracts/desktop/screen-capture-data";

// Runs entirely in the opaque widget frame. The installed package belongs to the
// drawing, not Cake. Only its public editor and regional export APIs are needed.
type SceneElement = { id: string };
type Files = Record<string, { dataURL: string }>;
interface Drawing {
  api: {
    getAppState(): {
      scrollX: number;
      scrollY: number;
      offsetLeft: number;
      offsetTop: number;
      zoom: { value: number };
      theme: string;
      viewBackgroundColor: string;
    };
    getSceneElements(): SceneElement[];
    getFiles(): Files;
    onChange(listener: () => void): () => void;
    updateScene(input: {
      appState: { scrollX: number; scrollY: number; zoom: { value: number } };
      captureUpdate: string;
    }): void;
  };
  library: {
    exportToCanvas(input: {
      elements: SceneElement[];
      files: Files;
      appState: {
        exportBackground: boolean;
        viewBackgroundColor: string;
        exportWithDarkMode: boolean;
      };
      exportingFrame: CaptureRect & { id: string; type: "frame"; angle: number };
      getDimensions(): { width: number; height: number; scale: number };
    }): Promise<HTMLCanvasElement>;
    getCommonBounds(elements: SceneElement[]): [number, number, number, number];
    CaptureUpdateAction: { NEVER: string };
  };
}

interface RetainedHook {
  memoizedState?:
    | (Drawing["api"] & { current?: never })
    | { current?: Drawing["api"]; getSceneElements?: never };
  next?: RetainedHook;
}
interface RetainedFiber {
  memoizedProps?: { library?: Drawing["library"] };
  memoizedState?: RetainedHook;
  return?: RetainedFiber;
}
interface DrawingCanvas extends Element {
  [key: `__reactFiber$${string}`]: RetainedFiber | undefined;
}

function connectDrawing(token: string) {
  // Published templates cannot be upgraded in place. In those retained React
  // bundles the same editor component owns the library prop and API ref/state.
  function retained(canvas: DrawingCanvas): Drawing | undefined {
    const key = Object.keys(canvas).find((key): key is `__reactFiber$${string}` =>
      key.startsWith("__reactFiber$"),
    );
    if (!key) return;
    for (let fiber = canvas[key]; fiber; fiber = fiber.return) {
      const library = fiber.memoizedProps?.library;
      if (!library?.exportToCanvas) continue;
      for (let hook = fiber.memoizedState; hook; hook = hook.next) {
        const value = hook.memoizedState;
        const api = value?.current ?? value;
        if (api?.getSceneElements !== undefined && api.onChange !== undefined)
          return { api, library };
      }
    }
    return;
  }

  let release: (() => void) | undefined;
  addEventListener("message", (event) => {
    if (
      event.source !== parent ||
      event.data?.type !== "cake-drawing-connect" ||
      event.data.token !== token
    )
      return;
    if (!event.ports[0]) return;
    const port = event.ports[0];
    release?.();
    const observer = new MutationObserver(find);
    observer.observe(document.body, { childList: true, subtree: true });
    port.onmessage = ({ data }) => {
      if (data.type === "disconnect") release?.();
    };
    let stop: (() => void) | undefined;
    const hideTools = document.createElement("style");
    hideTools.textContent =
      ".excalidraw .layer-ui__wrapper, .excalidraw .App-menu, .excalidraw .App-bottom-bar {opacity:0!important}";
    release = () => {
      observer.disconnect();
      stop?.();
      hideTools.remove();
      port.close();
    };
    function find() {
      const canvas = document.querySelector<DrawingCanvas>(".excalidraw canvas.interactive");
      if (!canvas) return;
      const frame: Window & { cakeDrawing?: Drawing } = window;
      const drawing = frame.cakeDrawing ?? retained(canvas);
      if (!drawing) return;
      observer.disconnect();
      const { api, library } = drawing;
      let last = "";
      const report = () => {
        const { scrollX, scrollY, offsetLeft, offsetTop, zoom } = api.getAppState();
        const view = {
          x: offsetLeft + scrollX * zoom.value,
          y: offsetTop + scrollY * zoom.value,
          zoom: zoom.value,
        };
        const key = JSON.stringify(view);
        if (last === key) return;
        last = key;
        port.postMessage(view);
      };
      stop = api.onChange(report);
      report();
      port.onmessage = async ({ data, ports }) => {
        if (data.type === "disconnect") return release?.();
        if (data.type === "cover") {
          if (data.active) document.head.append(hideTools);
          else hideTools.remove();
          return;
        }
        const state = api.getAppState();
        if (data.type === "view") {
          const { x, y, zoom } = data;
          api.updateScene({
            appState: {
              scrollX: (x - state.offsetLeft) / zoom,
              scrollY: (y - state.offsetTop) / zoom,
              zoom: { value: zoom },
            },
            captureUpdate: library.CaptureUpdateAction.NEVER,
          });
          return;
        }
        const reply = ports[0];
        if (data.type !== "crop" || !reply) return;
        try {
          const { rect, scale }: { rect: CaptureRect; scale: number } = data;
          const ids: string[] = [];
          const elements = api.getSceneElements().filter((element) => {
            const [left, top, right, bottom] = library.getCommonBounds([element]);
            const touches = (pad: number) =>
              right >= rect.x + pad &&
              bottom >= rect.y + pad &&
              left <= rect.x + rect.width - pad &&
              top <= rect.y + rect.height - pad;
            if (touches(130) && ids.length < 64) ids.push(element.id);
            return touches(0);
          });
          // Export a synthetic frame, never a full-scene canvas followed by a crop.
          // restore() may normalize bindings and indices; give it detached elements.
          const image = await library.exportToCanvas({
            // Excalidraw excludes children of other frames from a frame export.
            elements: structuredClone(elements.map((element) => ({ ...element, frameId: null }))),
            files: api.getFiles(),
            appState: {
              exportBackground: true,
              viewBackgroundColor: state.viewBackgroundColor,
              exportWithDarkMode: state.theme === "dark",
            },
            exportingFrame: { ...rect, id: crypto.randomUUID(), type: "frame", angle: 0 },
            getDimensions: () => ({
              width: Math.ceil(rect.width * scale),
              height: Math.ceil(rect.height * scale),
              scale,
            }),
          });
          const bitmap = await createImageBitmap(image);
          reply.postMessage({ bitmap, ids }, [bitmap]);
        } catch {
          reply.postMessage(null);
        } finally {
          reply.close();
        }
      };
    }
    find();
  });
}

export const drawingFrameScript = (token: string) =>
  `<script>(${connectDrawing.toString()})(${JSON.stringify(token)});</script>`;
