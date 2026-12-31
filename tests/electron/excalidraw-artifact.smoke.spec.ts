import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import { CAKE_CHAT_SESSION_ID } from "../../src/contracts/cake-chats/cake-chat-identity";

import { asked, seedPermanentChat } from "../helpers/permanentChat";
import {
  installCaptureMicrophone,
  seedCaptureDictation,
  speakToCapture,
} from "../fixtures/capture-dictation";
import {
  fixtureDefaultPreset,
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "./fixtures/fixture-model";
import { openArtifactLink } from "./main-harness";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const artifactId = "editable-excalidraw";
const stateScope = { lineageId: artifactId };

type SceneElement = {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  version: number;
  [key: string]: unknown;
};
type Scene = { elements: SceneElement[]; [key: string]: unknown };
type State = { version: number; value: Scene };
type Capture = {
  pngBase64: string;
  diagnostics: string[];
  persistedAfterCapture: boolean;
  exactRef: string;
};

const initialScene = {
  type: "excalidraw",
  version: 2,
  source: "cake-artifact-test",
  elements: [
    {
      id: "authority-box",
      type: "rectangle",
      x: 80,
      y: 80,
      width: 260,
      height: 120,
      strokeColor: "#1971c2",
      backgroundColor: "#a5d8ff",
      fillStyle: "solid",
      strokeWidth: 2,
      roughness: 1,
      seed: 1,
      version: 1,
      versionNonce: 1,
      isDeleted: false,
      groupIds: [],
      boundElements: [{ type: "text", id: "authority-label" }],
      customData: { preserve: "unrelated user data" },
    },
    {
      id: "authority-label",
      type: "text",
      x: 110,
      y: 120,
      width: 220,
      height: 30,
      text: "Hello World",
      originalText: "Hello World",
      containerId: "authority-box",
      fontSize: 24,
      fontFamily: 5,
      textAlign: "center",
      verticalAlign: "middle",
      lineHeight: 1.25,
      autoResize: true,
      strokeColor: "#1e1e1e",
      seed: 2,
      version: 1,
      versionNonce: 2,
      isDeleted: false,
      groupIds: [],
      boundElements: [],
    },
  ],
  appState: { viewBackgroundColor: "#ffffff", gridSize: null, scrollX: 0, scrollY: 0 },
  files: {},
  selection: {},
};

/** An isolated Cake with a chat that shows the drawing, and the real library installed on request. */
async function startCake(talk = false) {
  // esbuild traverses package ancestors; don't put this npm environment beneath
  // a shared OS temp directory that may contain hundreds of thousands of entries.
  const fixtureRoot = join(repositoryRoot, ".visual-captures", "widget-fixtures");
  await mkdir(fixtureRoot, { recursive: true });
  const root = await mkdtemp(join(fixtureRoot, "cake-excalidraw-artifact-"));
  const cakeHome = join(root, "cake-home");
  const userData = join(root, "user-data");
  const project = join(root, "project");
  await Promise.all([
    mkdir(join(cakeHome, "state"), { recursive: true }),
    mkdir(userData, { recursive: true }),
    mkdir(project, { recursive: true }),
  ]);
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({ schemaVersion: 1, projects: [], ...(talk && fixtureDefaultPreset()) }),
  );
  const model = talk
    ? await startFixtureModelServer({ assistant: () => fixtureTextReply("Moved.") })
    : undefined;
  if (model) {
    await writeFixtureModels(cakeHome, { baseUrl: model.baseUrl, input: ["text", "image"] });
    // This fixture is inside the ESM repository; the native-helper stand-in uses CommonJS.
    await writeFile(join(userData, "package.json"), JSON.stringify({ type: "commonjs" }));
    await seedCaptureDictation(userData);
  }
  await seedPermanentChat(cakeHome, [
    asked(`cake://artifact/${artifactId}\n\n![Live drawing](cake://artifact/${artifactId})`, 1),
  ]);
  let application: ElectronApplication | undefined;
  const running = () => {
    if (!application) throw new Error("Application is unavailable");
    return application;
  };
  const open = async () => {
    application = await electron.launch({
      args: [repositoryRoot],
      cwd: repositoryRoot,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        ...(talk && { CAKE_SMOKE_DICTATION_HELPER: join(userData, "capture-dictation") }),
        CAKE_ELECTRON_USER_DATA: userData,
        CAKE_HOME: cakeHome,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    const page = await application.firstWindow();
    await expect(page.getByRole("button", { name: "Cake Chat", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Cake Chat", exact: true }).click();
    return page;
  };
  const invoke = async <Result>(
    command: string,
    input: Record<string, unknown>,
  ): Promise<Result> => {
    const result = await running().evaluate(
      async (_electron, request) => {
        const operation = Reflect.get(globalThis, "cakeSmokeInvokeArtifact") as (
          value: typeof request,
        ) => Promise<{ details: { result: Result } }>;
        return operation(request);
      },
      { sessionId: CAKE_CHAT_SESSION_ID, workingDirectory: project, command, input },
    );
    return result.details.result;
  };
  const packages = (operation: "list" | "install" | "remove", value?: string) =>
    running().evaluate(
      async (_electron, input) => {
        const manage = Reflect.get(globalThis, "cakeSmokeWidgetPackage") as (
          request: typeof input,
        ) => Promise<{ directory: string; packages: { name: string; version: string }[] }>;
        return manage(input);
      },
      { operation, value },
    );
  const publish = (
    source: string,
    options: { expectedRevision?: number; artifactState?: unknown } = {},
  ) =>
    running().evaluate(
      async (_electron, input) => {
        const operation = Reflect.get(globalThis, "cakeSmokeCaptureInlineWidget") as (
          value: typeof input,
        ) => Promise<Capture>;
        return operation(input);
      },
      {
        sessionId: CAKE_CHAT_SESSION_ID,
        workingDirectory: project,
        artifactId,
        source,
        capability: "artifact" as const,
        ...options,
      },
    );
  return {
    cakeHome,
    /** What reached the model. */
    requests: model?.assistantRequests ?? [],
    running,
    open,
    invoke,
    packages,
    publish,
    close: async () => {
      await application?.close();
      application = undefined;
    },
    remove: async () => {
      await application?.close();
      await model?.close();
      await promisify(execFile)("chmod", ["-R", "u+w", root]);
      await rm(root, { recursive: true, force: true });
    },
  };
}

const readTemplate = () =>
  readFile(join(repositoryRoot, ".agents/skills/excalidraw-artifacts/assets/editor.tsx"), "utf8");

/** Adds a test hook to the real editor source and fails if the source no longer has that place. */
function inject(source: string, place: string, replacement: string) {
  expect(source.split(place)).toHaveLength(2);
  return source.replace(place, () => replacement);
}

/** The page's chat copy of the drawing. */
const chatCopy = (page: Page) =>
  page
    .locator(`[data-slot="artifact-disclosure"] [data-artifact-id="${artifactId}"] iframe`)
    .first();

async function openPaneCopy(page: Page, application: ElectronApplication) {
  await openArtifactLink(application, artifactId);
  return page
    .getByRole("complementary", { name: "Captured widget fixture", exact: true })
    .locator("iframe")
    .first();
}

test("installed Excalidraw edits shared live state and reopens retained output without its package", async () => {
  test.setTimeout(240_000);
  const cake = await startCake();
  const { invoke, packages } = cake;
  try {
    let page = await cake.open();
    expect((await packages("list")).packages).toEqual([]);
    const installed = await packages("install", "@excalidraw/excalidraw@0.18.1");
    expect(installed.packages).toContainEqual({
      name: "@excalidraw/excalidraw",
      version: "0.18.1",
    });
    expect(installed.directory.startsWith(cake.cakeHome)).toBe(true);
    // Real native converter output (including own undefined defaults), not staged
    // JSON storage: both review and the first chat mount must initialize themselves.
    let source = inject(
      await readTemplate(),
      "const saved = await replace(scene, current.version);",
      // Fail only the external save boundary; exercise the real editor recovery path.
      `if (Reflect.get(globalThis, "__cakeFailNextSave")) {
          Reflect.set(globalThis, "__cakeFailNextSave", false);
          throw new Error("Fixture autosave failure");
        }
        const saved = await replace(scene, current.version);`,
    );
    source = inject(
      source,
      "  const [jsonInitialScene]",
      `  initialScene.elements = library.convertToExcalidrawElements(${JSON.stringify(initialScene.elements)}, { regenerateIds: false });
  if (!initialScene.elements.some(element => Object.hasOwn(element, "customData") && element.customData === undefined)) throw new Error("Fixture must exercise native own undefined defaults");
  const [jsonInitialScene]`,
    );
    source = inject(
      source,
      "  const [saveError, setSaveError]",
      `  useEffect(() => { if (hydrated && version === 0) void replace(value, 0); }, [hydrated, version]);
  const [saveError, setSaveError]`,
    );
    const capture = await cake.publish(source);
    expect(capture.persistedAfterCapture).toBe(true);
    expect(capture.diagnostics).toContain("host=hidden-offscreen");
    const paintedPixels = await cake.running().evaluate(({ nativeImage }, base64) => {
      const bitmap = nativeImage.createFromBuffer(Buffer.from(base64, "base64")).toBitmap();
      let blue = 0;
      for (let index = 0; index < bitmap.length; index += 4)
        if (
          bitmap[index]! > 235 &&
          bitmap[index + 1]! > 190 &&
          bitmap[index + 1]! < 235 &&
          bitmap[index + 2]! > 140 &&
          bitmap[index + 2]! < 190
        )
          blue += 1;
      return blue;
    }, capture.pngBase64);
    expect(paintedPixels).toBeGreaterThan(1_000);
    await mkdir(join(repositoryRoot, ".visual-captures"), { recursive: true });
    await writeFile(
      join(repositoryRoot, ".visual-captures/excalidraw-artifact.png"),
      Buffer.from(capture.pngBase64, "base64"),
    );
    await test.info().attach("excalidraw-artifact.png", {
      body: Buffer.from(capture.pngBase64, "base64"),
      contentType: "image/png",
    });

    const openArtifact = async () => {
      await openPaneCopy(page, cake.running());
      await page
        .getByRole("complementary", { name: "Captured widget fixture", exact: true })
        .getByRole("button", { name: "View Captured widget fixture fullscreen" })
        .click();
      return page
        .getByRole("dialog", { name: "Captured widget fixture", exact: true })
        .locator("iframe")
        .first();
    };
    let iframe = chatCopy(page);
    const drawing = iframe.contentFrame();
    await expect(drawing.locator(".excalidraw canvas").first()).toBeVisible();
    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts allow-downloads");
    const fonts = await drawing.locator("body").evaluate(async () => {
      await document.fonts.load("24px Excalifont");
      await document.fonts.ready;
      return [...document.fonts]
        .filter((font) => font.family.includes("Excalifont"))
        .map((font) => font.status);
    });
    expect(fonts).toContain("loaded");
    expect(
      await drawing.locator("body").evaluate(async () => {
        try {
          await fetch("https://example.com/cake-widget-network-probe");
          return "network permitted";
        } catch {
          return "network blocked";
        }
      }),
    ).toBe("network blocked");
    expect(
      await drawing
        .locator(".excalidraw")
        .evaluate((element) => getComputedStyle(element).position),
    ).toBe("relative");

    const malformed = await drawing.locator("body").evaluate(
      () =>
        new Promise<string>((resolve) => {
          const receive = (event: MessageEvent) => {
            if (event.data?.type !== "state-result" || event.data.value.id !== "malformed") return;
            removeEventListener("message", receive);
            resolve(event.data.value.ok ? "Unexpectedly saved" : event.data.value.error);
          };
          addEventListener("message", receive);
          parent.postMessage(
            {
              source: "cake-inline-widget",
              token: new URL(location.href).pathname.slice(1),
              type: "artifact-state-replace",
              value: {
                id: "malformed",
                expectedVersion: 1,
                value: { elements: [{ customData: undefined }] },
              },
            },
            "*",
          );
        }),
    );
    expect(malformed).toContain("value/elements/0/customData must be JSON");

    // Real pointer interaction creates a native editable shape, not a test-side state replacement.
    await drawing
      .getByTitle(/Rectangle/)
      .first()
      .click();
    const canvas = drawing.locator("canvas.interactive");
    const drawRectangle = async (start: number, end: number) => {
      await canvas.scrollIntoViewIfNeeded();
      const bounds = await canvas.boundingBox();
      if (!bounds) throw new Error("Native Excalidraw interactive canvas is unavailable");
      // Inline artifacts use the available chat width, not the screenshot's fixed-size canvas.
      await page.mouse.move(bounds.x + bounds.width * start, bounds.y + bounds.height * start);
      await page.mouse.down();
      await page.mouse.move(bounds.x + bounds.width * end, bounds.y + bounds.height * end, {
        steps: 8,
      });
      await page.mouse.up();
    };
    await drawRectangle(0.45, 0.6);
    await expect
      .poll(
        async () =>
          (await invoke<State>("artifacts.state.read", stateScope)).value.elements.filter(
            (element) => element.type === "rectangle",
          ).length,
      )
      .toBe(2);
    // A later failure retains the native canvas and latest local edits for retry.
    await drawing.locator("body").evaluate(() => {
      Reflect.set(globalThis, "__cakeFailNextSave", true);
    });
    await drawing
      .getByTitle(/Rectangle/)
      .first()
      .click();
    await drawRectangle(0.65, 0.8);
    await expect(drawing.getByRole("alert")).toContainText("Fixture autosave failure");
    expect(
      (await invoke<State>("artifacts.state.read", stateScope)).value.elements.filter(
        (element) => element.type === "rectangle",
      ),
    ).toHaveLength(2);
    await expect(canvas).toBeVisible();
    await drawing.getByRole("button", { name: "Retry saving drawing", exact: true }).click();
    await expect
      .poll(
        async () =>
          (await invoke<State>("artifacts.state.read", stateScope)).value.elements.filter(
            (element) => element.type === "rectangle",
          ).length,
      )
      .toBe(3);
    await expect(drawing.getByRole("alert")).toHaveCount(0);
    await expect(
      drawing.getByRole("button", { name: "Retry saving drawing", exact: true }),
    ).toHaveCount(0);
    const manuallySaved = await invoke<State>("artifacts.state.read", stateScope);
    const manualShape = manuallySaved.value.elements.find(
      (element) => element.id !== "authority-box" && element.type === "rectangle",
    )!;
    const unrelated = structuredClone(manualShape);
    const index = manuallySaved.value.elements.findIndex(
      (element) => element.id === "authority-box",
    );
    // The data-only agent primitive makes one surgical CAS edit, preserving every unrelated element.
    await invoke("artifacts.state.update", {
      ...stateScope,
      expectedVersion: manuallySaved.version,
      edits: [{ op: "set", path: `/elements/${index}/x`, value: 120 }],
    });
    let edited = await invoke<State>("artifacts.state.read", stateScope);
    expect(edited.value.elements.find((element) => element.id === manualShape.id)).toEqual(
      unrelated,
    );
    expect(edited.value.elements.find((element) => element.id === "authority-box")).toMatchObject({
      x: 120,
      customData: { preserve: "unrelated user data" },
    });

    // A label edit is document data, not an artifact source replacement. The
    // unchanged editor must remeasure/recenter it and save native versions itself.
    await expect
      .poll(async () => {
        const state = await invoke<State>("artifacts.state.read", stateScope);
        const label = state.value.elements.find((element) => element.id === "authority-label")!;
        const box = state.value.elements.find((element) => element.id === "authority-box")!;
        return Math.abs(label.x - (box.x + (box.width - label.width) / 2)) < 0.1;
      })
      .toBe(true);
    const beforeLabelEdit = await invoke<State>("artifacts.state.read", stateScope);
    const labelIndex = beforeLabelEdit.value.elements.findIndex(
      (element) => element.id === "authority-label",
    );
    const oldLabel = beforeLabelEdit.value.elements[labelIndex]!;
    await invoke("artifacts.state.update", {
      ...stateScope,
      expectedVersion: beforeLabelEdit.version,
      edits: [
        { op: "set", path: `/elements/${labelIndex}/text`, value: "Hello Universe" },
        { op: "set", path: `/elements/${labelIndex}/originalText`, value: "Hello Universe" },
      ],
    });
    await expect
      .poll(async () => {
        const state = await invoke<State>("artifacts.state.read", stateScope);
        const label = state.value.elements[labelIndex]!;
        return (
          label.originalText === "Hello Universe" &&
          label.width !== oldLabel.width &&
          label.version > oldLabel.version
        );
      })
      .toBe(true);
    edited = await invoke<State>("artifacts.state.read", stateScope);
    const editedLabel = edited.value.elements[labelIndex]!;
    const editedBox = edited.value.elements[index]!;
    expect(editedLabel.containerId).toBe("authority-box");
    expect(editedLabel.x).toBeCloseTo(editedBox.x + (editedBox.width - editedLabel.width) / 2);
    expect(editedLabel.y).toBeCloseTo(editedBox.y + (editedBox.height - editedLabel.height) / 2);
    expect(edited.value.elements.find((element) => element.id === manualShape.id)).toEqual(
      unrelated,
    );
    expect(await invoke("artifacts.resolve-reference", { reference: artifactId })).toMatchObject({
      selectedRevision: 1,
    });

    const independentId = "independent-excalidraw";
    await invoke("widgets.instantiate", {
      id: independentId,
      title: "Independent drawing",
      reference: `cake://artifact/${artifactId}@r1`,
      initialState: {
        ...edited.value,
        elements: edited.value.elements.map((element) =>
          element.id === "authority-label"
            ? { ...element, text: "Another drawing", originalText: "Another drawing" }
            : element,
        ),
      },
      fallback: { markdown: "Another drawing in the same reusable editor." },
    });
    expect(
      (await invoke<State>("artifacts.state.read", { lineageId: independentId })).value.elements[
        labelIndex
      ]?.originalText,
    ).toBe("Another drawing");
    expect(await invoke<State>("artifacts.state.read", stateScope)).toEqual(edited);

    // Open another ordinary instance BEFORE publishing; neither may need manual revision selection.
    const paneIframe = await openArtifact();
    await expect(paneIframe.contentFrame().locator(".excalidraw canvas").first()).toBeVisible();
    // Expanding the menu-selected pane preserves its live browsing context.
    const paneSource = await paneIframe.getAttribute("src");
    if (!paneSource) throw new Error("Missing compiled pane widget URL");
    await expect(page.locator('iframe[title="Captured widget fixture"]')).toHaveCount(2);
    await expect(
      page.getByRole("dialog", { name: "Captured widget fixture", exact: true }).locator("iframe"),
    ).toHaveAttribute("src", paneSource);
    const fullscreenDrawing = page
      .getByRole("dialog", { name: "Captured widget fixture", exact: true })
      .locator("iframe")
      .contentFrame();
    await expect(fullscreenDrawing.locator("canvas.interactive")).toBeVisible();
    const revision = await cake.publish(
      inject(
        source,
        '<main style={{ display: "flex"',
        '<main data-source-revision="2" style={{ display: "flex"',
      ),
      { expectedRevision: 1 },
    );
    expect(revision.exactRef).toBe(`cake://artifact/${artifactId}@r2`);
    // Source-only publication must not replace or re-seed the mutable document.
    expect(await invoke<State>("artifacts.state.read", stateScope)).toEqual(edited);
    await expect(fullscreenDrawing.locator('main[data-source-revision="2"]')).toBeVisible();
    await expect(iframe.contentFrame().locator('main[data-source-revision="2"]')).toBeVisible();
    expect(
      (await invoke<State>("artifacts.state.read", stateScope)).value.elements.find(
        (element) => element.id === manualShape.id,
      ),
    ).toEqual(unrelated);
    await expect(
      invoke("artifacts.state.update", {
        ...stateScope,
        expectedVersion: manuallySaved.version,
        edits: [{ op: "set", path: `/elements/${index}/x`, value: 999 }],
      }),
    ).rejects.toThrow(/version|conflict/i);

    const latest = await invoke<State>("artifacts.state.read", stateScope);
    const synchronized = await invoke<State>("artifacts.state.update", {
      ...stateScope,
      expectedVersion: latest.version,
      edits: [{ op: "set", path: `/elements/${index}/x`, value: 160 }],
    });
    expect(synchronized.value.elements[index]?.x).toBe(160);
    await expect(paneIframe.contentFrame().locator('main[data-source-revision="2"]')).toBeVisible();
    await page.getByRole("button", { name: "Exit fullscreen Captured widget fixture" }).click();
    expect((await packages("remove", "@excalidraw/excalidraw")).packages).toEqual([]);
    await cake.close();
    page = await cake.open();
    iframe = await openArtifact();
    await expect(iframe.contentFrame().locator(".excalidraw canvas").first()).toBeVisible();
    const retainedFonts = await iframe
      .contentFrame()
      .locator("body")
      .evaluate(async () => {
        await document.fonts.load("24px Excalifont");
        return [...document.fonts]
          .filter((font) => font.family.includes("Excalifont"))
          .map((font) => font.status);
      });
    expect(retainedFonts).toContain("loaded");
    const reopened = await invoke<State>("artifacts.state.read", stateScope);
    expect(reopened.value.elements.find((element) => element.id === manualShape.id)).toEqual(
      unrelated,
    );
    expect(reopened.value.elements.find((element) => element.id === "authority-box")?.x).toBe(160);
    expect(
      reopened.value.elements.find((element) => element.id === "authority-label"),
    ).toMatchObject({ originalText: "Hello Universe", containerId: "authority-box" });
    expect(
      (await invoke<State>("artifacts.state.read", { lineageId: independentId })).value.elements[
        labelIndex
      ]?.originalText,
    ).toBe("Another drawing");
    await iframe
      .contentFrame()
      .locator(".excalidraw")
      .screenshot({
        path: join(repositoryRoot, ".visual-captures", "excalidraw-artifact-reopened.png"),
      });
    expect(
      await cake
        .running()
        .evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().every(
            (window) => !window.isVisible() && !window.isFocused(),
          ),
        ),
    ).toBe(true);
  } finally {
    await cake.remove();
  }
});

/** The editor with access to its canvas, and with saves that a test can hold back. */
async function controlledTemplate() {
  const source = inject(
    await readTemplate(),
    "const saved = await replace(scene, current.version);",
    `const hold = Reflect.get(globalThis, "__cakeHeldSave");
      if (hold) {
        hold.waiting = true;
        await hold.held;
      }
      const saved = await replace(scene, current.version);`,
  );
  return inject(
    source,
    "            api.current = next;",
    `            api.current = next;
            Reflect.set(globalThis, "__drawing", next);
            Reflect.set(globalThis, "__idleVersion", () => {
              const { ready, timer, saving, paused, version } = state.current;
              return ready && timer === null && !saving && !paused ? version : null;
            });`,
  );
}

type Drawing = {
  elements: SceneElement[];
  scrollX: number;
  scrollY: number;
  zoom: number;
  background: string;
  selected: string[];
};

/** What one open copy of the drawing shows, and the edits its user makes there. */
function drawingCopy(page: Page, iframe: Locator) {
  const frame = iframe.contentFrame();
  const body = frame.locator("body");
  const canvas = frame.locator("canvas.interactive");
  const point = async (x: number, y: number) => {
    const bounds = (await canvas.boundingBox())!;
    return [bounds.x + bounds.width * x, bounds.y + bounds.height * y] as const;
  };
  const copy = {
    canvas,
    frame,
    idleVersion: () =>
      body.evaluate((): number | null => Reflect.get(globalThis, "__idleVersion")()),
    shows: () =>
      body.evaluate((): Drawing => {
        const api = Reflect.get(globalThis, "__drawing");
        const { scrollX, scrollY, zoom, viewBackgroundColor, selectedElementIds } =
          api.getAppState();
        return {
          elements: JSON.parse(JSON.stringify(api.getSceneElementsIncludingDeleted())),
          scrollX,
          scrollY,
          zoom: zoom.value,
          background: viewBackgroundColor,
          selected: Object.keys(selectedElementIds),
        };
      }),
    element: async (id: string) =>
      (await copy.shows()).elements.find((element) => element.id === id),
    setAppState: (appState: Record<string, unknown>) =>
      body.evaluate((_body, next) => {
        Reflect.get(globalThis, "__drawing").updateScene({ appState: next });
      }, appState),
    /** Keeps finished edits on the canvas, as if this device had not reached the Mac yet. */
    holdSaves: () =>
      body.evaluate(() => {
        let release = () => undefined as void;
        const held = new Promise<void>((resolve) => (release = resolve));
        Reflect.set(globalThis, "__cakeHeldSave", { held, release, waiting: false });
      }),
    waitsToSave: () =>
      expect
        .poll(() =>
          body.evaluate(() => Boolean(Reflect.get(globalThis, "__cakeHeldSave")?.waiting)),
        )
        .toBe(true),
    releaseSaves: () =>
      body.evaluate(() => {
        Reflect.get(globalThis, "__cakeHeldSave").release();
        Reflect.set(globalThis, "__cakeHeldSave", undefined);
      }),
    press: async (key: string) => {
      await frame.locator(".excalidraw").first().focus();
      await page.keyboard.press(key);
    },
    pointerDown: async (x: number, y: number) => {
      await page.mouse.move(...(await point(x, y)));
      await page.mouse.down();
    },
    pointerMove: async (x: number, y: number) =>
      page.mouse.move(...(await point(x, y)), { steps: 8 }),
    draw: async (tool: string, from: [number, number], to: [number, number]) => {
      await copy.press(tool);
      await copy.pointerDown(...from);
      await copy.pointerMove(...to);
      await page.mouse.up();
    },
  };
  return copy;
}

/** After a write or a merge the editor schedules another autosave check. Wait for that
 * check to drain in every copy at the same stored version. A save loop never gets here. */
async function settledDrawing(
  stored: () => Promise<State>,
  ...copies: ReturnType<typeof drawingCopy>[]
) {
  await expect(async () => {
    const { version } = await stored();
    expect(await Promise.all(copies.map((copy) => copy.idleVersion()))).toEqual(
      copies.map(() => version),
    );
    expect((await stored()).version).toBe(version);
  }).toPass({ timeout: 15_000 });
  return stored();
}

test("open copies and an agent draw together without losing anything or sharing a view", async () => {
  test.setTimeout(240_000);
  const cake = await startCake();
  const { invoke } = cake;
  const stored = () => invoke<State>("artifacts.state.read", stateScope);
  const storedElement = async (id: string) =>
    (await stored()).value.elements.find((element) => element.id === id);
  const live = async () =>
    (await stored()).value.elements.filter((element) => element.isDeleted !== true);
  const ofType = async (type: string) =>
    (await live()).filter((element) => element.type === type).map((element) => element.id);
  /** An agent's edit exactly as the skill describes it: only the wanted fields, no element version. */
  const agentEdits = async (
    edits: (scene: Scene) => { op: "set"; path: string; value: unknown }[],
  ) => {
    await expect(async () => {
      const { version, value } = await stored();
      await invoke("artifacts.state.update", {
        ...stateScope,
        expectedVersion: version,
        edits: edits(value),
      });
    }).toPass({ timeout: 10_000 });
  };
  const indexOf = (scene: Scene, id: string) =>
    scene.elements.findIndex((element) => element.id === id);
  try {
    const page = await cake.open();
    const resize = (width: number, height: number) =>
      cake.running().evaluate(
        ({ BrowserWindow }, size) => {
          for (const window of BrowserWindow.getAllWindows())
            window.setContentSize(size.width, size.height);
        },
        { width, height },
      );
    // Wide enough for the chat and the pane beside it.
    await resize(1800, 1000);
    await cake.packages("install", "@excalidraw/excalidraw@0.18.1");
    const source = await controlledTemplate();
    // Written by the previous version of this editor, which also saved view and selection.
    const previous: Scene = JSON.parse(
      await readFile(
        join(repositoryRoot, "tests/fixtures/excalidraw-saved-with-view.json"),
        "utf8",
      ),
    );
    // A shape that was erased more than a day ago would not be kept.
    const editedAt = Date.now() - 60_000;
    for (const element of previous.elements) element.updated = editedAt;
    await cake.publish(source, { artifactState: previous });

    const chat = drawingCopy(page, chatCopy(page));
    await expect(chat.canvas).toBeVisible();
    await expect.poll(async () => (await chat.shows()).elements.length).toBe(9);
    // Opening an old drawing keeps its view, selection and every shape.
    expect(await chat.shows()).toMatchObject({
      scrollX: -140,
      scrollY: 60,
      zoom: 1.5,
      background: "#fff9db",
      selected: ["client"],
    });
    const opened = await settledDrawing(stored, chat);
    expect((await chat.shows()).elements).toEqual(opened.value.elements);
    // The previous editor measured text before its font had loaded. Only that size is corrected,
    // around the same center, and only once.
    const withoutSize = ({ version, versionNonce, updated, x, width, ...element }: SceneElement) =>
      element.type === "text"
        ? { ...element, center: element.textAlign === "center" ? Math.round(x + width / 2) : x }
        : { ...element, version, versionNonce, updated, x, width };
    expect(opened.value.elements.map(withoutSize)).toEqual(previous.elements.map(withoutSize));
    expect(opened.value).toMatchObject({
      customDocumentField: { kept: true },
      files: previous.files as object,
      appState: { scrollX: -140, scrollY: 60, zoom: { value: 1.5 } },
    });

    // The editor fills its frame instead of scrolling inside it.
    const fillsFrame = async (iframe: Locator) => {
      const box = (await iframe.boundingBox())!;
      const editor = (await iframe.contentFrame().locator(".excalidraw").first().boundingBox())!;
      for (const side of ["x", "y", "width", "height"] as const)
        expect(Math.abs(editor[side] - box[side])).toBeLessThan(1);
      return box;
    };
    // The inline Talk & Draw row and editor share the 600 px drawing area.
    const talk = page.getByRole("button", { name: "Talk & Draw", exact: true });
    await expect(talk).toBeVisible();
    const toolbar = page.locator('[data-slot="widget-toolbar"]').filter({ has: talk });
    const row = (await toolbar.locator("..").boundingBox())!;
    const frame = await fillsFrame(chatCopy(page));
    expect(frame.y).toBeCloseTo(row.y + row.height);
    expect(row.height + frame.height).toBeCloseTo(600);
    await page.screenshot({
      path: join(repositoryRoot, ".visual-captures", "excalidraw-chat.png"),
    });

    const pane = drawingCopy(page, await openPaneCopy(page, cake.running()));
    const settles = () => settledDrawing(stored, chat, pane);
    await expect(pane.canvas).toBeVisible();
    await expect.poll(async () => (await pane.shows()).elements.length).toBe(9);

    // Scrolling and zooming one copy neither moves the other nor stores anything.
    const before = await pane.shows();
    await chat.setAppState({
      scrollX: 40,
      scrollY: 120,
      zoom: { value: 0.5 },
      selectedElementIds: {},
    });
    await chat.canvas.hover();
    await page.mouse.wheel(0, 60);
    await expect.poll(async () => (await chat.shows()).scrollY).not.toBe(120);
    expect(await settles()).toEqual(opened);
    expect(await pane.shows()).toEqual(before);
    await pane.setAppState({
      scrollX: 40,
      scrollY: 120,
      zoom: { value: 0.5 },
      selectedElementIds: {},
    });

    // Two copies add a shape before either sees the other's.
    await chat.holdSaves();
    await pane.holdSaves();
    await chat.draw("r", [0.1, 0.75], [0.3, 0.85]);
    await chat.waitsToSave();
    await pane.draw("o", [0.6, 0.75], [0.8, 0.85]);
    await pane.waitsToSave();
    expect(await stored()).toEqual(opened);
    await chat.releaseSaves();
    await pane.releaseSaves();
    await expect.poll(() => ofType("rectangle")).toHaveLength(2);
    await expect.poll(() => ofType("ellipse")).toHaveLength(2);
    const both = (await settles()).value;
    // A real edit drops the stale selection, but not the view in which the drawing opens.
    expect(both).not.toHaveProperty("selection");
    expect(both).toMatchObject({
      customDocumentField: { kept: true },
      files: previous.files,
      appState: { scrollX: -140, scrollY: 60, zoom: { value: 1.5 } },
    });
    for (const element of opened.value.elements)
      expect(both.elements.find(({ id }) => id === element.id)).toEqual(element);
    const ids = both.elements.map((element) => element.id);
    for (const copy of [chat, pane])
      expect((await copy.shows()).elements.map((element) => element.id)).toEqual(ids);

    // An agent edits while a stroke is being drawn.
    await chat.press("p");
    await chat.pointerDown(0.15, 0.55);
    await chat.pointerMove(0.3, 0.6);
    await expect.poll(() => ofType("freedraw")).toHaveLength(1);
    const [strokeId] = await ofType("freedraw");
    const partial = ((await storedElement(strokeId!))!.points as unknown[]).length;
    await agentEdits((scene) => [
      {
        op: "set",
        path: `/elements/${indexOf(scene, "client")}/backgroundColor`,
        value: "#b2f2bb",
      },
      {
        op: "set",
        path: "/elements/-",
        // As sparse as an agent may write it: no version, nonce or order.
        value: { id: "agent-box", type: "diamond", x: 700, y: 0, width: 90, height: 90 },
      },
    ]);
    await expect.poll(() => chat.element("agent-box")).toBeTruthy();
    await expect.poll(async () => (await chat.element("client"))?.backgroundColor).toBe("#b2f2bb");
    await chat.pointerMove(0.5, 0.5);
    await page.mouse.up();
    await expect
      .poll(async () => ((await storedElement(strokeId!))!.points as unknown[]).length)
      .toBeGreaterThan(partial);
    const drawnTogether = await settles();
    expect(await storedElement("client")).toMatchObject({
      backgroundColor: "#b2f2bb",
      customData: { owner: "sales" },
    });
    expect(await storedElement("agent-box")).toMatchObject({ opacity: 100, isDeleted: false });
    for (const copy of [chat, pane])
      expect((await copy.element(strokeId!))?.points).toEqual(
        drawnTogether.value.elements.find(({ id }) => id === strokeId)?.points,
      );

    // Undo takes back the own stroke, not the agent's shape that arrived later.
    await chat.press("ControlOrMeta+z");
    await expect.poll(async () => (await storedElement(strokeId!))?.isDeleted).toBe(true);
    expect(await storedElement("agent-box")).toMatchObject({ isDeleted: false });
    expect(await storedElement("client")).toMatchObject({ backgroundColor: "#b2f2bb" });
    await settles();

    // One copy moves a shape while the other deletes another one.
    const oval = (await chat.element("api"))!;
    await chat.holdSaves();
    await pane.holdSaves();
    await chat.setAppState({ selectedElementIds: { "agent-box": true } });
    await chat.press("ArrowRight");
    await chat.waitsToSave();
    await pane.setAppState({ selectedElementIds: { note: true } });
    await pane.press("Delete");
    await pane.waitsToSave();
    await chat.releaseSaves();
    await pane.releaseSaves();
    await expect.poll(async () => (await storedElement("agent-box"))?.x).toBeGreaterThan(700);
    await expect.poll(async () => (await storedElement("note"))?.isDeleted).toBe(true);
    await settles();
    for (const copy of [chat, pane]) {
      expect((await copy.element("agent-box"))?.x).toBeGreaterThan(700);
      expect((await copy.element("note"))?.isDeleted).toBe(true);
      expect(await copy.element("api")).toMatchObject({ x: oval.x, y: oval.y });
    }

    // An agent renames a label while the same shape has an unsaved move.
    const label = (await stored()).value.elements.find(
      (element) => element.containerId === "client",
    )!;
    await chat.holdSaves();
    await chat.setAppState({ selectedElementIds: { client: true } });
    await chat.press("ArrowDown");
    await chat.waitsToSave();
    const movedTo = (await chat.element("client"))!.y;
    expect(movedTo).toBeGreaterThan(0);
    await agentEdits((scene) => [
      { op: "set", path: `/elements/${indexOf(scene, label.id)}/text`, value: "Shop" },
      { op: "set", path: `/elements/${indexOf(scene, label.id)}/originalText`, value: "Shop" },
    ]);
    await chat.releaseSaves();
    await expect.poll(async () => (await storedElement("client"))?.y).toBe(movedTo);
    await settles();
    const container = (await storedElement("client"))!;
    const renamed = (await storedElement(label.id))!;
    expect(renamed).toMatchObject({ originalText: "Shop", text: "Shop", containerId: "client" });
    expect(renamed.width).toBeLessThan(label.width);
    expect(renamed.x).toBeCloseTo(container.x + (container.width - renamed.width) / 2);
    expect(renamed.y).toBeCloseTo(container.y + (container.height - renamed.height) / 2);

    // The background belongs to the drawing, so it is shared. The views still differ.
    const paneView = await pane.shows();
    await chat.setAppState({ viewBackgroundColor: "#e7f5ff", scrollX: 10 });
    await expect.poll(async () => (await pane.shows()).background).toBe("#e7f5ff");
    expect((await stored()).value.appState).toMatchObject({ viewBackgroundColor: "#e7f5ff" });
    expect(await pane.shows()).toMatchObject({ scrollX: paneView.scrollX, zoom: paneView.zoom });
    await settles();
    for (const copy of [chat, pane]) await expect(copy.frame.getByRole("alert")).toHaveCount(0);

    // It also fills the pane and a screen of an iPad's size.
    const panel = page.getByRole("complementary", {
      name: "Captured widget fixture",
      exact: true,
    });
    await fillsFrame(panel.locator("iframe").first());
    await resize(1180, 820);
    await panel.getByRole("button", { name: "View Captured widget fixture fullscreen" }).click();
    const dialog = page.getByRole("dialog", { name: "Captured widget fixture", exact: true });
    await expect(
      dialog.locator("iframe").first().contentFrame().locator("canvas.interactive"),
    ).toBeVisible();
    // Entering full screen moves the same open copy, with its view and edits.
    const screen = drawingCopy(page, dialog.locator("iframe").first());
    await screen.draw("p", [0.45, 0.7], [0.6, 0.6]);
    await screen.press("v");
    await screen.press("Shift+1");
    await page.mouse.move(1, 1);
    await expect(async () => {
      expect((await fillsFrame(dialog.locator("iframe").first())).height).toBeGreaterThan(700);
    }).toPass();
    await page.screenshot({
      path: join(repositoryRoot, ".visual-captures", "excalidraw-ipad-size.png"),
    });
  } finally {
    await cake.remove();
  }
});

/** A complete native rectangle that was last changed some hours ago. */
const shape = (id: string, x: number, hours: number, change: object) => ({
  ...initialScene.elements[0]!,
  angle: 0,
  strokeStyle: "solid",
  opacity: 100,
  frameId: null,
  roundness: null,
  link: null,
  locked: false,
  boundElements: [],
  id,
  x,
  width: 80,
  height: 60,
  updated: Date.now() - hours * 60 * 60 * 1_000,
  ...change,
});

test("open copies drop shapes that were erased long ago and keep recently erased ones", async () => {
  test.setTimeout(240_000);
  const cake = await startCake();
  const { invoke } = cake;
  const stored = () => invoke<State>("artifacts.state.read", stateScope);
  const ids = async () => (await stored()).value.elements.map((element) => element.id);
  const isLive = (element: SceneElement) => element.isDeleted !== true;
  try {
    const page = await cake.open();
    await cake.running().evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) window.setContentSize(1800, 1000);
    });
    await cake.packages("install", "@excalidraw/excalidraw@0.18.1");
    await cake.publish(await controlledTemplate(), {
      artifactState: {
        ...initialScene,
        // As the editor saved it, so opening has nothing to complete.
        savedVersion: 1,
        elements: [
          shape("kept", 0, 72, { index: "a0" }),
          shape("agent-erases", 120, 72, { index: "a1" }),
          shape("erased-yesterday", 240, 25, { index: "a2", isDeleted: true }),
          shape("erased-today", 360, 23, { index: "a3", isDeleted: true }),
        ],
      },
    });
    const chat = drawingCopy(page, chatCopy(page));
    await expect(chat.canvas).toBeVisible();
    const pane = drawingCopy(page, await openPaneCopy(page, cake.running()));
    const settles = () => settledDrawing(stored, chat, pane);
    await expect(pane.canvas).toBeVisible();
    for (const copy of [chat, pane])
      await expect.poll(async () => (await copy.shows()).elements.length).toBe(4);
    // Old erased shapes alone are no reason to save.
    expect((await settles()).version).toBe(1);

    // Both copies draw before either sees the other's shape, and both still hold the old one.
    await chat.holdSaves();
    await pane.holdSaves();
    await chat.draw("r", [0.1, 0.75], [0.3, 0.85]);
    await chat.waitsToSave();
    await pane.draw("o", [0.6, 0.75], [0.8, 0.85]);
    await pane.waitsToSave();
    await chat.releaseSaves();
    await expect.poll(ids).not.toContain("erased-yesterday");
    await pane.releaseSaves();
    await expect.poll(async () => (await ids()).length).toBe(5);
    const both = (await settles()).value.elements;
    expect(both.slice(0, 3)).toMatchObject([
      { id: "kept", isDeleted: false },
      { id: "agent-erases", isDeleted: false },
      { id: "erased-today", isDeleted: true },
    ]);
    expect(both.slice(3).map((element) => element.type)).toEqual(
      expect.arrayContaining(["rectangle", "ellipse"]),
    );

    // An agent erases a shape that was last changed three days ago. It counts as erased now.
    const { version } = await stored();
    await invoke("artifacts.state.update", {
      ...stateScope,
      expectedVersion: version,
      edits: [
        { op: "set", path: "/elements/1/isDeleted", value: true },
        { op: "set", path: "/elements/1/version", value: 50 },
      ],
    });
    for (const copy of [chat, pane])
      await expect.poll(async () => (await copy.element("agent-erases"))?.isDeleted).toBe(true);
    await pane.draw("d", [0.4, 0.75], [0.5, 0.85]);
    await expect.poll(async () => (await ids()).length).toBe(6);
    // So does the diamond, which its own copy erases again.
    await pane.press("Delete");
    await expect.poll(async () => (await stored()).value.elements.filter(isLive).length).toBe(3);
    const last = (await settles()).value.elements;
    const erased = last.filter((element) => !isLive(element));
    expect(erased.slice(0, 2).map((element) => element.id)).toEqual([
      "agent-erases",
      "erased-today",
    ]);
    expect(erased.slice(2).map((element) => element.type)).toEqual(["diamond"]);
    const live = last.filter(isLive).map((element) => element.id);
    for (const copy of [chat, pane]) {
      expect((await copy.shows()).elements.filter(isLive).map((element) => element.id)).toEqual(
        live,
      );
      await expect(copy.frame.getByRole("alert")).toHaveCount(0);
    }
  } finally {
    await cake.remove();
  }
});

test("a shape that was erased long ago can come back while another copy is open", async () => {
  test.setTimeout(240_000);
  const cake = await startCake();
  const { invoke } = cake;
  const stored = () => invoke<State>("artifacts.state.read", stateScope);
  try {
    const page = await cake.open();
    await cake.running().evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) window.setContentSize(1800, 1000);
    });
    await cake.packages("install", "@excalidraw/excalidraw@0.18.1");
    const byAgent = shape("by-agent", 240, 25, { index: "a2" });
    const byFile = shape("by-file", 360, 25, { index: "a3" });
    await cake.publish(await controlledTemplate(), {
      artifactState: {
        ...initialScene,
        savedVersion: 1,
        elements: [
          shape("kept", 0, 72, { index: "a0" }),
          shape("by-undo", 120, 72, { index: "a1" }),
          { ...byAgent, isDeleted: true },
          { ...byFile, isDeleted: true },
        ],
      },
    });
    const chat = drawingCopy(page, chatCopy(page));
    await expect(chat.canvas).toBeVisible();
    const pane = drawingCopy(page, await openPaneCopy(page, cake.running()));
    const settles = () => settledDrawing(stored, chat, pane);
    await expect(pane.canvas).toBeVisible();
    for (const copy of [chat, pane])
      await expect.poll(async () => (await copy.shows()).elements.length).toBe(4);

    // The pane erases a shape 25 hours before the chat saves again.
    const paneBody = pane.frame.locator("body");
    await paneBody.evaluate(() => {
      const now = Date.now;
      Reflect.set(globalThis, "__now", now);
      Date.now = () => now() - 25 * 60 * 60 * 1_000;
    });
    await pane.setAppState({ selectedElementIds: { "by-undo": true } });
    await pane.press("Delete");
    await expect
      .poll(async () => (await stored()).value.elements.find(({ id }) => id === "by-undo"))
      .toMatchObject({ isDeleted: true });
    await expect.poll(async () => (await chat.element("by-undo"))?.isDeleted).toBe(true);
    await paneBody.evaluate(() => {
      Date.now = Reflect.get(globalThis, "__now");
    });
    await chat.draw("r", [0.1, 0.75], [0.3, 0.85]);
    await expect.poll(async () => (await stored()).value.elements.length).toBe(2);
    await settles();

    const comesBack = async (id: string) => {
      const { value } = await settles();
      for (const [place, elements] of [
        ["storage", value.elements],
        ["chat", (await chat.shows()).elements],
        ["pane", (await pane.shows()).elements],
      ] as const)
        expect
          .soft(elements.find((element) => element.id === id)?.isDeleted, `${id} in ${place}`)
          .toBe(false);
    };
    await pane.press("ControlOrMeta+z");
    await comesBack("by-undo");

    const { version } = await stored();
    await invoke("artifacts.state.update", {
      ...stateScope,
      expectedVersion: version,
      edits: [{ op: "set", path: "/elements/-", value: byAgent }],
    });
    await comesBack("by-agent");

    // Dropping a file on the canvas opens it.
    const file = JSON.stringify({
      type: "excalidraw",
      version: 2,
      source: "test",
      elements: [...(await pane.shows()).elements.filter(({ id }) => id !== "by-file"), byFile],
      appState: {},
      files: {},
    });
    await pane.frame
      .locator(".excalidraw")
      .first()
      .evaluate((editor, content) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([content], "drawing.excalidraw"));
        editor.dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true }));
      }, file);
    await comesBack("by-file");
  } finally {
    await cake.remove();
  }
});

