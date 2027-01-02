import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { _electron as electron } from "../queued-electron.mjs";
import { runValidationCommand } from "../validation-queue.mjs";
import { chromium, devices, webkit, type ElectronApplication } from "@playwright/test";
import {
  findBrowserVisualScenario,
  prepareBrowserVisual,
  seedBrowserVisual,
} from "./browser-scenarios.ts";
import { captureHomeScreen, homeScreenViewport, simulateHomeScreen } from "./home-screen.ts";
import type { VisualCaptureOptions } from "./arguments.ts";
import {
  installPhoneDictation,
  phoneDictationScenario,
  preparePhoneDictation,
} from "./phone-dictation.ts";
import { browserBackgroundWorkScenario } from "./background-work.ts";
import { browserVoiceElsewhereScenario, seedVoiceElsewhere } from "./voice-elsewhere.ts";
import { drawingWidgetScenario, seedDrawingWidget } from "./drawing-widget.ts";
import { browserModelPickerSettingsScenario } from "./model-picker-settings.ts";
import { browserOpenedTodosScenario } from "./opened-todos.ts";
import { browserFileNavigationScenario } from "./file-navigation.ts";
import { browserSettingsHelperScenario } from "./settings-helper.ts";
import { browserTodoRecommendationScenario } from "./todo-recommendation.ts";
import { browserIncomingMessagesScenario } from "./incoming-messages.ts";
import { browserAutomationListScenario } from "./main-screens.ts";
import { messageTriggersScenario, seedMessageTriggers } from "./message-triggers.ts";
import { phoneScreensScenario, seedPhoneScreens } from "./phone-screens.ts";
import { browserPlanUsageScenario, planUsageEnvironment, seedPlanUsage } from "./plan-usage.ts";
import { parsePngDimensions, type VisualCaptureResult } from "./result.ts";
import { findVisualCaptureScenario } from "./scenarios.ts";
import {
  browserMergeQueueScenario,
  browserSidebarSessionGroupsScenario,
  seedLongSessionGroups,
  seedMergeQueueSessions,
} from "./sidebar-session-groups.ts";

/** Browser scenarios that show the same chat as a desktop one. */
const sharedScenario = (name: string) =>
  [
    browserIncomingMessagesScenario,
    browserBackgroundWorkScenario,
    browserOpenedTodosScenario,
    browserFileNavigationScenario,
    browserAutomationListScenario,
    browserSettingsHelperScenario,
    browserTodoRecommendationScenario,
    browserModelPickerSettingsScenario,
  ]
    .map((scenario): string => scenario.name)
    .includes(name)
    ? findVisualCaptureScenario(name.replace("browser-", ""))
    : undefined;

export interface CaptureVisualDependencies {
  readonly repositoryRoot?: string;
  readonly onTemporaryRoot?: (path: string) => void;
  /** Starts Cake for a desktop scenario. Tests pass one that reuses a running process. */
  readonly launch?: typeof electron.launch;
}

