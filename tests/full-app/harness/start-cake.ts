import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Effect, Layer, ManagedRuntime } from "effect";
import type { App } from "electron";
import { createRoot } from "react-dom/client";
import { onTestFinished } from "vitest";
import { type CakePaths, resolveCakePaths } from "../../../src/config/CakePaths";
import {
  type ApplicationState,
  defaultApplicationState,
} from "../../../src/contracts/application/application-data";
import { CakeRpc } from "../../../src/ipc/protocol/CakeRpc";
import { streamOperations } from "../../../src/ipc/protocol/stream-operations";
import { BootstrapLive } from "../../../src/main/BootstrapLive";
import { MainApplication } from "../../../src/main/MainApplication";
import { makeMainLive } from "../../../src/main/MainLive";
import { startDesktop } from "../../../src/renderer/bootstrap/start-desktop";
import {
  observeWindowErrors,
  problemReports,
} from "../../../src/renderer/diagnostics/problem-reports";
import { observeUserActions } from "../../../src/renderer/diagnostics/user-actions";
import { makeDiagnosticsLive } from "../../../src/services/diagnostics/DiagnosticsLive";
import { isLongOperation } from "../../../src/services/diagnostics/long-operations";
import { piAgentDirectory } from "../../../src/services/pi/PiPaths";
import {
  ApplicationStorage,
  makeApplicationStorageLive,
} from "../../../src/services/storage/ApplicationStorage";
import {
  fixtureDefaultPreset,
  startFixtureModelServer,
  writeFixtureModels,
} from "../../electron/fixtures/fixture-model";
import { app, BrowserWindow, resetSystem, system } from "./electron";
import { allowOnlyLoopback } from "./loopback-only";
import "../../../src/preload/preload";

export interface CakeData {
  /** Folders to create and add to Cake, by name. Defaults to one called `project`. */
  readonly projects?: readonly string[];
  /** False leaves Cake as a new user finds it: the model is available but not chosen. */
  readonly defaultModel?: boolean;
  /** Saved application state on top of the defaults and the projects. */
  readonly state?: (state: ApplicationState, folders: CakeFolders) => Partial<ApplicationState>;
  /** Writes other files before Cake starts, such as Pi settings, extensions or old sessions. */
  readonly files?: (folders: CakeFolders) => Promise<void>;
}

interface CakeFolders extends CakePaths {
  /** The path of a project from `CakeData.projects`. */
  readonly project: (name?: string) => string;
}

/**
 * What a program needs to run, and what Vitest keeps in the environment, such as
 * `import.meta.env`. Everything else of the developer's shell stays out, API keys above all.
 */
const inherited =
  /^(PATH|TMPDIR|LANG|LC_ALL|USER|LOGNAME|SHELL|TERM|CI|NODE_ENV|MODE|DEV|PROD|SSR|BASE_URL|VITEST.*|CAKE_(CLAUDE|ANTIGRAVITY)_EXECUTABLE)$/;

function isolateEnvironment(changes: Record<string, string>) {
  const original = { ...process.env };
  const replace = (next: NodeJS.ProcessEnv) => {
    for (const name of Object.keys(process.env)) if (!(name in next)) delete process.env[name];
    Object.assign(process.env, next);
  };
  replace({
    ...Object.fromEntries(Object.entries(original).filter(([name]) => inherited.test(name))),
    ...changes,
  });
  return () => replace(original);
}

/**
 * A user whose click waits until the control can take it. The plain click of user-event does
 * nothing on a disabled control or on one that Cake has since replaced.
 */
function patientUser() {
  const user = userEvent.setup();
  const { click } = user;
  return Object.assign(user, {
    async click(element: Element) {
      if (!element.isConnected) throw new Error("This control is gone. Find it again.");
      await waitFor(() => {
        if (element.matches(":disabled")) throw new Error("The control stays disabled");
        // The message list takes no clicks until it has placed its rows.
        if (getComputedStyle(element).pointerEvents === "none")
          throw new Error("The control takes no clicks");
      });
      await click(element);
    },
  });
}

