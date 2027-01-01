import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test as base, type ElectronApplication, type Page } from "@playwright/test";
import { closeWithDetails } from "../../../scripts/electron-failure-details.mjs";
import { _electron as electron } from "../../../scripts/queued-electron.mjs";

const repository = resolve(import.meta.dirname, "../../..");
/** The process grows by about 20 MB with each profile it opens. */
const profilesPerProcess = 30;

type LaunchOptions = NonNullable<Parameters<typeof electron.launch>[0]>;

interface ProfileSmokeHooks {
  cakeSmokeCloseProfile(): Promise<void>;
  cakeSmokeOpenProfile(environment: Record<string, string>): void;
}

/**
 * One Electron process for all tests of a Playwright worker. `launch` takes what
 * `electron.launch` takes. After the first call it starts a new Cake in the running process:
 * new backend, windows and state on the directories named in `env`. Closing the application
 * shuts Cake down completely and keeps the process.
 *
 * What stays is the process: anything a test patched through `application.evaluate`, listeners
 * and routes it added to `application`, and Chromium partitions other than the default one.
 * A test that does this, or checks launching or quitting, launches its own application.
 */
export class SharedCake {
  private running:
    | { application: ElectronApplication; quit: () => Promise<void>; args: string; opened: number }
    | undefined;
  private open = false;
  private cakeHome: string | undefined;

  async launch(options: LaunchOptions): Promise<ElectronApplication> {
    if (this.open) throw new Error("Close the shared Cake before opening it again.");
    const args = JSON.stringify(options.args ?? []);
    if (this.running?.args !== args || this.running.opened >= profilesPerProcess) await this.quit();
    this.cakeHome = options.env?.CAKE_HOME;
    if (this.running) {
      const environment = Object.fromEntries(
        Object.entries(options.env ?? {}).filter(
          (entry): entry is [string, string] =>
            entry[1] !== undefined && entry[1] !== process.env[entry[0]],
        ),
      );
      const { application } = this.running;
      this.running.opened++;
      await base.step("Open Cake in the shared process", () =>
        application.evaluate((_electron, environment) => {
          (globalThis as unknown as ProfileSmokeHooks).cakeSmokeOpenProfile(environment);
        }, environment),
      );
      this.open = true;
      return application;
    }
    const application = await electron.launch(options);
    const quit = application.close.bind(application);
    this.running = { application, quit, args, opened: 1 };
    this.open = true;
    application.close = () => this.close();
    return application;
  }

  /** Repeated closes do nothing, like those of an application of its own. */
  private async close() {
    if (!this.open || !this.running) return;
    this.open = false;
    const { application } = this.running;
    try {
      await base.step("Close Cake in the shared process", () =>
        closeWithDetails(application, this.cakeHome, () =>
          application.evaluate(() =>
            (globalThis as unknown as ProfileSmokeHooks).cakeSmokeCloseProfile(),
          ),
        ),
      );
    } catch (error) {
      // Cake could not shut down cleanly. Never reuse that process.
      await this.quit();
      throw error;
    }
  }

  async quit() {
    const running = this.running;
    this.running = undefined;
    this.open = false;
    await running?.quit();
  }
}

interface CakePaths {
  readonly root: string;
  readonly cakeHome: string;
  readonly project: string;
  readonly userData: string;
}

export interface OpenedCake {
  readonly application: ElectronApplication;
  readonly page: Page;
  readonly paths: CakePaths;
}

interface OpenCakeOptions {
  /** Writes the profile Cake starts with. May return what to undo after Cake has closed. */
  readonly seed: (paths: CakePaths) => Promise<void | (() => Promise<void>)>;
  readonly args?: readonly string[];
  readonly environment?: (paths: CakePaths) => NodeJS.ProcessEnv;
}

/**
 * `openCake` opens the worker's shared Cake on a new temporary profile. After the test it closes
 * Cake and removes the profile.
 */
export const test = base.extend<
  { openCake: (options: OpenCakeOptions) => Promise<OpenedCake> },
  { sharedCake: SharedCake }
>({
  sharedCake: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const cake = new SharedCake();
      await use(cake);
      await cake.quit();
    },
    { scope: "worker" },
  ],
  openCake: async ({ sharedCake }, use) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "cake-shared-")));
    const paths = {
      root,
      cakeHome: join(root, "cake-home"),
      project: join(root, "project"),
      userData: join(root, "user-data"),
    };
    let application: ElectronApplication | undefined;
    let cleanup: (() => Promise<void>) | undefined;
    try {
      await use(async ({ seed, args = [], environment }) => {
        await Promise.all(
          [join(paths.cakeHome, "state"), paths.project, paths.userData].map((path) =>
            mkdir(path, { recursive: true }),
          ),
        );
        cleanup = (await seed(paths)) ?? undefined;
        application = await sharedCake.launch({
          args: [...args, repository],
          cwd: repository,
          env: {
            ...process.env,
            ...environment?.(paths),
            CAKE_ELECTRON_USER_DATA: paths.userData,
            CAKE_HOME: paths.cakeHome,
            PI_CODING_AGENT_DIR: join(paths.cakeHome, "pi"),
            PI_CODING_AGENT_SESSION_DIR: "",
          },
        });
        return { application, page: await application.firstWindow(), paths };
      });
    } finally {
      try {
        await application?.close();
      } finally {
        await cleanup?.();
        await rm(root, { recursive: true, force: true });
      }
    }
  },
});
export { expect } from "@playwright/test";
