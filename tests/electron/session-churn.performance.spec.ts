import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  expect,
  test,
  type CDPSession,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import type { ChurnRun, MemorySample } from "../../scripts/performance/session-churn";
import {
  churnDestination,
  churnSessionPrefix,
  modelOrigin,
  projectName,
  seedChurnProfile,
} from "./fixtures/session-churn";
import { showSessions } from "./fixtures/workspace-navigation";
import { installLocalModelHttpGuard } from "./main-harness";

const anchor = 0;
const idleMs = 1000;
const typedKey = "x";
const item = (id: string) => `.session-item[data-session-id="${id}"]`;
const textarea = (id: string) =>
  `textarea[aria-label="Message"][data-dictation-submission-owner="${id}"]`;
const targetFor = (index: number) => {
  const { id, marker, draft } = churnDestination(index);
  const pane = `[data-slot="session-pane"][data-focused="true"][data-session-id="${id}"]:not([data-slot="content-transition-outgoing"] *)`;
  return { marker, draft, row: `${item(id)} .session-row > button`, pane, composer: textarea(id) };
};
type Target = ReturnType<typeof targetFor>;
type Trigger = { type: "mousedown" | "keydown"; selector: string; key?: string };
type Result = { ms: number } | { reason: string };
declare global {
  interface Window {
    cakeChurnProbe?: {
      observe(target: Target, value: string, trigger?: Trigger): Promise<Result>;
      pending?: Promise<Result>;
    };
  }
}

async function installProbe(page: Page) {
  await page.evaluate(() => {
    const visible = (element: HTMLElement) => {
      if (!element.getClientRects().length) return false;
      for (let node: HTMLElement | null = element; node; node = node.parentElement) {
        if (node.inert || node.getAttribute("aria-hidden") === "true") return false;
        const style = getComputedStyle(node);
        if (style.visibility !== "visible" || Number(style.opacity) === 0) return false;
      }
      return true;
    };
    const notReady = (target: Target, value: string) => {
      const pane = document.querySelector<HTMLElement>(target.pane);
      if (!pane) return "destination pane not selected";
      const transcript = pane.querySelector<HTMLElement>(
        '.transcript:not([data-slot="content-transition-outgoing"] *)',
      );
      if (!transcript || !visible(transcript)) return "no live visible destination transcript";
      const marker = Array.from(
        transcript.querySelectorAll<HTMLElement>('[data-slot="message-content"]'),
      ).find((node) => node.textContent === target.marker);
      if (!marker || !visible(marker)) return "exact transcript marker not visible";
      const bounds = marker.getBoundingClientRect();
      const scrollport = transcript.getBoundingClientRect();
      if (
        bounds.top < Math.max(0, scrollport.top) ||
        bounds.bottom > Math.min(innerHeight, scrollport.bottom) ||
        bounds.right <= scrollport.left ||
        bounds.left >= scrollport.right
      )
        return "transcript marker not in the viewport";
      const composer = pane?.querySelector<HTMLTextAreaElement>(target.composer);
      if (!composer || composer.disabled || composer.readOnly || !visible(composer))
        return "no editable visible destination composer";
      // Native input changes value before React accepts it. A controlled textarea without an
      // explicit defaultValue mirrors the committed prop to defaultValue, not just the live value.
      if (composer.value !== value || composer.defaultValue !== value)
        return "destination draft not committed";
      return undefined;
    };
    const observe = (target: Target, value: string, trigger?: Trigger) =>
      new Promise<Result>((resolve) => {
        let started = performance.now();
        let reason = trigger ? `waiting for trusted ${trigger.type}` : "waiting for a frame";
        let frameId = 0;
        const finish = (result: Result) => {
          clearTimeout(timeout);
          cancelAnimationFrame(frameId);
          if (trigger) document.removeEventListener(trigger.type, onEvent, true);
          resolve(result);
        };
        const frame = () => {
          const issue = notReady(target, value);
          if (issue) {
            reason = issue;
            frameId = requestAnimationFrame(frame);
            // test-time: measurement — Report the observed renderer navigation duration.
          } else finish({ ms: performance.now() - started });
        };
        const onEvent = (event: Event) => {
          if (
            !trigger ||
            !event.isTrusted ||
            !(event.target instanceof Element) ||
            !event.target.closest(trigger.selector) ||
            (event instanceof MouseEvent && event.button !== 0) ||
            (trigger.key !== undefined &&
              !(event instanceof KeyboardEvent && event.key === trigger.key))
          )
            return;
          document.removeEventListener(trigger.type, onEvent, true);
          started = event.timeStamp;
          reason = "waiting for a frame";
          frameId = requestAnimationFrame(frame);
        };
        // test-time: watchdog — End a hung performance sample without claiming navigation succeeded.
        const timeout = setTimeout(() => finish({ reason }), 20_000);
        if (trigger) document.addEventListener(trigger.type, onEvent, true);
        else frameId = requestAnimationFrame(frame);
      });
    window.cakeChurnProbe = { observe };
  });
}