let running = false;

/**
 * Starts Cake: its production main process, backend, RPC and window, in this process and in this
 * test's document. Only Electron, the model provider and the network are stand-ins. It has its
 * own folders and closes with the test.
 */
export async function startCake(data: CakeData = {}) {
  if (running) throw new Error("Cake is already running in this test. Use restart() instead.");
  running = true;
  const problems: unknown[] = [];
  const root = await realpath(await mkdtemp(join(tmpdir(), "cake-full-app-")));
  const cleanup: (() => unknown)[] = [
    () => (running = false),
    // React measures every render in development, and Node keeps all of it.
    () => performance.clearMeasures(),
    async () => {
      // Cake's copies of artifacts are read-only.
      await promisify(execFile)("chmod", ["-R", "u+w", root]);
      await rm(root, { recursive: true, force: true });
    },
  ];
  let close: (() => Promise<void>) | undefined;
  onTestFinished(async () => {
    const attempt = async (step: () => unknown) => {
      try {
        await step();
      } catch (error) {
        problems.push(error);
      }
    };
    await attempt(() => close?.());
    for (const step of cleanup.reverse()) await attempt(step);
    if (problems.length === 1) throw problems[0];
    if (problems.length) throw new AggregateError(problems, "Cake reported problems in this test");
  });

  const home = join(root, "cake");
  cleanup.push(
    isolateEnvironment({
      HOME: root,
      CAKE_HOME: home,
      CAKE_ELECTRON_SMOKE: "1",
      PI_CODING_AGENT_DIR: join(home, "pi"),
    }),
  );
  const network = allowOnlyLoopback();
  cleanup.push(network.restore);
  const model = await startFixtureModelServer();
  cleanup.push(model.close);

  const paths = resolveCakePaths({ piAgentDirectory: piAgentDirectory() });
  const names = data.projects ?? ["project"];
  const folders: CakeFolders = {
    ...paths,
    project: (name = names[0]) => {
      if (!name || !names.includes(name)) throw new Error(`This Cake has no project "${name}"`);
      return join(root, name);
    },
  };
  const storage = makeApplicationStorageLive(paths.state, paths.prompts).pipe(
    Layer.provide(BootstrapLive),
  );
  const inStorage = <A, E>(use: (service: ApplicationStorage["Service"]) => Effect.Effect<A, E>) =>
    Effect.runPromise(ApplicationStorage.pipe(Effect.flatMap(use), Effect.provide(storage)));

  await mkdir(paths.piSessions, { recursive: true });
  for (const name of names) await mkdir(folders.project(name));
  await writeFixtureModels(home, { baseUrl: model.baseUrl });
  const addedAt = new Date(0).toISOString();
  const state: ApplicationState = {
    ...defaultApplicationState(),
    projects: names.map((name) => ({
      path: folders.project(name),
      name,
      addedAt,
      lastOpenedAt: addedAt,
    })),
    ...(data.defaultModel === false
      ? null
      : { ...fixtureDefaultPreset(), modelPresets: [...fixtureDefaultPreset().modelPresets] }),
  };
  // Browser sharing serves this page. Tests connect to its RPC as a phone does.
  await mkdir(join(root, "browser", "assets"), { recursive: true });
  await writeFile(join(root, "browser", "index.html"), "<!doctype html><title>Cake</title>");
  // Any free port: the developer's own Cake can already share on the default one.
  await mkdir(join(root, "user-data"), { recursive: true });
  await writeFile(
    join(root, "user-data", "desktop-sharing.json"),
    JSON.stringify({ version: 1, preferences: { bind: "127.0.0.1", port: 0 }, fingerprint: null }),
  );
  await data.files?.(folders);
  await inStorage((service) => service.save({ ...state, ...data.state?.(state, folders) }));
  localStorage.clear();

  const open = async () => {
    const run = await openCake(paths, root, problems);
    close = async () => {
      close = undefined;
      await run.close();
    };
  };
  await open();

  return {
    user: patientUser(),
    folders,
    /** The model provider. It waits for the test to answer each turn. */
    model,
    /** The operating system: what Cake opened, copied and announced, and the user's answers. */
    system,
    /** Hosts Cake tried to reach outside this computer. */
    blockedHosts: network.blocked,
    /** What Cake would load at its next start. */
    savedState: () => inStorage((service) => service.load()).then(({ state }) => state),
    /** Quits Cake as the user does, then starts it again on the same files. */
    async restart(whileClosed?: () => Promise<void>) {
      await close?.();
      await whileClosed?.();
      await open();
    },
  };
}

