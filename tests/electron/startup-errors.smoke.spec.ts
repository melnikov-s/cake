import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { chromium, expect, test, type Page } from "@playwright/test";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { measureDesktopStartup } from "../../scripts/performance/desktop-startup.mjs";
import { store, windowStateChildren, windowStateDocument } from "../fixtures/window-state";

const repositoryRoot = resolve(import.meta.dirname, "../..");

/** Warnings and errors in Cake's log. A refused request of a window is a warning there. */
const problems = async (cakeHome: string) =>
  (await readFile(join(cakeHome, "logs", "desktop.log"), "utf8"))
    .trim()
    .split("\n")
    .filter((line) => !["DEBUG", "INFO"].includes(JSON.parse(line).level));

test("a normal start logs no problems on a new profile, on that profile again and in the browser version", async () => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), "cake-clean-start-"));
  const userData = join(root, "user-data");
  const cakeHome = join(root, "cake-home");
  const home = join(root, "home");
  await Promise.all([userData, home].map((path) => mkdir(path)));
  await writeFile(
    join(userData, "desktop-sharing.json"),
    JSON.stringify({ version: 1, preferences: { bind: "127.0.0.1", port: 0 } }),
  );
  const start = async (use: (page: Page) => Promise<void>) => {
    const application = await electron.launch({
      args: [repositoryRoot],
      cwd: repositoryRoot,
      env: {
        ...process.env,
        HOME: home,
        CAKE_ELECTRON_USER_DATA: userData,
        CAKE_HOME: cakeHome,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    try {
      const page = await application.firstWindow();
      await expect(
        page.getByRole("combobox", { name: "Message Cake Chat", exact: true }),
      ).toBeVisible({ timeout: 20_000 });
      await use(page);
    } finally {
      await application.close();
    }
  };
  try {
    await start(async () => {
      // Artifact cleanup creates these, so it has run.
      for (const folder of ["sessions", "resolved-sessions"])
        await expect(() => access(join(cakeHome, "pi", folder))).toPass({ timeout: 10_000 });
    });
    expect(await problems(cakeHome)).toEqual([]);

    await start(async (page) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page
        .getByRole("button", { name: /^Browser sharing: Offline/ })
        .first()
        .click();
      const panel = page.getByRole("dialog", { name: "Browser sharing" });
      await panel.getByRole("button", { name: "Go online", exact: true }).click();
      await expect(panel.getByRole("status")).toHaveText("Online without sign-in");
      const url = /http:\/\/127\.0\.0\.1:\d+\//.exec(await panel.innerText())?.[0];
      if (!url) throw new Error("Missing browser address");
      const browser = await chromium.launch({ channel: "chromium-headless-shell" });
      try {
        const remote = await browser.newPage();
        for (const load of [() => remote.goto(url), () => remote.reload()]) {
          await load();
          await expect(
            remote.getByRole("combobox", { name: "Message Cake Chat", exact: true }),
          ).toBeVisible({ timeout: 20_000 });
          // Requests that failed while the page loaded are reported once it is connected.
          await remote.waitForLoadState("networkidle");
        }
      } finally {
        await browser.close();
      }
    });
    expect(await problems(cakeHome)).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

for (const outcome of ["reconciled", "interrupted", "failed"]) {
  test(`safe shell commits before slow required recovery and preserves window state (${outcome})`, async ({}, info) => {
    const output = info.outputPath(outcome);
    let originalWindow = "";
    const sessionId = "00000000-0000-4000-8000-000000000099";
    const log = await measureDesktopStartup(output, {
      duringRecovery: async (page, settle) => {
        const starting = page.getByRole("status", { name: "Starting Cake in progress" });
        await expect(starting).toBeVisible();
        await page.waitForFunction(
          () => performance.getEntriesByName("cake.startup.window-state-load-end").length > 0,
        );
        await expect(page.locator("button, input, textarea, [contenteditable=true]")).toHaveCount(
          0,
        );
        if (outcome === "interrupted") return;
        if (outcome === "failed") {
          const failure = "Fixture session recovery failed";
          await settle(failure);
          await expect(page.getByRole("alert")).toContainText(failure);
          await expect(page.getByRole("button", { name: "Reload Cake" })).toBeVisible();
          await expect(page.getByRole("combobox")).toHaveCount(0);
          await page.screenshot({ path: join(output, "failure.png") });
        } else {
          await settle();
          const composer = page.getByRole("combobox", { name: "Message Cake Chat", exact: true });
          await expect(composer).toBeVisible({ timeout: 30_000 });
          await expect(composer).toBeEditable();
          await page.screenshot({ path: join(output, "composer.png") });
        }
        await expect(starting).toHaveCount(0);
      },
      seed: async ({ cakeHome, userData, temporary }) => {
        const project = join(temporary, "project");
        await Promise.all(
          [userData, project, join(cakeHome, "state")].map((path) =>
            mkdir(path, { recursive: true }),
          ),
        );
        const timestamp = new Date(0).toISOString();
        await writeFile(
          join(cakeHome, "state/application.json"),
          JSON.stringify({
            schemaVersion: 1,
            projects: [
              { path: project, name: "fixture", addedAt: timestamp, lastOpenedAt: timestamp },
            ],
          }),
        );
        originalWindow = windowStateDocument(windowStateChildren({ project, sessionId }));
        await writeFile(join(userData, "window-state.json"), originalWindow);
      },
    });
    const shutdown = (await readFile(join(output, "desktop-shutdown.log"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(shutdown).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ operation: "main.runtime.dispose", event: "completed" }),
        expect.objectContaining({ operation: "shutdown", event: "completed" }),
      ]),
    );
    const records = log.split("\n").flatMap((line) => {
      try {
        const parsed = JSON.parse(line);
        return parsed.message?.[0] === "Cake startup" ? [parsed.message[1]] : [];
      } catch {
        return [];
      }
    });
    const firstCommit = records.find((record) => record.phase === "first-commit");
    const ready = records.find((record) => record.phase === "backend-recovery-ready");
    expect(records.filter((record) => record.phase === "first-commit")).toHaveLength(1);
    const controls = records.find((record) => record.phase === "app-controls-start");
    if (outcome === "reconciled") {
      expect(ready).toBeDefined();
      expect(firstCommit.elapsedMs).toBeLessThan(ready.elapsedMs);
      expect(controls.elapsedMs).toBeGreaterThanOrEqual(ready.elapsedMs);
      expect(
        records.filter(
          (record) => record.phase === "recovery-storage-check" && record.status === "started",
        ),
      ).toHaveLength(1);
    } else {
      expect(ready).toBeUndefined();
      expect(controls).toBeUndefined();
      expect(log).toContain("Cake main application stopping");
      expect(await readFile(join(output, "window-state.json"), "utf8")).toBe(originalWindow);
    }
  });
}

test("cold launch opens global To-dos instead of restoring Sessions, then opens the current Sessions list", async ({}, testInfo) => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-startup-errors-"));
  const userData = join(temporaryRoot, "user-data");
  const project = join(temporaryRoot, "project");
  const cakeHome = join(temporaryRoot, "cake-home");
  await Promise.all(
    [userData, project, join(cakeHome, "state")].map((path) => mkdir(path, { recursive: true })),
  );
  // The persisted window still points at a Pi session whose file is no longer available.
  await writeFile(
    join(userData, "window-state.json"),
    windowStateDocument({
      ...windowStateChildren({ project, sessionId: "missing-restored-session", theme: "dark" }),
      workspaceNavigatorStore: store({ mode: "sessions", accessoryVisible: false }),
    }),
  );
  const timestamp = new Date(0).toISOString();
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      schemaVersion: 1,
      projects: [{ path: project, name: "project", addedAt: timestamp, lastOpenedAt: timestamp }],
    }),
  );
  const directory = cakeWorkspaceSessionDirectory(project, join(cakeHome, "pi", "sessions"));
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "1970-01-01T00-00-00-000Z_startup-fixture.jsonl"),
    [
      { type: "session", version: 3, id: "startup-fixture", timestamp, cwd: project },
      {
        type: "message",
        id: "user",
        parentId: null,
        timestamp,
        message: {
          role: "user",
          content: [{ type: "text", text: "Demand-loaded startup session" }],
          timestamp: 0,
        },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n") + "\n",
  );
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
  let closed = false;
  try {
    const page = await application.firstWindow();
    const composer = page.getByRole("combobox", { name: "Message Cake Chat", exact: true });
    await expect(composer).toBeVisible({ timeout: 20_000 });
    await expect(composer).toHaveValue("");
    await expect(page.getByRole("combobox", { name: "Message", exact: true })).toHaveCount(0);
    await expect(page.getByText("Loading messages", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("alert").filter({ hasText: "Could not open session" })).toHaveCount(
      0,
    );
    const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
    await expect(workspace).toHaveCount(0);
    await page.getByRole("button", { name: "Open Workspace", exact: true }).click();
    const todos = workspace.getByRole("button", { name: /^To-dos / });
    const sessions = workspace.getByRole("button", { name: /^(?:Project|All) Sessions,/ });
    await expect(todos).toHaveAttribute("aria-pressed", "true");
    await expect(sessions).toHaveAttribute("aria-pressed", "false");
    await page.screenshot({ path: testInfo.outputPath("startup-todos.png") });
    await sessions.click();
    await expect(sessions).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("Demand-loaded startup session", { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("opened-sessions.png") });
    await todos.click();
    await sessions.click();
    await expect(page.getByText("Demand-loaded startup session", { exact: true })).toHaveCount(1);
    await application.close();
    closed = true;
    // Shutdown flushes the operational logger; all receipts belong to this isolated profile.
    const log = await readFile(join(cakeHome, "logs", "desktop.log"), "utf8");
    const bootstrap = log.split("\n").find((line) => line.includes('"phase":"desktop-bootstrap"'));
    expect(bootstrap).toBeDefined();
    for (const phase of [
      "entryMs",
      "importsCompletedMs",
      "profileClaimedMs",
      "graphConstructedMs",
      "loggingStartedMs",
      "loggingCompletedMs",
    ])
      expect(bootstrap).toContain(`"${phase}":`);
    expect(await problems(cakeHome)).toEqual([]);
    expect(log).toContain('"phase":"electron-window-start"');
    expect(log).toContain('"phase":"backend-recovery-ready"');
    console.info(
      "Isolated startup receipts (one empty-profile sample, not a before/after benchmark)",
      log
        .split("\n")
        .filter((line) =>
          [
            "desktop-bootstrap",
            "backend-graph",
            "backend-recovery-ready",
            "window-created",
            "first-commit",
            "selected-chat-projection-commit",
          ].some((phase) => line.includes(`"phase":"${phase}"`)),
        ),
    );
  } finally {
    if (!closed) await application.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("malformed Application storage fails startup without overwriting the source", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-application-corrupt-smoke-"));
  const userData = join(temporaryRoot, "user-data");
  const cakeHome = join(temporaryRoot, "cake-home");
  await mkdir(userData, { recursive: true });
  await mkdir(join(cakeHome, "state"), { recursive: true });
  const target = join(cakeHome, "state", "application.json");
  await writeFile(target, "{ malformed", "utf8");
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
  const child = application.process();
  try {
    const exitCode =
      child.exitCode ??
      (await new Promise<number | null>((resolveExit) => child.once("exit", resolveExit)));
    expect(exitCode).toBe(1);
    expect(await readFile(target, "utf8")).toBe("{ malformed");
  } finally {
    if (child.exitCode === null) await application.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