function resultMs(result: Result, target: Target, phase: string) {
  if ("reason" in result) throw new Error(`${phase}, ${target.marker}: ${result.reason}`);
  return result.ms;
}

async function waitReady(page: Page, target: Target) {
  const result = await page.evaluate((target) => {
    const probe = window.cakeChurnProbe;
    if (!probe) throw new Error("Missing in-page churn probe");
    return probe.observe(target, target.draft);
  }, target);
  resultMs(result, target, "Readiness check");
}

async function measure(
  page: Page,
  target: Target,
  value: string,
  trigger: Trigger,
  action: () => Promise<void>,
) {
  // Arm outside timing, then consume and drop the sole in-page result. The timed interval
  // is entirely local to Chromium (trusted DOM event timestamp to a ready animation frame).
  await page.evaluate(
    ({ target, value, trigger }) => {
      const probe = window.cakeChurnProbe;
      if (!probe) throw new Error("Missing in-page churn probe");
      probe.pending = probe.observe(target, value, trigger);
    },
    { target, value, trigger },
  );
  await action();
  const result = await page.evaluate(() => {
    const probe = window.cakeChurnProbe;
    if (!probe?.pending) throw new Error("Missing in-page churn timing");
    const pending = probe.pending;
    delete probe.pending;
    return pending;
  });
  return resultMs(result, target, trigger.type);
}

async function memorySample(
  application: ElectronApplication,
  windowId: number,
  cdp: CDPSession,
): Promise<MemorySample> {
  const [main, renderer] = await Promise.all([
    application.evaluate(({ app, BrowserWindow }, windowId) => {
      const mainHeapUsedBytes = process.memoryUsage().heapUsed;
      const window = BrowserWindow.fromId(windowId);
      if (!window || window.isVisible() || window.isFocused())
        throw new Error("Churn workload requires the hidden, unfocused native window");
      const rendererPid = window.webContents.getOSProcessId();
      const processes = app.getAppMetrics().map(({ pid, type, memory }) => ({
        pid,
        role: type === "Browser" ? "main" : pid === rendererPid ? "renderer" : type,
        // Electron reports these in KiB; CDP and Node already report heap in bytes.
        workingSetBytes: memory.workingSetSize * 1024,
      }));
      if (!processes.some(({ pid, role }) => role === "main" && pid === process.pid))
        throw new Error("Electron did not report the main process memory");
      if (!processes.some(({ role }) => role === "renderer"))
        throw new Error(`Electron did not report the page renderer PID ${rendererPid}`);
      return { mainHeapUsedBytes, processes };
    }, windowId),
    cdp.send("Runtime.getHeapUsage"),
  ]);
  return { ...main, rendererHeapUsedBytes: renderer.usedSize };
}

function integerInput(name: string, minimum: number, fallback?: number) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < minimum)
    throw new Error(`${name} must be an integer >= ${minimum}`);
  return value;
}

test.use({ trace: "off" });

