import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  expect,
  test as base,
  type ElectronApplication,
  type Locator,
  type Page,
} from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import {
  defaultApplicationState,
  defaultProjectSettings,
} from "../../src/contracts/application/application-data";
import type { BrowserFavorite } from "../../src/contracts/browser/browser-preferences";
import { chooseNextNativeMenuItem, chosenNativeMenuLabels } from "./fixtures/native-menu";
import { openCakeChat, openProjectChat } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");

interface Saved {
  readonly homeUrl?: string;
  readonly favorites?: readonly BrowserFavorite[];
  readonly projectFavorites?: readonly BrowserFavorite[];
}

interface Cake {
  readonly origin: string;
  readonly stateFile: string;
  seed(saved: Saved): Promise<void>;
  launch(): Promise<{ application: ElectronApplication; page: Page }>;
}

const test = base.extend<{ cake: Cake }>({
  cake: async ({ browserName: _ }, use) => {
    const server = createServer((request, response) => {
      const name = (request.url ?? "/").slice(1) || "start";
      response.setHeader("content-type", "text/html");
      response.end(`<!doctype html><title>${name} page</title><h1>${name}</h1>`);
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture server did not bind");
    const root = await mkdtemp(join(tmpdir(), "cake-browser-favorites-"));
    const project = join(root, "project");
    const cakeHome = join(root, "cake-home");
    const stateFile = join(cakeHome, "state", "application.json");
    await mkdir(project, { recursive: true });
    await mkdir(join(cakeHome, "state"), { recursive: true });
    let running: ElectronApplication | undefined;
    try {
      await use({
        origin: `http://127.0.0.1:${address.port}`,
        stateFile,
        seed: ({ homeUrl = "", favorites = [], projectFavorites = [] }) =>
          writeFile(
            stateFile,
            JSON.stringify({
              version: 10,
              data: {
                ...defaultApplicationState(),
                browserHomeUrl: homeUrl,
                browserFavorites: favorites,
                projects: [
                  {
                    path: project,
                    name: "project",
                    addedAt: new Date(0).toISOString(),
                    lastOpenedAt: new Date(0).toISOString(),
                    settings: { ...defaultProjectSettings(), browserFavorites: projectFavorites },
                  },
                ],
              },
            }),
          ),
        async launch() {
          await running?.close();
          running = await electron.launch({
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
          return { application: running, page: await running.firstWindow() };
        },
      });
    } finally {
      await running?.close().catch(() => undefined);
      server.closeAllConnections();
      server.close();
      await rm(root, { recursive: true, force: true });
    }
  },
});

/** The visible native page: its address and where macOS paints it over the window. */
const nativePage = (application: ElectronApplication) =>
  application.evaluate(({ BrowserWindow, WebContentsView }) => {
    const window = BrowserWindow.getAllWindows()[0]!;
    const view = window.contentView.children.find(
      (child): child is Electron.WebContentsView =>
        child instanceof WebContentsView &&
        child.webContents !== window.webContents &&
        child.getVisible(),
    );
    return view && { url: view.webContents.getURL(), ...view.getBounds() };
  });

const expectPage = (application: ElectronApplication, url: string) =>
  expect.poll(async () => (await nativePage(application))?.url, { timeout: 20_000 }).toBe(url);

const openBrowser = (page: Page) =>
  page.getByRole("button", { name: "Browser", exact: true }).click();

/** The tooltip must be next to its control and clear of the native page, which paints over it. */
async function expectTooltipVisible(application: ElectronApplication, page: Page, target: Locator) {
  await page.mouse.move(1, 1);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await target.hover();
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toBeVisible();
  const [bubble, control, native] = await Promise.all([
    tooltip.boundingBox(),
    target.boundingBox(),
    nativePage(application),
  ]);
  expect(bubble!.y).toBeGreaterThanOrEqual(0);
  expect(bubble!.y + bubble!.height).toBeLessThanOrEqual(native!.y);
  const gap = control!.y - (bubble!.y + bubble!.height);
  expect(gap).toBeGreaterThan(4);
  expect(gap).toBeLessThan(8);
}

test("Home and favorites open their pages, and are saved for all projects or one", async ({
  cake,
}) => {
  test.setTimeout(120_000);
  const { origin } = cake;
  await cake.seed({
    homeUrl: `${origin}/shared`,
    favorites: [{ name: "Docs", url: `${origin}/docs` }],
  });
  let { application, page } = await cake.launch();
  const favorite = (name: string) => page.getByRole("button", { name, exact: true });
  const address = () => page.getByRole("textbox", { name: "Browser address" });
  const star = () =>
    page.getByRole("button", { name: "Add to favorites or set as home page", exact: true });

  await openProjectChat(page, "project");
  await openBrowser(page);
  await expectPage(application, `${origin}/shared`);

  await favorite("Docs, All projects").click();
  await expectPage(application, `${origin}/docs`);

  await address().fill(`${origin}/board`);
  await address().press("Enter");
  await expectPage(application, `${origin}/board`);
  await expect(address()).toHaveValue(`${origin}/board`);
  await chooseNextNativeMenuItem(application, "Favorite for project");
  await star().click();
  await expect(favorite("board page, project")).toBeVisible();
  expect(await chosenNativeMenuLabels(application)).toEqual([
    "Favorite for All Projects",
    "Favorite for project",
    "",
    "Home Page for All Projects",
    "Home Page for project",
  ]);

  await chooseNextNativeMenuItem(application, "Home Page for project");
  await page.getByRole("button", { name: "Home", exact: true }).click({ button: "right" });
  await expect
    .poll(async () => JSON.parse(await readFile(cake.stateFile, "utf8")).data.projects[0].settings)
    .toMatchObject({ browserDefaultUrl: `${origin}/board` });
  await favorite("Docs, All projects").click();
  await expectPage(application, `${origin}/docs`);
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await expectPage(application, `${origin}/board`);

  await chooseNextNativeMenuItem(application, "Rename");
  await favorite("board page, project").click({ button: "right" });
  const name = page.getByRole("textbox", { name: "Name for board page" });
  await expect(name).toBeFocused();
  await name.fill("Board");
  await name.press("Enter");
  await chooseNextNativeMenuItem(application, "Move to All Projects");
  await favorite("Board, project").click({ button: "right" });
  await expect(favorite("Board, All projects")).toBeVisible();
  await chooseNextNativeMenuItem(application, "Move to project");
  await favorite("Docs, All projects").click({ button: "right" });
  await expect(favorite("Docs, project")).toBeVisible();

  for (const control of [
    "Back",
    "Reload",
    "Home",
    "Add to favorites or set as home page",
    "Select an element",
    "Close browser page",
    "Board, All projects",
    "Docs, project",
  ])
    await expectTooltipVisible(application, page, favorite(control));

  ({ application, page } = await cake.launch());
  await openCakeChat(page);
  await openBrowser(page);
  await expectPage(application, `${origin}/shared`);
  await expect(favorite("Board, All projects")).toBeVisible();
  await expect(favorite("Docs, project")).toHaveCount(0);
  await page.getByRole("button", { name: "Main", exact: true }).click();
  await openProjectChat(page, "project");
  await openBrowser(page);
  await expectPage(application, `${origin}/board`);
  await expect(favorite("Board, All projects")).toBeVisible();
  await expect(favorite("Docs, project")).toBeVisible();
});

test("many favorites stay in one row of a narrow panel and open above the page", async ({
  cake,
}) => {
  test.setTimeout(90_000);
  const { origin } = cake;
  const favorites = (count: number, label: string) =>
    Array.from({ length: count }, (_, index) => ({
      name: `${label} dashboard ${index + 1}`,
      url: `${origin}/${label}-${index + 1}`,
    }));
  await cake.seed({
    homeUrl: `${origin}/shared`,
    favorites: favorites(12, "team"),
    projectFavorites: favorites(12, "app"),
  });
  const { application, page } = await cake.launch();
  await application.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0]!.setContentSize(960, 720),
  );
  await openProjectChat(page, "project");
  await openBrowser(page);
  await expectPage(application, `${origin}/shared`);

  const bar = page.getByRole("list", { name: "Favorites", exact: true });
  const more = page.getByRole("button", { name: /^Show \d+ more favorites$/ });
  await expect(more).toBeVisible();
  const collapsed = (await nativePage(application))!;
  expect((await bar.boundingBox())!.height).toBe(24);
  for (const control of [page.getByRole("button", { name: "Close browser page" }), more]) {
    const box = (await control.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(collapsed.x + collapsed.width);
  }
  await expectTooltipVisible(application, page, more);

  await more.click();
  await expect
    .poll(async () => (await nativePage(application))!.y - collapsed.y)
    .toBeGreaterThanOrEqual(48);
  const last = page.getByRole("button", { name: "app dashboard 12, project", exact: true });
  await last.scrollIntoViewIfNeeded();
  await expectTooltipVisible(application, page, last);
  await last.click();
  await expectPage(application, `${origin}/app-12`);
  await expect.poll(async () => (await nativePage(application))!.y).toBe(collapsed.y);
});
