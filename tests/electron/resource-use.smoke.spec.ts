import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { formatCpu, formatMemory } from "../../src/contracts/application/process-use";
import { formatDiskBytes } from "../../src/contracts/application/disk-writes";
import { networkBytes } from "../../src/contracts/application/network-use";
import type { ResourceLimits, ResourceUse } from "../../src/contracts/application/resource-use";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { growWindowState, writeLargeFamilies } from "../fixtures/large-profile";
import { overBudget, writesBetween, type DiskWriteBudget } from "../helpers/disk-write-budget";
import {
  fixtureCakeCall,
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "./fixtures/fixture-model";
import { churnDestination, seedChurnProfile } from "./fixtures/session-churn";
import { showSessions } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");

async function launch(
  profile: Awaited<ReturnType<typeof seedChurnProfile>>,
  limits: Partial<ResourceLimits> = {},
) {
  const application = await electron.launch({
    args: [repositoryRoot],
    cwd: repositoryRoot,
    env: {
      ...process.env,
      HOME: profile.home,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_ELECTRON_USER_DATA: profile.userData,
      CAKE_HOME: profile.cakeHome,
      CAKE_SMOKE_RESOURCE_LIMITS: JSON.stringify(limits),
      PI_CODING_AGENT_DIR: profile.piHome,
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  // Counts system notices instead of showing them on the desktop of whoever runs the test.
  await application.evaluate(({ Notification }) => {
    Object.assign(globalThis, { shownNotifications: 0 });
    // The notification service isn't present on a virtual Linux display.
    if (process.platform === "linux") Notification.isSupported = () => true;
    Notification.prototype.show = () => {
      Reflect.set(
        globalThis,
        "shownNotifications",
        Number(Reflect.get(globalThis, "shownNotifications")) + 1,
      );
    };
  });
  const page = await application.firstWindow();
  await page.setViewportSize({ width: 1280, height: 900 });
  return { application, page };
}

const resourceUse = (application: ElectronApplication) =>
  application.evaluate(() =>
    (Reflect.get(globalThis, "cakeSmokeResourceUse") as () => Promise<ResourceUse>)(),
  );

async function openResourceUse(page: Page) {
  await page.keyboard.press("ControlOrMeta+,");
  await page
    .getByRole("navigation", { name: "Settings pages" })
    .getByRole("button", { name: "Resource use", exact: true })
    .click();
  const section = page.getByRole("region", { name: "Disk writes", exact: true });
  await expect(section.getByText("Last hour", { exact: true })).toBeVisible();
  return section;
}

test("a large profile stays within its disk write budget, idle and in use", async ({}, testInfo) => {
  test.setTimeout(240_000);
  const directory = await mkdtemp(join(tmpdir(), "cake-disk-writes-"));
  const model = await startFixtureModelServer({
    assistant: (_body, index) =>
      index === 0
        ? fixtureCakeCall("read-use", { command: "settings.resources.get", input: {} })
        : fixtureTextReply("Read it."),
  });
  let application: ElectronApplication | undefined;
  try {
    const profile = await seedChurnProfile(directory, 6);
    const windowState = join(profile.userData, "window-state.json");
    await growWindowState(windowState, join(directory, "project"));
    await writeLargeFamilies(profile.cakeHome);
    await writeFixtureModels(profile.cakeHome, { baseUrl: model.baseUrl });
    const launched = await launch(profile);
    application = launched.application;
    const { application: app, page } = launched;
    const workspace = await showSessions(page);
    const row = (index: number) =>
      workspace.locator(
        `.session-item[data-session-id="${churnDestination(index).id}"] .session-row > button`,
      );
    await expect(row(0)).toBeVisible({ timeout: 20_000 });
    // test-time: measurement — Count resource use over a defined activity or idle window in real Electron.
    await delay(5_000);

    const problems: string[] = [];
    const measurements: object[] = [];
    const measure = async (
      name: string,
      budget: DiskWriteBudget,
      action: () => Promise<void>,
      exceptions?: readonly string[],
    ) => {
      const before = (await resourceUse(app)).diskWrites.lastDay;
      await action();
      // Outlasts the debounced saves and the log's batches.
      // test-time: measurement — Count resource use over a defined activity or idle window in real Electron.
      await delay(2_000);
      const after = (await resourceUse(app)).diskWrites.lastDay;
      const written = writesBetween(before, after);
      const systemBytes = (after.systemBytes ?? 0) - (before.systemBytes ?? 0);
      measurements.push({ name, systemBytes, written });
      problems.push(
        ...overBudget(written, budget, exceptions).map((problem) => `${name}: ${problem}`),
      );
    };

    // Longer than a minute: session-families.json was once rewritten every minute.
    // test-time: measurement — Count resource use over a defined activity or idle window in real Electron.
    await measure("idle", { bytes: 64_000, writesPerFile: 3 }, () => delay(65_000), []);
    const { memory, cpu, network, helpers } = await resourceUse(app);
    measurements.push({
      name: "idle",
      memory: memory?.total,
      cpu: cpu?.total,
      network: network.lastDay,
      helpers,
    });
    const idleBytes = networkBytes(network.lastDay.opened);
    if (idleBytes > 1_000_000)
      problems.push(`idle: ${formatDiskBytes(idleBytes)} of network data, the budget is 1 MB`);
    if (helpers?.running || helpers?.abandoned.length)
      problems.push("idle: a helper process runs that nothing needs");
    // About twice the memory and eight times the CPU this profile needed when this was written.
    if (memory && memory.total.now > 1_024 ** 3)
      problems.push(`idle: ${formatMemory(memory.total.now)} of memory, the budget is 1 GB`);
    if (cpu && cpu.total.now > 10)
      problems.push(`idle: ${formatCpu(cpu.total.now)} of a core, the budget is 10%`);
    await measure("switch sessions", { bytes: 256_000, writesPerFile: 30 }, async () => {
      for (const index of [1, 2, 3, 0]) {
        await row(index).click();
        // test-time: measurement — Count resource use over a defined activity or idle window in real Electron.
        await delay(500);
      }
    });
    const composer = page.locator(
      `[data-slot="session-pane"][data-focused="true"] textarea[aria-label="Message"]`,
    );
    await measure("type a message", { bytes: 64_000, writesPerFile: 5 }, async () => {
      await composer.fill("");
      await composer.pressSequentially("How much did Cake write to disk today?", { delay: 80 });
    });
    await measure("send and answer", { bytes: 1_000_000, writesPerFile: 60 }, async () => {
      await page.keyboard.press("Enter");
      await expect(page.getByText("Read it.", { exact: true })).toBeVisible({ timeout: 20_000 });
    });
    expect(model.assistantRequests[1]).toContain("diskWrites");
    expect(model.assistantRequests[1]).toContain("window-state.json");

    const section = await openResourceUse(page);
    await expect(section.getByRole("rowheader").first()).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("reading.png") });
    await writeFile(
      testInfo.outputPath("measurements.json"),
      JSON.stringify({ windowStateBytes: (await stat(windowState)).size, measurements }, null, 2),
    );
    const { freezes } = await resourceUse(app);
    measurements.push({ name: "freezes", freezes });
    if (!freezes.watchingMain) problems.push("the main process is not watched for freezes");
    for (const { where, seconds, code } of freezes.recent)
      problems.push(`the ${where} did not respond for ${seconds} seconds: ${code[0] ?? "unknown"}`);
    expect(problems).toEqual([]);
  } finally {
    await application?.close();
    await model.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});

test("yesterday's excessive writing is reported once, in the log, a notice and Settings", async ({}, testInfo) => {
  test.setTimeout(150_000);
  const directory = await mkdtemp(join(tmpdir(), "cake-disk-warning-"));
  let application: ElectronApplication | undefined;
  try {
    const profile = await seedChurnProfile(directory, 2);
    const checkSeconds = 10;
    // The real incident as saved history: nothing near this much is written by the test.
    const hour = 60 * 60_000;
    const thisHour = Math.floor(Date.now() / hour) * hour;
    const history = {
      version: 1,
      warned: {},
      buckets: Array.from({ length: 14 }, (_, index) => ({
        start: thisHour - (index + 1) * hour,
        system: 9_800_000_000,
        files: [
          ["Cake/window-state.json", 8_600_000_000, 1_300],
          ["state/session-families.json", 540_000_000, 60],
        ],
      })),
    };
    await writeFile(join(profile.cakeHome, "state", "disk-writes.json"), JSON.stringify(history));
    const warningLines = async () =>
      (await readFile(join(profile.cakeHome, "logs", "desktop.log"), "utf8"))
        .split("\n")
        .filter((line) => line.includes("Excessive resource use"));

    const first = await launch(profile, { checkSeconds });
    application = first.application;
    const toast = first.page.getByText("Cake is writing a lot to disk", { exact: true });
    await expect(toast).toBeVisible({ timeout: 60_000 });
    await first.page.screenshot({ path: testInfo.outputPath("warning.png") });
    expect(await warningLines()).toHaveLength(1);
    expect((await warningLines())[0]).toContain("Cake/window-state.json");
    const section = await openResourceUse(first.page);
    await expect(section.getByText(/Cake wrote 137 GB to disk in the last 24 hours/)).toBeVisible();
    await first.page.screenshot({ path: testInfo.outputPath("settings-warning.png") });
    expect(
      await first.application.evaluate(() => Reflect.get(globalThis, "shownNotifications")),
    ).toBe(1);
    await application.close();

    // Restarting while it is still excessive must not repeat the notice.
    const second = await launch(profile, { checkSeconds });
    application = second.application;
    // test-time: measurement — Count resource use over a defined activity or idle window in real Electron.
    await delay(2 * checkSeconds * 1_000);
    await expect(
      second.page.getByText("Cake is writing a lot to disk", { exact: true }),
    ).toHaveCount(0);
    expect(await warningLines()).toHaveLength(1);
  } finally {
    await application?.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});
