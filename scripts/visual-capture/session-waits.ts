import { readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, type Page } from "@playwright/test";
import { build } from "esbuild";
import { MIN_WORKSPACE_PANEL_WIDTH } from "../../src/renderer/lib/workspace-panel-geometry";
import { rendererFixturePlugin } from "../../tests/electron/fixtures/renderer-fixture-build";
import type { VisualCaptureScenario } from "./scenarios";

/**
 * A running merge batch takes everything that waits, so no seeded backend shows each status at
 * once. The real list and Stores therefore render here over made-up backend updates.
 */
export function createSessionWaitsScenario(base: VisualCaptureScenario): VisualCaptureScenario {
  let url = "";
  let view: Page;
  return {
    name: "session-waits",
    description: "What each delegated session waits for, in place of its last activity time",
    states: ["default", "narrow", "paused", "collapsed"],
    async seed(paths, theme) {
      const close = await base.seed(paths, theme);
      const script = join(paths.userData, "session-waits.js");
      await build({
        entryPoints: [join(import.meta.dirname, "session-waits-fixture.tsx")],
        outfile: script,
        bundle: true,
        platform: "browser",
        format: "esm",
        jsx: "automatic",
        target: "es2022",
        loader: { ".css": "empty", ".svg": "text", ".png": "dataurl" },
        plugins: [rendererFixturePlugin],
        define: { "process.env.NODE_ENV": '"production"', "import.meta.env.DEV": "false" },
      });
      const assets = resolve(import.meta.dirname, "../../out/renderer/assets");
      const css = (await readdir(assets)).find((name) => /^index-.*\.css$/.test(name))!;
      const file = join(paths.userData, "session-waits.html");
      await writeFile(
        file,
        `<!doctype html><link rel="stylesheet" href="${pathToFileURL(join(assets, css)).href}"><div id="root"></div><script type="module" src="./session-waits.js"></script>`,
      );
      url = `${pathToFileURL(file).href}?theme=${theme}`;
      return close;
    },
    async prepare(_page, state, application) {
      // The app's own window opens nothing but the app.
      const blank = "about:blank#session-waits";
      await application!.evaluate(async ({ BrowserWindow }, address) => {
        await new BrowserWindow({
          show: false,
          height: 800,
          webPreferences: { sandbox: true },
        }).loadURL(address);
      }, blank);
      const find = () => application!.windows().find((window) => window.url() === blank);
      await expect.poll(() => find() !== undefined).toBe(true);
      view = find()!;
      const width = state === "narrow" ? MIN_WORKSPACE_PANEL_WIDTH : 340;
      await view.goto(
        `${url}&width=${width}${state === "collapsed" || state === "paused" ? `&${state}` : ""}`,
      );
      const list = view.locator('[data-slot="session-waits"]');
      if (state === "collapsed")
        await expect(
          list.getByRole("button", { name: "Delegated" }).locator(".session-status"),
        ).toBeVisible();
      else {
        await expect(list.getByText("Waiting on you", { exact: true })).toHaveCount(2);
        const queued = state === "paused" ? "Queue paused" : "In merge queue";
        for (const status of [queued, "Queue stopped"])
          await expect(list.getByText(status, { exact: true }).first()).toBeInViewport({
            ratio: 1,
          });
        await expect(list.locator('[data-slot="merge-queue-indicator"]')).toHaveCount(3);
      }
      await view.waitForFunction(() => document.fonts.status === "loaded");
    },
    region: () => view.locator('[data-slot="session-waits"]'),
  };
}