export async function captureVisual(
  options: VisualCaptureOptions,
  dependencies: CaptureVisualDependencies = {},
): Promise<VisualCaptureResult> {
  if (!options.scenario) throw new Error("A scenario is required");
  const browserScenario = findBrowserVisualScenario(options.scenario);
  const scenario = findVisualCaptureScenario(options.scenario);
  if (!scenario && !browserScenario)
    throw new Error(
      `Unknown scenario "${options.scenario}". Use --list to see available scenarios.`,
    );
  if (browserScenario && !(browserScenario.states as readonly string[]).includes(options.state))
    throw new Error(
      `Scenario "${browserScenario.name}" does not support state "${options.state}".`,
    );
  if (scenario && !scenario.states.includes(options.state))
    throw new Error(
      `Scenario "${scenario.name}" does not support state "${options.state}". ` +
        `Choose: ${scenario.states.join(", ")}.`,
    );

  const repositoryRoot = resolve(dependencies.repositoryRoot ?? join(import.meta.dirname, "../.."));
  if (options.build) {
    if (browserScenario) await buildBrowserApplication(repositoryRoot);
    else await buildCompiledApplication(repositoryRoot);
  }

  const outputPath = resolve(
    options.output ??
      join(
        options.outputDirectory,
        `${options.scenario}-${options.state}-${options.theme}-${options.capture}-${options.width}x${options.height}.png`,
      ),
  );
  if (!outputPath.toLowerCase().endsWith(".png"))
    throw new Error(`Output must be a .png file: ${outputPath}`);

  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-visual-capture-"));
  dependencies.onTemporaryRoot?.(temporaryRoot);
  const paths = {
    cakeHome: join(temporaryRoot, "cake-home"),
    project: join(temporaryRoot, "project"),
    userData: join(temporaryRoot, "electron-user-data"),
  };
  let application: ElectronApplication | undefined;
  let disposeScenario: void | (() => Promise<void>) = undefined;
  let disposePreparedScenario: void | (() => Promise<void>) = undefined;

  try {
    if (browserScenario) {
      if (
        browserScenario.name === phoneScreensScenario.name ||
        browserScenario.name === phoneDictationScenario.name
      )
        await seedPhoneScreens(paths);
      else if (browserScenario.name === browserSidebarSessionGroupsScenario.name)
        await seedLongSessionGroups(paths, options.theme);
      else if (browserScenario.name === browserMergeQueueScenario.name)
        await seedMergeQueueSessions(paths, options.theme);
      else if (browserScenario.name === messageTriggersScenario.name)
        await seedMessageTriggers(paths, options.state);
      else if (browserScenario.name === drawingWidgetScenario.name)
        await seedDrawingWidget(paths, options.theme);
      else if (sharedScenario(browserScenario.name))
        disposeScenario = await sharedScenario(browserScenario.name)!.seed(
          { ...paths, home: paths.cakeHome },
          options.theme,
        );
      else await seedBrowserVisual(paths, ["tools", "artifact"].includes(options.state));
      if (browserScenario.name === browserPlanUsageScenario.name)
        await seedPlanUsage(paths, options.state);
      if (browserScenario.name === browserVoiceElsewhereScenario.name)
        await seedVoiceElsewhere(paths);
      const png = await captureBrowserPage(repositoryRoot, paths, options, browserScenario.name);
      await mkdir(dirname(outputPath), { recursive: true });
      await writeFile(outputPath, png);
      return {
        schemaVersion: 1,
        scenario: browserScenario.name,
        state: options.state,
        dimensions: parsePngDimensions(png),
        outputPath,
        mimeType: "image/png",
        checksum: `sha256:${createHash("sha256").update(png).digest("hex")}`,
      };
    }
    if (!scenario) throw new Error("Missing Electron scenario");
    disposeScenario = await scenario.seed(paths, options.theme);
    application = await (dependencies.launch ?? electron.launch)({
      args: ["--force-device-scale-factor=1", repositoryRoot],
      cwd: repositoryRoot,
      env: {
        ...process.env,
        ...scenario.environment?.(paths),
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: paths.userData,
        CAKE_HOME: paths.cakeHome,
        PI_CODING_AGENT_DIR: join(paths.cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    const page = await application.firstWindow();
    // Sandboxed documents follow media preferences, not the host's theme class.
    await page.emulateMedia({ colorScheme: options.theme });
    await application.evaluate(
      ({ BrowserWindow }, dimensions) => {
        const window = BrowserWindow.getAllWindows()[0];
        if (!window) throw new Error("Cake did not create a browser window");
        // The app's own minimum is wider than a phone.
        window.setMinimumSize(320, 320);
        window.setContentSize(dimensions.width, dimensions.height);
      },
      { width: options.width, height: options.height },
    );
    await page.waitForFunction(
      (dimensions) => innerWidth === dimensions.width && innerHeight === dimensions.height,
      { width: options.width, height: options.height },
    );
    disposePreparedScenario = await scenario.prepare(page, options.state, application);

    const target = options.capture === "window" ? page : scenario.region(page, options.state);
    await mkdir(dirname(outputPath), { recursive: true });
    // A hidden window keeps its last painted frame, which can predate the prepared state. A page
    // screenshot makes Chromium paint the current one for the captures below.
    if (options.capture !== "region") await page.screenshot({ animations: "disabled" });
    const png =
      options.capture === "native"
        ? await captureNativeWindow(application, temporaryRoot)
        : options.capture === "window"
          ? Buffer.from(
              await application.evaluate(
                async ({ BrowserWindow, WebContentsView, nativeImage }) => {
                  const window = BrowserWindow.getAllWindows()[0];
                  if (!window) throw new Error("Cake capture window is missing");
                  const image = await window.webContents.capturePage(undefined, {
                    stayHidden: true,
                    stayAwake: true,
                  });
                  const size = image.getSize();
                  const bitmap = image.toBitmap();
                  // Chromium's page capture omits sibling native WebContentsViews.
                  // Composite their real captures at the native window's actual bounds,
                  // in paint order, rather than publishing a blank editor viewport.
                  for (const view of window.contentView.children) {
                    if (
                      !(view instanceof WebContentsView) ||
                      !view.getVisible() ||
                      view.webContents === window.webContents
                    )
                      continue;
                    const bounds = view.getBounds();
                    if (bounds.width <= 0 || bounds.height <= 0) continue;
                    const child = await view.webContents.capturePage(undefined, {
                      stayHidden: true,
                      stayAwake: true,
                    });
                    const childSize = child.getSize();
                    if (childSize.width !== bounds.width || childSize.height !== bounds.height)
                      throw new Error("Native view capture dimensions do not match its bounds");
                    const childBitmap = child.toBitmap();
                    const left = Math.max(0, bounds.x);
                    const right = Math.min(size.width, bounds.x + bounds.width);
                    if (right <= left) continue;
                    for (
                      let y = Math.max(0, bounds.y);
                      y < Math.min(size.height, bounds.y + bounds.height);
                      y++
                    ) {
                      const start = ((y - bounds.y) * bounds.width + left - bounds.x) * 4;
                      childBitmap.copy(
                        bitmap,
                        (y * size.width + left) * 4,
                        start,
                        start + (right - left) * 4,
                      );
                    }
                  }
                  return nativeImage.createFromBitmap(bitmap, size).toPNG().toString("base64");
                },
              ),
              "base64",
            )
          : await target.screenshot({ animations: "disabled", type: "png" });
    await writeFile(outputPath, png);
    const dimensions = parsePngDimensions(png);
    return {
      schemaVersion: 1,
      scenario: scenario.name,
      state: options.state,
      dimensions,
      outputPath,
      mimeType: "image/png",
      checksum: `sha256:${createHash("sha256").update(png).digest("hex")}`,
    };
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new Error(
      `Capture ${options.scenario}/${options.state} failed before writing ${basename(outputPath)}: ${detail}`,
      { cause },
    );
  } finally {
    try {
      if (disposePreparedScenario) await disposePreparedScenario();
    } finally {
      if (application) await application.close().catch(() => undefined);
      if (disposeScenario) await disposeScenario();
      // Files that Cake wrote for an agent are read-only.
      await promisify(execFile)("chmod", ["-R", "u+w", temporaryRoot]);
      await rm(temporaryRoot, { recursive: true, force: true });
    }
  }
}

/**
 * Captures the window as macOS composites it, including native traffic lights that
 * Chromium's page capture omits. The window server keeps a surface for a window that was
 * never shown, so nothing appears on screen. The output is at the display's scale.
 */
async function captureNativeWindow(application: ElectronApplication, temporaryRoot: string) {
  if (process.platform !== "darwin") throw new Error("--capture native requires macOS");
  const windowId = await application.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    if (!window) throw new Error("Cake capture window is missing");
    return window.getMediaSourceId().split(":")[1];
  });
  if (!windowId) throw new Error("Cake capture window has no native window id");
  const file = join(temporaryRoot, "native-window.png");
  await new Promise<void>((done, fail) => {
    const child = spawn("/usr/sbin/screencapture", ["-x", "-o", `-l${windowId}`, file]);
    child.once("error", fail);
    child.once("exit", (code) =>
      code === 0 ? done() : fail(new Error(`screencapture failed with exit code ${code}`)),
    );
  });
  return readFile(file);
}

async function captureBrowserPage(
  repositoryRoot: string,
  paths: { cakeHome: string; project: string; userData: string },
  options: VisualCaptureOptions,
  scenario: string,
) {
  const server = spawn(process.execPath, [join(repositoryRoot, "out/server/main.mjs")], {
    cwd: repositoryRoot,
    env: {
      ...process.env,
      ...planUsageEnvironment(paths),
      ...sharedScenario(scenario)?.environment?.({ ...paths, home: paths.cakeHome }),
      HOME: paths.cakeHome,
      CAKE_HOME: paths.cakeHome,
      PI_CODING_AGENT_DIR: join(paths.cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
      CAKE_SERVER_ENABLED: "true",
      CAKE_SERVER_BROWSER_ENABLED: "true",
      CAKE_SERVER_PORT: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  const exited = new Promise<void>((done) => server.once("exit", () => done()));
  server.stderr.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  const timeout = setTimeout(() => server.kill("SIGKILL"), 90_000);
  try {
    const origin = await new Promise<string>((done, fail) => {
      server.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        const match = /Cake browser chat at (http:\/\/127\.0\.0\.1:\d+\/)/.exec(output);
        if (match?.[1]) done(match[1]);
      });
      server.once("exit", () =>
        fail(new Error(`Browser backend exited before readiness: ${output}`)),
      );
      server.once("error", fail);
    });
    const browser =
      options.engine === "webkit"
        ? // An installed WebKit of another Playwright version, when this one's is missing.
          await webkit.launch({ executablePath: process.env.CAKE_VISUAL_WEBKIT })
        : await chromium.launch({
            channel: "chromium-headless-shell",
            // With the Mac's lid closed, its speakers never advance and stop the audio clock.
            args: ["--disable-audio-output"],
          });
    try {
      // Use a maintained phone profile, not a desktop UA with a narrow window.
      // Overridden dimensions are CSS-pixel layout probes, not a claim about a physical S22.
      const phone = options.width <= 620 || (options.width <= 1000 && options.height <= 500);
      const context = await browser.newContext({
        ...(options.ipad
          ? { hasTouch: true, isMobile: true }
          : phone && options.touch
            ? devices[
                `${options.engine === "webkit" ? "iPhone 15" : "Galaxy S24"}${options.width > options.height ? " landscape" : ""}`
              ]
            : {}),
        viewport: options.homeScreen
          ? homeScreenViewport(options)
          : { width: options.width, height: options.height },
        colorScheme: options.theme,
      });
      const page = await context.newPage();
      if (options.homeScreen) await simulateHomeScreen(page, options);
      const dictation =
        scenario === phoneDictationScenario.name
          ? await installPhoneDictation(page, options.state)
          : undefined;
      await page.goto(origin);
      if (dictation) await preparePhoneDictation(page, options.state, dictation);
      else if (sharedScenario(scenario))
        await sharedScenario(scenario)!.prepare(page, options.state);
      else await prepareBrowserVisual(page, scenario, options.state);
      return options.homeScreen
        ? await captureHomeScreen(page, options)
        : await page.screenshot({ animations: "disabled", type: "png", scale: "css" });
    } finally {
      await browser.close();
    }
  } finally {
    clearTimeout(timeout);
    if (server.exitCode === null && server.signalCode === null) server.kill("SIGTERM");
    await exited;
  }
}

async function buildBrowserApplication(repositoryRoot: string) {
  await runBuild(repositoryRoot, process.execPath, ["scripts/build-server.mjs"]);
  await runBuild(repositoryRoot, process.execPath, [
    "node_modules/vite/bin/vite.js",
    "build",
    "--config",
    "vite.browser.config.ts",
  ]);
}

function buildCompiledApplication(repositoryRoot: string) {
  return runBuild(
    repositoryRoot,
    process.platform === "win32" ? "pnpm.cmd" : "pnpm",
    ["exec", "electron-vite", "build", "--logLevel", "warn"],
    { ...process.env, CAKE_BUILD_MODE: process.env.CAKE_BUILD_MODE ?? "slim" },
  );
}

/** The build is the heavy part of a capture, so only this waits for a slot. */
async function runBuild(
  repositoryRoot: string,
  command: string,
  args: string[],
  env: NodeJS.ProcessEnv = process.env,
) {
  const code = await runValidationCommand(command, args, {
    cwd: repositoryRoot,
    env,
    lane: "captureBuild",
    label: "build for a screenshot",
  });
  if (code !== 0) throw new Error(`Cake build failed with exit code ${code}`);
}