test("a drawing in its own window takes a pen and stays in step with the chat", async () => {
  test.setTimeout(240_000);
  const cake = await startCake(true);
  const { invoke } = cake;
  const live = async () =>
    (await invoke<State>("artifacts.state.read", stateScope)).value.elements.filter(
      (element) => element.isDeleted !== true,
    );
  const strokes = async () => (await live()).filter((element) => element.type === "freedraw");
  const windows = () =>
    cake.running().evaluate(({ BrowserWindow }) => {
      const all = BrowserWindow.getAllWindows();
      const isOwn = (window: (typeof all)[number]) =>
        window.webContents.getURL().includes("artifactWindow=");
      // macOS denies full screen to every window of a background test run.
      const main = all.find((window) => !isOwn(window))!;
      return all.filter(isOwn).map((window) => ({
        size: window.getContentSize(),
        fullScreenLikeMain: window.isFullScreenable() === main.isFullScreenable(),
        resizable: window.isResizable(),
        movable: window.isMovable(),
        seen: window.isVisible() || window.isFocused(),
      }));
    });
  try {
    const page = await cake.open();
    // Wide enough for the chat and the pane beside it.
    await cake.running().evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) window.setContentSize(1800, 1000);
    });
    await cake.packages("install", "@excalidraw/excalidraw@0.18.1");
    const source = inject(
      await readTemplate(),
      "              api.current = next;",
      `              api.current = next;
              Reflect.set(globalThis, "__drawing", next);`,
    );
    await cake.publish(source, { artifactState: initialScene });
    const chat = drawingCopy(page, chatCopy(page));
    await expect(chat.canvas).toBeVisible();

    await openPaneCopy(page, cake.running());
    const panel = page.getByRole("complementary", {
      name: "Captured widget fixture",
      exact: true,
    });
    const action = panel.getByRole("button", {
      name: "Open Captured widget fixture in its own window",
    });
    // The small copy in the chat has the button too. There it opens full screen first.
    const talkButton = { name: "Talk & Draw", exact: true };
    await expect(panel.getByRole("button", talkButton)).toBeVisible();
    await expect(page.getByRole("button", talkButton)).toHaveCount(2);
    await action.hover();
    await expect(page.getByText("Open in its own window", { exact: true }).last()).toBeVisible();
    await page.screenshot({
      path: join(repositoryRoot, ".visual-captures", "artifact-window-action.png"),
    });
    const opening = cake.running().waitForEvent("window");
    await action.click();
    const own = await opening;
    const iframe = own.locator("iframe");
    const window = drawingCopy(own, iframe);
    await expect(window.canvas).toBeVisible();
    await expect.poll(async () => (await window.shows()).elements.length).toBe(2);

    // Only the artifact below the trusted title bar, with the permissions it has in the chat.
    await expect(iframe).toHaveCount(1);
    for (const role of ["textbox", "navigation"] as const)
      await expect(own.getByRole(role)).toHaveCount(0);
    expect(await iframe.getAttribute("sandbox")).toBe(await chatCopy(page).getAttribute("sandbox"));
    const viewport = await own.evaluate(() => [innerWidth, innerHeight]);
    const box = (await iframe.boundingBox())!;
    await expect(own.getByRole("button", talkButton)).toBeVisible();
    expect([box.x, box.width, box.height + box.y]).toEqual([0, ...viewport]);
    expect(box.y).toBe(
      await own.locator("header").evaluate((el) => el.getBoundingClientRect().height),
    );
    expect(await windows()).toEqual([
      {
        size: [1180, 820],
        fullScreenLikeMain: true,
        resizable: true,
        movable: true,
        seen: false,
      },
    ]);

    // The same artifact again uses the same window.
    await action.click();
    await expect.poll(async () => (await windows()).length).toBe(1);

    await window.press("p");
    await window.canvas.evaluate(() => {
      const seen: { type: string; pressure: number }[] = [];
      Reflect.set(globalThis, "__pen", seen);
      for (const type of ["pointerdown", "pointermove"])
        addEventListener(
          type,
          (event) => {
            if (event instanceof PointerEvent && event.buttons)
              seen.push({
                type: event.pointerType,
                pressure: Math.round(event.pressure * 100) / 100,
              });
          },
          { capture: true },
        );
    });
    const pen = await own.context().newCDPSession(own);
    const bounds = (await window.canvas.boundingBox())!;
    const pressures = [0.2, 0.3, 0.45, 0.6, 0.75, 0.9];
    const at = (step: number) => ({
      x: bounds.x + bounds.width * (0.35 + step * 0.05),
      y: bounds.y + bounds.height * (0.6 + (step % 2) * 0.08),
      button: "left" as const,
      pointerType: "pen" as const,
    });
    for (const [step, force] of pressures.entries())
      await pen.send("Input.dispatchMouseEvent", {
        ...at(step),
        type: step === 0 ? "mousePressed" : "mouseMoved",
        buttons: 1,
        clickCount: step === 0 ? 1 : 0,
        force,
      });
    await pen.send("Input.dispatchMouseEvent", {
      ...at(pressures.length - 1),
      type: "mouseReleased",
      buttons: 0,
      clickCount: 1,
    });
    const received = await window.canvas.evaluate(
      () => Reflect.get(globalThis, "__pen") as { type: string; pressure: number }[],
    );
    expect(new Set(received.map(({ type }) => type))).toEqual(new Set(["pen"]));
    expect(received.map(({ pressure }) => pressure)).toEqual(pressures);
    // The editor saves a stroke in steps.
    await expect(async () => {
      const [saved, ...others] = await strokes();
      expect(others).toEqual([]);
      expect(saved?.points).toEqual((await window.element(saved!.id))!.points);
    }).toPass({ timeout: 10_000 });
    const [stroke] = await strokes();
    // The editor keeps the pen's pressure in the drawing, and the chat's copy has it.
    expect((stroke!.points as unknown[]).length).toBeGreaterThan(3);
    expect(new Set(stroke!.pressures as number[]).size).toBeGreaterThan(3);
    await expect.poll(async () => (await chat.element(stroke!.id))?.points).toEqual(stroke!.points);

    // A change by the agent reaches the window without a reload.
    const address = await iframe.getAttribute("src");
    await expect(async () => {
      const { version, value } = await invoke<State>("artifacts.state.read", stateScope);
      await invoke("artifacts.state.update", {
        ...stateScope,
        expectedVersion: version,
        edits: [
          {
            op: "set",
            path: "/elements/-",
            value: { id: "agent-box", type: "diamond", x: 420, y: 80, width: 120, height: 120 },
          },
        ],
      });
    }).toPass({ timeout: 10_000 });
    await expect.poll(() => window.element("agent-box")).toBeTruthy();
    expect(await iframe.getAttribute("src")).toBe(address);
    await window.press("v");
    await own.screenshot({
      path: join(repositoryRoot, ".visual-captures", "artifact-window.png"),
    });

    if (process.platform === "darwin" && process.arch === "arm64") {
      // Only Electron has a real click, a sandbox, a pen that turns into a mouse and native exports.
      await installCaptureMicrophone(own);
      const talk = own.getByRole("button", talkButton);
      await window.setAppState({ zoom: { value: 0.33 }, scrollX: 1450, scrollY: 900 });
      await expect.poll(async () => (await window.shows()).zoom).toBe(0.33);
      // The editor may still save what it normalized.
      const drawn = async () => (await invoke<State>("artifacts.state.read", stateScope)).value;
      const before = await drawn();
      await own.screenshot({ path: join(repositoryRoot, ".visual-captures", "talk-idle.png") });
      await talk.click();
      await speakToCapture(own);
      const marks = (count: number) =>
        expect(window.frame.getByLabel(`Temporary marks: ${count}`)).toBeVisible();
      await marks(0);
      const area = (await window.frame.getByLabel(/^Temporary marks/).boundingBox())!;

      // Chromium on macOS can end a pen stroke as the mouse. The pen's next hover then loses the
      // capture, which only a real browser does. The stroke must stay.
      const undo = own.getByRole("button", { name: "Undo mark" });
      for (const [type, x, pointerType, buttons] of [
        ["mousePressed", 200, "pen", 1],
        ["mouseMoved", 300, "pen", 1],
        ["mouseReleased", 300, "mouse", 0],
        ["mouseMoved", 320, "pen", 0],
        ["mouseMoved", 340, "pen", 0],
      ] as const)
        await pen.send("Input.dispatchMouseEvent", {
          type,
          x: area.x + x,
          y: area.y + 200,
          button: type === "mouseMoved" ? "none" : "left",
          buttons,
          clickCount: type === "mouseMoved" ? 0 : 1,
          pointerType,
        });
      await marks(1);
      await undo.click();
      await marks(0);
      await expect(undo).toHaveAttribute("aria-disabled", "true");

      const draw = async (points: readonly (readonly [number, number])[]) => {
        const [first, ...rest] = points.map(([x, y]) => [area.x + x, area.y + y] as const);
        await own.mouse.move(...first!);
        await own.mouse.down();
        for (const point of rest) await own.mouse.move(...point);
        await own.mouse.up();
      };
      // Around the box with the label, and far from it a cross, whose two lines are one mark.
      await draw(
        Array.from({ length: 33 }, (_, i) => [
          0.33 * (1660 + 185 * Math.cos((i * Math.PI) / 16)),
          0.33 * (1040 + 105 * Math.sin((i * Math.PI) / 16)),
        ]),
      );
      await marks(1);
      await draw([
        [100, 560],
        [130, 590],
      ]);
      await draw([
        [130, 560],
        [100, 590],
      ]);
      await marks(2);
      const shown = await own.screenshot({
        path: join(repositoryRoot, ".visual-captures", "talk-recording.png"),
      });
      // The marks are above everything that the editor draws.
      const ink = await cake.running().evaluate(({ nativeImage }, base64) => {
        const bitmap = nativeImage.createFromBuffer(Buffer.from(base64, "base64")).toBitmap();
        let yellow = 0;
        for (let i = 0; i < bitmap.length; i += 4)
          if (bitmap[i]! < 90 && bitmap[i + 1]! > 190 && bitmap[i + 2]! > 220) yellow++;
        return yellow;
      }, shown.toString("base64"));
      expect(ink).toBeGreaterThan(1_000);

      // An agent reads the unsaved marks of this view through the sandbox, without a picture.
      type Marks = {
        messages: string[];
        interruptions?: object[];
        marks: { number: number; shapes: { id: string }[]; strokes?: { points: unknown[] }[] }[];
        elements?: { id: string }[];
      };
      // Through Cake's production route for commands, from another view.
      const ask = <Result>(command: string, input: Record<string, unknown>) =>
        chat.frame
          .locator("body")
          .evaluate(
            (_body, request) =>
              Reflect.get(globalThis, "cake").call(request.command, request.input) as Result,
            { command, input },
          );
      const { views } = await ask<{ views: { view: string; surface: string }[] }>(
        "artifacts.tools",
        stateScope,
      );
      const { view } = views.find(({ surface }) => surface === "window")!;
      const readMarks = (input: object, chosen?: string) =>
        ask<Marks>("artifacts.call", {
          ...stateScope,
          name: "marks.read",
          input,
          ...(chosen && { view: chosen }),
        });
      const unsent = await readMarks({ strokes: true }, view);
      expect(unsent.messages).toEqual([]);
      expect(unsent.marks.map(({ shapes }) => shapes.map(({ id }) => id))).toEqual([
        ["authority-box"],
        [],
      ]);
      expect(unsent.marks.map(({ strokes: lines }) => lines!.length)).toEqual([1, 2]);
      expect(unsent.interruptions).toMatchObject([
        { event: "pointerup", from: "pen", to: "mouse" },
      ]);
      // The chat and the panel show this drawing too.
      await expect(readMarks({})).rejects.toThrow("Repeat the call with `view`");

      // Scrolling and zooming while recording keep every mark on its part of the drawing.
      const unscrolled = await window.shows();
      await own.mouse.move(area.x + 600, area.y + 500);
      await own.mouse.wheel(60, 90);
      await expect
        .poll(async () => (await window.shows()).scrollY)
        .toBeLessThan(unscrolled.scrollY);
      await window.frame
        .getByRole("group", { name: "Zoom", exact: true })
        .getByRole("button", { name: "Zoom in" })
        .click();
      await expect.poll(async () => (await window.shows()).zoom).toBeGreaterThan(0.33);
      await expect(own.getByRole("button", { name: /^Stop recording in/ })).toBeVisible();
      await marks(2);
      await expect
        .poll(() =>
          window.frame.locator("body").evaluate(() => {
            const { text } = Reflect.get(globalThis, "cake").dictation.getSnapshot();
            return text;
          }),
        )
        .toContain("should");
      await window.frame.getByLabel(/^Temporary marks/).focus();
      await own.keyboard.press("p");
      await expect(own.getByText("Paused")).toBeVisible();
      await own.screenshot({ path: join(repositoryRoot, ".visual-captures", "talk-paused.png") });

      // The first picture fails. Everything stays for the retry, whose real pixels are checked.
      await window.frame.locator("body").evaluate(() => {
        const { toBlob } = HTMLCanvasElement.prototype;
        const pictures: string[] = [];
        Reflect.set(globalThis, "__pictures", pictures);
        let failed = false;
        HTMLCanvasElement.prototype.toBlob = function (receive, ...options) {
          if (failed) {
            pictures.push(this.toDataURL());
            toBlob.call(this, receive, ...options);
          } else receive(null);
          failed = true;
        };
      });
      await own.getByRole("button", { name: "Send", exact: true }).click();
      await expect(own.getByText(/too large to send/)).toBeVisible();
      await marks(2);
      expect(cake.requests).toHaveLength(0);
      await own.getByRole("button", { name: "Retry send" }).click();
      await expect(own.getByText("Sent to “Cake Chat”")).toBeVisible();
      await expect(talk).toBeVisible();
      await expect(window.frame.getByLabel(/^Temporary marks/)).toHaveCount(0);

      await expect.poll(() => cake.requests.length).toBe(1);
      const { messages } = JSON.parse(cake.requests[0]!) as {
        messages: { role: string; content: { type: string; text?: string }[] }[];
      };
      const sent = messages.findLast(({ role }) => role === "user")!.content;
      const text = sent.map((part) => part.text ?? "").join("\n");
      expect(text).toMatch(/^\[1\] on authority-box \(rectangle “Hello World”\)/m);
      expect(text).toMatch(/^\[2\] on nothing/m);
      expect(text).toContain("marks-1.png shows [1]\nmarks-2.png shows [2]");
      expect(text).toContain("buttons");
      // Cake Chat gets references to pictures, and hands them on.
      expect(text.match(/<cake-task-input>.*?"name":"marks-\d\.png"/g)).toHaveLength(2);
      // The marks are gone from the view, but not for the agent that got the message.
      const [, sentView, sentInput] =
        /with view "(.*?)", name "marks.read" and input (\{.*?\})/.exec(text)!;
      expect(sentView).toBe(view);
      const kept = await readMarks(JSON.parse(sentInput!) as object, sentView);
      expect(kept.marks.map(({ strokes: lines }) => lines!.length)).toEqual([1, 2]);
      expect(kept.elements!.map(({ id }) => id)).toContain("authority-box");
      expect((await readMarks({}, view)).marks).toEqual([]);
      const crop = await window.frame.locator("body").evaluate(async () => {
        const [data] = Reflect.get(globalThis, "__pictures") as string[];
        const image = new Image();
        image.src = data!;
        await image.decode();
        const canvas = document.createElement("canvas");
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext("2d")!;
        context.drawImage(image, 0, 0);
        const pixels = context.getImageData(0, 0, image.width, image.height).data;
        let blue = 0,
          yellow = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i + 2]! - pixels[i]! > 60) blue++;
          if (pixels[i]! > 200 && pixels[i + 1]! > 150 && pixels[i + 2]! < 60) yellow++;
        }
        return { data: data!, width: image.width, height: image.height, blue, yellow };
      });
      await writeFile(
        join(repositoryRoot, ".visual-captures", "talk-close-up.png"),
        Buffer.from(crop.data.split(",")[1]!, "base64"),
      );
      expect(crop.width).toBeGreaterThan(1300);
      expect(crop.height).toBeGreaterThan(990);
      expect(crop.blue).toBeGreaterThan(90000);
      expect(crop.yellow).toBeGreaterThan(2000);
      expect(await drawn()).toEqual(before);
      expect(await iframe.getAttribute("src")).toBe(address);
      // Undo still undoes the real pen stroke, never temporary ink or navigation.
      await window.press("ControlOrMeta+z");
      await expect.poll(async () => (await window.element(stroke!.id))?.isDeleted).toBe(true);
      await window.press("ControlOrMeta+Shift+z");
      await expect.poll(async () => (await window.element(stroke!.id))?.isDeleted).toBe(false);
    }

    // Closing keeps the drawing and leaves the main window as it was.
    const closed = own.waitForEvent("close");
    await cake.running().evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows())
        if (window.webContents.getURL().includes("artifactWindow=")) window.close();
    });
    await closed;
    expect(await windows()).toEqual([]);
    expect((await strokes()).map(({ id }) => id)).toEqual([stroke!.id]);
    await chat.draw("r", [0.1, 0.75], [0.3, 0.85]);
    await expect
      .poll(async () => (await live()).filter(({ type }) => type === "rectangle").length)
      .toBe(2);

    const reopening = cake.running().waitForEvent("window");
    await action.click();
    const again = await reopening;
    const reopened = drawingCopy(again, again.locator("iframe"));
    await expect(reopened.canvas).toBeVisible();
    await expect
      .poll(async () => (await reopened.element(stroke!.id))?.points)
      .toEqual(stroke!.points);

    if (process.platform === "darwin" && process.arch === "arm64") {
      // Last, because these messages push the drawing out of the chat's visible rows.
      await installCaptureMicrophone(again);
      const talk = again.getByRole("button", talkButton);
      // Two recordings with the same words are two messages.
      for (const count of [2, 3]) {
        await again.evaluate(() => Reflect.deleteProperty(globalThis, "captureDictationProcessor"));
        await talk.click();
        await speakToCapture(again);
        await expect
          .poll(() =>
            reopened.frame
              .locator("body")
              .evaluate(() => Reflect.get(globalThis, "cake").dictation.getSnapshot().text),
          )
          .toContain("buttons");
        await reopened.frame.getByLabel(/^Temporary marks/).focus();
        await again.keyboard.press("p");
        await again.getByRole("button", { name: "Send", exact: true }).click();
        await expect(talk).toBeVisible();
        await expect.poll(() => cake.requests.length).toBe(count);
      }
    }
  } finally {
    await cake.remove();
  }
});
