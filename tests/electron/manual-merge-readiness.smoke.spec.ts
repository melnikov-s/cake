import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { windowState } from "../fixtures/window-state";
import { openResolvedSessionById, openSessionById } from "./fixtures/workspace-navigation";

const execFileAsync = promisify(execFile);
const repositoryRoot = resolve(import.meta.dirname, "../..");

const sessionEntries = (sessionId: string, cwd: string, text: string) => {
  const timestamp = new Date(0).toISOString();
  return [
    { type: "session", version: 3, id: sessionId, timestamp, cwd },
    {
      type: "message",
      id: `${sessionId}-user-1`,
      parentId: null,
      timestamp,
      message: { role: "user", content: [{ type: "text", text }], timestamp: 0 },
    },
  ];
};

// Explicit manual landing must not depend on readiness or failed automatic recovery intent.
for (const retainedAutomaticIntent of [false, true]) {
  test(`manual Merge & resolve needs no readiness (retained automatic intent=${retainedAutomaticIntent})`, async ({}, testInfo) => {
    test.setTimeout(90_000);
    const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-family-merge-resolve-"));
    const userData = join(temporaryRoot, "user-data");
    const project = join(temporaryRoot, "project");
    const worktreePath = join(temporaryRoot, "project-worktree");
    const cakeHome = join(temporaryRoot, "cake-home");
    const parent = "family-parent";
    const children = [
      { sessionId: "family-child-1", parentSessionId: parent },
      { sessionId: "family-child-2", parentSessionId: parent },
      { sessionId: "family-grandchild", parentSessionId: "family-child-1" },
    ];
    await Promise.all([mkdir(userData, { recursive: true }), mkdir(project, { recursive: true })]);
    const git = (args: string[], cwd = project) => execFileAsync("git", args, { cwd });
    await git(["init", "-b", "main"]);
    await git(["config", "user.email", "cake@example.test"]);
    await git(["config", "user.name", "Cake Test"]);
    await writeFile(join(project, "README.md"), "fixture\n");
    await git(["add", "-A"]);
    await git(["commit", "-m", "fixture"]);
    const baseCommit = (await git(["rev-parse", "HEAD"])).stdout.trim();
    await git(["worktree", "add", "-b", "agent/family", worktreePath]);
    await writeFile(join(worktreePath, "family.ts"), "export const family = true;\n");
    await git(["add", "-A"], worktreePath);
    await git(["commit", "-m", "family work"], worktreePath);

    const sessionDirectory = cakeWorkspaceSessionDirectory(
      worktreePath,
      join(cakeHome, "pi", "sessions"),
    );
    await mkdir(sessionDirectory, { recursive: true });
    await mkdir(join(cakeHome, "state"), { recursive: true });
    await Promise.all(
      [parent, ...children.map((child) => child.sessionId)].map((sessionId) =>
        writeFile(
          join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
          `${sessionEntries(sessionId, worktreePath, sessionId)
            .map((entry) => JSON.stringify(entry))
            .join("\n")}\n`,
        ),
      ),
    );
    await writeFile(
      join(cakeHome, "state", "worktrees.json"),
      JSON.stringify({
        schemaVersion: 1,
        records: [
          {
            projectPath: project,
            worktreePath,
            branch: "agent/family",
            baseBranch: "main",
            baseCommit,
            state: "active",
            ...(retainedAutomaticIntent
              ? { pendingStrategy: "preserve", pendingAutomaticLanding: true }
              : {}),
            createdAt: new Date(0).toISOString(),
          },
        ],
      }),
    );
    await writeFile(
      join(cakeHome, "state", "session-families.json"),
      JSON.stringify({
        version: 7,
        data: {
          families: [
            {
              familyId: "family-1",
              parentSessionId: parent,
              projectPath: project,
              workingDirectory: worktreePath,
              managedWorktreePath: worktreePath,
              createdAt: new Date(0).toISOString(),
              children: children.map((child, index) => ({
                ...child,
                requestId: `request-${index}`,
                workingDirectory: worktreePath,
                createdAt: new Date(0).toISOString(),
              })),
            },
          ],
          turns: [],
          spawnedSessions: [],
        },
      }),
    );
    await writeFile(
      join(userData, "window-state.json"),
      windowState({ project, workingDirectory: worktreePath, sessionId: parent, theme: "system" }),
    );
    await writeFile(
      join(cakeHome, "state", "application.json"),
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          {
            path: project,
            name: "project",
            addedAt: new Date(0).toISOString(),
            lastOpenedAt: new Date(0).toISOString(),
          },
        ],
      }),
    );

    const application = await electron.launch({
      args: [repositoryRoot],
      cwd: repositoryRoot,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        ELECTRON_RENDERER_URL: "",
        CAKE_ELECTRON_USER_DATA: userData,
        CAKE_HOME: cakeHome,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    try {
      const page = await application.firstWindow();
      if (!retainedAutomaticIntent) {
        // Loaded descendants observe the same landing; none may emit a success toast.
        for (const child of children.slice(0, 2)) await openSessionById(page, child.sessionId);
      }
      await openSessionById(page, parent);
      const parentPane = page.locator(`[data-slot="session-pane"][data-session-id="${parent}"]`);
      await expect(parentPane).toBeVisible();
      await parentPane.getByRole("combobox", { name: "Message", exact: true }).click();
      const mergeAndResolve = parentPane.getByRole("button", { name: "Merge & resolve" });
      await expect(mergeAndResolve).toBeVisible({ timeout: 20_000 });
      await expect(mergeAndResolve).toBeEnabled();
      await page.screenshot({ path: testInfo.outputPath("manual-merge-before.png") });
      await mergeAndResolve.click();

      await expect.poll(() => existsSync(worktreePath), { timeout: 20_000 }).toBe(false);
      // Checkout removal precedes publication of the durable resolved record.
      await expect
        .poll(async () => {
          const worktrees = JSON.parse(
            await readFile(join(cakeHome, "state", "worktrees.json"), "utf8"),
          );
          return worktrees.records;
        })
        .toEqual([
          expect.objectContaining({
            worktreePath,
            state: "resolved",
            resolvedFrom: "landed",
          }),
        ]);
      expect((await git(["log", "-1", "--format=%s"])).stdout.trim()).toBe("family work");
      // A resolved Session returns to its owning Project Chat (bba9166d, 558a1c58); reopening
      // its retained history shows the resolved notice.
      await expect(
        page.getByRole("combobox", { name: "Message Project Chat", exact: true }),
      ).toBeVisible();
      const toasts = page.locator('[aria-live="polite"] > [role="status"]');
      await expect(toasts).toHaveCount(0);
      await openResolvedSessionById(page, parent);
      await expect(parentPane.getByText("Resolved session", { exact: true })).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath("manual-merge-after.png") });
    } finally {
      await application.close();
      await rm(temporaryRoot, { recursive: true, force: true });
    }
  });
}
