import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import type { ResourceUse } from "../../src/contracts/application/resource-use";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { projectName, seedChurnProfile } from "./fixtures/session-churn";
import { callRpcHarness, openRpcHarness } from "./rpc-harness";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const checkSeconds = 10;
/** The shipped limits for freezes; the others are what a test can wait for. */
const limits = {
  freezes: { seconds: 5 },
  helpers: { minutes: 1 },
  network: { backgroundBytesPerDay: 40_000_000, totalBytesPerDay: 1e12 },
  checkSeconds,
};
/** Parts of the planted addresses, paths and names that nothing may write down. */
const privateText = /private-path|secret-value|private\/notes|userCode/;
type Profile = Awaited<ReturnType<typeof seedChurnProfile>>;

async function launch(profile: Profile) {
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
  await application.evaluate(({ Notification }) => {
    const shown: string[] = [];
    Object.assign(globalThis, { shownNotifications: shown });
    Notification.prototype.show = function (this: Electron.Notification) {
      shown.push(this.title);
    };
  });
  const page = await application.firstWindow();
  await page.setViewportSize({ width: 1280, height: 1100 });
  await expect(page.locator(".transcript").first()).toBeVisible({ timeout: 20_000 });
  return { application, page };
}

const resourceUse = (harness: Page) => callRpcHarness<ResourceUse>(harness, "readResourceUse");
const alerts = (application: ElectronApplication) =>
  application.evaluate(() => Reflect.get(globalThis, "shownNotifications") as string[]);
const isRunning = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

/**
 * An address of this computer that a connection from 127.0.0.1 reaches. Its two ends differ, as they
 * do for another computer, which a test cannot use.
 */
async function reachableAddress(port: number) {
  for (const entry of Object.values(networkInterfaces()).flat()) {
    if (entry?.family !== "IPv4" || entry.internal) continue;
    const reached = await new Promise<boolean>((done) => {
      const socket = connect({ host: entry.address, port, localAddress: "127.0.0.1" });
      const end = (result: boolean) => {
        socket.destroy();
        done(result);
      };
      socket.once("connect", () => end(true));
      socket.once("error", () => end(false));
      socket.setTimeout(2_000, () => end(false));
    });
    if (reached) return entry.address;
  }
  return undefined;
}

/** Blocks the main process in a file of Cake's bundle, called by code that is not Cake's. */
const blockMain = (application: ElectronApplication, ms: number) =>
  application.evaluate(
    (_electron, { filename, ms }) => {
      const { runInThisContext } = process.getBuiltinModule("node:vm");
      const plantedLoop = runInThisContext(
        "(function plantedMainLoop(ms) { const end = Date.now() + ms; while (Date.now() < end); })",
        { filename },
      ) as (ms: number) => void;
      const userCode = runInThisContext("(function userCode(run, ms) { run(ms); return ms; })", {
        filename: "/Users/me/src/private/notes.js",
      }) as (run: typeof plantedLoop, ms: number) => void;
      // test-time: measurement — Exercise and measure actual OS resource sampling, including planted event-loop stalls.
      setTimeout(() => userCode(plantedLoop, ms), 100);
    },
    { filename: `${join(repositoryRoot, "out/main/planted.js")}?token=secret-value`, ms },
  );

async function openResourceUse(page: Page) {
  await page.keyboard.press("Meta+,");
  await page
    .getByRole("navigation", { name: "Settings pages" })
    .getByRole("button", { name: "Resource use", exact: true })
    .click();
  await expect(page.getByRole("region", { name: "Freezes", exact: true })).toBeVisible();
}

test.skip(process.platform !== "darwin", "uses macOS's process tools");

