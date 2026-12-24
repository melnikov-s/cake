import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { asked, seedPermanentChat, seedPermanentSideChat } from "../helpers/permanentChat";
import { seedIdleModel } from "./fixtures/fixture-model";
import { openSideChatList } from "./fixtures/side-chats";

const repository = resolve(import.meta.dirname, "../..");

test("hidden Side Chats stay cold at startup; opening and reentering hydrates only the requested transcript", async () => {
  test.setTimeout(90_000);
  const directory = await mkdtemp(join(tmpdir(), "cake-demand-startup-"));
  const home = join(directory, "home");
  const cakeHome = join(directory, "cake");
  const userData = join(directory, "user-data");
  await Promise.all([home, userData].map((path) => mkdir(path, { recursive: true })));
  await seedIdleModel(cakeHome);
  const { ids } = await seedPermanentChat(cakeHome, [asked("Selected conversation is ready", 1)], {
    home,
  });
  const sidecarIds: string[] = [];
  for (let index = 0; index < 15; index += 1) {
    const { sideChatId, sessionId } = await seedPermanentSideChat(cakeHome, {
      home,
      at: ids[0]!,
      title: `Hidden Side Chat ${index}`,
      entries: [asked(`Original hidden transcript ${index}`, 2)],
    });
    sidecarIds.push(sideChatId, sessionId);
  }
  const baseline = process.env.CAKE_DEMAND_BASELINE === "1";
  const label = baseline ? "before" : "after";
  const app = await electron.launch({
    args: [repository],
    cwd: repository,
    env: {
      ...process.env,
      HOME: home,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_HOME: cakeHome,
      CAKE_ELECTRON_USER_DATA: userData,
      PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  let output = "";
  app.process().stdout?.on("data", (chunk) => {
    output += String(chunk);
  });
  app.process().stderr?.on("data", (chunk) => {
    output += String(chunk);
  });
  try {
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1400, height: 900 });
    await expect(page.getByText("Selected conversation is ready", { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await openSideChatList(page, 15);
    await expect(page.getByText("Hidden Side Chat 14", { exact: true })).toBeVisible();
    const runtimeCount = () =>
      output
        .split(/\r?\n/)
        .filter(
          (line) =>
            line.includes("session-runtime-construct") &&
            line.includes("completed") &&
            sidecarIds.some((id) => line.includes(id)),
        ).length;
    // Measurement mode is only for the named pre-change source; normal regression checks require zero.
    if (baseline) await expect.poll(runtimeCount).toBe(15);
    else expect(runtimeCount()).toBe(0);
    const startupRuntimeCount = runtimeCount();
    const marks = await page.evaluate(() =>
      performance
        .getEntriesByType("mark")
        .filter((mark) => mark.name.startsWith("cake.startup."))
        .map((mark) => ({ phase: mark.name, rendererElapsedMs: mark.startTime })),
    );
    await page.getByText("Hidden Side Chat 7", { exact: true }).click();
    await expect(page.getByText("Original hidden transcript 7", { exact: true })).toBeVisible();
    if (!baseline) await expect.poll(runtimeCount).toBe(1);
    await mkdir(join(repository, ".visual-captures"), { recursive: true });
    await page.screenshot({
      path: join(repository, ".visual-captures", `side-chat-startup-${label}.png`),
    });
    console.log(
      JSON.stringify({
        source: process.env.CAKE_DEMAND_SOURCE ?? "working-tree",
        baseline,
        startupRuntimeCount,
        afterOpeningRuntimeCount: runtimeCount(),
        marks,
      }),
    );
    await page.getByRole("button", { name: "Close side chat", exact: true }).click();
    await expect(page.getByText("Original hidden transcript 7", { exact: true })).not.toBeVisible();
    await openSideChatList(page, 15);
    await page.getByText("Hidden Side Chat 7", { exact: true }).click();
    await expect(page.getByText("Original hidden transcript 7", { exact: true })).toBeVisible();
    if (!baseline) expect(runtimeCount()).toBeLessThanOrEqual(2);
  } finally {
    await mkdir(join(repository, ".visual-captures"), { recursive: true });
    await writeFile(join(repository, ".visual-captures", `side-chat-startup-${label}.log`), output);
    await app.close();
    await rm(directory, { recursive: true, force: true });
  }
});
