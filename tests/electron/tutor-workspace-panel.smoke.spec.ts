import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { CAKE_TITLE_BAR_HEIGHT } from "../../src/services/electron/Electron";
import { tutorPdfFixture } from "../fixtures/tutor-pdf";
import { windowState } from "../fixtures/window-state";

const repositoryRoot = resolve(import.meta.dirname, "../..");

test("Tutor uses the regular Workspace geometry and toggle, with study tabs only", async ({}, info) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), "cake-tutor-workspace-panel-"));
  const cakeHome = join(root, "cake-home");
  const userData = join(root, "user-data");
  const project = join(root, "project");
  const pdfPath = join(root, "fractions.pdf");
  await Promise.all([
    mkdir(project),
    mkdir(userData),
    mkdir(join(cakeHome, "state"), { recursive: true }),
  ]);
  const timestamp = new Date(0).toISOString();
  await Promise.all([
    writeFile(join(userData, "window-state.json"), windowState({ project, theme: "light" })),
    writeFile(
      join(cakeHome, "state", "application.json"),
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          { path: project, name: "Workspace fixture", addedAt: timestamp, lastOpenedAt: timestamp },
        ],
      }),
    ),
    writeFile(
      pdfPath,
      tutorPdfFixture({
        title: "Fraction Foundations",
        pageOne: 1,
        pages: [
          [
            "Unit fractions",
            "A unit fraction has numerator one and describes one equal part of the whole.",
          ],
          [
            "Equivalent fractions",
            "Multiplying numerator and denominator by the same factor preserves the value.",
          ],
        ],
        bookmarks: [
          { title: "Unit fractions", page: 1 },
          { title: "Equivalent fractions", page: 2 },
        ],
      }),
    ),
  ]);
  const app = await electron.launch({
    ...(process.env.CAKE_BOOK_PACKAGED_EXECUTABLE
      ? { executablePath: process.env.CAKE_BOOK_PACKAGED_EXECUTABLE, args: [] }
      : { args: [repositoryRoot] }),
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
  try {
    const page = await app.firstWindow();
    const setWidth = async (width: number) => {
      await app.evaluate(({ BrowserWindow }, width) => {
        BrowserWindow.getAllWindows()[0]!.setContentSize(width, 900);
      }, width);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
    };
    await setWidth(1440);
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, pdfPath);
    const projectChat = page.getByRole("button", {
      name: "Open Project Chat for Workspace fixture",
      exact: true,
    });
    const rail = page.getByRole("navigation", { name: "Projects and global utilities" });
    const moveOffRail = async () => {
      await page.mouse.move(580, 420);
      await expect(rail).toHaveAttribute("data-expanded", "false");
    };
    const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
    const header = page.locator('[data-slot="shell-header"] > [data-slot="workspace-header"]');
    const close = page.getByRole("button", { name: "Close Workspace", exact: true });
    const open = page.getByRole("button", { name: "Open Workspace", exact: true });
    const handle = page.getByRole("separator", { name: "Resize Workspace", exact: true });
    const strip = workspace.locator('[data-slot="workspace-tab-strip"]');
    const tutorTabs = workspace.getByRole("group", { name: "Tutor content" });
    const button = (label: string) => tutorTabs.getByRole("button", { name: label, exact: true });
    const scroll = workspace.locator('[data-slot="workspace-source-list"]');
    const geometry = async () => ({
      titlebar: await header.boundingBox(),
      pane: await workspace.locator('[data-slot="workspace-navigator-surface"]').boundingBox(),
      tabs: await strip.boundingBox(),
      toggle: await close.boundingBox(),
      divider: await handle.boundingBox(),
      listInset: await scroll.evaluate((node) => getComputedStyle(node).paddingLeft),
    });
    const capture = (name: string) =>
      page.screenshot({ path: info.outputPath(`${name}.png`), animations: "disabled" });

    await projectChat.click();
    await moveOffRail();
    await workspace.getByRole("button", { name: /^Sessions/ }).click();
    await expect(workspace.getByRole("searchbox", { name: "Search sessions" })).toBeVisible();
    await expect.poll(() => page.locator("html").getAttribute("data-theme")).toBe("light");
    const regular = await geometry();
    expect(regular.titlebar?.height).toBe(CAKE_TITLE_BAR_HEIGHT + 1);
    expect(regular.pane?.y).toBe(CAKE_TITLE_BAR_HEIGHT + 1);
    expect(regular.divider?.y).toBe(CAKE_TITLE_BAR_HEIGHT + 1);
    await capture("regular-workspace-sessions-light-1440");

    await page.getByRole("button", { name: "Open Tutor", exact: true }).click();
    await moveOffRail();
    const addTopic = workspace.getByRole("button", { name: "New Socratic Topic" });
    await addTopic.click();
    await workspace.getByRole("textbox", { name: "Topic name" }).fill("Linear Algebra");
    await workspace.getByRole("button", { name: "Create topic", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Linear Algebra", exact: true })).toBeVisible();
    await expect(tutorTabs.getByRole("button")).toHaveCount(3);
    await expect(button("Skill Map")).toBeVisible();
    await expect(button("Mind Map")).toBeVisible();
    await button("Library").click();
    await expect(button("Library")).toHaveAttribute("aria-pressed", "true");
    await expect(header.getByRole("button")).toHaveCount(0);
    const topControls = page.locator('[data-slot="shell-workspace-controls"]');
    await expect(topControls.getByRole("button")).toHaveCount(1);
    await expect(topControls.locator('[data-slot="workspace-tools-divider"]')).toHaveCount(0);
    await expect.poll(geometry).toEqual(regular);
    await capture("tutor-workspace-topic-light-1440");

    await workspace.getByRole("button", { name: "Upload PDF Book" }).click();
    await expect(workspace.getByRole("region", { name: "Book chapters" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(button("Chapters")).toHaveAttribute("aria-pressed", "true");
    await expect.poll(geometry).toEqual(regular);
    await capture("tutor-workspace-book-light-1440");
    await handle.press("Home");
    await expect(handle).toHaveAttribute("aria-valuenow", "240");
    await expect(strip).toHaveAttribute("data-stage", "icons");
    expect(
      await tutorTabs
        .getByRole("button")
        .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))),
    ).toEqual(["Library", "Chapters", "PDF", "Mind Map"]);
    await button("PDF").press("Enter");
    await expect(button("PDF")).toHaveAttribute("aria-pressed", "true");
    await expect(workspace.locator("[data-pdf-location]")).toBeVisible();
    await close.click();
    await expect(workspace).toHaveCount(0);
    await expect(handle).toHaveCount(0);
    await expect(open).toHaveAttribute("aria-expanded", "false");
    await open.click();
    await expect(handle).toHaveAttribute("aria-valuenow", "240");
    await expect(button("PDF")).toHaveAttribute("aria-pressed", "true");
    await handle.press("Shift+ArrowLeft");
    await handle.press("Shift+ArrowLeft");
    await handle.press("Shift+ArrowLeft");
    await expect(strip).toHaveAttribute("data-stage", "full");
    await expect(tutorTabs.getByRole("button")).toHaveText([
      "Library",
      "Chapters",
      "PDF",
      "Mind Map",
    ]);

    // The native window has a 760px minimum. Exercise the existing overlay breakpoint in Chromium.
    await page.setViewportSize({ width: 640, height: 900 });
    await expect(handle).not.toBeVisible();
    expect((await workspace.boundingBox())?.y).toBe(CAKE_TITLE_BAR_HEIGHT + 1);
    await close.click();
    await expect(workspace).toHaveCount(0);
    await open.click();
    await expect(button("PDF")).toHaveAttribute("aria-pressed", "true");
    await page.setViewportSize({ width: 1440, height: 900 });
    await projectChat.click();
    await expect(workspace.getByRole("searchbox", { name: "Search sessions" })).toBeVisible();
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
