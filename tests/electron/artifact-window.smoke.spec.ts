import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test, type Locator } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { pointInFrame, keepWidgetFramesPainting } from "./fixtures/widget-pointer";
import { CAKE_CHAT_SESSION_ID } from "../../src/contracts/cake-chats/cake-chat-identity";
import { type Sketch, sketchWidget } from "../fixtures/sketch-widget";
import { asked, seedPermanentChat } from "../helpers/permanentChat";
import { openArtifactLink } from "./main-harness";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const pictures = join(repositoryRoot, ".visual-captures");
const lineageId = "sketch";
const title = "Captured widget fixture";
type State = { version: number; value: Sketch };

async function startCake() {
  const root = await mkdtemp(join(tmpdir(), "cake-artifact-window-"));
  const cakeHome = join(root, "cake-home");
  const project = join(root, "project");
  await mkdir(join(cakeHome, "state"), { recursive: true });
  await mkdir(project);
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({ schemaVersion: 1, projects: [] }),
  );
  await seedPermanentChat(cakeHome, [
    asked(`cake://artifact/${lineageId}\n\n![Live sketch](cake://artifact/${lineageId})`, 1),
  ]);
  const app = await electron.launch({
    framePointer: true,
    args: [repositoryRoot],
    cwd: repositoryRoot,
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_ELECTRON_USER_DATA: join(root, "user-data"),
      CAKE_HOME: cakeHome,
      PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  const agent = { sessionId: CAKE_CHAT_SESSION_ID, workingDirectory: project };
  return {
    app,
    page: await app.firstWindow(),
    /** Runs a command as the agent of the chat. */
    invoke: (command: string, input: Record<string, unknown>) =>
      app.evaluate(
        async (_electron, request) => {
          const operation = Reflect.get(globalThis, "cakeSmokeInvokeArtifact") as (
            value: typeof request,
          ) => Promise<{ details: { result: State } }>;
          return (await operation(request)).details.result;
        },
        { ...agent, command, input },
      ),
    publish: (source: string, options: { expectedRevision?: number; artifactState?: Sketch }) =>
      app.evaluate(
        async (_electron, input) => {
          const capture = Reflect.get(globalThis, "cakeSmokeCaptureInlineWidget") as (
            value: typeof input,
          ) => Promise<unknown>;
          await capture(input);
        },
        { ...agent, artifactId: lineageId, source, capability: "artifact" as const, ...options },
      ),
    async [Symbol.asyncDispose]() {
      await app.close();
      await promisify(execFile)("chmod", ["-R", "u+w", root]);
      await rm(root, { recursive: true, force: true });
    },
  };
}

// jsdom has no native windows, no sandboxed frame and no pen.
test("an artifact in its own window takes a pen and stays in step with the chat", async () => {
  test.setTimeout(120_000);
  await using cake = await startCake();
  const { app, page, invoke } = cake;
  await keepWidgetFramesPainting(page);
  await mkdir(pictures, { recursive: true });
  const state = () => invoke("artifacts.state.read", { lineageId });
  const windows = () =>
    app.evaluate(({ BrowserWindow }) => {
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
  // Wide enough for the chat and the pane beside it.
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]!.setContentSize(1800, 1000);
  });
  await page.getByRole("button", { name: "Cake Chat", exact: true }).click();
  await cake.publish(sketchWidget, { artifactState: { title: "River", strokes: [] } });
  const inChat = page
    .locator(`[data-slot="artifact-disclosure"] [data-artifact-id="${lineageId}"] iframe`)
    .first();
  const sketch = (iframe: Locator) => {
    const frame = iframe.contentFrame();
    return {
      frame,
      area: frame.getByRole("img", { name: "Sketch" }),
      strokes: frame.locator("polyline"),
      saved: frame.getByRole("status"),
      heading: frame.getByRole("heading"),
    };
  };
  const chat = sketch(inChat);
  await expect(chat.heading).toHaveText("River");

  await openArtifactLink(app, lineageId);
  const action = page
    .getByRole("complementary", { name: title, exact: true })
    .getByRole("button", { name: `Open ${title} in its own window` });
  const opening = app.waitForEvent("window");
  await action.click();
  const own = await opening;
  await keepWidgetFramesPainting(own);
  const iframe = own.locator("iframe");
  const window = sketch(iframe);
  await expect(window.heading).toHaveText("River");

  // Only the artifact below the trusted title bar, with the permissions it has in the chat.
  await expect(iframe).toHaveCount(1);
  for (const role of ["textbox", "navigation"] as const)
    await expect(own.getByRole(role)).toHaveCount(0);
  expect(await iframe.getAttribute("sandbox")).toBe(await inChat.getAttribute("sandbox"));
  const viewport = await own.evaluate(() => [innerWidth, innerHeight]);
  const header = await own.locator("header").evaluate((el) => el.getBoundingClientRect().height);
  const box = (await iframe.boundingBox())!;
  expect([box.x, box.y, box.width, box.height + box.y]).toEqual([0, header, ...viewport]);
  expect(await windows()).toEqual([
    { size: [1180, 820], fullScreenLikeMain: true, resizable: true, movable: true, seen: false },
  ]);

  // The same artifact again uses the same window.
  await action.click();
  await expect.poll(async () => (await windows()).length).toBe(1);

  if (process.platform === "linux") await pointInFrame(window.area);
  const pen = await own.context().newCDPSession(own);
  const area = (await window.area.boundingBox())!;
  const pressures = [0.2, 0.3, 0.45, 0.6, 0.75, 0.9];
  const at = (step: number) => ({
    x: area.x + 200 + step * 60,
    y: area.y + 200 + (step % 2) * 40,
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

  // Another view reads the unsaved stroke through Cake's production route for commands.
  const ask = <Result>(command: string, input: Record<string, unknown>) =>
    chat.frame
      .locator("body")
      .evaluate(
        (_body, request) =>
          Reflect.get(globalThis, "cake").call(request.command, request.input) as Result,
        { command, input },
      );
  const { views } = await ask<{ views: { view: string; surface: string }[] }>("artifacts.tools", {
    lineageId,
  });
  const read = (view?: string) =>
    ask<{ points: number[][] }>("artifacts.call", {
      lineageId,
      name: "stroke.read",
      input: {},
      ...(view && { view }),
    });
  const { points } = await read(views.find(({ surface }) => surface === "window")!.view);
  expect(points.map(([, , pressure]) => pressure)).toEqual(pressures);
  // The chat and the pane show this sketch too.
  await expect(read()).rejects.toThrow("Repeat the call with `view`");
  expect((await state()).value.strokes).toEqual([]);

  await pen.send("Input.dispatchMouseEvent", {
    ...at(pressures.length - 1),
    type: "mouseReleased",
    buttons: 0,
    clickCount: 1,
  });
  await expect(chat.saved).toHaveText("1 saved");
  await expect(chat.strokes).toHaveCount(1);
  const drawn = (await state()).value.strokes;
  expect(drawn).toEqual([{ pen: "pen", points }]);

  // A change by the agent reaches the window without a reload.
  const address = await iframe.getAttribute("src");
  await invoke("artifacts.state.update", {
    lineageId,
    expectedVersion: (await state()).version,
    edits: [{ op: "set", path: "/title", value: "River and bridge" }],
  });
  await expect(window.heading).toHaveText("River and bridge");
  expect(await iframe.getAttribute("src")).toBe(address);
  await own.screenshot({ path: join(pictures, "artifact-window.png") });

  // A new version of the program reaches every open copy and keeps what was saved.
  const before = await state();
  await cake.publish(sketchWidget.replace("} saved<", "} kept<"), { expectedRevision: 1 });
  for (const { saved } of [window, chat]) await expect(saved).toHaveText("1 kept");
  expect(await state()).toEqual(before);

  // Closing keeps the sketch and leaves the main window as it was.
  const closed = own.waitForEvent("close");
  await app.evaluate(({ BrowserWindow }) => {
    for (const each of BrowserWindow.getAllWindows())
      if (each.webContents.getURL().includes("artifactWindow=")) each.close();
  });
  await closed;
  expect(await windows()).toEqual([]);
  if (process.platform === "linux") await pointInFrame(chat.area);
  else await chat.area.scrollIntoViewIfNeeded();
  const small = (await chat.area.boundingBox())!;
  await page.mouse.move(small.x + 40, small.y + 40);
  await page.mouse.down();
  await page.mouse.move(small.x + 120, small.y + 80, { steps: 4 });
  await page.mouse.up();
  await expect(chat.saved).toHaveText("2 kept");

  const reopening = app.waitForEvent("window");
  await action.click();
  const again = sketch((await reopening).locator("iframe"));
  await expect(again.strokes).toHaveCount(2);
  const [first, second] = (await state()).value.strokes;
  expect(first).toEqual(drawn[0]);
  expect(second!.pen).toBe("mouse");
});
