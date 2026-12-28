import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect } from "@playwright/test";
import { defaultApplicationState } from "../../src/contracts/application/application-data.ts";
import { chooseNextNativeMenuItem } from "../../tests/electron/fixtures/native-menu.ts";
import { windowState } from "../../tests/fixtures/window-state.ts";
import type { VisualCaptureScenario } from "./scenarios.ts";

const worktrees = [
  { name: "faster-search-4be1f0", title: "Try a faster search index" },
  { name: "sidebar-counts-90c2ad", title: "Fix the sidebar counts", merged: true },
  { name: "passkey-sign-in-27d5f8", title: "Sign in with a passkey", file: "notes/passkeys.md" },
  { name: "release-notes-1a5454", title: "Tidy the release notes", file: "preview.log" },
];

/** Real worktrees of resolved sessions, checked by the real backend. */
export const resolvedWorktreesScenario: VisualCaptureScenario = {
  name: "resolved-worktrees",
  description: "Delete Resolved Worktrees: what goes, and what stays and why",
  states: ["default"],
  async seed(paths, theme) {
    const git = (cwd: string, ...args: string[]) =>
      execFileSync("git", ["-c", "user.name=Cake", "-c", "user.email=cake@example.test", ...args], {
        cwd,
        stdio: "ignore",
      });
    const state = join(paths.cakeHome, "state");
    const createdAt = new Date(0).toISOString();
    await Promise.all(
      [paths.userData, paths.project, state].map((path) => mkdir(path, { recursive: true })),
    );
    git(paths.project, "init", "-b", "main");
    await writeFile(join(paths.project, ".gitignore"), "*.log\n");
    git(paths.project, "add", "-A");
    git(paths.project, "commit", "-m", "Base");
    const records = [];
    for (const [index, { name, title, merged, file }] of worktrees.entries()) {
      const worktreePath = resolve(paths.project, "..", name);
      const branch = `agent/${name}`;
      git(paths.project, "worktree", "add", "-b", branch, worktreePath);
      if (!merged) git(worktreePath, "commit", "--allow-empty", "-m", title);
      if (file) {
        await mkdir(join(worktreePath, file, ".."), { recursive: true });
        await writeFile(join(worktreePath, file), "Only here\n");
      }
      records.push({
        projectPath: paths.project,
        worktreePath,
        branch,
        baseBranch: "main",
        createdAt,
      });
      const id = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
      // The archive takes over this older folder of resolved sessions on its first read.
      const sessions = join(
        paths.cakeHome,
        "pi",
        "resolved-sessions",
        `--${worktreePath.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`,
      );
      await mkdir(sessions, { recursive: true });
      await writeFile(
        join(sessions, `1970-01-01T00-00-00-000Z_${id}.jsonl`),
        [
          { type: "session", version: 3, id, timestamp: createdAt, cwd: worktreePath },
          { type: "session_info", id: "title", parentId: null, timestamp: createdAt, name: title },
          {
            type: "message",
            id: "question",
            parentId: "title",
            timestamp: createdAt,
            message: { role: "user", content: title, timestamp: 0 },
          },
        ]
          .map((entry) => JSON.stringify(entry))
          .join("\n") + "\n",
      );
    }
    await writeFile(join(state, "worktrees.json"), JSON.stringify({ schemaVersion: 1, records }));
    await writeFile(
      join(paths.userData, "window-state.json"),
      windowState({ project: paths.project, theme }),
    );
    await writeFile(
      join(state, "application.json"),
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          projects: [
            { path: paths.project, name: "Atlas", addedAt: createdAt, lastOpenedAt: createdAt },
          ],
        },
      }),
    );
  },
  async prepare(page, _state, application) {
    if (!application) throw new Error("The project menu requires isolated Electron");
    const project = page.getByRole("button", { name: "Open Project Chat for Atlas", exact: true });
    // The menu counts worktrees, so wait until the window has the catalog.
    await project.click();
    await page
      .getByRole("group", { name: "Workspace content" })
      .getByRole("button", { name: /^Project Sessions,/ })
      .click();
    await page.getByRole("button", { name: "Resolved sessions", exact: true }).click();
    await expect(page.getByText(worktrees[0]!.title, { exact: true })).toBeVisible();
    await chooseNextNativeMenuItem(application, `Delete Resolved Worktrees (${worktrees.length})`);
    await project.click({ button: "right" });
    const dialog = page.getByRole("alertdialog", { name: "Delete resolved worktrees?" });
    // The first check also reads the older session folders.
    await expect(dialog.getByText("Checking worktrees")).toHaveCount(0, { timeout: 30_000 });
    await expect(dialog).toContainText(/Delete 2.*Keep 2/s);
    await page.mouse.move(1, 1);
  },
  region: (page) => page.getByRole("alertdialog", { name: "Delete resolved worktrees?" }),
};
