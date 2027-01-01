import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { crc32, deflateSync } from "node:zlib";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import {
  chromium,
  expect,
  test,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";
import { CAKE_CHAT_SESSION_ID } from "../../src/contracts/cake-chats/cake-chat-identity";

import { asked, seedPermanentChat } from "../helpers/permanentChat";
import { rpcFrames } from "../integration/fixtures/rpc-frames";
import { openArtifactLink } from "./main-harness";

const repositoryRoot = resolve(import.meta.dirname, "../..");
/** The template is no part of the repository, so this only runs when someone names its folder. */
const templateDirectory = process.env.CAKE_DRAWING_TEMPLATE;
test.skip(!templateDirectory, "CAKE_DRAWING_TEMPLATE names no folder");
/** A folder with the program before partial saves, for a view that still runs it. */
const earlierTemplateDirectory = process.env.CAKE_EARLIER_DRAWING_TEMPLATE;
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
async function startCake({ shown = artifactId } = {}) {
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
    JSON.stringify({ schemaVersion: 1, projects: [] }),
  );
  await seedPermanentChat(cakeHome, [
    asked(`cake://artifact/${shown}\n\n![Live drawing](cake://artifact/${shown})`, 1),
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
      await promisify(execFile)("chmod", ["-R", "u+w", root]);
      await rm(root, { recursive: true, force: true });
    },
  };
}

const readTemplate = (directory = templateDirectory) =>
  readFile(join(directory!, "widget.tsx"), "utf8");

