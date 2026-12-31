import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { largeStateSession, seedLargeState } from "./fixtures/large-state";
import { showSessions } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const earlierText = "Unsent text from an earlier release";
const first = largeStateSession(0);
const second = largeStateSession(1);
const composerFor = (page: Page, sessionId: string) =>
  page.locator(`textarea[aria-label="Message"][data-dictation-submission-owner="${sessionId}"]`);

async function openFixture() {
  const directory = await mkdtemp(join(tmpdir(), "cake-state-writes-"));
  const profile = await seedLargeState(
    directory,
    {
      sessions: 60,
      visits: 3_000,
      layoutVisits: 1_000,
      notices: 200,
      completions: 200,
      boardDeliveries: 200,
    },
    { baseUrl: "http://127.0.0.1:1/v1", draft: earlierText },
  );
  const launch = () =>
    electron.launch({ args: [repositoryRoot], cwd: repositoryRoot, env: profile.env });
  const open = async (application: ElectronApplication, sessionId: string) => {
    const page = await application.firstWindow();
    const list = await showSessions(page);
    await list.locator(`.session-item[data-session-id="${sessionId}"] .session-row`).click();
    const composer = composerFor(page, sessionId);
    await expect(composer).toBeVisible({ timeout: 20_000 });
    return { page, composer };
  };
  return {
    ...profile,
    launch,
    open,
    identity: async (path: string) => (await stat(path)).ino,
    savedText: () => readFile(profile.windowStatePath, "utf8"),
    remove: () => rm(directory, { recursive: true, force: true }),
  };
}

// Mostly waits, so the tests of this file can run beside each other.
test.describe.configure({ mode: "parallel" });

test("scrolling and a waiting batch rewrite no state file, and an oversized one shrinks", async () => {
  test.setTimeout(150_000);
  const f = await openFixture();
  const seededBytes = (await stat(f.windowStatePath)).size;
  const application = await f.launch();
  try {
    const { page, composer } = await f.open(application, first.id);
    await composer.fill("Typed in this run");
    await expect.poll(f.savedText, { timeout: 15_000 }).toContain("Typed in this run");
    const saved = JSON.parse(await f.savedText()).data.children;
    expect(saved.appShellStore.state.sessionHistory).toHaveLength(200);
    expect(saved.sessionLayoutStore.state.history).toHaveLength(200);
    expect(saved.sessionRegistry.state.targets).toHaveLength(60);
    expect(
      saved.sessionRegistry.children.sessions.map((item: { key: string }) => item.key),
    ).toEqual(expect.arrayContaining([first.id, f.parked]));
    expect((await stat(f.windowStatePath)).size).toBeLessThan(seededBytes / 10);

    // Let startup and the last keystroke settle, then outlast one retry of the waiting batch.
    // test-time: measurement — Count actual persisted writes over the specified idle and editing windows.
    await page.waitForTimeout(6_000);
    const before = [await f.identity(f.windowStatePath), await f.identity(f.familiesPath)];
    await page.locator(".transcript:visible").hover();
    for (let turn = 0; turn < 10; turn++) {
      await page.mouse.wheel(0, turn % 2 ? 500 : -500);
      // test-time: measurement — Count actual persisted writes over the specified idle and editing windows.
      await page.waitForTimeout(300);
    }
    // test-time: measurement — Count actual persisted writes over the specified idle and editing windows.
    await page.waitForTimeout(65_000);
    expect([await f.identity(f.windowStatePath), await f.identity(f.familiesPath)]).toEqual(before);
  } finally {
    await application.close();
    await f.remove();
  }
});

for (const ending of ["quit", "window close", "reload", "crash"] as const) {
  test(`keeps unsent text through a ${ending}`, async () => {
    test.setTimeout(90_000);
    const f = await openFixture();
    let application = await f.launch();
    try {
      const { page, composer } = await f.open(application, first.id);
      // Leave nothing pending, so only the text below decides the outcome.
      // test-time: measurement — Count actual persisted writes over the specified idle and editing windows.
      await page.waitForTimeout(6_000);
      expect(await f.savedText()).not.toContain("Unsent before");
      await composer.fill(`Unsent before ${ending}`);
      if (ending === "window close") {
        await application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0]!.close(),
        );
        await expect.poll(f.savedText, { timeout: 1_500 }).toContain("Unsent before");
      } else if (ending === "reload") {
        await page.reload();
        await expect.poll(f.savedText, { timeout: 1_500 }).toContain("Unsent before");
        // Quitting needs the new page to be running.
        const reloaded = await f.open(application, first.id);
        await expect(reloaded.composer).toHaveValue("Unsent before reload");
      } else if (ending === "crash") {
        // test-time: measurement — Count actual persisted writes over the specified idle and editing windows.
        await page.waitForTimeout(5_500);
        application.process().kill("SIGKILL");
      }
      await application.close().catch(() => undefined);
      application = await f.launch();
      const reopened = await f.open(application, first.id);
      await expect(reopened.composer).toHaveValue(`Unsent before ${ending}`);
      // Unsent text from an earlier release survives the smaller format too.
      expect(await f.savedText()).toContain(earlierText);
    } finally {
      await application.close().catch(() => undefined);
      await f.remove();
    }
  });
}

// Only a real browser shows this: jsdom orders the pagehide listeners of a window differently.
test("an immediate reload keeps the latest text of each chat, and no deleted or sent text", async () => {
  test.setTimeout(90_000);
  const f = await openFixture();
  const application = await f.launch();
  try {
    const reopened = async (sessionId: string, text: string) => {
      const { page, composer } = await f.open(application, sessionId);
      await expect(composer).toHaveValue(text);
      return { page, composer };
    };
    const one = await reopened(first.id, "");
    await one.composer.fill("Older text of the first chat");
    const two = await reopened(second.id, "");
    await two.composer.fill("Text of the second chat");
    await two.page.reload();

    await reopened(second.id, "Text of the second chat");
    const edited = await reopened(first.id, "Older text of the first chat");
    await edited.composer.fill("Newer text of the first chat");
    await edited.page.reload();

    await reopened(first.id, "Newer text of the first chat");
    const deleted = await reopened(second.id, "Text of the second chat");
    await deleted.composer.fill("");
    await deleted.page.reload();

    await reopened(second.id, "");
    const sent = await reopened(first.id, "Newer text of the first chat");
    await sent.composer.press("Enter");
    await expect(sent.composer).toHaveValue("");
    await sent.page.reload();

    await reopened(first.id, "");
    await reopened(second.id, "");
    expect(await f.savedText()).not.toMatch(/Text of the second chat|text of the first chat/);
    expect(await f.savedText()).toContain(earlierText);
  } finally {
    await application.close().catch(() => undefined);
    await f.remove();
  }
});
