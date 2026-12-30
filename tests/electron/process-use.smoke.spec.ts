import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import type { ResourceUse } from "../../src/contracts/application/resource-use";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import {
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "./fixtures/fixture-model";
import { projectName, seedChurnProfile } from "./fixtures/session-churn";
import { callRpcHarness, openRpcHarness } from "./rpc-harness";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const run = promisify(execFile);
const MB = 1_024 * 1_024;
const checkSeconds = 10;
/** Low enough for a test to pass, still well above what this small profile needs. */
const limits = {
  memory: { bytes: 1_000 * MB, minutes: 0.15 },
  cpu: { idlePercent: 25, minutes: 0.15 },
  checkSeconds,
};

/** Works half of the time and keeps `megabytes`, for whoever runs it. */
const heavyWork = (megabytes: number) => `
  globalThis.kept = Array.from({ length: ${megabytes} }, (_, i) => new Array(131072).fill(i + 0.5));
  setInterval(() => { const end = Date.now() + 200; while (Date.now() < end); }, 400);`;

/**
 * Asked for over IPC, as Settings does. Work that Playwright injects into the main process does
 * not wake an idle Node event loop, so a read from there times out after a quiet minute.
 */
const resourceUse = (harness: Page) => callRpcHarness<ResourceUse>(harness, "readResourceUse");
const megabytes = (bytes: number) => Math.round(bytes / MB);

async function openResourceUse(page: Page) {
  await page.keyboard.press("Meta+,");
  await page
    .getByRole("navigation", { name: "Settings pages" })
    .getByRole("button", { name: "Resource use", exact: true })
    .click();
  await expect(page.getByRole("region", { name: "Memory", exact: true })).toBeVisible();
}

async function footprint(pid: number) {
  const { stdout } = await run("footprint", ["-p", String(pid), "-f", "bytes"]);
  return Number(/Footprint: (\d+) B/.exec(stdout)?.[1]);
}

/** The same processes as other tools see them. */
async function systemView(application: ElectronApplication) {
  const pids = await application.evaluate(({ BrowserWindow }) => ({
    main: process.pid,
    window: BrowserWindow.getAllWindows()
      .find((window) => window.webContents.getURL().includes("index.html"))!
      .webContents.getOSProcessId(),
  }));
  const describe = async (pid: number) => {
    const [bytes, top] = await Promise.all([
      footprint(pid),
      run("top", ["-l", "2", "-s", "10", "-pid", String(pid), "-stats", "pid,cpu,mem"]),
    ]);
    return { megabytes: megabytes(bytes), top: top.stdout.trim().split("\n").at(-1)?.trim() };
  };
  const [main, window] = await Promise.all([describe(pids.main), describe(pids.window)]);
  return { main, window };
}

test.skip(process.platform !== "darwin", "compares with macOS's own tools");

test("only Cake's own load counts, and a recorded problem names its cause", async ({}, testInfo) => {
  test.setTimeout(900_000);
  const directory = await mkdtemp(join(tmpdir(), "cake-process-use-"));
  const site = createServer((_request, response) => {
    response.setHeader("content-type", "text/html");
    response.end(`<title>Heavy page</title><script>${heavyWork(500)}</script>`);
  });
  await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
  const model = await startFixtureModelServer({ assistant: () => fixtureTextReply("unused") });
  let application: ElectronApplication | undefined;
  const measurements: Record<string, unknown> = {};
  try {
    const profile = await seedChurnProfile(directory, 2);
    await writeFixtureModels(profile.cakeHome, { baseUrl: model.baseUrl });
    application = await electron.launch({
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
    const app = application;
    await app.evaluate(({ Notification }) => {
      const shown: string[] = [];
      Object.assign(globalThis, { shownNotifications: shown });
      Notification.prototype.show = function (this: Electron.Notification) {
        shown.push(this.title);
      };
    });
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(page.locator(".transcript").first()).toBeVisible({ timeout: 20_000 });

    // Everything below is work Cake was asked to host.
    await page.getByRole("button", { name: "Browser", exact: true }).click();
    const address = page.getByLabel("Browser address");
    await address.fill(`http://127.0.0.1:${(site.address() as AddressInfo).port}/`);
    // test-time: measurement — Measure OS process usage and profiler response under a controlled workload.
    await delay(5_000);
    const harness = await openRpcHarness(app, "process-use");
    const before = await resourceUse(harness);
    await address.press("Enter");
    const childPid = await app.evaluate((_electron, script) => {
      const { spawn } = process.getBuiltinModule("node:child_process");
      const child = spawn(process.execPath, ["-e", script], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        stdio: "ignore",
      });
      process.once("exit", () => child.kill());
      return child.pid!;
    }, heavyWork(800));
    const { widget } = await callRpcHarness<{ widget: { url: string } }>(harness, "invokeNative", {
      type: "compile-inline-widget",
      language: "react",
      capability: "display",
      source: "export default function Widget() { return <strong>Heavy widget</strong>; }",
    });
    await page.evaluate((url) => {
      const frame = document.createElement("iframe");
      frame.title = "Heavy widget";
      frame.sandbox.add("allow-scripts");
      frame.src = url;
      document.body.append(frame);
    }, widget.url);
    const frame = page.locator('iframe[title="Heavy widget"]').contentFrame();
    await expect(frame.getByText("Heavy widget")).toBeAttached();
    await frame.locator("body").evaluate((_body, script) => {
      const element = document.createElement("script");
      element.textContent = script;
      document.head.append(element);
    }, heavyWork(300));

    // Three periodic checks with nothing but hosted load.
    // test-time: measurement — Measure OS process usage and profiler response under a controlled workload.
    await delay(3.5 * checkSeconds * 1_000);
    const hosted = await resourceUse(harness);
    const hostedPage = await app.evaluate(({ app: electronApp, webContents }) => {
      const pid = webContents
        .getAllWebContents()
        .find((contents) => contents.getTitle() === "Heavy page")!
        .getOSProcessId();
      return electronApp.getAppMetrics().find((metric) => metric.pid === pid)!;
    });
    measurements.before = before;
    measurements.hosted = hosted;
    const hostedMegabytes = {
      page: megabytes(await footprint(hostedPage.pid)),
      child: megabytes(await footprint(childPid)),
      pageCpuSeconds: hostedPage.cpu.cumulativeCPUUsage,
    };
    measurements.hostedMegabytes = hostedMegabytes;
    expect(hostedMegabytes.page).toBeGreaterThan(400);
    expect(hostedMegabytes.child).toBeGreaterThan(700);
    expect(hostedMegabytes.pageCpuSeconds).toBeGreaterThan(5);
    expect(hosted.incidents).toEqual([]);
    expect(hosted.memory!.warning).toBeNull();
    expect(hosted.cpu!.warning).toBeNull();
    expect(megabytes(hosted.memory!.total.now)).toBeLessThan(
      megabytes(before.memory!.total.now) + 200,
    );
    expect(hosted.cpu!.total.now).toBeLessThan(20);
    expect(megabytes(hosted.memory!.widgets!.now)).toBeGreaterThan(300);
    expect(hosted.cpu!.widgets!.now).toBeGreaterThan(10);

    // Cake's own code: a loop in the main process and a leak in the window.
    await app.evaluate(() => {
      // test-time: measurement — Measure OS process usage and profiler response under a controlled workload.
      setInterval(function plantedBusyLoop() {
        const end = Date.now() + 200;
        // test-time: measurement — Measure OS process usage and profiler response under a controlled workload.
        while (Date.now() < end);
      }, 400);
    });
    await page.evaluate(() => {
      const kept: number[][] = [];
      Object.assign(globalThis, { kept });
      const plantedLeak = (count: number) => {
        for (let index = 0; index < count; index++) kept.push(new Array(131_072).fill(index + 0.5));
      };
      plantedLeak(700);
      // test-time: measurement — Measure OS process usage and profiler response under a controlled workload.
      setInterval(() => plantedLeak(1), 500);
    });
    const memoryAlert = page.getByText("Cake is using a lot of memory", { exact: true });
    const cpuAlert = page.getByText("Cake is keeping the processor busy", { exact: true });
    await expect(memoryAlert).toBeVisible({ timeout: 240_000 });
    await page.screenshot({ path: testInfo.outputPath("alert.png") });
    await expect(cpuAlert).toBeVisible({ timeout: 90_000 });

    const own = await resourceUse(harness);
    measurements.own = own;
    measurements.system = await systemView(app);
    measurements.ownAfterSystem = await resourceUse(harness);
    const part = (reading: "memory" | "cpu", name: string) =>
      own[reading]!.parts.find((entry) => entry.part === name)!.now;
    expect(part("cpu", "Main process")).toBeGreaterThan(30);
    expect(part("cpu", "Windows")).toBeLessThan(25);
    expect(megabytes(part("memory", "Windows"))).toBeGreaterThan(700);
    expect(megabytes(part("memory", "Main process"))).toBeLessThan(500);

    const records = JSON.parse(
      await readFile(join(profile.cakeHome, "state", "resource-incidents.json"), "utf8"),
    );
    await writeFile(testInfo.outputPath("records.json"), JSON.stringify(records, null, 2));
    expect(own.incidents.map(({ resource }) => resource).sort()).toEqual(["cpu", "memory"]);

    // More periodic checks repeat neither the alerts nor the records.
    // test-time: measurement — Measure OS process usage and profiler response under a controlled workload.
    await delay(2.5 * checkSeconds * 1_000);
    expect((await resourceUse(harness)).incidents).toHaveLength(2);
    expect(await app.evaluate(() => Reflect.get(globalThis, "shownNotifications"))).toEqual([
      "Cake is using a lot of memory",
      "Cake is keeping the processor busy",
    ]);

    await openResourceUse(page);
    await page.screenshot({ path: testInfo.outputPath("settings-warning.png") });
    const recorded = page.getByRole("region", { name: "Recorded problems", exact: true });
    await recorded
      .getByRole("button", { name: /Investigate/ })
      .first()
      .click();
    await page.getByRole("option", { name: new RegExp(projectName) }).click();
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    await expect(composer).toHaveValue(/plantedBusyLoop/, { timeout: 20_000 });
    await page.screenshot({ path: testInfo.outputPath("draft.png") });
    // test-time: measurement — Measure OS process usage and profiler response under a controlled workload.
    await delay(2_000);
    expect(model.assistantRequests).toEqual([]);
    await openResourceUse(page);
    await recorded
      .getByRole("button", { name: /Investigate/ })
      .nth(1)
      .click();
    await page.getByRole("option", { name: new RegExp(projectName) }).click();
    await expect(composer).toHaveValue(/plantedLeak/, { timeout: 20_000 });
    expect(model.assistantRequests).toEqual([]);
  } finally {
    await writeFile(
      testInfo.outputPath("measurements.json"),
      JSON.stringify(measurements, null, 2),
    );
    await application?.close();
    await model.close();
    site.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});