/** Adds a test hook to the real editor source and fails if the source no longer has that place. */
function inject(source: string, place: string, replacement: string) {
  expect(source.split(place).length, place).toBe(2);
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

/** The editor with access to its canvas, and with saves that a test can hold back. */
async function controlledTemplate() {
  const source = inject(
    await readTemplate(),
    "      const saved: StoredScene = !update",
    `      const hold = Reflect.get(globalThis, "__cakeHeldSave");
      if (hold) {
        hold.waiting = true;
        await hold.held;
      }
      (globalThis.__cakeSaves ??= []).push(edits);
      const saved: StoredScene = !update`,
  );
  return exposeCanvas(
    inject(
      source,
      '      if (!Reflect.get(Object(cause), "conflict")) current.uncertain = true;',
      `      (globalThis.__cakeRefusals ??= []).push(cause.conflict ?? String(cause));
      if (!cause.conflict) current.uncertain = true;`,
    ),
  );
}

/** The program that also lets a test make the edits of a save itself. */
const withSceneEdits = async () =>
  `${await controlledTemplate()}\nReflect.set(globalThis, "__sceneEdits", sceneEdits);\n`;

function exposeCanvas(source: string) {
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
    /** The edits of each save, and why saves were refused, since the last call. */
    sent: () =>
      body.evaluate(() => {
        const take = (name: string) => {
          const list = Reflect.get(globalThis, name) ?? [];
          Reflect.set(globalThis, name, []);
          return list;
        };
        return {
          saves: take("__cakeSaves") as { op: string; path: string; value?: unknown }[][],
          refusals: take("__cakeRefusals") as { path: string | null; version: number }[],
        };
      }),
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

/** Commands only describe a state of this size, so these tests read its file. */
async function savedFile(cakeHome: string): Promise<State> {
  const folder = join(cakeHome, "state", "artifacts");
  const catalog = JSON.parse(await readFile(join(folder, "catalog.json"), "utf8"));
  const { file } = catalog.data.states.find(
    ({ lineageId }: { lineageId: string }) => lineageId === artifactId,
  );
  const { version, value } = JSON.parse(
    await readFile(join(folder, "states", `${file}.json`), "utf8"),
  ).data;
  return { version, value };
}

/** A picture that does not compress, like a photo. */
function photo(size: number) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2], 8);
  const rows = Array.from({ length: size }, () =>
    Buffer.concat([Buffer.from([0]), randomBytes(size * 3)]),
  );
  const png = Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString("base64")}`;
}

/** As the earlier program saved it: two pictures, and boxes with labels and an arrow. */
function drawingWithPictures(): Scene {
  const label = (id: string, containerId: string, text: string, x: number, index: string) =>
    shape(id, x, 2, {
      ...initialScene.elements[1],
      id,
      x: x + 15,
      index,
      y: 97.5,
      width: 50,
      height: 25,
      text,
      originalText: text,
      fontSize: 20,
      containerId,
    });
  const box = (id: string, x: number, index: string, bound: object[] = []) =>
    shape(id, x, 2, {
      index,
      y: 80,
      boundElements: [{ type: "text", id: `${id}-label` }, ...bound],
    });
  const picture = (id: string, x: number, index: string) =>
    shape(id, x, 2, {
      type: "image",
      index,
      y: 240,
      backgroundColor: "transparent",
      fileId: `file-${id}`,
      status: "saved",
      scale: [1, 1],
      crop: null,
    });
  const request = { type: "arrow", id: "request" };
  return {
    ...initialScene,
    savedVersion: 1,
    elements: [
      picture("photo", 0, "a0"),
      picture("plan", 160, "a1"),
      box("client", 0, "a2", [request]),
      label("client-label", "client", "Client", 0, "a3"),
      box("api", 240, "a4", [request]),
      label("api-label", "api", "API", 240, "a5"),
      box("store", 480, "a6"),
      label("store-label", "store", "Store", 480, "a7"),
      shape("plain", 480, 2, { index: "a8", y: 240 }),
      shape("request", 81, 2, {
        type: "arrow",
        index: "a9",
        y: 110,
        width: 158,
        height: 0,
        backgroundColor: "transparent",
        points: [
          [0, 0],
          [158, 0],
        ],
        lastCommittedPoint: null,
        startBinding: { elementId: "client", focus: 0, gap: 1, fixedPoint: null },
        endBinding: { elementId: "api", focus: 0, gap: 1, fixedPoint: null },
        startArrowhead: null,
        endArrowhead: "arrow",
        elbowed: false,
      }),
    ],
    files: Object.fromEntries(
      ["photo", "plan"].map((id) => [
        `file-${id}`,
        { id: `file-${id}`, mimeType: "image/png", dataURL: photo(560), created: 1798509549933 },
      ]),
    ),
  };
}

/** The template's own command, as Cake runs it for an agent. */
async function agentCommand(input: object) {
  const commands = new Function(
    await readFile(join(templateDirectory!, "commands.js"), "utf8"),
  )() as { edit: { run: (state: Scene, input: object) => { edits: object[] } } };
  return (state: Scene) => commands.edit.run(state, input).edits;
}

const inOrder = (elements: SceneElement[]) => {
  const indices = elements.map(({ index }) => index as string);
  expect(indices).toEqual(indices.toSorted((a, b) => (a < b ? -1 : 1)));
  expect(new Set(indices).size).toBe(indices.length);
};

async function openTwoCopies(cake: Awaited<ReturnType<typeof startCake>>) {
  const page = await cake.open();
  await cake.running().evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows()) window.setContentSize(1800, 1000);
  });
  return page;
}

test("copies and an agent save only their changes of a drawing with pictures", async () => {
  test.setTimeout(240_000);
  const cake = await startCake();
  const { invoke } = cake;
  const stored = () => savedFile(cake.cakeHome);
  const element = async (id: string) =>
    (await stored()).value.elements.find((item) => item.id === id)!;
  try {
    let page = await openTwoCopies(cake);
    await cake.packages("install", "@excalidraw/excalidraw@0.18.1");
    const drawing = drawingWithPictures();
    await cake.publish(await controlledTemplate(), { artifactState: drawing });
    const chat = drawingCopy(page, chatCopy(page));
    await expect(chat.canvas).toBeVisible();
    const pane = drawingCopy(page, await openPaneCopy(page, cake.running()));
    await expect(pane.canvas).toBeVisible();
    const settles = () => settledDrawing(stored, chat, pane);
    for (const copy of [chat, pane])
      await expect.poll(async () => (await copy.shows()).elements.length).toBe(10);
    // Opening a drawing that the earlier program saved changes nothing.
    expect(await settles()).toMatchObject({ version: 1, value: drawing });

    const select = (copy: typeof chat, id: string) =>
      copy.setAppState({ selectedElementIds: { [id]: true } });
    /** All three start from the same version. */
    const together = async (
      inChat: () => Promise<unknown>,
      inPane: () => Promise<unknown>,
      command: object,
    ) => {
      await settles();
      await Promise.all([chat.sent(), pane.sent()]);
      await chat.holdSaves();
      await pane.holdSaves();
      await inChat();
      await chat.waitsToSave();
      await inPane();
      await pane.waitsToSave();
      const { version, value } = await stored();
      await invoke("artifacts.state.update", {
        ...stateScope,
        expectedVersion: version,
        edits: (await agentCommand(command))(value),
      });
      await chat.releaseSaves();
      await pane.releaseSaves();
      await settles();
      const sent = { chat: await chat.sent(), pane: await pane.sent() };
      for (const { saves } of [sent.chat, sent.pane])
        for (const edits of saves) expect(JSON.stringify(edits)).not.toContain("dataURL");
      const { value: now } = await stored();
      expect(now.files).toEqual(drawing.files);
      inOrder(now.elements);
      for (const copy of [chat, pane]) {
        await expect(copy.frame.getByRole("alert")).toHaveCount(0);
        const shown = (await copy.shows()).elements;
        expect(shown.map(({ id }) => id)).toEqual(now.elements.map(({ id }) => id));
      }
      return sent;
    };

    // The first save of an old drawing also notes how its texts are laid out.
    await together(
      async () => {
        await select(chat, "plain");
        await chat.press("ArrowRight");
      },
      async () => {
        await select(pane, "store");
        await pane.press("ArrowDown");
      },
      { change: [{ id: "client", fill: "#b2f2bb" }] },
    );
    // It could equal a later version, which would then count as laid out.
    expect((await stored()).value).not.toHaveProperty("savedVersion");
    expect((await element("plain")).x).toBeGreaterThan(480);
    expect((await element("store")).y).toBeGreaterThan(80);
    expect(await element("client")).toMatchObject({ backgroundColor: "#b2f2bb" });

    // From now on, changes of different shapes never clash, also in a connected drawing.
    const separate = await together(
      async () => {
        await select(chat, "client");
        await chat.press("ArrowDown");
      },
      async () => {
        await select(pane, "plain");
        await pane.press("Delete");
      },
      { change: [{ id: "store", fill: "#ffec99" }] },
    );
    for (const { saves, refusals } of [separate.chat, separate.pane]) {
      expect(refusals).toEqual([]);
      expect(JSON.stringify(saves[0]).length).toBeLessThan(2_500);
    }
    expect((await element("client")).y).toBeGreaterThan(80);
    expect(await element("plain")).toMatchObject({ isDeleted: true });
    expect(await element("store")).toMatchObject({ backgroundColor: "#ffec99" });

    // One shape, three different changes: the later save is refused, merged and repeated. Both copies
    // also lay out the agent's text and give its new shape a place in the order.
    const clash = await together(
      async () => {
        await select(chat, "api");
        await chat.press("ArrowDown");
      },
      async () => {
        await select(pane, "api");
        await pane.press("ArrowRight");
      },
      {
        change: [
          { id: "api", fill: "#ffec99" },
          { id: "store", text: "Warehouse" },
        ],
        add: [{ id: "queue", at: [480, 400] }],
      },
    );
    expect([...clash.chat.refusals, ...clash.pane.refusals]).not.toEqual([]);
    expect(await element("api")).toMatchObject({ backgroundColor: "#ffec99" });
    expect((await element("api")).x).toBeGreaterThan(240);
    expect((await element("api")).y).toBeGreaterThan(80);
    expect(await element("queue")).toMatchObject({ isDeleted: false });
    expect(await element("store-label")).toMatchObject({ originalText: "Warehouse" });
    expect(await element("request")).toMatchObject({
      isDeleted: false,
      startBinding: { elementId: "client" },
      endBinding: { elementId: "api" },
    });

    // A label goes in right above its box, below everything that was drawn later.
    await together(
      async () => {
        await select(chat, "queue");
        await chat.press("Enter");
        await page.keyboard.type("Jobs");
        await page.keyboard.press("Escape");
      },
      () => pane.draw("o", [0.6, 0.75], [0.8, 0.85]),
      { connect: [{ id: "feeds", from: "store", to: "queue" }] },
    );
    const label = (await stored()).value.elements.find(({ text }) => text === "Jobs")!;
    expect(label).toMatchObject({ containerId: "queue", isDeleted: false });
    expect((await element("queue")).boundElements).toEqual(
      expect.arrayContaining([
        { type: "text", id: label.id },
        { type: "arrow", id: "feeds" },
      ]),
    );
    expect((await stored()).value.elements.filter(({ type }) => type === "ellipse")).toHaveLength(
      1,
    );

    // Undo is the copy's own.
    await pane.press("ControlOrMeta+z");
    await expect
      .poll(async () => (await stored()).value.elements.find(({ type }) => type === "ellipse"))
      .toMatchObject({ isDeleted: true });
    const last = await settles();
    expect(last.value.elements.find(({ id }) => id === label.id)).toMatchObject({
      isDeleted: false,
    });

    // After a restart Cake knows no older version, and opening still changes nothing.
    await cake.close();
    page = await openTwoCopies(cake);
    const reopened = drawingCopy(page, chatCopy(page));
    await expect(reopened.canvas).toBeVisible();
    await expect
      .poll(async () => (await reopened.shows()).elements.length)
      .toBe(last.value.elements.length);
    expect(await settledDrawing(stored, reopened)).toEqual(last);
    await reopened.draw("r", [0.1, 0.75], [0.3, 0.85]);
    await expect
      .poll(async () => (await stored()).value.elements.length)
      .toBe(last.value.elements.length + 1);
    expect((await settledDrawing(stored, reopened)).value.files).toEqual(drawing.files);
  } finally {
    await cake.remove();
  }
});

test("a copy goes on when Cake no longer knows the version that it changed", async () => {
  test.setTimeout(240_000);
  const cake = await startCake();
  const { invoke } = cake;
  const stored = () => savedFile(cake.cakeHome);
  try {
    const page = await openTwoCopies(cake);
    await cake.packages("install", "@excalidraw/excalidraw@0.18.1");
    await cake.publish(await controlledTemplate(), { artifactState: drawingWithPictures() });
    const chat = drawingCopy(page, chatCopy(page));
    await expect(chat.canvas).toBeVisible();
    await expect.poll(async () => (await chat.shows()).elements.length).toBe(10);
    await settledDrawing(stored, chat);
    await chat.holdSaves();
    await chat.draw("p", [0.45, 0.7], [0.6, 0.6]);
    await chat.waitsToSave();

    // Cake forgets older versions in a restart, and also when they take too much memory.
    const save = async (edit: object) =>
      invoke("artifacts.state.update", {
        ...stateScope,
        expectedVersion: (await stored()).version,
        edits: [edit],
      });
    for (const letter of ["a", "b", "c", "d"])
      await save({ op: "set", path: "/ballast", value: letter.repeat(12_000_000) });
    await save({ op: "remove", path: "/ballast" });
    await save({ op: "set", path: "/elements/8/x", value: 500 });

    await chat.releaseSaves();
    const isStroke = ({ type }: SceneElement) => type === "freedraw";
    await expect.poll(async () => (await stored()).value.elements.filter(isStroke).length).toBe(1);
    expect((await chat.sent()).refusals).toEqual([{ path: null, version: 7 }]);
    await chat.draw("p", [0.5, 0.8], [0.6, 0.9]);
    await expect.poll(async () => (await stored()).value.elements.filter(isStroke).length).toBe(2);
    const { value } = await settledDrawing(stored, chat);
    expect(value.elements.find(({ id }) => id === "plain")).toMatchObject({ x: 500 });
    expect(value.elements).toHaveLength(12);
    await expect(chat.frame.getByRole("alert")).toHaveCount(0);
    expect((await chat.sent()).refusals).toEqual([]);
  } finally {
    await cake.remove();
  }
});

test("a copy with the earlier program and one with the new program keep each other's changes", async () => {
  test.skip(!earlierTemplateDirectory, "CAKE_EARLIER_DRAWING_TEMPLATE names no folder");
  test.setTimeout(240_000);
  // A chat can show an exact revision, which keeps its program while the saved drawing goes on.
  const cake = await startCake({ shown: `${artifactId}@r1` });
  const { invoke } = cake;
  const stored = () => savedFile(cake.cakeHome);
  const element = async (id: string) =>
    (await stored()).value.elements.find((item) => item.id === id)!;
  try {
    const page = await openTwoCopies(cake);
    await cake.packages("install", "@excalidraw/excalidraw@0.18.1");
    const drawing = drawingWithPictures();
    const earlier = exposeCanvas(
      inject(
        await readTemplate(earlierTemplateDirectory),
        "const saved = await replace(scene, current.version);",
        `const hold = Reflect.get(globalThis, "__cakeHeldSave");
        if (hold) {
          hold.waiting = true;
          await hold.held;
        }
        const saved = await replace(scene, current.version);`,
      ),
    );
    await cake.publish(earlier, { artifactState: drawing });
    await cake.publish(await controlledTemplate(), { expectedRevision: 1 });
    const old = drawingCopy(page, chatCopy(page));
    await expect(old.canvas).toBeVisible();
    const current = drawingCopy(page, await openPaneCopy(page, cake.running()));
    await expect(current.canvas).toBeVisible();
    for (const copy of [old, current])
      await expect.poll(async () => (await copy.shows()).elements.length).toBe(10);
    // Only the new program notes its saves.
    await expect.poll(async () => (await current.sent()).saves).toEqual([]);
    const settles = () => settledDrawing(stored, old, current);
    await settles();

    for (const first of [old, current]) {
      const second = first === old ? current : old;
      const before = { client: await element("client"), store: await element("store") };
      await old.holdSaves();
      await current.holdSaves();
      await old.setAppState({ selectedElementIds: { client: true } });
      await old.press("ArrowDown");
      await old.waitsToSave();
      await current.setAppState({ selectedElementIds: { store: true } });
      await current.press("ArrowDown");
      await current.waitsToSave();
      const { version } = await stored();
      await first.releaseSaves();
      await expect.poll(async () => (await stored()).version).toBeGreaterThan(version);
      await second.releaseSaves();
      await expect.poll(async () => (await element("client")).y).toBeGreaterThan(before.client.y);
      await expect.poll(async () => (await element("store")).y).toBeGreaterThan(before.store.y);
      // A save loop between the two programs would never settle.
      await settles();
    }

    // A label from the new program goes in between, and the old one keeps it there.
    await current.setAppState({ selectedElementIds: { plain: true } });
    await current.press("Enter");
    await page.keyboard.type("Note");
    await page.keyboard.press("Escape");
    await expect
      .poll(async () => (await stored()).value.elements.some(({ text }) => text === "Note"))
      .toBe(true);
    await settles();
    await old.draw("r", [0.1, 0.75], [0.3, 0.85]);
    await expect.poll(async () => (await stored()).value.elements.length).toBe(12);
    const { value } = await settles();
    inOrder(value.elements);
    expect(value.elements.slice(8, 11).map(({ id, text }) => text ?? id)).toEqual([
      "plain",
      "Note",
      "request",
    ]);
    expect(value.files).toEqual(drawing.files);
    expect(value.elements.every(({ isDeleted }) => isDeleted === false)).toBe(true);
    for (const copy of [old, current]) await expect(copy.frame.getByRole("alert")).toHaveCount(0);
  } finally {
    await cake.remove();
  }
});

test("a new drawing is set up once, and a picture is sent once", async () => {
  test.setTimeout(240_000);
  const cake = await startCake();
  const stored = () => savedFile(cake.cakeHome);
  try {
    const page = await openTwoCopies(cake);
    await cake.packages("install", "@excalidraw/excalidraw@0.18.1");
    await cake.publish(await controlledTemplate(), {
      artifactState: JSON.parse(await readFile(join(templateDirectory!, "sample.json"), "utf8")),
    });
    const chat = drawingCopy(page, chatCopy(page));
    await expect(chat.canvas).toBeVisible();
    const pane = drawingCopy(page, await openPaneCopy(page, cake.running()));
    await expect(pane.canvas).toBeVisible();
    await expect.poll(async () => (await stored()).value.elements?.length).toBe(6);
    const opened = (await settledDrawing(stored, chat, pane)).value;
    expect(opened).not.toHaveProperty("skeleton");
    inOrder(opened.elements);

    await Promise.all([chat.sent(), pane.sent()]);
    const picture = photo(300);
    await chat.frame.locator("body").evaluate(
      (_body, { element, file }) => {
        const api = Reflect.get(globalThis, "__drawing");
        api.addFiles([file]);
        api.updateScene({ elements: [...api.getSceneElementsIncludingDeleted(), element] });
      },
      {
        element: shape("photo", 0, 0, {
          type: "image",
          y: 300,
          index: "b00",
          fileId: "file-photo",
          status: "saved",
          scale: [1, 1],
          crop: null,
        }),
        file: { id: "file-photo", mimeType: "image/png", dataURL: picture, created: 1 },
      },
    );
    await expect
      .poll(async () => (await stored()).value.files)
      .toMatchObject({ "file-photo": { dataURL: picture } });
    await settledDrawing(stored, chat, pane);
    await pane.draw("r", [0.1, 0.75], [0.3, 0.85]);
    await chat.draw("o", [0.6, 0.75], [0.8, 0.85]);
    await expect.poll(async () => (await stored()).value.elements.length).toBe(9);
    await settledDrawing(stored, chat, pane);
    const saves = [...(await chat.sent()).saves, ...(await pane.sent()).saves];
    expect(saves.filter((edits) => JSON.stringify(edits).includes("dataURL"))).toHaveLength(1);
  } finally {
    await cake.remove();
  }
});

test("what somebody draws on top stays there while another copy changes the order below", async () => {
  test.setTimeout(240_000);
  const cake = await startCake();
  const stored = () => savedFile(cake.cakeHome);
  const order = async () => (await stored()).value.elements.map(({ id, text }) => text ?? id);
  try {
    const page = await openTwoCopies(cake);
    await cake.packages("install", "@excalidraw/excalidraw@0.18.1");
    await cake.publish(await controlledTemplate(), { artifactState: drawingWithPictures() });
    const chat = drawingCopy(page, chatCopy(page));
    await expect(chat.canvas).toBeVisible();
    const pane = drawingCopy(page, await openPaneCopy(page, cake.running()));
    await expect(pane.canvas).toBeVisible();
    for (const copy of [chat, pane])
      await expect.poll(async () => (await copy.shows()).elements.length).toBe(10);
    const settles = () => settledDrawing(stored, chat, pane);

    /** `below` is saved for a version that has neither the stroke nor the agent's shape yet. */
    const meanwhile = async (agentShape: string, below: () => Promise<unknown>) => {
      const before = (await settles()).value.elements.map(({ id }) => id);
      await chat.holdSaves();
      await below();
      await chat.waitsToSave();
      await pane.draw("p", [0.1, 0.7], [0.9, 0.8]);
      await expect.poll(async () => (await stored()).value.elements.length).toBe(before.length + 1);
      const { version, value } = await stored();
      await cake.invoke("artifacts.state.update", {
        ...stateScope,
        expectedVersion: version,
        edits: (await agentCommand({ add: [{ id: agentShape, at: [0, 500] }] }))(value),
      });
      await chat.releaseSaves();
      const { value: now } = await settles();
      inOrder(now.elements);
      const top = now.elements.slice(-2);
      expect(top[0]).toMatchObject({ type: "freedraw", isDeleted: false });
      expect(top[1]).toMatchObject({ id: agentShape, isDeleted: false });
      for (const copy of [chat, pane])
        expect((await copy.shows()).elements.map(({ id }) => id)).toEqual(
          now.elements.map(({ id }) => id),
        );
    };
    // The first save of an old drawing clashes anyway, because it notes how all texts are laid out.
    await chat.setAppState({ selectedElementIds: { store: true } });
    await chat.press("ArrowDown");
    await expect.poll(async () => (await stored()).value.laidOut).toBeTruthy();
    await meanwhile("first", async () => {
      await chat.setAppState({ selectedElementIds: { plain: true } });
      await chat.press("Enter");
      await page.keyboard.type("Note");
      await page.keyboard.press("Escape");
    });
    expect((await order()).slice(8, 11)).toEqual(["plain", "Note", "request"]);
    await meanwhile("second", async () => {
      await chat.setAppState({ selectedElementIds: { request: true } });
      await chat.press("ControlOrMeta+BracketLeft");
    });
    expect((await order()).slice(8, 11)).toEqual(["request", "plain", "Note"]);
  } finally {
    await cake.remove();
  }
});

test("repeating a save that was stored without an answer changes no other shape", async () => {
  test.setTimeout(240_000);
  const cake = await startCake();
  const stored = () => savedFile(cake.cakeHome);
  try {
    const page = await openTwoCopies(cake);
    await cake.packages("install", "@excalidraw/excalidraw@0.18.1");
    const drawing = drawingWithPictures();
    await cake.publish(await withSceneEdits(), { artifactState: drawing });
    const chat = drawingCopy(page, chatCopy(page));
    await expect(chat.canvas).toBeVisible();
    await expect.poll(async () => (await chat.shows()).elements.length).toBe(10);
    await settledDrawing(stored, chat);
    // One shape is dropped from the list and one behind it moves, so all positions after it change.
    const dropped = drawing.elements.filter(({ id }) => id !== "photo");
    const next = {
      ...drawing,
      elements: dropped.map((item) => (item.id === "plain" ? { ...item, x: 900 } : item)),
    };
    await chat.frame.locator("body").evaluate(
      async (_body, { before, after }) => {
        const edits = Reflect.get(globalThis, "__sceneEdits");
        const { update } = Reflect.get(globalThis, "cakeArtifact");
        // Both are written for version 1. To Cake, the second follows the copy's own first one.
        await Promise.all([
          update(edits(before, after, false), 1),
          update(edits(before, after, true), 1),
        ]);
      },
      { before: drawing, after: next },
    );
    const { value } = await settledDrawing(stored, chat);
    expect(value.elements.map(({ id, x }) => [id, x])).toEqual(
      next.elements.map(({ id, x }) => [id, x]),
    );
  } finally {
    await cake.remove();
  }
});

/** Cake without a window, as a browser on another device uses it. It can stop at any moment. */
async function serveCake(cakeHome: string) {
  const reserved = createServer().listen(0, "127.0.0.1");
  await once(reserved, "listening");
  const { port } = reserved.address() as AddressInfo;
  reserved.close();
  await once(reserved, "close");
  let server: ReturnType<typeof spawn> | undefined;
  const start = async () => {
    const child = spawn(process.execPath, [join(repositoryRoot, "out/server/main.mjs")], {
      cwd: cakeHome,
      env: {
        PATH: process.env.PATH,
        HOME: cakeHome,
        CAKE_HOME: cakeHome,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
        CAKE_SERVER_ENABLED: "true",
        CAKE_SERVER_BROWSER_ENABLED: "true",
        CAKE_SERVER_PORT: String(port),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    server = child;
    let output = "";
    await new Promise<void>((ready, failed) => {
      const note = (chunk: Buffer) => {
        output += String(chunk);
        if (output.includes("Cake browser chat at")) ready();
      };
      child.stdout.on("data", note);
      child.stderr.on("data", note);
      child.once("exit", () => failed(new Error(output)));
    });
  };
  const kill = async () => {
    if (!server || server.exitCode !== null || server.signalCode !== null) return;
    const exited = once(server, "exit");
    server.kill("SIGKILL");
    await exited;
  };
  await start();
  return { url: `http://127.0.0.1:${port}`, start, kill };
}

