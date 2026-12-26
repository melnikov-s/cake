import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import {
  defaultApplicationState,
  defaultProjectSettings,
} from "../../src/contracts/application/application-data.ts";
import { chooseNextNativeMenuItem } from "../../tests/electron/fixtures/native-menu.ts";
import {
  openProjectChat,
  openProjectSettings,
  openSettings,
} from "../../tests/electron/fixtures/workspace-navigation.ts";
import { windowState } from "../../tests/fixtures/window-state.ts";
import { dialogue, seedPermanentChat } from "../../tests/helpers/permanentChat.ts";
import type { VisualCaptureScenario } from "./scenarios.ts";

const shared = ["Design system", "Team calendar", "Status page"];
const own = ["Storefront preview", "Orders dashboard"];
const manyOwn = [
  ...own,
  "Release checklist",
  "Error reports",
  "API reference",
  "Customer feedback",
  "Analytics",
  "Staging",
  "Payment sandbox",
  "Search console",
  "Email templates",
];
const addButton = "Add to favorites or set as home page";

const pageHtml = (title: string) => `<!doctype html><html><head><title>${title}</title><style>
  :root { color-scheme: light dark; font: 15px/1.5 -apple-system, sans-serif; }
  body { margin: 0; background: light-dark(#eef4ff, #14213a); }
  main { max-width: 34rem; padding: 2.5rem; }
  li { padding: .6rem 0; border-bottom: 1px solid light-dark(#c8d6ee, #2f4166); }
  ul { list-style: none; padding: 0; }
</style></head><body><main><h1>${title}</h1><p>A page from the local test server.</p>
<ul><li>Summer collection</li><li>Gift cards</li><li>Delivery options</li></ul></main></body></html>`;

/** Capture with `--capture window`; a region screenshot omits the native page. */
export const browserFavoritesScenario: VisualCaptureScenario = {
  name: "browser-favorites",
  description: "Browser favorites bar, tooltips over a real native page, and home page settings",
  states: [
    "default",
    "tooltip",
    "add-tooltip",
    "added",
    "rename",
    "many",
    "many-open",
    "favorite-tooltip",
    "empty",
    "settings",
    "project-settings",
  ],
  async seed(paths, theme) {
    const server = createServer((request, response) => {
      response.setHeader("content-type", "text/html");
      response.end(pageHtml(decodeURIComponent((request.url ?? "/").slice(1)) || "Storefront"));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture server did not bind");
    const page = (name: string) => ({
      name,
      url: new URL(encodeURIComponent(name), `http://127.0.0.1:${address.port}/`).href,
    });
    const timestamp = new Date(0).toISOString();
    await Promise.all([
      mkdir(paths.userData, { recursive: true }),
      mkdir(paths.project, { recursive: true }),
      mkdir(join(paths.cakeHome, "state"), { recursive: true }),
    ]);
    await writeFile(
      join(paths.userData, "window-state.json"),
      windowState({ project: paths.project, theme }),
    );
    const project = (path: string, name: string, favorites: readonly string[]) => ({
      path,
      name,
      addedAt: timestamp,
      lastOpenedAt: timestamp,
      settings: {
        ...defaultProjectSettings(),
        browserDefaultUrl: page("Storefront preview").url,
        browserFavorites: favorites.map(page),
      },
    });
    const others = ["Atlas", "Orchard"].map((name) => join(paths.cakeHome, "..", name));
    await Promise.all(others.map((path) => mkdir(path, { recursive: true })));
    await writeFile(
      join(paths.cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 10,
        data: {
          ...defaultApplicationState(),
          browserHomeUrl: page("Team calendar").url,
          browserFavorites: shared.map(page),
          projects: [
            project(paths.project, "Shop", own),
            project(others[0]!, "Atlas", manyOwn),
            project(others[1]!, "Orchard", []),
          ],
        },
      }),
    );
    await seedPermanentChat(
      paths.cakeHome,
      dialogue(["Where are we with the storefront?", "The preview is running in the browser."]),
    );
    return async () => {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    };
  },
  async prepare(page, state, application) {
    if (!application) throw new Error("Browser favorites need isolated Electron");
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    if (state === "settings") {
      await openSettings(page);
      await page
        .getByLabel("Settings sections")
        .getByRole("button", { name: /^Browser\b/ })
        .click();
      await expect(page.getByRole("textbox", { name: "Home page", exact: true })).toBeVisible();
    } else if (state === "project-settings") {
      await openProjectSettings(application, page, /^Open Project Chat for Shop$/);
      await page.getByRole("textbox", { name: "Home page", exact: true }).scrollIntoViewIfNeeded();
    } else {
      await openProjectChat(page, state.startsWith("many") ? "Atlas" : "Shop");
      await button("Browser").click();
      const address = page.getByRole("textbox", { name: "Browser address" });
      await expect(address).toHaveValue(/Storefront%20preview$/, { timeout: 20_000 });
      if (state === "added") {
        await address.fill((await address.inputValue()).replace(/[^/]+$/, "Returns%20policy"));
        await address.press("Enter");
        await expect(address).toHaveValue(/Returns%20policy$/);
        await expect(button("Stop loading")).toHaveCount(0);
        await chooseNextNativeMenuItem(application, "Favorite for Shop");
        await button(addButton).click();
        await expect(button("Returns policy, Shop")).toBeVisible();
      }
      if (state === "rename") {
        await chooseNextNativeMenuItem(application, "Rename");
        await button("Orders dashboard, Shop").click({ button: "right" });
        await expect(page.getByRole("textbox", { name: /^Name for/ })).toBeFocused();
      }
      if (state === "many-open") {
        await page.getByRole("button", { name: /^Show \d+ more favorites$/ }).click();
        await expect(button("Email templates, Atlas")).toBeVisible();
      }
      if (state === "empty") {
        for (const [name, list] of [
          ...shared.map((name) => [name, "All projects"]),
          ...own.map((name) => [name, "Shop"]),
        ]) {
          await chooseNextNativeMenuItem(application, "Remove");
          await button(`${name}, ${list}`).click({ button: "right" });
          await expect(button(`${name}, ${list}`)).toHaveCount(0);
        }
      }
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
    const hovered = {
      tooltip: "Home",
      "add-tooltip": addButton,
      "favorite-tooltip": "Storefront preview, Shop",
    }[state];
    if (hovered) {
      await button(hovered).hover();
      await expect(page.getByRole("tooltip")).toBeVisible();
    }
  },
  region: (page) => page.locator("body"),
};