test("planted freezes, traffic and a leftover helper are recorded; ordinary use and sleep are not", async ({}, testInfo) => {
  test.setTimeout(900_000);
  const directory = await mkdtemp(join(tmpdir(), "cake-resource-monitors-"));
  const server = createServer((_request, response) => response.end(Buffer.alloc(10_000_000)));
  await new Promise<void>((done) => server.listen(0, "0.0.0.0", done));
  const { port } = server.address() as AddressInfo;
  const address = await reachableAddress(port);
  // The user's own process, of the same program as the helper below.
  const unrelated = spawn("/bin/sleep", ["900"], { stdio: "ignore", detached: true });
  const measurements: Record<string, unknown> = {};
  let application: ElectronApplication | undefined;
  let helper: number | undefined;
  try {
    const profile = await seedChurnProfile(directory, 2);
    const first = await launch(profile);
    application = first.application;
    const app = first.application;
    const { page } = first;
    const mainPid = await app.evaluate(() => process.pid);
    let harness = await openRpcHarness(app, "resource-monitors");
    // test-time: measurement — Exercise and measure actual OS resource sampling, including planted event-loop stalls.
    await delay(checkSeconds * 1_000);

    // Ordinary use, short stalls below the limit, and a computer that sleeps for 20 seconds.
    await app.evaluate(() => {
      const end = Date.now() + 2_500;
      // test-time: measurement — Exercise and measure actual OS resource sampling, including planted event-loop stalls.
      while (Date.now() < end);
    });
    await page.evaluate(() => {
      const end = Date.now() + 2_500;
      // test-time: measurement — Exercise and measure actual OS resource sampling, including planted event-loop stalls.
      while (Date.now() < end);
    });
    process.kill(mainPid, "SIGSTOP");
    // test-time: measurement — Exercise and measure actual OS resource sampling, including planted event-loop stalls.
    await delay(20_000);
    process.kill(mainPid, "SIGCONT");
    // test-time: measurement — Exercise and measure actual OS resource sampling, including planted event-loop stalls.
    await delay(1.5 * checkSeconds * 1_000);
    const benign = await resourceUse(harness);
    measurements.benign = benign;
    expect(benign.freezes).toMatchObject({ watchingMain: true, recent: [], warning: null });
    expect(benign.helpers).toMatchObject({ abandoned: [] });
    expect(benign.network.warning).toBeNull();
    expect(benign.incidents).toEqual([]);

    // The main process: a loop in a file of Cake's bundle, and a blocking call into Node.
    await blockMain(app, 8_000);
    // test-time: measurement — Exercise and measure actual OS resource sampling, including planted event-loop stalls.
    await delay(13_000);
    await app.evaluate(
      (_electron, filename) => {
        const { runInThisContext } = process.getBuiltinModule("node:vm");
        const plantedCall = runInThisContext(
          '(function plantedBlockingCall(run) { run("/bin/sleep", ["8"]); return Date.now(); })',
          { filename },
        ) as (run: unknown) => void;
        const { execFileSync } = process.getBuiltinModule("node:child_process");
        // test-time: measurement — Exercise and measure actual OS resource sampling, including planted event-loop stalls.
        setTimeout(() => plantedCall(execFileSync), 100);
      },
      join(repositoryRoot, "out/main/planted.js"),
    );
    // test-time: measurement — Exercise and measure actual OS resource sampling, including planted event-loop stalls.
    await delay(13_000);
    // The window, in a script that Chromium attributes to one of Cake's files.
    const session = await page.context().newCDPSession(page);
    await session.send("Runtime.evaluate", {
      expression: `globalThis.plantedWindowLoop = function plantedWindowLoop() {
        const end = Date.now() + 12_000; while (Date.now() < end);
      };
      //# sourceURL=file://${repositoryRoot}/out/renderer/assets/planted.js?token=secret-value`,
    });
    await session.send("Runtime.evaluate", {
      expression: `setTimeout(function userCode() { plantedWindowLoop(); return 1; }, 100);
      //# sourceURL=file:///Users/me/src/private/notes.js`,
    });
    const froze = page.getByText("Cake froze", { exact: true }).first();
    await expect(froze).toBeVisible({ timeout: 90_000 });
    await expect(page.getByText("A Cake window froze", { exact: true }).first()).toBeVisible({
      timeout: 90_000,
    });
    await page.screenshot({ path: testInfo.outputPath("alert.png") });

    // A file in a window that is not Cake's does not get the permission to be asked for its code.
    const otherFile = join(directory, "other.html");
    await writeFile(
      otherFile,
      "<script>setTimeout(function otherLoop() { const end = Date.now() + 3000; while (Date.now() < end); }, 500)</script>",
    );
    const otherStack = await app.evaluate(async ({ BrowserWindow }, file) => {
      const other = new BrowserWindow({ show: false });
      await other.loadFile(file);
      // test-time: measurement — Exercise and measure actual OS resource sampling, including planted event-loop stalls.
      await new Promise((done) => setTimeout(done, 1_000));
      const stack = await other.webContents.mainFrame.collectJavaScriptCallStack();
      other.destroy();
      return String(stack);
    }, otherFile);
    measurements.otherStack = otherStack;
    expect(otherStack).toContain("not opted in");

    // Downloads while nobody works. The first stays inside the computer and is not counted.
    if (address)
      await app.evaluate(async (_electron, url) => {
        await (await fetch(url)).arrayBuffer();
        const { get } = process.getBuiltinModule("node:http");
        for (let index = 0; index < 6; index++)
          await new Promise<void>((done, fail) =>
            get(url, { localAddress: "127.0.0.1", agent: false }, (response) =>
              response.resume().once("end", done),
            ).once("error", fail),
          );
      }, `http://${address}:${port}/private-path?token=secret-value`);
    // A helper as Cake would start it, which survives when Cake is killed.
    helper = await app.evaluate(() => {
      const { spawn: start } = process.getBuiltinModule("node:child_process");
      return start("/bin/sleep", ["900"], { stdio: "ignore", detached: true }).pid!;
    });
    // test-time: measurement — Exercise and measure actual OS resource sampling, including planted event-loop stalls.
    await delay(1.5 * checkSeconds * 1_000);
    const planted = await resourceUse(harness);
    measurements.planted = planted;
    const freezes = planted.freezes.recent.toReversed();
    expect(freezes.map(({ where }) => where)).toEqual(["main", "main", "window"]);
    expect(freezes.map(({ code }) => code.join("\n"))).toEqual([
      expect.stringContaining("plantedMainLoop out/main/planted.js"),
      expect.stringContaining("plantedBlockingCall out/main/planted.js"),
      expect.stringContaining("plantedWindowLoop out/renderer/assets/planted.js"),
    ]);
    for (const { seconds } of freezes.slice(0, 2)) {
      expect(seconds).toBeGreaterThanOrEqual(6);
      expect(seconds).toBeLessThanOrEqual(9);
    }
    if (address) {
      expect(planted.network.lastDay.background.receivedBytes).toBeGreaterThan(60_000_000);
      expect(planted.network.lastDay.background.receivedBytes).toBeLessThan(61_000_000);
    }
    await expect
      .poll(() => alerts(app))
      .toEqual(
        expect.arrayContaining([
          "Cake froze",
          "A Cake window froze",
          ...(address ? ["Cake is using a lot of network data"] : []),
        ]),
      );

    // Cake is killed while its main process is blocked, as a user does with a frozen app.
    const [startedAt] = (
      await new Promise<string>((done) => {
        const ps = spawn("ps", ["-o", "lstart=", "-p", String(helper)], {
          env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
        });
        let text = "";
        ps.stdout.on("data", (chunk) => (text += String(chunk)));
        ps.once("close", () => done(text));
      })
    ).split("\n");
    await blockMain(app, 60_000);
    // test-time: measurement — Exercise and measure actual OS resource sampling, including planted event-loop stalls.
    await delay(9_000);
    process.kill(mainPid, "SIGKILL");
    // test-time: measurement — Exercise and measure actual OS resource sampling, including planted event-loop stalls.
    await delay(2_000);
    application = undefined;
    const state = join(profile.cakeHome, "state");
    const unfinished = await readFile(join(state, "unfinished-freeze.json"), "utf8");
    measurements.unfinished = JSON.parse(unfinished);
    expect(JSON.parse(unfinished).code[0]).toMatch(
      /^plantedMainLoop out\/main\/planted\.js:1:\d+$/,
    );
    expect(unfinished).not.toMatch(privateText);
    // What Cake writes down for a tracked helper; this one was started by the test instead.
    await writeFile(
      join(state, "helper-processes.json"),
      JSON.stringify({
        version: 1,
        warned: {},
        helpers: [
          {
            pid: helper,
            startedAt: Date.parse(`${startedAt!.trim()} UTC`),
            part: "Speech",
            owner: mainPid,
          },
        ],
      }),
    );

    const second = await launch(profile);
    application = second.application;
    harness = await openRpcHarness(second.application, "resource-monitors-second");
    await expect(
      second.page.getByText("Cake left a helper process running", { exact: true }).first(),
    ).toBeVisible({ timeout: 180_000 });
    const after = await resourceUse(harness);
    measurements.after = after;
    expect(after.helpers!.abandoned).toEqual([
      expect.objectContaining({ part: "Speech", pid: helper, reason: "earlier-run" }),
    ]);
    expect(after.freezes.recent[0]).toMatchObject({ where: "main", ended: false, busy: true });
    // Reported, never stopped. The user's own process is not mentioned anywhere.
    expect([helper, unrelated.pid!].map(isRunning)).toEqual([true, true]);
    expect(JSON.stringify(after)).not.toContain(String(unrelated.pid));

    await openResourceUse(second.page);
    for (const name of ["Recorded problems", "Network", "Helper processes", "Freezes"]) {
      await second.page.getByRole("region", { name, exact: true }).screenshot({
        path: testInfo.outputPath(`${name.toLowerCase().replaceAll(" ", "-")}.png`),
      });
    }
    await second.page.screenshot({ path: testInfo.outputPath("settings.png") });
    await second.page
      .getByRole("region", { name: "Recorded problems", exact: true })
      .getByRole("button", { name: /Investigate/ })
      .last()
      .click();
    await second.page.getByRole("option", { name: new RegExp(projectName) }).click();
    const composer = second.page.getByRole("combobox", { name: "Message", exact: true });
    await expect(composer).toHaveValue(/plantedMainLoop out\/main\/planted\.js/, {
      timeout: 20_000,
    });
    await second.page.screenshot({ path: testInfo.outputPath("draft.png") });

    const kept = await Promise.all(
      ["resource-incidents.json", "network-use.json", "freezes.json", "helper-processes.json"].map(
        (name) => readFile(join(state, name), "utf8"),
      ),
    );
    await writeFile(testInfo.outputPath("incidents.json"), kept[0]!);
    measurements.stateBytes = kept.map((text) => text.length);
    const log = await readFile(join(profile.cakeHome, "logs", "desktop.log"), "utf8");
    expect([...kept, log].join("\n")).not.toMatch(privateText);
    expect(kept.slice(1).join("\n")).not.toMatch(/\/bin\/sleep|\/Users\//);
  } finally {
    await writeFile(
      testInfo.outputPath("measurements.json"),
      JSON.stringify(measurements, null, 2),
    );
    await application?.close();
    if (helper) process.kill(helper, "SIGKILL");
    unrelated.kill("SIGKILL");
    server.closeAllConnections();
    server.close();
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});