for (const { name, isStored, long } of [
  { name: "was stored", isStored: true, long: false },
  { name: "was not stored", isStored: false, long: false },
  { name: "was not stored, and Cake stays away for long", isStored: false, long: true },
])
  test(`an open copy goes on after a restart during a save that ${name}`, async () => {
    test.setTimeout(240_000);
    const cake = await startCake();
    const stored = () => savedFile(cake.cakeHome);
    const strokes = async () =>
      (await stored()).value.elements.filter(({ type }) => type === "freedraw").length;
    const browser = await chromium.launch({ channel: "chromium-headless-shell" });
    let server: Awaited<ReturnType<typeof serveCake>> | undefined;
    try {
      await cake.open();
      await cake.packages("install", "@excalidraw/excalidraw@0.18.1");
      await cake.publish(await controlledTemplate(), { artifactState: drawingWithPictures() });
      await cake.close();
      server = await serveCake(cake.cakeHome);
      const { kill, start } = server;

      const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
      const frames = rpcFrames();
      let interrupt: "save" | "answer" | undefined;
      const interrupted = Promise.withResolvers<void>();
      const stop = () => {
        interrupt = undefined;
        void kill().then(interrupted.resolve, interrupted.reject);
      };
      await page.routeWebSocket("**/rpc", (socket) => {
        const { fromPage, fromServer } = frames.connection();
        const upstream = socket.connectToServer();
        let saving: string | undefined;
        socket.onMessage((message) => {
          const save = fromPage(message).find(({ tag }) => tag === "artifacts.stateUpdate");
          if (save && interrupt === "save") return stop();
          if (save) saving = String(save.id);
          upstream.send(message);
        });
        upstream.onMessage((message) => {
          const answered = fromServer(message).some(
            ({ _tag, requestId }) => _tag === "Exit" && String(requestId) === saving,
          );
          if (answered && interrupt === "answer") return stop();
          socket.send(message);
        });
      });
      await page.goto(server.url);
      await page.getByRole("button", { name: "Cake Chat", exact: true }).click();
      const copy = drawingCopy(page, chatCopy(page));
      await expect(copy.canvas).toBeVisible();
      await expect.poll(async () => (await copy.shows()).elements.length).toBe(10);
      await copy.draw("p", [0.3, 0.5], [0.4, 0.6]);
      await expect.poll(strokes).toBe(1);
      const before = await settledDrawing(stored, copy);

      interrupt = isStored ? "answer" : "save";
      await copy.draw("p", [0.5, 0.5], [0.6, 0.6]);
      await interrupted.promise;
      expect(await strokes()).toBe(isStored ? 2 : 1);
      const retry = copy.frame.getByRole("button", { name: "Retry saving drawing" });
      if (long) await expect(retry).toBeVisible({ timeout: 90_000 });
      await start();
      await copy.draw("p", [0.7, 0.5], [0.8, 0.6]);
      await expect.poll(strokes, { timeout: 30_000 }).toBe(3);
      const after = await settledDrawing(stored, copy);
      await expect(retry).toHaveCount(0);
      await expect(copy.frame.getByRole("alert")).toHaveCount(0);
      expect(after.value.elements.slice(0, 11)).toEqual(before.value.elements);
      expect(after.value.elements).toHaveLength(13);
      expect(after.value.files).toEqual(before.value.files);
    } finally {
      await browser.close();
      await server?.kill();
      await cake.remove();
    }
  });
