import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test, type Page } from "@playwright/test";

import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { windowState } from "../fixtures/window-state";
import { openSession } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");

async function checkResponsiveNavigation(page: Page) {
  const rail = page.getByRole("navigation", { name: "Projects and global utilities" });
  const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
  if (!(await workspace.isVisible()))
    await page.getByRole("button", { name: "Open Workspace", exact: true }).click();
  for (const expanded of [true, false]) {
    for (const width of [1280, 820, 621, 620, 420, 320]) {
      await page.setViewportSize({ width, height: 700 });
      const sharing = rail.getByRole("button", { name: /^Browser sharing:/ });
      await expect(sharing).toBeVisible();
      await expect(sharing).toBeInViewport({ ratio: 1 });
      if (width === 420) {
        await sharing.click();
        await expect(page.getByRole("dialog", { name: "Browser sharing" })).toBeVisible();
        await page.keyboard.press("Escape");
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    if (expanded) await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
  }
  await page.getByRole("button", { name: "Open Workspace", exact: true }).click();
  await expect(workspace).toBeVisible();
}

test("topbar sharing supports keyboard access, real listener actions and Settings synchronization", async () => {
  test.setTimeout(60_000);
  const directory = await mkdtemp(join(tmpdir(), "cake-topbar-sharing-"));
  const userData = join(directory, "user-data");
  const home = join(directory, "home");
  const project = join(directory, "project");
  const sessions = cakeWorkspaceSessionDirectory(project, join(home, "pi", "sessions"));
  const sessionId = "00000000-0000-4000-8000-000000000001";
  const timestamp = new Date(0).toISOString();
  await Promise.all(
    [userData, project, sessions, join(home, "state")].map((path) =>
      mkdir(path, { recursive: true }),
    ),
  );
  await writeFile(join(userData, "window-state.json"), windowState({ project, sessionId }));
  await writeFile(
    join(home, "state", "application.json"),
    JSON.stringify({
      schemaVersion: 1,
      projects: [
        { path: project, name: "Sharing project", addedAt: timestamp, lastOpenedAt: timestamp },
      ],
    }),
  );
  await writeFile(
    join(sessions, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
    [
      { type: "session", version: 3, id: sessionId, timestamp, cwd: project },
      {
        type: "message",
        id: "user-entry",
        parentId: null,
        timestamp,
        message: {
          role: "user",
          content: [{ type: "text", text: "Offline sharing fixture" }],
          timestamp: 0,
        },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n") + "\n",
  );
  await writeFile(
    join(userData, "desktop-sharing.json"),
    JSON.stringify({ version: 1, preferences: { bind: "127.0.0.1", port: 0 } }),
  );
  const application = await electron.launch({
    args: [repositoryRoot],
    cwd: repositoryRoot,
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_ELECTRON_USER_DATA: userData,
      CAKE_HOME: home,
      PI_CODING_AGENT_DIR: join(home, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  try {
    const page = await application.firstWindow();
    page.setDefaultTimeout(15_000);
    // Launch starts in global Cake Chat (40566199); open the seeded Session explicitly.
    await openSession(page, "Offline sharing fixture");
    await expect(
      page.locator(".transcript").getByText("Offline sharing fixture", { exact: true }),
    ).toBeVisible();
    const offline = page
      .getByRole("button", { name: "Browser sharing: Offline — go online" })
      .first();
    await expect(offline).toBeVisible();
    await expect(offline).toHaveAttribute("aria-expanded", "false");
    await offline.focus();
    await offline.press("Enter");
    const panel = page.getByRole("dialog", { name: "Browser sharing" });
    const start = panel.getByRole("button", { name: "Go online", exact: true });
    await expect(panel).toBeVisible();
    await expect(start).toBeFocused();
    await expect(panel).toContainText("can control this computer");
    await panel.getByRole("button", { name: "Connection settings" }).focus();
    await page.keyboard.press("Shift+Tab");
    await expect(start).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(panel).not.toBeVisible();
    await expect(offline).toBeFocused();
    await offline.press("Space");
    await expect(start).toBeFocused();
    await start.press("Enter");
    const online = page.getByRole("button", { name: "Browser sharing: Online" }).first();
    await expect(online).toBeVisible();
    await expect(panel.getByRole("status")).toHaveText("Online without sign-in");
    const url = /http:\/\/127\.0\.0\.1:\d+\//.exec(await panel.innerText())?.[0];
    if (!url) throw new Error("Missing bound browser-sharing address");
    expect((await page.request.get(url)).status()).toBe(200);
    await panel.getByRole("button", { name: "Connection settings" }).click();
    const toggle = page.getByRole("switch", { name: "Enable browser sharing" });
    await expect(toggle).toBeChecked();
    await expect(page.getByLabel("Browser sharing port", { exact: true })).toHaveValue("0");
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    // Settings is a full-window view without the rail; the rail shows the synchronized state.
    await page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await expect(offline).toBeVisible();
    await offline.click();
    await start.click();
    await expect(online).toBeVisible();
    await panel.getByRole("button", { name: "Go offline", exact: true }).click();
    await expect(offline).toBeVisible();
    // The anchored panel and icon remain reachable without clipping at compact widths.
    for (const width of [620, 420]) {
      await page.setViewportSize({ width, height: 700 });
      const triggerBounds = await offline.boundingBox();
      const panelBounds = await panel.boundingBox();
      expect(triggerBounds).not.toBeNull();
      expect(panelBounds).not.toBeNull();
      expect(triggerBounds!.x).toBeGreaterThanOrEqual(0);
      expect(triggerBounds!.x + triggerBounds!.width).toBeLessThanOrEqual(width);
      expect(panelBounds!.x).toBeGreaterThanOrEqual(0);
      expect(panelBounds!.x + panelBounds!.width).toBeLessThanOrEqual(width);
    }
    // Dismiss by clicking the conversation, outside the panel. The left edge is now the rail
    // (582d0fc7), whose own controls sit where this click used to land.
    await page.mouse.click(410, 120);
    await expect(panel).not.toBeVisible();
    await expect(offline).toHaveAttribute("aria-expanded", "false");
    await page.setViewportSize({ width: 1280, height: 900 });
    await checkResponsiveNavigation(page);
    await page
      .getByRole("navigation", { name: "Projects and global utilities" })
      .getByRole("button", { name: "Open Cake Chat", exact: true })
      .click();
    await expect(
      page.getByRole("combobox", { name: "Message Cake Chat", exact: true }),
    ).toBeVisible();
    await checkResponsiveNavigation(page);
  } finally {
    await application.close();
    await rm(directory, { recursive: true, force: true });
  }
});