test("isolated session churn @performance", async () => {
  const output = process.env.CAKE_CHURN_OUTPUT;
  const appRoot = process.env.CAKE_CHURN_APP;
  if (!output || !appRoot)
    throw new Error("Use the churn runner (CAKE_CHURN_APP and CAKE_CHURN_OUTPUT required)");
  const count = integerInput("CAKE_CHURN_SESSIONS", 2, 32);
  const measuredLaps = integerInput("CAKE_CHURN_LAPS", 1);
  test.setTimeout(20 * 60_000);
  const directory = await mkdtemp(join(tmpdir(), "cake-churn-"));
  let application: ElectronApplication | undefined;
  let failurePage: Page | undefined;
  let cdp: CDPSession | undefined;
  try {
    const profile = await seedChurnProfile(directory, count);
    const env = {
      LANG: "en_US.UTF-8",
      HOME: profile.home,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_ELECTRON_USER_DATA: profile.userData,
      CAKE_HOME: profile.cakeHome,
      PI_CODING_AGENT_DIR: profile.piHome,
      PI_CODING_AGENT_SESSION_DIR: "",
    };
    if (process.env.PATH) Object.assign(env, { PATH: process.env.PATH });
    if (process.env.TMPDIR) Object.assign(env, { TMPDIR: process.env.TMPDIR });
    const app = (application = await electron.launch({
      args: [resolve(appRoot)],
      cwd: resolve(appRoot),
      env,
    }));
    await installLocalModelHttpGuard(app, modelOrigin);
    const page = await app.firstWindow();
    failurePage = page;
    let firstPageError: Error | undefined;
    page.on("pageerror", (error) => (firstPageError ??= error));
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const windowHandle = await app.browserWindow(page);
    const windowId = await windowHandle.evaluate((window: Electron.BrowserWindow) => window.id);
    await windowHandle.dispose();
    const session = (cdp = await page.context().newCDPSession(page));
    await installProbe(page);

    const workspace = await showSessions(page);
    await expect(workspace.getByRole("button", { name: projectName, exact: true })).toBeVisible();
    const expand = workspace.getByRole("button", { name: `Expand ${projectName}`, exact: true });
    if (await expand.isVisible()) await expand.click();
    const start = targetFor(anchor);
    await workspace.locator(start.row).click();
    await waitReady(page, start);
    // Expand the sidebar outside timing and wait for each commit, not just click completion.
    const rows = workspace.locator(`.session-item[data-session-id^="${churnSessionPrefix}"]`);
    const showMore = workspace.getByRole("button", { name: "Show more", exact: true });
    for (let shown = await rows.count(); shown < count; shown = await rows.count()) {
      await showMore.click();
      await expect(rows).toHaveCount(Math.min(count, shown + 40));
    }

    const sampleMemory = () => memorySample(app, windowId, session);
    const idleAtAnchor = async () => {
      // test-time: measurement — Measure resource retention through the specified idle period.
      await delay(idleMs);
      await expect(workspace.locator(item(churnDestination(anchor).id))).toHaveAttribute(
        "data-navigation-active",
        "true",
      );
      await waitReady(page, start);
      return sampleMemory();
    };
    const collectedHeap = async () => {
      // Repeated: finalizers of one collection release more for the next.
      for (let pass = 0; pass < 3; pass += 1) await session.send("HeapProfiler.collectGarbage");
      return (await session.send("Runtime.getHeapUsage")).usedSize;
    };
    const run: ChurnRun = { initialIdle: await idleAtAnchor(), distinct: [], laps: [] };
    const distinctStep = Math.max(1, Math.floor(count / 8));
    run.distinct.push({ visited: 1, rendererHeapUsedBytes: await collectedHeap() });
    for (let lap = 0; lap <= measuredLaps; lap++) {
      const visits: ChurnRun["laps"][number]["visits"] = [];
      for (let step = 1; step <= count; step++) {
        const destination = step % count;
        const target = targetFor(destination);
        const switchMs = await measure(
          page,
          target,
          target.draft,
          { type: "mousedown", selector: target.row },
          () => workspace.locator(target.row).click(),
        );
        const composerSelector = `${target.pane} ${target.composer}`;
        const composer = page.locator(composerSelector);
        await composer.evaluate((input: HTMLTextAreaElement) => {
          input.focus();
          input.setSelectionRange(input.value.length, input.value.length);
        });
        const inputMs = await measure(
          page,
          target,
          target.draft + typedKey,
          { type: "keydown", selector: composerSelector, key: typedKey },
          () => page.keyboard.press(typedKey),
        );
        await page.keyboard.press("Backspace");
        await waitReady(page, target);
        visits.push({ destination, switchMs, inputMs, memory: await sampleMemory() });
        // The anchor counts as visited; the lap's last step only returns to it.
        const visited = step + 1;
        if (lap === 0 && step < count && (visited % distinctStep === 0 || visited === count))
          run.distinct.push({ visited, rendererHeapUsedBytes: await collectedHeap() });
      }
      run.laps.push({ visits, idle: await idleAtAnchor() });
    }
    if (firstPageError) throw firstPageError;
    await writeFile(output, JSON.stringify(run) + "\n", { flag: "wx" });
  } catch (error) {
    // The app owns its own Page, not Playwright's page fixture. Preserve the generated
    // UI state on failure before closing it; never take snapshots in the measured loop.
    if (failurePage && !failurePage.isClosed()) {
      const snapshot = await failurePage
        .locator("body")
        .ariaSnapshot({ timeout: 5_000 })
        .catch(() => undefined);
      if (snapshot) await writeFile(test.info().outputPath("failure-ui.txt"), snapshot);
    }
    throw error;
  } finally {
    try {
      try {
        await cdp?.detach();
      } finally {
        await application?.close();
      }
    } finally {
      await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    }
  }
});