export type RunningCake = Awaited<ReturnType<typeof startCake>>;

/** One run of the app, composed as src/main/main.ts and src/renderer/main.ts do it. */
async function openCake(paths: CakePaths, root: string, problems: unknown[]) {
  resetSystem();
  sessionStorage.clear();
  const closed = new AbortController();
  // The window can save its state only after it hears the main process on this channel.
  const connected = Promise.withResolvers<void>();
  system.onWindowMessage = (message) => {
    if (JSON.stringify(message).includes('"channel":"surfaces"')) connected.resolve();
  };
  system.loadPage = (window, query) => {
    if (BrowserWindow.all.size > 1 || Object.keys(query).length)
      throw new Error("The full-app harness shows one main window. Test others in Electron.");
    const container = document.createElement("div");
    container.id = "root";
    document.body.replaceChildren(container);
    const reactRoot = createRoot(container);
    const failed = (event: ErrorEvent) => problems.push(event.error ?? event.message);
    globalThis.addEventListener("error", failed);
    const stopObserving = [
      observeUserActions(globalThis.window),
      observeWindowErrors(globalThis.window, problemReports),
      () => globalThis.removeEventListener("error", failed),
    ];
    window.once("closed", () => {
      globalThis.dispatchEvent(new Event("pagehide"));
      for (const stop of stopObserving) stop();
      container.remove();
      closed.abort();
    });
    startDesktop(globalThis.window.cake!, reactRoot, "app").catch(connected.reject);
  };

  const runtime = ManagedRuntime.make(
    makeMainLive({
      // SAFETY: the stand-in has every member that Cake calls; the others throw when used.
      application: app as unknown as App,
      paths,
      userData: join(root, "user-data"),
      browserAssetsDirectory: join(root, "browser"),
      homeDirectory: root,
      dictationHelperPath: join(root, "native", "cake-dictation"),
      // As on a Mac with macOS 15, so that the speech settings are the same on every computer.
      speechEngine: "phonon",
      cakeIconPath: "src/assets/cake.png",
      annotationMenuIconPath: "src/assets/menu-annotation.png",
      chatMenuIconPath: "src/assets/menu-chat.png",
    }).pipe(
      Layer.provideMerge(
        makeDiagnosticsLive(paths.logs, "desktop", {
          isLong: isLongOperation(streamOperations(CakeRpc)),
        }).pipe(Layer.provide(BootstrapLive)),
      ),
    ),
  );
  const program = runtime.runPromise(MainApplication({ application: app as unknown as App }));
  program.catch(connected.reject);
  const close = async () => {
    system.answer = ({ message, detail }) => {
      problems.push(new Error(`Cake would not quit: ${message} ${detail ?? ""}`));
      return 1;
    };
    try {
      app.quit();
      await program;
    } finally {
      await runtime.dispose();
      resetSystem();
    }
  };
  try {
    await connected.promise;
    await screen.findByRole("combobox", { name: /^Message(?: |$)/ });
  } catch (error) {
    await close().catch((failure: unknown) => problems.push(failure));
    throw error;
  }
  return { close };
}
