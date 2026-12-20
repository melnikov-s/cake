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
    // Cake Chat retains the interactive assistant avatar.
    const avatar = page.locator('[data-slot="avatar"][data-animated="true"]');
    await expect(avatar).toBeVisible();
    const look = avatar.locator(".dbga-hop .dbga-look");
    await expect(look).toHaveCount(1);
    await page.mouse.move(1, 1);
    await expect(look).toHaveAttribute("transform", /^translate\(/);
    const firstLook = await look.getAttribute("transform");
    await page.mouse.move(900, 600);
    await expect.poll(() => look.getAttribute("transform")).not.toBe(firstLook);
    // Capture actual Web Animations calls, including the short blink that can
    // otherwise finish between Playwright polls.
    await avatar.evaluate((element) => {
      for (const target of element.querySelectorAll(".dbga-hop, .dbga-eye")) {
        const animate = target.animate.bind(target);
        target.animate = (...args: Parameters<Element["animate"]>) => {
          element.setAttribute("data-animation-observed", "true");
          return animate(...args);
        };
      }
    });
    await expect(avatar).toHaveAttribute("data-animation-observed", "true", { timeout: 10_000 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(look).not.toHaveAttribute("transform");
    await page.mouse.move(100, 100);
    await expect(look).not.toHaveAttribute("transform");
    expect(
      await avatar.evaluate((element) => element.getAnimations({ subtree: true }).length),
    ).toBe(0);
    await page.emulateMedia({ reducedMotion: "no-preference" });

    // Quick click and keyboard activation open the assistant; a hold captures
    // the pointer instead and must not open the assistant on release.
    const assistantTrigger = page.getByRole("button", {
      name: "Ask session assistant",
    });
    await assistantTrigger.click();
    await expect(assistantTrigger).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(assistantTrigger).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(assistantTrigger).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");

    // Record the actual pointer-driven deformation, including brief contacts
    // that can happen between Playwright polls.
    await avatar.evaluate((element) => {
      const observer = new MutationObserver(() => {
        const phase = element.getAttribute("data-physics");
        const [x, y] = getComputedStyle(element).scale.split(" ").map(Number);
        if (phase === "held" && x !== undefined && x < 0.92)
          element.setAttribute("data-pickup-stretched", "true");
        if (phase === "falling" && y !== undefined && y < 0.8)
          element.setAttribute("data-landing-compressed", "true");
        if (!phase && element.hasAttribute("data-landing-compressed")) observer.disconnect();
      });
      observer.observe(element, { attributes: true, attributeFilter: ["style", "data-physics"] });
    });
    const perch = (await avatar.boundingBox())!;
    const start = { x: perch.x + perch.width / 2, y: perch.y + perch.height / 2 };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await expect(avatar).toHaveAttribute("data-physics", "held");
    await expect(avatar).toHaveAttribute("data-pickup-stretched", "true");
    await page.mouse.move(start.x + 140, start.y - 120, { steps: 12 });
    await expect.poll(async () => (await avatar.boundingBox())!.y).toBeLessThan(perch.y - 90);
    await expect.poll(async () => (await avatar.boundingBox())!.x).toBeGreaterThan(perch.x + 100);
    await page.mouse.up();
    await expect(avatar).toHaveAttribute("data-physics", "falling");
    await expect(assistantTrigger).toHaveAttribute("aria-expanded", "false");
    await expect(avatar).toHaveAttribute("data-landing-compressed", "true");
    await expect(avatar).not.toHaveAttribute("data-physics", /.+/, { timeout: 5000 });
    await expect
      .poll(async () => Math.abs((await avatar.boundingBox())!.x - perch.x))
      .toBeLessThan(1);
    await expect
      .poll(async () => Math.abs((await avatar.boundingBox())!.y - perch.y))
      .toBeLessThan(1);

    // Motion reduction during a grab releases capture and restores the perch.
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await expect(avatar).toHaveAttribute("data-physics", "held");
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(avatar).not.toHaveAttribute("data-physics", /.+/);
    await page.mouse.up();
    await expect(assistantTrigger).toHaveAttribute("aria-expanded", "false");
    await assistantTrigger.click();
    await expect(assistantTrigger).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await page.emulateMedia({ reducedMotion: "no-preference" });

    // Moving immediately also grabs, without requiring the hold timeout.
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 60, start.y - 60);
    await expect(avatar).toHaveAttribute("data-physics", "held");
    await page.keyboard.press("Escape");
    await expect(avatar).not.toHaveAttribute("data-physics", /.+/);
    await page.mouse.up();
    await expect(assistantTrigger).toHaveAttribute("aria-expanded", "false");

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
