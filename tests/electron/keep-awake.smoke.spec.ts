import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { keepAwakeText } from "../../src/contracts/application/keep-awake";
import {
  fixtureDefaultPreset,
  startFixtureModelServer,
  writeFixtureModels,
} from "./fixtures/fixture-model";
import { capture } from "./fixtures/rich-activity";
import { leaveRail, openCakeChat, openSettings } from "./fixtures/workspace-navigation";

const repository = resolve(import.meta.dirname, "../..");

test("macOS holds the Mac awake exactly while an agent works", async () => {
  test.skip(process.platform !== "darwin", "pmset exists only on macOS");
  test.setTimeout(180_000);
  const root = await mkdtemp(join(tmpdir(), "cake-keep-awake-"));
  const cakeHome = join(root, "cake");
  const server = await startFixtureModelServer();
  await Promise.all([
    mkdir(join(root, "user-data")),
    mkdir(join(cakeHome, "state"), { recursive: true }),
    writeFixtureModels(cakeHome, { baseUrl: server.baseUrl }),
  ]);
  await writeFile(
    join(cakeHome, "state/application.json"),
    JSON.stringify({
      version: 7,
      data: { ...defaultApplicationState(), ...fixtureDefaultPreset() },
    }),
  );
  const app = await electron.launch({
    args: [repository],
    cwd: repository,
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_HOME: cakeHome,
      CAKE_ELECTRON_USER_DATA: join(root, "user-data"),
      PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  try {
    const pid = await app.evaluate(() => process.pid);
    /** What this Cake alone asks of macOS. */
    const assertions = async () => {
      const { stdout } = await promisify(execFile)("pmset", ["-g", "assertions"]);
      return stdout
        .split("\n")
        .filter((line) => line.includes(`pid ${pid}(`))
        .map((line) => line.trim());
    };
    const sleepAssertions = async () =>
      (await assertions()).filter((line) => /NoIdleSleep|PreventUserIdleSystemSleep/.test(line));
    const report = async (moment: string) =>
      console.log(`[pmset] ${moment}\n  ${(await assertions()).join("\n  ") || "(none)"}`);

    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 900 });
    await openCakeChat(page);
    const composer = page.getByRole("combobox", { name: "Message Cake Chat" });
    const send = async (text: string) => {
      const before = server.assistantRequests.length;
      await composer.fill(text);
      await composer.press("Enter");
      await expect.poll(() => server.assistantRequests.length).toBe(before + 1);
    };
    await expect(composer).toBeVisible();
    await report("before any work");
    expect(await sleepAssertions()).toEqual([]);

    await send("Work");
    await expect.poll(sleepAssertions).toHaveLength(1);
    await report("while the agent works");
    // The display may still turn off.
    expect((await assertions()).filter((line) => /DisplaySleep/.test(line))).toEqual([]);

    // Pi asks again after an empty reply, which is work too.
    server.write("Done.");
    server.release();
    await expect.poll(sleepAssertions, { timeout: 45_000 }).toEqual([]);
    await report("after the work ended");

    await send("Work again");
    await expect.poll(sleepAssertions).toHaveLength(1);
    await openSettings(page);
    await leaveRail(page);
    await page.getByRole("button", { name: /^Execution & resources\b/ }).click();
    const toggle = page.getByRole("switch", { name: keepAwakeText.label });
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await capture(page, "keep-awake-setting");
    await toggle.click();
    await expect.poll(sleepAssertions).toEqual([]);
    await report("setting off, agent still working");
    await toggle.click();
    await expect.poll(sleepAssertions).toHaveLength(1);
    await report("setting on again");

    await app.close();
    expect(await sleepAssertions()).toEqual([]);
    await report("after quitting during work");
  } finally {
    await app.close().catch(() => undefined);
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
