import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { crc32, deflateSync } from "node:zlib";
import { expect, test, type Locator } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { fixtureAnswer } from "../fixtures/pi-model";
import { windowState } from "../fixtures/window-state";
import { asked, replied, seedPermanentChat } from "../helpers/permanentChat";
import {
  openProjectChat,
  openResolvedSessionById,
  openSessionById,
} from "./fixtures/workspace-navigation";
import { openBackgroundWork } from "./fixtures/background-work";

const repository = resolve(import.meta.dirname, "../..");
const sessionId = "0b5e6c1e-0000-4000-8000-000000000001";
const timestamp = "2026-01-01T00:00:00.000Z";
const width = 480;
const height = 160;

/** A plain picture in one color, with a lighter band. */
function picture(red: number, green: number, blue: number) {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [length, checksum] = [Buffer.alloc(4), Buffer.alloc(4)];
    length.writeUInt32BE(data.length);
    checksum.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const row = (light: boolean) =>
    Buffer.concat([
      Buffer.from([0]),
      Buffer.alloc(
        width * 3,
        Buffer.from([red, green, blue].map((value) => (light ? Math.min(255, value + 60) : value))),
      ),
    ]);
  const rows = Array.from({ length: height }, (_, y) => row(y > 50 && y < 110));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("screenshots in reports still load after Merge & resolve deleted their checkout", async ({}, testInfo) => {
  test.setTimeout(120_000);
  const directory = await mkdtemp(join(tmpdir(), "cake-deleted-checkout-"));
  const project = join(directory, "project");
  const checkout = join(directory, "worktrees", "toolbar");
  const cakeHome = join(directory, "cake");
  const userData = join(directory, "user-data");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", ...args], {
      cwd,
      encoding: "utf8",
    });
  const sessions = cakeWorkspaceSessionDirectory(checkout, join(cakeHome, "pi", "sessions"));
  for (const path of [project, sessions, join(cakeHome, "state"), userData])
    await mkdir(path, { recursive: true });
  git(project, "init", "-b", "main");
  await writeFile(join(project, ".gitignore"), "node_modules\n.visual-captures/\n");
  git(project, "add", "-A");
  git(project, "commit", "-m", "base");
  const baseCommit = git(project, "rev-parse", "HEAD").trim();
  await mkdir(join(project, "node_modules"));
  await writeFile(join(project, "node_modules", "installed.js"), "installed\n");
  git(project, "worktree", "add", "-b", "agent/toolbar", checkout);
  await writeFile(join(checkout, "toolbar.ts"), "export const toolbar = true;\n");
  git(checkout, "add", "-A");
  git(checkout, "commit", "-m", "toolbar");
  await symlink(join(project, "node_modules"), join(checkout, "node_modules"));
  const captures = join(checkout, ".visual-captures");
  await mkdir(captures);
  await writeFile(join(captures, "new toolbar.png"), picture(40, 110, 180));
  await writeFile(join(captures, "comparison.png"), picture(150, 70, 60));

  const report = `The toolbar is finished.\n\n![New toolbar](${captures}/new%20toolbar.png)`;
  await writeFile(
    join(sessions, `2026-01-01T00-00-00-000Z_${sessionId}.jsonl`),
    [
      { type: "session", version: 3, id: sessionId, timestamp, cwd: checkout },
      { type: "session_info", id: "name", parentId: null, timestamp, name: "Build the toolbar" },
      {
        type: "message",
        id: "question",
        parentId: "name",
        timestamp,
        message: { role: "user", content: "Build the toolbar", timestamp: 1 },
      },
      {
        type: "message",
        id: "report",
        parentId: "question",
        timestamp,
        message: { ...fixtureAnswer(report), timestamp: 2 },
      },
    ]
      .map((entry) => `${JSON.stringify(entry)}\n`)
      .join(""),
  );
  await seedPermanentChat(
    cakeHome,
    [
      asked("How is the toolbar going?", 1),
      replied(`Compared with the old one:\n\n![Comparison](${captures}/comparison.png)`, 2),
      {
        ...asked("", 3),
        origin: {
          _tag: "AgentUpdate",
          update: {
            id: "toolbar-report",
            text: report,
            source: { title: "Build the toolbar", href: `cake://session/${sessionId}` },
          },
        },
      },
    ],
    { project },
  );
  await writeFile(
    join(cakeHome, "state", "worktrees.json"),
    JSON.stringify({
      schemaVersion: 1,
      records: [
        {
          projectPath: project,
          worktreePath: checkout,
          branch: "agent/toolbar",
          baseBranch: "main",
          baseCommit,
          state: "active",
          createdAt: timestamp,
        },
      ],
    }),
  );
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      version: 9,
      data: {
        ...defaultApplicationState(),
        projects: [{ path: project, name: "Project", addedAt: timestamp, lastOpenedAt: timestamp }],
      },
    }),
  );
  await writeFile(join(userData, "window-state.json"), windowState({ project, theme: "dark" }));

  const launch = () =>
    electron.launch({
      args: [repository],
      cwd: repository,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        ELECTRON_RENDERER_URL: "",
        CAKE_HOME: cakeHome,
        CAKE_ELECTRON_USER_DATA: userData,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
  const expectLoaded = async (image: Locator) => {
    await expect(image).toBeVisible({ timeout: 20_000 });
    await expect
      .poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth))
      .toBe(width);
  };
  let application = await launch();
  try {
    let page = await application.firstWindow();
    const pane = page.locator(`[data-slot="session-pane"][data-session-id="${sessionId}"]`);
    await openSessionById(page, sessionId);
    await expectLoaded(pane.getByRole("img", { name: "New toolbar" }));
    await pane.getByRole("button", { name: "Merge & resolve" }).click({ timeout: 20_000 });
    await expect.poll(() => existsSync(checkout), { timeout: 30_000 }).toBe(false);
    await expect
      .poll(async () => readFile(join(cakeHome, "state", "worktrees.json"), "utf8"))
      .toContain('"resolved"');
    expect(await readFile(join(project, "node_modules", "installed.js"), "utf8")).toBe(
      "installed\n",
    );
    expect(await readdir(join(cakeHome, "state", "saved-images"))).toHaveLength(2);

    // A new process has nothing cached.
    await application.close();
    application = await launch();
    page = await application.firstWindow();
    await openResolvedSessionById(page, sessionId);
    const resolvedPane = page.locator(`[data-slot="session-pane"][data-session-id="${sessionId}"]`);
    await expect(resolvedPane.getByText("Resolved session", { exact: true })).toBeVisible();
    await expectLoaded(resolvedPane.getByRole("img", { name: "New toolbar" }));
    await page.screenshot({ path: testInfo.outputPath("session-after-deletion.png") });

    await openProjectChat(page, "Project");
    await expectLoaded(page.getByRole("img", { name: "Comparison" }));
    const card = (await openBackgroundWork(page))
      .locator('[data-slot="session-message"]')
      .filter({ hasText: "Build the toolbar" });
    const disclosure = card.locator('[data-slot="response-disclosure"]').first();
    await expect(disclosure).toBeVisible();
    if ((await disclosure.getAttribute("aria-expanded")) === "false") await disclosure.click();
    await expectLoaded(card.getByRole("img", { name: "New toolbar" }));
    await page.screenshot({ path: testInfo.outputPath("project-chat-after-deletion.png") });
  } finally {
    await application.close();
    await rm(directory, { recursive: true, force: true });
  }
});
