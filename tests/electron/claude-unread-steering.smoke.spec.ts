import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { pi, piReply } from "../fixtures/integration-acceptance";
import { windowState } from "../fixtures/window-state";
import { installFakeClaude } from "../helpers/fakeClaude";
import { startFixtureModelServer, writeFixtureModels } from "./fixtures/fixture-model";
import { capture } from "./fixtures/rich-activity";
import { createSessionInProject, leaveRail, openSettings } from "./fixtures/workspace-navigation";

const repository = resolve(import.meta.dirname, "../..");

test("a steering message that Stop came before waits, and goes to Claude with the next one", async () => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), "cake-claude-steering-"));
  const project = join(root, "project");
  const cakeHome = join(root, "cake");
  const userData = join(root, "user-data");
  const fake = installFakeClaude(root);
  const server = await startFixtureModelServer({ assistant: (body) => piReply(body) });
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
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
          projects: [
            { path: project, name: "Release", addedAt: timestamp, lastOpenedAt: timestamp },
          ],
          modelPresets: [pi],
          defaultModelPresetId: pi.id,
        },
      }),
    );
    await writeFile(join(userData, "window-state.json"), windowState({ project, theme: "dark" }));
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
    await page.setViewportSize({ width: 1280, height: 800 });
    await openSettings(page);
    await leaveRail(page);
    await page.getByRole("button", { name: /^Integrations\b/ }).click();
    const enabled = page.getByRole("switch", { name: "Claude", exact: true });
    await enabled.click();
    await expect(enabled).toHaveAttribute("aria-checked", "true");
    await page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await createSessionInProject(page, /^Release\b/i);
    await page.getByRole("button", { name: "Model configuration", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "Model configuration", exact: true });
    await picker.getByRole("combobox", { name: "Integration" }).click();
    await picker.getByRole("option", { name: "Claude", exact: true }).click();
    await picker.getByRole("button", { name: /^Default \(recommended\)/ }).click();
    const apply = picker.getByRole("button", { name: "Apply", exact: true });
    if (await apply.isVisible()) await apply.click();
    else await page.keyboard.press("Escape");

    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    const stop = page.getByRole("button", { name: "Stop", exact: true });
    const transcript = page.locator('[data-slot="session-pane"] .transcript');
    const queue = page.getByRole("list", { name: "Queued prompts" });
    const steering = queue.getByRole("group", { name: "Steering" });
    const send = async (text: string) => {
      await composer.fill(text);
      await composer.press("Enter");
    };
    await send("Run the long command");
    await expect(transcript.getByText("pnpm test").first()).toBeVisible({ timeout: 20_000 });
    await send("Skip the slow tests");
    await queue
      .getByRole("button", { name: "Send now as steering: Skip the slow tests", exact: true })
      .click();
    await expect(steering).toContainText("Skip the slow tests");
    await expect(steering).toContainText("Waiting for agent");
    await expect(transcript.getByText("Skip the slow tests")).toHaveCount(0);
    await capture(page, "unread-steering-running");

    await stop.click();
    await expect(stop).toHaveCount(0);
    // Longer than a turn needs to begin by itself.
    await page.waitForTimeout(1_000);
    await expect(stop).toHaveCount(0);
    await expect(steering).toContainText("Skip the slow tests");
    await expect(transcript.getByText("Skip the slow tests")).toHaveCount(0);
    for (const name of [/^Edit queued prompt: /, /^Cancel steering: /])
      await expect(steering.getByRole("button", { name })).toBeEnabled();
    await expect(page.getByRole("button", { name: "Resume queue", exact: true })).toBeEnabled();
    await capture(page, "unread-steering-stopped");

    await send("continue");
    await expect(transcript.getByText("Echo: continue")).toBeVisible({ timeout: 20_000 });
    await expect(queue).toHaveCount(0);
    await expect(transcript.getByText("Skip the slow tests")).toHaveCount(1);
    await capture(page, "unread-steering-continued");
    const [, answer, ...more] = fake.log().filter(({ event }) => event === "answering");
    expect(more).toEqual([]);
    expect(answer?.knows).toEqual(["Run the long command", "Skip the slow tests", "continue"]);
  } finally {
    await app?.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
