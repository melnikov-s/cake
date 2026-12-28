import { readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, type ElectronApplication, type Page } from "@playwright/test";
import { build } from "esbuild";
import { rendererFixturePlugin } from "../../tests/electron/fixtures/renderer-fixture-build";

/**
 * A page with real components and Stores over made-up backend updates, for a state that no seeded
 * backend can produce. `<name>-fixture.tsx` renders it. Returns its URL.
 */
export async function buildRendererFixture(name: string, directory: string, theme: string) {
  await build({
    entryPoints: [join(import.meta.dirname, `${name}-fixture.tsx`)],
    outfile: join(directory, `${name}.js`),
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
  const css = (await readdir(assets)).find((file) => /^index-.*\.css$/.test(file))!;
  const page = join(directory, `${name}.html`);
  await writeFile(
    page,
    `<!doctype html><link rel="stylesheet" href="${pathToFileURL(join(assets, css)).href}"><div id="root"></div><script type="module" src="./${name}.js"></script>`,
  );
  return `${pathToFileURL(page).href}?theme=${theme}`;
}

/** Opens the page in a hidden window of its own: the app's window opens nothing but the app. */
export async function openRendererFixture(
  application: ElectronApplication,
  url: string,
): Promise<Page> {
  const blank = "about:blank#renderer-fixture";
  await application.evaluate(async ({ BrowserWindow }, address) => {
    await new BrowserWindow({
      show: false,
      width: 1000,
      height: 800,
      webPreferences: { sandbox: true },
    }).loadURL(address);
  }, blank);
  const find = () => application.windows().find((window) => window.url() === blank);
  await expect.poll(() => find() !== undefined).toBe(true);
  const view = find()!;
  await view.goto(url);
  return view;
}
