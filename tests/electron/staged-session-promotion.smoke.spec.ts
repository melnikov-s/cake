import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { windowState } from "../fixtures/window-state";
import {
  fixtureDefaultPreset,
  startFixtureModelServer,
  writeFixtureModels,
} from "./fixtures/fixture-model";
import { createSessionInProject, showSessions } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");

test("promotes a staged chat immediately and leaves New Chat free for the next session", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-staged-promotion-smoke-"));
  const userData = join(temporaryRoot, "user-data");
  const project = join(temporaryRoot, "project");
  const cakeHome = join(temporaryRoot, "cake-home");
  await Promise.all([mkdir(userData, { recursive: true }), mkdir(project, { recursive: true })]);
  await writeFile(join(userData, "window-state.json"), windowState({ project, theme: "system" }));
  await mkdir(join(cakeHome, "state"), { recursive: true });
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      schemaVersion: 1,
      projects: [
        {
          path: project,
          name: "project",
          addedAt: new Date(0).toISOString(),
          lastOpenedAt: new Date(0).toISOString(),
        },
      ],
      // Sessions start only with a model (81eb383b); the fixture keeps each turn streaming.
      ...fixtureDefaultPreset(),
    }),
  );
  const models = await startFixtureModelServer();
  await writeFixtureModels(cakeHome, { baseUrl: models.baseUrl });

  const application = await electron.launch({
    args: [repositoryRoot],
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
    const page = await application.firstWindow();
    const synchronizationErrors: string[] = [];
    page.on("console", (message) => {
      const text = message.text();
      if (text.includes("synchronization failed")) synchronizationErrors.push(text);
    });
    await expect(page.getByRole("combobox", { name: "Message Cake Chat" })).toBeVisible();
    await expect(page.locator('[data-slot="composer-leading-accessory"]')).toHaveCount(0);
    await expect(page.locator('[data-slot="composer-toolbar"] [data-slot="avatar"]')).toHaveCount(
      0,
    );

    // Launch starts in global Cake Chat (40566199); stage a Project Session explicitly.
    await createSessionInProject(page, /^project(?: |$)/i);
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    await expect(composer).toBeVisible();

    await expect(page.locator('[data-slot="composer-leading-accessory"]')).toHaveCount(0);
    await composer.click();
    await expect(composer).toBeFocused();
    await page.keyboard.type("First promoted session");
    await expect(composer).toHaveValue("First promoted session");
    await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.locator('[data-slot="conversation-identity-tab"] [aria-current="page"]'),
    ).toHaveText("First promoted session");
    const firstSession = page.locator(".session-item.active");
    await expect(firstSession).toHaveCount(1, { timeout: 20_000 });

    await expect(page.locator('[data-slot="composer-leading-accessory"]')).toHaveCount(0);
    const firstSessionId = await firstSession.getAttribute("data-session-id");
    expect(firstSessionId).toBeTruthy();
    const stop = page.getByRole("button", { name: "Stop" });
    await expect(stop).toBeVisible();
    await stop.click();
    await createSessionInProject(page, /^project(?: |$)/i);
    await expect(page.locator(".session-item.active")).toHaveCount(0);
    await expect(
      page.locator('[data-slot="conversation-identity-tab"] [aria-current="page"]'),
    ).toHaveText("New chat");
    await expect(composer).toHaveValue("");
    await expect(composer).toBeFocused();

    await composer.fill("Second promoted session");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(
      page.locator('[data-slot="conversation-identity-tab"] [aria-current="page"]'),
    ).toHaveText("Second promoted session");
    await expect(page.locator(".session-item.active")).toHaveCount(1, { timeout: 20_000 });

    const firstSessionAfterPromotion = page.locator(
      `.session-item[data-session-id='${firstSessionId}']`,
    );
    await firstSessionAfterPromotion.locator(".session-row").click();
    await expect(firstSessionAfterPromotion).toHaveClass(/active/);
    await expect(firstSessionAfterPromotion.locator(".session-resolve-action")).toBeAttached();
    await firstSessionAfterPromotion.locator(".session-resolve-action").click();
    // Resolving the viewed Session returns to its owning Project Chat (558a1c58); it is then
    // listed under the Workspace's Resolved sessions.
    await expect(
      page.getByRole("combobox", { name: "Message Project Chat", exact: true }),
    ).toBeVisible();
    const workspace = await showSessions(page);
    await workspace.getByRole("button", { name: "Resolved sessions", exact: true }).click();
    await expect(
      workspace
        .getByRole("region", { name: "Resolved sessions", exact: true })
        .locator(`.session-item[data-session-id='${firstSessionId}']`),
    ).toBeVisible();
    await expect(
      page.locator(`.session-item.active[data-session-id='${firstSessionId}']`),
    ).toHaveCount(0);
    await expect.poll(() => synchronizationErrors).toEqual([]);
  } finally {
    await application.close();
    await models.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
