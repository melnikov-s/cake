import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { pi, piReply } from "../fixtures/integration-acceptance";
import { windowState } from "../fixtures/window-state";
import { installFakeAgy } from "../helpers/fakeAgy";
import { installFakeClaude } from "../helpers/fakeClaude";
import { startFixtureModelServer, writeFixtureModels } from "./fixtures/fixture-model";
import { capture } from "./fixtures/rich-activity";
import { createSessionInProject, leaveRail, openSettings } from "./fixtures/workspace-navigation";

const repository = resolve(import.meta.dirname, "../..");

interface Chat {
  readonly page: Page;
  readonly stop: Locator;
  readonly transcript: Locator;
  readonly queue: Locator;
  readonly steering: Locator;
  readonly send: (text: string) => Promise<void>;
}

/** Opens Cake with a new session on this integration, whose program is a fake one. */
async function inSession<Fake extends { readonly env: Record<string, string> }>(
  integration: "Claude" | "Antigravity",
  install: (root: string) => Fake,
  use: (chat: Chat, fake: Fake) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), "cake-claude-steering-"));
  const project = join(root, "project");
  const cakeHome = join(root, "cake");
  const userData = join(root, "user-data");
  const fake = install(root);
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
    const enabled = page.getByRole("switch", { name: integration, exact: true });
    await enabled.click();
    await expect(enabled).toHaveAttribute("aria-checked", "true");
    await page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await createSessionInProject(page, /^Release\b/i);
    await page.getByRole("button", { name: "Model configuration", exact: true }).click();
    const picker = page.getByRole("dialog", { name: "Model configuration", exact: true });
    await picker.getByRole("combobox", { name: "Integration" }).click();
    await picker.getByRole("option", { name: integration, exact: true }).click();
    await picker
      .getByRole("button", { name: /^Default\b/ })
      .first()
      .click();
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
    await use({ page, stop, transcript, queue, steering, send }, fake);
  } finally {
    await app?.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
}

async function steer({ queue, send }: Chat, text: string) {
  await send(text);
  await queue.getByRole("button", { name: `Send now as steering: ${text}`, exact: true }).click();
}

test("a steering message that Stop came before waits, and goes to Claude with the next one", async () => {
  test.setTimeout(120_000);
  await inSession("Claude", installFakeClaude, async (chat, fake) => {
    const { page, stop, transcript, queue, steering, send } = chat;
    await send("Run the long command");
    await expect(transcript.getByText("pnpm test").first()).toBeVisible({ timeout: 20_000 });
    await steer(chat, "Skip the slow tests");
    await expect(steering).toContainText("Skip the slow tests");
    await expect(steering).toContainText("Waiting for agent");
    await expect(transcript.getByText("Skip the slow tests")).toHaveCount(0);
    await capture(page, "unread-steering-running");

    await stop.click();
    await expect(stop).toHaveCount(0);
    // Resume becomes available once Stop has left the queue paused. The fake also
    // records every turn through the next reply, including any unexpected restart.
    await expect(page.getByRole("button", { name: "Resume queue", exact: true })).toBeEnabled();
    expect(fake.log().filter(({ event }) => event === "answering")).toHaveLength(1);
    await expect(stop).toHaveCount(0);
    await expect(steering).toContainText("Skip the slow tests");
    await expect(transcript.getByText("Skip the slow tests")).toHaveCount(0);
    for (const name of [/^Edit queued prompt: /, /^Cancel steering: /])
      await expect(steering.getByRole("button", { name })).toBeEnabled();
    await capture(page, "unread-steering-stopped");

    await send("continue");
    await expect(transcript.getByText("Echo: continue")).toBeVisible({ timeout: 20_000 });
    await expect(queue).toHaveCount(0);
    await expect(transcript.getByText("Skip the slow tests")).toHaveCount(1);
    await capture(page, "unread-steering-continued");
    const [, answer, ...more] = fake.log().filter(({ event }) => event === "answering");
    expect(more).toEqual([]);
    expect(answer?.knows).toEqual(["Run the long command", "Skip the slow tests", "continue"]);
  });
});

test("a steering message that a crash came before goes to Claude with the next one", async () => {
  test.setTimeout(120_000);
  await inSession("Claude", installFakeClaude, async (chat, fake) => {
    const { page, stop, transcript, queue, steering, send } = chat;
    await send("Run the long command");
    await expect(transcript.getByText("pnpm test").first()).toBeVisible({ timeout: 20_000 });
    await steer(chat, "Skip the slow tests");
    await expect(steering).toContainText("Waiting for agent");
    fake.kill();
    await expect(transcript.getByText("Claude Code stopped unexpectedly")).toBeVisible();
    await expect(transcript.getByText(/It goes out with your next message\./)).toBeVisible();
    await expect(stop).toHaveCount(0);
    await expect(steering).toContainText("Skip the slow tests");
    await expect(transcript.getByText("Skip the slow tests")).toHaveCount(0);
    await capture(page, "unread-steering-crashed");

    await send("continue");
    await expect(transcript.getByText("Echo: continue")).toBeVisible({ timeout: 20_000 });
    await expect(queue).toHaveCount(0);
    await expect(transcript.getByText("Skip the slow tests")).toHaveCount(1);
    await capture(page, "unread-steering-after-crash");
    const [, answer, ...more] = fake.log().filter(({ event }) => event === "answering");
    expect(more).toEqual([]);
    expect(answer?.knows).toEqual(["Run the long command", "Skip the slow tests", "continue"]);
  });
});

test("says so when Cake can't tell whether Antigravity read a steering message", async () => {
  test.setTimeout(120_000);
  const install = (root: string) => installFakeAgy(root, { noTranscript: true });
  await inSession("Antigravity", install, async (chat, fake) => {
    const { page, stop, transcript, queue, steering, send } = chat;
    await send("WAIT_FOREVER");
    await expect(transcript.getByText("pnpm test").first()).toBeVisible({ timeout: 20_000 });
    await steer(chat, "Skip the slow tests");
    await expect(transcript.getByText("Skip the slow tests")).toBeVisible();
    await stop.click();
    await expect(stop).toHaveCount(0);
    const unknown = transcript.getByText("Cake can’t tell whether Antigravity read your message");
    await expect(unknown).toBeVisible();
    await expect(steering).toContainText("Skip the slow tests");
    await capture(page, "unread-steering-unknown");

    await send("continue");
    await expect(transcript.getByText(/^Echo .*: continue$/)).toBeVisible({ timeout: 20_000 });
    await expect(queue).toHaveCount(0);
    await expect(unknown).toHaveCount(0);
    await expect(transcript.getByText("Skip the slow tests")).toHaveCount(1);
    expect(fake.log().filter(({ event }) => event === "prompt")).toHaveLength(3);
  });
});
