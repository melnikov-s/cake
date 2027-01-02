import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";
import { expect, test, type Locator } from "@playwright/test";
import { contrastRatio } from "../../src/utils/vscode-theme";
import { openBackgroundWork } from "./fixtures/background-work";
import { rendererFixturePlugin } from "./fixtures/renderer-fixture-build";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import type { InsetFixtureControls } from "./inset-composer-fixture";

const repository = resolve(import.meta.dirname, "../..");
const output = join(repository, ".visual-captures/inset-composer");
async function launchInsetFixture(scenario = "") {
  const directory = await mkdtemp(join(tmpdir(), "cake-inset-composer-"));
  await build({
    entryPoints: [join(import.meta.dirname, "inset-composer-fixture.tsx")],
    outfile: join(directory, "fixture.js"),
    bundle: true,
    platform: "browser",
    format: "esm",
    jsx: "automatic",
    target: "es2022",
    loader: { ".css": "empty", ".svg": "text", ".png": "dataurl" },
    plugins: [rendererFixturePlugin],
    define: { "process.env.NODE_ENV": '"production"', "import.meta.env.DEV": "false" },
  });
  const assets = join(repository, "out/renderer/assets");
  const css = (await readdir(assets)).find(
    (name) => name.startsWith("index-") && name.endsWith(".css"),
  )!;
  const cssUrl = pathToFileURL(join(assets, css)).href;
  const html = join(directory, "fixture.html");
  await writeFile(
    html,
    `<!doctype html><html data-theme="light"><head><link rel="stylesheet" href="${cssUrl}"></head><body><div id="root" style="height:760px;width:820px;margin:auto;position:relative"></div><script type="module" src="./fixture.js"></script></body></html>`,
  );
  const app = await electron.launch({
    args: [repository],
    cwd: repository,
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_ELECTRON_USER_DATA: join(directory, "user-data"),
      CAKE_HOME: join(directory, "cake"),
      PI_CODING_AGENT_DIR: join(directory, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  try {
    await app.firstWindow();
    const errors: string[] = [];
    await app.evaluate(async ({ BrowserWindow }) => {
      const window = new BrowserWindow({
        show: false,
        width: 1100,
        height: 850,
        webPreferences: { sandbox: true },
      });
      await window.loadURL("about:blank#cake-inset-fixture");
    });
    const fixtureUrl = "about:blank#cake-inset-fixture";
    await expect.poll(() => app.windows().some((page) => page.url() === fixtureUrl)).toBe(true);
    const page = app.windows().find((page) => page.url() === fixtureUrl)!;
    page.on("pageerror", (error) => errors.push(error.stack ?? error.message));
    await page.goto(pathToFileURL(html).href + scenario);
    return { app, page, errors, close };
  } catch (error) {
    await close();
    throw error;
  }

  async function close() {
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
}

/** Where each part of the next to-do's bar is, and how far its text goes. */
const measureBar = (bar: Locator) =>
  bar.evaluate((element) => {
    const center = (node: Element) => {
      const { top, height } = node.getBoundingClientRect();
      return top + height / 2;
    };
    const form = element.closest(".workbench-composer")!.querySelector("form")!;
    const parts = [
      ...element.querySelectorAll(
        'button, [data-slot="next-todo-label"], [data-slot="next-todo-text"]',
      ),
    ].filter((node) => !node.closest('[role="region"]') && node.getClientRects().length > 0);
    const middle = center(element);
    return {
      parts: parts.length,
      offCenter: Math.max(...parts.map((node) => Math.abs(center(node) - middle))),
      fits: parts.every((node) => node.getBoundingClientRect().right <= innerWidth),
      gap: form.getBoundingClientRect().top - element.getBoundingClientRect().bottom,
    };
  });

test("the next to-do is on one center line, and it and the activity button open one list at a time", async () => {
  test.setTimeout(90_000);
  await mkdir(output, { recursive: true });
  const { app, page, errors, close } = await launchInsetFixture();
  try {
    const bar = page.getByRole("group", { name: "Next to-do" });
    const activity = page.getByRole("button", { name: /^\d+ working/ });
    const attention = page.getByRole("button", { name: /^1 of \d+ to-dos that need you$/ });
    const activityPanel = page.getByRole("region", { name: "Background activity" });
    const attentionPanel = page.getByRole("region", { name: "Needs you" });
    const composer = page.getByRole("combobox");
    await expect(activity, errors.join("\n")).toHaveAttribute("aria-label", "3 working");
    await expect(attention).toHaveAttribute("aria-label", "1 of 2 to-dos that need you");
    await composer.fill("Keep this unsent draft");
    for (const theme of ["light", "dark"] as const) {
      for (const width of [820, 360, 260]) {
        await page.evaluate(
          ({ theme, width }) => {
            document.documentElement.dataset.theme = theme;
            document.getElementById("root")!.style.width = `${width}px`;
          },
          { theme, width },
        );
        await page.waitForFunction(() => document.fonts.status === "loaded");
        const metrics = await measureBar(bar);
        // The label, the text, the to-do itself, its list, Later and, with enough room, X.
        expect(metrics).toMatchObject({ parts: width === 820 ? 6 : 5, fits: true });
        expect(metrics.offCenter, `${theme} ${width}`).toBeLessThan(0.5);
        expect(metrics.gap).toBeGreaterThan(0);
        await page
          .locator("#root")
          .screenshot({ path: join(output, `${theme}-${width}-collapsed.png`) });

        await attention.focus();
        await attention.press("Enter");
        await expect(attentionPanel).toBeInViewport({ ratio: 1 });
        await composer.focus();
        await composer.press("Escape");
        await expect(composer).toBeFocused();
        await expect(attentionPanel).toBeVisible();
        await page
          .locator("#root")
          .screenshot({ path: join(output, `${theme}-${width}-attention.png`) });
        // The list covers the transcript and moves nothing.
        expect(await measureBar(bar)).toEqual(metrics);
        await activity.click();
        await expect(attentionPanel).toHaveCount(0);
        // This one opens above the pill, over the transcript too.
        await expect(activityPanel).toBeInViewport({ ratio: 1 });
        await page
          .locator("#root")
          .screenshot({ path: join(output, `${theme}-${width}-activity.png`) });
        await activityPanel.getByRole("button").first().press("Escape");
        await expect(activity).toBeFocused();
        await expect(activityPanel).toHaveCount(0);
      }
    }
    const update = async (activity: number, attention: number) =>
      page.evaluate(
        ({ activity, attention }) => {
          (window as Window & { insetFixture: InsetFixtureControls }).insetFixture.update(
            activity,
            attention,
          );
        },
        { activity, attention },
      );
    await composer.focus();
    await page.locator("#root").evaluate((root) => {
      root.style.width = "820px";
    });
    await attention.click();
    await composer.focus();
    await update(5, 12);
    await expect(activity).toHaveAttribute("aria-label", "5 working");
    await expect(attention).toHaveAttribute("aria-label", "1 of 12 to-dos that need you");
    await expect(composer).toBeFocused();
    await attentionPanel.evaluate((panel) => {
      panel.scrollTop = 0;
    });
    await attentionPanel.hover();
    await page.mouse.wheel(0, 600);
    await expect
      .poll(() => attentionPanel.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    // Nothing is left of either one without a reason to show it.
    await update(0, 0);
    await expect(activity).toHaveCount(0);
    await expect(bar).toHaveCount(0);
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue("Keep this unsent draft");
    expect(
      await page.evaluate(
        () => (window as Window & { insetFixture: InsetFixtureControls }).insetFixture.calls,
      ),
    ).toEqual([]);
    expect(errors).toEqual([]);
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((window) => !window.isVisible()),
      ),
    ).toBe(true);
  } finally {
    await close();
  }
});

// Probe full-coverage ink and the surface at the same pixel. Chromium paints both samples,
// so translucent fills, backdrop filters and ancestor opacity are included in the result.
async function renderedContrast(target: Locator) {
  const selector = "[data-contrast-probe]";
  const hideInk = `${selector} { -webkit-text-fill-color: transparent !important; }
    svg${selector} * { stroke: transparent !important; }`;
  await target.evaluate((node) => node.setAttribute("data-contrast-probe", ""));
  try {
    const surface = await target.screenshot({ style: hideInk, animations: "disabled" });
    const ink = await target.screenshot({
      animations: "disabled",
      style: `${hideInk} ${selector} { background-image: linear-gradient(currentColor, currentColor) !important; }`,
    });
    const [fg, bg] = await target.page().evaluate(
      async (pngs) => {
        return Promise.all(
          pngs.map(async (png) => {
            const bitmap = await createImageBitmap(
              new Blob([Uint8Array.from(atob(png), (byte) => byte.charCodeAt(0))], {
                type: "image/png",
              }),
            );
            const ctx = new OffscreenCanvas(1, 1).getContext("2d")!;
            ctx.drawImage(bitmap, -Math.floor(bitmap.width / 2), -Math.floor(bitmap.height / 2));
            const channels = ctx.getImageData(0, 0, 1, 1).data.slice(0, 3);
            bitmap.close();
            return `#${Array.from(channels, (value) => value.toString(16).padStart(2, "0")).join("")}`;
          }),
        );
      },
      [ink.toString("base64"), surface.toString("base64")],
    );
    return contrastRatio(fg!, bg!);
  } finally {
    await target.evaluate((node) => node.removeAttribute("data-contrast-probe"));
  }
}

test("warning contrast in the transcript and composer", async () => {
  test.setTimeout(90_000);
  const { page, close } = await launchInsetFixture("?warning-contrast");
  try {
    await page.locator("#root").evaluate((root) => {
      root.style.minHeight = "0";
      root.style.height = "560px";
    });
    const attention = page.getByRole("button", { name: /^Open attention:/ });
    const blocked = page.getByText("Merge blocked", { exact: true });
    const pending = page.locator('[data-pending-incoming="true"]');
    const label = attention.getByText("Needs you", { exact: true });
    await openBackgroundWork(page);
    await expect(blocked).toHaveCount(2);
    // The composer covers the opened row until the reader scrolls, and the row is still growing.
    await expect(async () => {
      await page
        .locator(".transcript")
        .evaluate((transcript) => transcript.scrollTo(0, transcript.scrollHeight));
      const covered = await blocked.first().evaluate(async (label) => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const { left, top, width, height } = label.getBoundingClientRect();
        const hit = document.elementFromPoint(left + width / 2, top + height / 2);
        return !hit || !(label.contains(hit) || hit.contains(label));
      });
      expect(covered).toBe(false);
    }).toPass({ timeout: 10_000 });
    await expect(pending.getByText("Merge blocked")).toBeVisible();
    await expect(label).toBeVisible();
    await page.mouse.move(1, 1);
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await mkdir(output, { recursive: true });
    for (const [mode, imported] of [
      ["light", false],
      ["dark", false],
      ["light", true],
      ["dark", true],
    ] as const) {
      await page.evaluate(
        ([mode, imported]) =>
          (window as Window & { insetFixture: InsetFixtureControls }).insetFixture.theme(
            mode,
            imported,
          ),
        [mode, imported] as const,
      );
      const theme = `${imported ? "custom-" : ""}${mode}`;
      await page.locator("#root").screenshot({
        path: join(output, `warning-${theme}.png`),
        animations: "disabled",
      });
      const samples = {
        settled: await renderedContrast(blocked.first()),
        pending: await renderedContrast(pending.getByText("Merge blocked")),
        pendingDetail: await renderedContrast(pending.getByText(/The landing target/)),
      };
      console.log(`${theme} transcript contrast: ${JSON.stringify(samples)}`);
      for (const [name, ratio] of Object.entries(samples))
        expect(ratio, `${theme} ${name}`).toBeGreaterThanOrEqual(4.5);

      for (const state of ["resting", "hovered", "focused"]) {
        if (state === "hovered") await attention.hover();
        if (state === "focused") {
          await page.mouse.move(1, 1);
          await attention.focus();
        }
        const labelRatio = await renderedContrast(label);
        console.log(`${theme} ${state}: label ${labelRatio.toFixed(2)}`);
        expect(labelRatio, `${theme} ${state} label`).toBeGreaterThanOrEqual(4.5);
      }
      await attention.blur();
    }
  } finally {
    await close();
  }
});
