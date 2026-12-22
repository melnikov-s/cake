import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { windowState } from "../fixtures/window-state";
import { chooseNextNativeMenuItem, chosenNativeMenuLabels } from "./fixtures/native-menu";
import { leaveRail, openSession } from "./fixtures/workspace-navigation";

const sessionId = "recents-removal-session";
const root = resolve(import.meta.dirname, "../..");
const captures = join(root, ".visual-captures");

const railFor = (page: Page) =>
  page.getByRole("navigation", { name: "Projects and global utilities" });

async function capture(page: Page, name: string) {
  await leaveRail(page);
  await expect.poll(async () => (await railFor(page).boundingBox())!.width).toBe(54);
  await page.screenshot({
    path: join(captures, `${name}.png`),
    clip: { x: 0, y: 0, width: 420, height: 420 },
  });
}

test("removing Recents entries keeps the project, session and open chat across a restart", async () => {
  test.setTimeout(180_000);
  const temporary = await mkdtemp(join(tmpdir(), "cake-recents-removal-"));
  const cakeHome = join(temporary, "cake-home");
  const userData = join(temporary, "user-data");
  const [atlas, harbor] = [join(temporary, "atlas"), join(temporary, "harbor")];
  const timestamp = new Date(0).toISOString();
  const sessions = join(
    cakeHome,
    "pi",
    "sessions",
    `--${atlas.replace(/^\//, "").replace(/[/:]/g, "-")}--`,
  );
  await Promise.all(
    [sessions, atlas, harbor, userData, captures, join(cakeHome, "state")].map((path) =>
      mkdir(path, { recursive: true }),
    ),
  );
  await writeFile(
    join(userData, "window-state.json"),
    windowState({ project: atlas, projects: [atlas, harbor], sessionId, theme: "light" }),
  );
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      version: 11,
      data: {
        ...defaultApplicationState(),
        projects: [
          { path: atlas, name: "Atlas", addedAt: timestamp, lastOpenedAt: timestamp },
          { path: harbor, name: "Harbor", addedAt: timestamp, lastOpenedAt: timestamp },
        ],
      },
    }),
  );
  await writeFile(
    join(sessions, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
    [
      { type: "session", version: 3, id: sessionId, timestamp, cwd: atlas },
      { type: "session_info", id: "title", parentId: null, timestamp, name: "Ship harness" },
      {
        type: "message",
        id: "question",
        parentId: "title",
        timestamp,
        message: {
          role: "user",
          content: [{ type: "text", text: "Is the harness ready?" }],
          timestamp: 0,
        },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n") + "\n",
  );
  const launch = () =>
    electron.launch({
      args: [root],
      cwd: root,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: userData,
        CAKE_HOME: cakeHome,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
  const controls = (page: Page) => {
    const rail = railFor(page);
    const recents = rail.getByRole("region", { name: "Recents", exact: true });
    const projects = rail.getByRole("region", { name: "Projects", exact: true });
    const harborName = { name: "Open Project Chat for Harbor", exact: true };
    return {
      rail,
      recents,
      session: rail.getByRole("button", { name: "Open Ship harness in Atlas", exact: true }),
      recentHarbor: recents.getByRole("button", harborName),
      listedHarbor: projects.getByRole("button", harborName),
    };
  };
  let application: ElectronApplication | undefined;
  try {
    application = await launch();
    let page = await application.firstWindow();
    let view = controls(page);
    await expect(view.listedHarbor).toBeVisible({ timeout: 20_000 });
    await openSession(page, "Ship harness");
    await expect(view.session).toHaveAttribute("aria-current", "page");
    await view.listedHarbor.click();
    await expect(view.recentHarbor).toHaveAttribute("aria-current", "page");
    await expect(view.session).toBeVisible();
    await capture(page, "recents-before-removal");

    await chooseNextNativeMenuItem(application, "Remove from Recents");
    await view.session.click({ button: "right" });
    await expect(view.session).toHaveCount(0);
    expect(await chosenNativeMenuLabels(application)).toEqual(["Remove from Recents"]);
    await capture(page, "recents-after-session-removal");

    // Harbor's chat is open: it moves back to Projects without closing.
    await chooseNextNativeMenuItem(application, "Remove from Recents");
    await view.recentHarbor.click({ button: "right" });
    await expect(view.recents).toHaveCount(0);
    expect((await chosenNativeMenuLabels(application)).filter(Boolean)).toEqual(
      expect.arrayContaining(["Remove from Recents", "Project Settings…", "Remove Project…"]),
    );
    await expect(view.listedHarbor).toHaveAttribute("aria-current", "page");
    const composer = page.getByRole("combobox", { name: "Message Project Chat", exact: true });
    await composer.click();
    await composer.fill("Still here");
    await expect(view.recents).toHaveCount(0);
    await capture(page, "recents-after-project-removal");

    await application.close();
    application = await launch();
    page = await application.firstWindow();
    view = controls(page);
    await expect(view.listedHarbor).toBeVisible({ timeout: 20_000 });
    await expect(view.recents).toHaveCount(0);
    // The session itself is untouched, and opening it is an ordinary visit again.
    await openSession(page, "Ship harness");
    await expect(view.session).toHaveAttribute("aria-current", "page");
  } finally {
    await application?.close();
    await rm(temporary, { recursive: true, force: true });
  }
});
