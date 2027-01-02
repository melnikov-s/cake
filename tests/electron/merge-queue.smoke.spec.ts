import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import {
  defaultApplicationState,
  defaultProjectSettings,
} from "../../src/contracts/application/application-data";
import { projectChatSessionId } from "../../src/domain/cake-chats/cakeChatLocations";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { windowState } from "../fixtures/window-state";
import { readStateDocument } from "../helpers/state-document";

/**
 * jsdom proves the view and the queue's rules. This proves what only the real app can:
 * that a click in the window runs the project's own command in a shell and moves its real branch.
 */
const repository = resolve(import.meta.dirname, "../..");
const createdAt = new Date(0).toISOString();
const sessions = [
  { id: "00000000-0000-4000-8000-000000000001", title: "Add the first file", file: "first.txt" },
  { id: "00000000-0000-4000-8000-000000000002", title: "Add the second file", file: "second.txt" },
  { id: "00000000-0000-4000-8000-000000000003", title: "Add the third file", file: "third.txt" },
];

const sidebar = (page: Page) => page.getByRole("complementary", { name: "Workspace", exact: true });

test("the merge queue view starts chosen work, merges it and shows a failing check", async ({}, testInfo) => {
  test.setTimeout(120_000);
  const root = await realpath(await mkdtemp(join(tmpdir(), "cake-merge-queue-")));
  const [home, userData, project, plain] = ["cake-home", "user-data", "project", "plain"].map(
    (name) => join(root, name),
  ) as [string, string, string, string];
  const state = join(home, "state");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=Cake", "-c", "user.email=cake@example.test", ...args], {
      cwd,
      encoding: "utf8",
    }).trim();
  const commitFile = async (cwd: string, file: string) => {
    await writeFile(join(cwd, file), `${file}\n`);
    git(cwd, "add", file);
    git(cwd, "commit", "-qm", `Add ${file}`);
    return git(cwd, "rev-parse", "HEAD");
  };
  const mainFiles = () => git(project, "ls-tree", "--name-only", "main").split("\n");
  const saved = async () => {
    const { autoMergeEnabled, settings } = (
      await readStateDocument(join(state, "application.json"))
    ).data.projects.find((item: { path: string }) => item.path === project);
    return { autoMerge: autoMergeEnabled, start: settings.mergeBatchStart };
  };
  try {
    await Promise.all(
      [userData, project, plain, state].map((path) => mkdir(path, { recursive: true })),
    );
    git(project, "init", "-q", "-b", "main");
    git(project, "config", "user.name", "Cake");
    git(project, "config", "user.email", "cake@example.test");
    await commitFile(project, "base.txt");
    const check = join(root, "check.sh");
    await writeFile(
      check,
      `if [ -e broken.txt ]; then echo "FAIL  sidebar.test.ts > counts rows"; exit 1; fi\n`,
    );
    const work = [];
    for (const [index, session] of sessions.entries()) {
      const worktreePath = join(root, `worktree-${index}`);
      git(project, "worktree", "add", "-q", "-b", `agent/work-${index}`, worktreePath);
      const commit = await commitFile(worktreePath, session.file);
      work.push({ ...session, worktreePath, branch: `agent/work-${index}`, commit });
      const directory = cakeWorkspaceSessionDirectory(worktreePath, join(home, "pi", "sessions"));
      await mkdir(directory, { recursive: true });
      await writeFile(
        join(directory, `1970-01-01T00-00-00-000Z_${session.id}.jsonl`),
        [
          { type: "session", version: 3, id: session.id, timestamp: createdAt, cwd: worktreePath },
          {
            type: "session_info",
            id: "title",
            parentId: null,
            timestamp: createdAt,
            name: session.title,
          },
          {
            type: "message",
            id: "message",
            parentId: "title",
            timestamp: createdAt,
            message: { role: "user", content: session.title, timestamp: 0 },
          },
        ]
          .map((entry) => `${JSON.stringify(entry)}\n`)
          .join(""),
      );
    }
    const requester = projectChatSessionId(project);
    await Promise.all([
      writeFile(
        join(userData, "window-state.json"),
        windowState({ project, projects: [project, plain] }),
      ),
      writeFile(
        join(state, "application.json"),
        JSON.stringify({
          version: 11,
          data: {
            ...defaultApplicationState(),
            projects: [project, plain].map((path) => ({
              path,
              name: path === project ? "queued" : "plain",
              addedAt: createdAt,
              lastOpenedAt: createdAt,
              autoMergeEnabled: path === plain,
              ...(path === project
                ? {
                    settings: {
                      ...defaultProjectSettings(),
                      mergeCheckCommand: `test -e base.txt && sh '${check}'`,
                      // Saved before this was a setting of its own.
                      mergeBatchStart: undefined,
                    },
                  }
                : null),
            })),
          },
        }),
      ),
      writeFile(
        join(state, "worktrees.json"),
        JSON.stringify({
          schemaVersion: 1,
          records: work.map(({ worktreePath, branch }) => ({
            projectPath: project,
            worktreePath,
            branch,
            baseBranch: "main",
            createdAt,
          })),
        }),
      ),
      writeFile(
        join(state, "session-families.json"),
        JSON.stringify({
          version: 12,
          data: {
            families: [],
            turns: [],
            sessionPurposes: work.map(({ id }) => ({
              sessionId: id,
              projectPath: project,
              purpose: "delegated",
              createdPurpose: "delegated",
            })),
            spawnedSessions: work.map(({ id, title, worktreePath }) => ({
              sessionId: id,
              projectPath: project,
              workingDirectory: worktreePath,
              title,
              requester: { sessionId: requester, title: "Project Chat", kind: "cake-chat" },
              reportDelivered: true,
              handoffSettled: true,
            })),
            autoMergeRequests: work.map(({ id, worktreePath, commit }) => ({
              id: `queued-${id}`,
              sessionId: id,
              projectPath: project,
              workspacePath: worktreePath,
              coordinatorSessionId: requester,
              commit,
              epoch: "earlier",
              runId: "earlier",
              settledAt: createdAt,
              state: "ready",
              readyToMerge: true,
              queuedAt: Date.now(),
            })),
          },
        }),
      ),
    ]);
    const app = await electron.launch({
      args: [repository],
      cwd: repository,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: userData,
        CAKE_HOME: home,
        PI_CODING_AGENT_DIR: join(home, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    try {
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1200, height: 800 });
      const openSessions = async (name: string) => {
        await page
          .getByRole("button", { name: `Open Project Chat for ${name}`, exact: true })
          .click();
        await sidebar(page)
          .getByRole("button", { name: /^Project Sessions/ })
          .click();
      };
      // Both projects have the Auto-merge switch. Only one has a queue to open.
      const row = sidebar(page).getByRole("button", { name: /^Merge queue: / });
      const autoMerge = sidebar(page).getByRole("switch", { name: /^Auto-merge:/ });
      await openSessions("plain");
      await expect(autoMerge).toBeChecked();
      await expect(row).toHaveCount(0);
      await openSessions("queued");
      await expect(autoMerge).not.toBeChecked();

      await row.click();
      const view = page.locator('[data-slot="merge-queue-view"]');
      const headline = view.getByRole("heading", { level: 1 });
      const button = (name: string) => view.getByRole("button", { name, exact: true });
      await expect(headline).toHaveText("3 sessions wait for you to start");
      await expect(page.getByRole("combobox", { name: "Message Project Chat" })).toHaveCount(0);
      // Hold the work while switching: with no other workers an automatic batch would start now.
      const selectAll = view.getByRole("checkbox", { name: "Select all" });
      await selectAll.check();
      await button("Hold").click();
      await expect(headline).toHaveText("3 sessions held");
      await button("Settings").click();
      const settings = page.getByRole("dialog", { name: "Merge queue settings" });
      await settings.getByRole("button", { name: "Automatically" }).click();
      await expect(settings.getByRole("textbox", { name: "Maximum wait in minutes" })).toHaveValue(
        "15",
      );
      await expect(headline).toHaveText("3 sessions held");
      expect(await saved()).toEqual({ autoMerge: false, start: "automatic" });
      await settings.getByRole("button", { name: "When I start it" }).click();
      await expect(settings.getByRole("button", { name: "When I start it" })).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await button("Settings").click();
      await selectAll.check();
      await button("Release").click();
      await expect(headline).toHaveText("3 sessions wait for you to start");
      await selectAll.uncheck();
      expect(await saved()).toEqual({ autoMerge: false, start: "manual" });
      expect(mainFiles()).toEqual(["base.txt"]);

      for (const { title } of work.slice(0, 2))
        await view.getByRole("checkbox", { name: `Select ${title}`, exact: true }).check();
      await button("Check and merge 2 selected").click();
      await button("History").click();
      const history = view.getByRole("region", { name: "History", exact: true });
      await expect(history.getByText("Merged 2 sessions", { exact: true })).toBeVisible({
        timeout: 45_000,
      });
      await button("Queue").click();
      expect(mainFiles()).toEqual(["base.txt", "first.txt", "second.txt"]);
      await expect(headline).toHaveText("1 session waits for you to start");

      const broken = await commitFile(project, "broken.txt");
      await button("Check and merge all").click();
      const problem = view.getByRole("region", { name: "Problem", exact: true });
      // No model is signed in here, so the agent that gets the batch cannot work.
      await expect(headline).toHaveText(/^(No agent could start|The agent failed)$/, {
        timeout: 45_000,
      });
      await expect(
        problem.getByText("sidebar.test.ts > counts rows", { exact: true }),
      ).toBeVisible();
      await expect(row).toHaveAccessibleName("Merge queue: Stopped");
      expect(git(project, "rev-parse", "main")).toBe(broken);
      await page.mouse.move(1, 1);
      const screenshot = testInfo.outputPath("merge-queue-stopped.png");
      await page.screenshot({ path: screenshot });
      await testInfo.attach("Stopped merge queue", { path: screenshot, contentType: "image/png" });
    } finally {
      await app.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
