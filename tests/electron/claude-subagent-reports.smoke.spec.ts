import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { windowState } from "../fixtures/window-state";
import { installFakeClaude } from "../helpers/fakeClaude";
import {
  fixtureDefaultPreset,
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "./fixtures/fixture-model";
import { capture } from "./fixtures/rich-activity";
import {
  createSessionInProject,
  leaveRail,
  openProjectChat,
  openSettings,
} from "./fixtures/workspace-navigation";
import { openBackgroundWork } from "./fixtures/background-work";

const repository = resolve(import.meta.dirname, "../..");
const task = "Compare the two sign-in pages";
const report = [
  "# Sign-in review",
  "",
  "**Both pages work.** The second one is faster.",
  "",
  "| Page | Loads in |",
  "| --- | --- |",
  "| Classic | 900 ms |",
  "| New | 300 ms |",
].join("\n");

test("a Claude chat shows a subagent's report as its card, also after a restart", async () => {
  test.setTimeout(180_000);
  const root = await mkdtemp(join(tmpdir(), "cake-claude-reports-"));
  const project = join(root, "project");
  const cakeHome = join(root, "cake");
  const userData = join(root, "user-data");
  const fake = installFakeClaude(root);
  // The chat runs on the fake Claude. Only its subagent uses this model.
  const server = await startFixtureModelServer({ assistant: () => fixtureTextReply(report) });
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  const launch = async () => {
    await app?.close();
    app = await electron.launch({
      args: [repository],
      cwd: repository,
      env: {
        ...process.env,
        ...fake.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_HOME: cakeHome,
        CAKE_ELECTRON_USER_DATA: userData,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 1100 });
    return page;
  };
  try {
    await Promise.all([
      mkdir(project),
      mkdir(join(cakeHome, "state"), { recursive: true }),
      mkdir(userData),
      writeFixtureModels(cakeHome, { baseUrl: server.baseUrl }),
    ]);
    const timestamp = new Date(0).toISOString();
    await writeFile(
      join(cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          ...fixtureDefaultPreset(),
          projects: [
            { path: project, name: "Release", addedAt: timestamp, lastOpenedAt: timestamp },
          ],
        },
      }),
    );
    await writeFile(join(userData, "window-state.json"), windowState({ project, theme: "dark" }));
    let page = await launch();
    await openSettings(page);
    await leaveRail(page);
    await page.getByRole("button", { name: /^Integrations\b/ }).click();
    const enabled = page.getByRole("switch", { name: "Claude", exact: true });
    await enabled.click();
    await expect(enabled).toHaveAttribute("aria-checked", "true");
    await page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await openProjectChat(page, "Release");

    const chooseClaude = async () => {
      await page.getByRole("button", { name: "Model configuration", exact: true }).click();
      const picker = page.getByRole("dialog", { name: "Model configuration", exact: true });
      await picker.getByRole("combobox", { name: "Integration" }).click();
      await picker.getByRole("option", { name: "Claude", exact: true }).click();
      await picker.getByRole("button", { name: /^Default \(recommended\)/ }).click();
      const apply = picker.getByRole("button", { name: "Apply", exact: true });
      if (await apply.isVisible()) await apply.click();
      else await page.keyboard.press("Escape");
    };
    const send = async (text: string, composerName = "Message Project Chat") => {
      const composer = page.getByRole("combobox", { name: composerName, exact: true });
      await composer.fill(text);
      await composer.press("Enter");
    };
    const start = (input: object) =>
      `Call ${JSON.stringify({ command: "subagents.start", input: { task, model: "Fixture model", ...input } })}`;
    await chooseClaude();
    await send(start({ projectPath: project, continuation: "resume" }));

    const transcript = page.getByRole("region", { name: "Conversation" }).first();
    const card = (view: Page) => view.locator('[data-slot="subagent-report"]');
    const shown = async (view: Page) => {
      await openBackgroundWork(view);
      await expect(card(view)).toHaveCount(1, { timeout: 30_000 });
      await expect(card(view).getByText("Completed", { exact: true })).toBeVisible();
      await expect(card(view).getByText(task, { exact: true }).first()).toBeVisible();
      const heading = card(view).getByRole("heading", { name: "Sign-in review" });
      if (!(await heading.isVisible()))
        await card(view).locator('[data-slot="session-message-card"] button').first().click();
      await expect(heading).toBeVisible();
      await expect(card(view).getByRole("cell", { name: "300 ms" })).toBeVisible();
      await expect(card(view).getByText("Both pages work.", { exact: true })).toHaveCSS(
        "font-weight",
        /[6-9]00/,
      );
      await expect(card(view)).not.toContainText("Background subagent complete");
      await expect(card(view)).not.toContainText("**");
    };
    await shown(page);
    await expect(page.getByRole("button", { name: /^Stop/ })).toHaveCount(0);

    // The user can paste the same text. It stays the user's own message.
    await send(`Background subagent complete: ${task}`);
    await expect(
      transcript.getByText(`Background subagent complete: ${task}`, { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /^Stop/ })).toHaveCount(0);
    await shown(page);
    await capture(page, "claude-report-card");

    page = await launch();
    await openProjectChat(page, "Release");
    await shown(page);
    await capture(page, "claude-report-card-after-restart");
    const openSource = async () => {
      await card(page).getByRole("link", { name: "Open source" }).click();
      await expect(page.getByRole("combobox", { name: "Message subagent" })).toBeVisible();
      await expect(page.getByRole("heading", { name: "Sign-in review" }).last()).toBeVisible();
    };
    await openSource();
    await capture(page, "claude-report-source");

    // A Project Session gets reports in the same way.
    await createSessionInProject(page, /^Release\b/i);
    await chooseClaude();
    await send(start({}), "Message");
    await shown(page);
    await capture(page, "claude-session-report-card");
    await openSource();
  } catch (error) {
    const page = app?.windows()[0];
    if (page) await capture(page, "claude-report-failure").catch(() => undefined);
    throw error;
  } finally {
    await app?.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
