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

const execFileAsync = promisify(execFile);
import { createSessionInProject, openSession, showSessions } from "./fixtures/workspace-navigation";
import {
  fixtureDefaultPreset,
  startFixtureModelServer,
  writeFixtureModels,
} from "./fixtures/fixture-model";

const repositoryRoot = resolve(import.meta.dirname, "../..");

const sessionEntries = (sessionId: string, worktreePath: string) => {
  const timestamp = new Date(0).toISOString();
  return [
    { type: "session", version: 3, id: sessionId, timestamp, cwd: worktreePath },
    {
      type: "message",
      id: `${sessionId}-user-1`,
      parentId: null,
      timestamp,
      message: { role: "user", content: [{ type: "text", text: "Finished work" }], timestamp: 0 },
    },
  ];
};

test("chooses an isolated worktree without disturbing the new-chat composer", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-worktree-pill-"));
  const userData = join(temporaryRoot, "user-data");
  const project = join(temporaryRoot, "project");
  const cakeHome = join(temporaryRoot, "cake-home");
  await Promise.all([mkdir(userData, { recursive: true }), mkdir(project, { recursive: true })]);
  await execFileAsync("git", ["init", "-b", "main"], { cwd: project });
  await execFileAsync("git", ["config", "user.email", "cake@example.test"], { cwd: project });
  await execFileAsync("git", ["config", "user.name", "Cake Test"], { cwd: project });
  await writeFile(join(project, "README.md"), "fixture\n");
  await execFileAsync("git", ["add", "-A"], { cwd: project });
  await execFileAsync("git", ["commit", "-m", "fixture"], { cwd: project });
  await writeFile(join(userData, "window-state.json"), windowState({ project, theme: "system" }));
  await mkdir(join(cakeHome, "state"), { recursive: true });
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
      // New Sessions start only with a model (81eb383b); the fixture keeps the turn streaming.
      ...fixtureDefaultPreset(),
    }),
  );
  const models = await startFixtureModelServer();
  await writeFixtureModels(cakeHome, { baseUrl: models.baseUrl });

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

  try {
    const page = await application.firstWindow();
    await showSessions(page);
    await expect(page.getByRole("button", { name: "New session", exact: true })).toBeVisible({
      timeout: 20_000,
    });
    await createSessionInProject(page, /^project(?: |$)/i);
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    await expect(composer).toBeVisible({ timeout: 20_000 });
    const newWorktree = page.getByRole("button", { name: "New worktree" });
    await expect(newWorktree).toBeVisible({ timeout: 5_000 });
    const currentCheckout = page.getByRole("button", { name: "Current checkout" });
    await expect(currentCheckout).toBeVisible();
    await expect(page.getByRole("button", { name: "Choose existing worktree" })).toBeDisabled();

    await application.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]!.setContentSize(520, 800);
    });
    const configurationPill = page.getByTestId("worktree-pill");
    await expect
      .poll(() =>
        configurationPill.evaluate((element) => element.scrollWidth <= element.clientWidth),
      )
      .toBe(true);
    await expect
      .poll(() => currentCheckout.evaluate((element) => element.clientWidth))
      .toBeLessThanOrEqual(32);
    await expect
      .poll(() =>
        currentCheckout.evaluate((element) => {
          const icon = element.querySelector(":scope > svg");
          if (!icon) return Number.POSITIVE_INFINITY;
          const buttonBounds = element.getBoundingClientRect();
          const iconBounds = icon.getBoundingClientRect();
          return Math.abs(
            buttonBounds.left + buttonBounds.width / 2 - (iconBounds.left + iconBounds.width / 2),
          );
        }),
      )
      .toBeLessThan(1);
    await expect(currentCheckout).toHaveAccessibleName("Current checkout");
    await currentCheckout.hover();
    await expect(page.getByRole("tooltip", { name: "Current checkout" })).toBeVisible();

    await newWorktree.click();
    await expect(newWorktree).toHaveAttribute("aria-pressed", "true");
    const initialChat = await page.locator('[data-slot="chat"]').elementHandle();
    expect(initialChat).not.toBeNull();
    await expect(composer).toBeFocused();
    await composer.pressSequentially("Build this in isolation");
    await expect(composer).toHaveValue("Build this in isolation");
    const send = page.getByRole("button", { name: "Send" });
    await expect(send).toBeEnabled();
    await send.click();
    await expect(composer).toHaveValue("", { timeout: 20_000 });
    await expect(page.getByText(/Session ID collision detected/)).toHaveCount(0);
    await expect(
      page.locator(".transcript").getByText("Build this in isolation", { exact: true }),
    ).toBeVisible();
    expect(await initialChat!.evaluate((element) => element.isConnected)).toBe(true);
    expect(
      await initialChat!.evaluate(
        (element) => document.querySelector('[data-slot="chat"]') === element,
      ),
    ).toBe(true);
    const pill = page.getByTestId("worktree-pill");
    await expect(pill).toBeVisible();
    const merge = page.getByRole("button", { name: "Merge", exact: true });
    await expect(merge).toBeVisible({ timeout: 5_000 });

    const resizePillTo = async (targetWidth: number) => {
      await pill.evaluate((element, width) => {
        element.style.width = `${width}px`;
        element.style.maxWidth = "none";
        element.style.flex = "none";
      }, targetWidth);
      await expect
        .poll(() => pill.evaluate((element) => element.getBoundingClientRect().width))
        .toBe(targetWidth);
    };

    // The branch uses the available toolbar space instead of disappearing at a fixed breakpoint.
    await resizePillTo(680);
    const branch = page.getByTestId("worktree-branch");
    const branchLabel = (await branch.textContent())?.trim();
    if (!branchLabel) throw new Error("Expected a worktree branch label");
    const visibleBranchLabel = branch.getByText(branchLabel, { exact: true });
    await expect
      .poll(() => visibleBranchLabel.evaluate((element) => getComputedStyle(element).position))
      .toBe("static");
    await expect
      .poll(() =>
        visibleBranchLabel.evaluate((element) => element.scrollWidth <= element.clientWidth),
      )
      .toBe(true);
    await branch.hover();
    await expect(page.getByRole("tooltip", { name: branchLabel })).toBeVisible();

    await resizePillTo(560);
    await expect.poll(() => merge.evaluate((element) => element.clientWidth)).toBeGreaterThan(32);
    await expect
      .poll(() =>
        page
          .getByTestId("worktree-pill-toolbar")
          .evaluate((element) => element.scrollWidth <= element.clientWidth),
      )
      .toBe(true);

    // At the next breakpoint, actions retain their icons and accessible names only.
    await resizePillTo(450);
    await expect
      .poll(() => pill.evaluate((element) => element.scrollWidth <= element.clientWidth))
      .toBe(true);
    await expect
      .poll(() => merge.evaluate((element) => element.clientWidth))
      .toBeLessThanOrEqual(32);
  } finally {
    await application.close();
    await models.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("filters existing worktrees from the keyboard in the new-chat composer", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-existing-worktree-picker-"));
  const userData = join(temporaryRoot, "user-data");
  const project = join(temporaryRoot, "project");
  const cakeHome = join(temporaryRoot, "cake-home");
  const worktrees = [
    { branch: "run-pages-via-api-53c116", title: "Run pages: read run data through the API" },
    { branch: "team-capacity-c48410", title: "Team capacity planning" },
    { branch: "stats-whitespace-77ad20", title: "Stats page trailing whitespace" },
  ];
  await Promise.all([mkdir(userData, { recursive: true }), mkdir(project, { recursive: true })]);
  const git = (args: string[]) => execFileAsync("git", args, { cwd: project });
  await git(["init", "-b", "main"]);
  await git(["config", "user.email", "cake@example.test"]);
  await git(["config", "user.name", "Cake Test"]);
  await writeFile(join(project, "README.md"), "fixture\n");
  await git(["add", "-A"]);
  await git(["commit", "-m", "fixture"]);
  const records = [];
  for (const [index, worktree] of worktrees.entries()) {
    const worktreePath = join(temporaryRoot, "worktrees", worktree.branch);
    await git(["worktree", "add", "-b", `agent/${worktree.branch}`, worktreePath]);
    const sessionId = `existing-worktree-${index}`;
    const timestamp = new Date(Date.UTC(2026, 0, 1) - index * 60_000).toISOString();
    const sessionDirectory = cakeWorkspaceSessionDirectory(
      worktreePath,
      join(cakeHome, "pi", "sessions"),
    );
    await mkdir(sessionDirectory, { recursive: true });
    await writeFile(
      join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
      `${[
        { type: "session", version: 3, id: sessionId, timestamp, cwd: worktreePath },
        { type: "session_info", id: "title", parentId: null, timestamp, name: worktree.title },
        ...sessionEntries(sessionId, worktreePath).slice(1),
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n")}\n`,
    );
    records.push({
      projectPath: project,
      worktreePath,
      branch: `agent/${worktree.branch}`,
      baseBranch: "main",
      state: "active",
      createdAt: timestamp,
    });
  }
  await mkdir(join(cakeHome, "state"), { recursive: true });
  await writeFile(
    join(cakeHome, "state", "worktrees.json"),
    JSON.stringify({ schemaVersion: 1, records }),
  );
  await writeFile(join(userData, "window-state.json"), windowState({ project, theme: "system" }));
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
      CAKE_ELECTRON_USER_DATA: userData,
      CAKE_HOME: cakeHome,
      PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });

  try {
    const page = await application.firstWindow();
    await showSessions(page);
    const newChat = page.getByRole("button", { name: "New session", exact: true });
    await expect(newChat).toBeVisible({ timeout: 20_000 });
    await createSessionInProject(page, /^project(?: |$)/i);
    const trigger = page.getByRole("button", { name: "Choose existing worktree" });
    await expect(trigger).toBeEnabled({ timeout: 20_000 });
    await trigger.click();

    const picker = page.getByRole("dialog", { name: "Existing worktrees" });
    const filter = picker.getByRole("combobox", { name: "Filter worktrees" });
    const options = picker.getByRole("option");
    await expect(filter).toBeFocused();
    await expect(options).toHaveCount(3);

    // Rows are separated: each option sits entirely below the previous one.
    const bounds = await options.evaluateAll((elements) =>
      elements.map((element) => element.getBoundingClientRect()),
    );
    for (let index = 1; index < bounds.length; index++)
      expect(bounds[index]!.top).toBeGreaterThanOrEqual(bounds[index - 1]!.bottom - 0.5);

    await page.keyboard.type("C48410");
    await expect(options).toHaveCount(1);
    await expect(options.first()).toHaveAttribute("aria-selected", "true");
    await page.keyboard.type("x");
    await expect(picker.getByRole("status")).toHaveText("No matching worktrees");

    await page.keyboard.press("Escape");
    await expect(filter).toHaveValue("");
    await expect(filter).toBeFocused();
    await expect(options).toHaveCount(3);

    await page.keyboard.type("page");
    await expect(options).toHaveCount(2);
    await page.keyboard.press("ArrowDown");
    await expect(picker.getByRole("option", { selected: true })).toContainText(
      "Stats page trailing whitespace",
    );
    await page.keyboard.press("Enter");
    await expect(picker).toHaveCount(0);
    await expect(trigger).toContainText("Stats page trailing whitespace");

    await trigger.click();
    await expect(filter).toBeFocused();
    await expect(picker.getByRole("option", { selected: true })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    await expect(trigger).toBeFocused();
  } finally {
    await application.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("keeps target-warning tooltips and merges directly while preserving dirty target changes", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-worktree-tooltip-"));
  const userData = join(temporaryRoot, "user-data");
  const project = join(temporaryRoot, "project");
  const worktreePath = join(temporaryRoot, "worktree");
  const cakeHome = join(temporaryRoot, "cake-home");
  const sessionId = "tooltip-session";
  const branchName = "verify-service-dependencies-4a5534";
  const warningText = "The merge target has uncommitted changes.";
  await Promise.all([mkdir(userData, { recursive: true }), mkdir(project, { recursive: true })]);
  const git = (args: string[], cwd = project) => execFileAsync("git", args, { cwd });
  await git(["init", "-b", "main"]);
  await git(["config", "user.email", "cake@example.test"]);
  await git(["config", "user.name", "Cake Test"]);
  await writeFile(join(project, "README.md"), "fixture\n");
  await git(["add", "-A"]);
  await git(["commit", "-m", "fixture"]);
  await git(["worktree", "add", "-b", `agent/${branchName}`, worktreePath]);
  await writeFile(join(project, "target.ts"), "export const target = true;\n");
  await git(["add", "-A"]);
  await git(["commit", "-m", "advance target"]);
  await writeFile(join(worktreePath, "change.ts"), "export const change = true;\n");
  await git(["add", "change.ts"], worktreePath);
  await git(["commit", "-m", "worktree change"], worktreePath);
  await writeFile(join(project, "README.md"), "uncommitted target edits\n");
  const initialTargetStatus = (await git(["status", "--porcelain"])).stdout;
  const sessionDirectory = cakeWorkspaceSessionDirectory(
    worktreePath,
    join(cakeHome, "pi", "sessions"),
  );
  await mkdir(sessionDirectory, { recursive: true });
  await writeFile(
    join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
    `${sessionEntries(sessionId, worktreePath)
      .map((entry) => JSON.stringify(entry))
      .join("\n")}\n`,
  );
  await mkdir(join(cakeHome, "state"), { recursive: true });
  await writeFile(
    join(cakeHome, "state", "worktrees.json"),
    JSON.stringify({
      schemaVersion: 1,
      records: [
        {
          projectPath: project,
          worktreePath,
          branch: `agent/${branchName}`,
          baseBranch: "main",
          state: "active",
          createdAt: new Date(0).toISOString(),
        },
      ],
    }),
  );
  await writeFile(
    join(userData, "window-state.json"),
    windowState({ project: worktreePath, sessionId, theme: "system" }),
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
      CAKE_ELECTRON_USER_DATA: userData,
      CAKE_HOME: cakeHome,
      // Isolate Pi too: the seeded Session lives under this Cake home, not the user's ~/.pi.
      PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });

  try {
    const page = await application.firstWindow();
    // Launch starts in global Cake Chat (40566199); open the seeded Session explicitly.
    await openSession(page, "Finished work");
    const branch = page.getByTestId("worktree-branch");
    const branchLabel = branch.getByText(branchName, { exact: true });
    const warning = page.getByTestId("worktree-target-warning");
    const tooltips = page.getByRole("tooltip");
    await expect(warning).toBeVisible({ timeout: 20_000 });
    await expect(warning).toHaveAccessibleName(warningText);
    await expect(page.getByRole("button", { name: "Rebase", exact: true })).toBeEnabled();

    // Enter the warning directly: entering a nested trigger must not also show the branch tooltip.
    await warning.hover();
    await expect(page.getByRole("tooltip", { name: warningText })).toBeVisible();
    await expect(tooltips).toHaveCount(1);

    await branchLabel.hover();
    await expect(tooltips).toHaveText(branchName);
    await warning.hover();
    await expect(tooltips).toHaveText(warningText);
    await branchLabel.hover();
    await expect(tooltips).toHaveText(branchName);
    await page.getByLabel("Message", { exact: true }).hover();
    await expect(tooltips).toHaveCount(0);

    // Keyboard focus must move between the two triggers without bubbling to the branch.
    await branch.focus();
    await expect(tooltips).toHaveText(branchName);
    await warning.focus();
    await expect(warning).toBeFocused();
    await expect(tooltips).toHaveText(warningText);
    await warning.press("Shift+Tab");
    await expect(branch).toBeFocused();
    await expect(tooltips).toHaveText(branchName);

    // Mixed input and a quick transition before the hover delay must still yield one tooltip.
    await warning.hover();
    await expect(tooltips).toHaveText(warningText);
    await page.getByLabel("Message", { exact: true }).focus();
    await page.getByLabel("Message", { exact: true }).hover();
    await expect(tooltips).toHaveCount(0);
    await branchLabel.hover();
    await warning.hover();
    await expect(tooltips).toHaveText(warningText);
    await page.getByLabel("Message", { exact: true }).hover();
    await expect(tooltips).toHaveCount(0);

    // Merge goes through native landing without another confirmation or a Pi commit turn.
    await page.getByRole("button", { name: "Merge", exact: true }).click();
    await expect(page.getByRole("button", { name: "Resolve", exact: true })).toBeVisible({
      timeout: 20_000,
    });
    expect(await readFile(join(project, "change.ts"), "utf8")).toBe(
      "export const change = true;\n",
    );
    await expect(warning).toBeVisible();
    // Travel from outside the pill so the tooltip sees a fresh pointer entry.
    await page.mouse.move(1, 1);
    await warning.hover();
    await expect(tooltips).toHaveText(warningText);
    expect((await git(["status", "--porcelain"])).stdout).toBe(initialTargetStatus);
    expect(await readFile(join(project, "README.md"), "utf8")).toBe("uncommitted target edits\n");
  } finally {
    await application.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("lands new commits from an already-landed worktree before resolving it", async () => {
  test.setTimeout(60_000);
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-landed-worktree-pill-"));
  const userData = join(temporaryRoot, "user-data");
  const project = join(temporaryRoot, "project");
  const worktreePath = join(temporaryRoot, "project-worktree");
  const cakeHome = join(temporaryRoot, "cake-home");
  const sessionId = "landed-worktree-session";
  await Promise.all([mkdir(userData, { recursive: true }), mkdir(project, { recursive: true })]);
  await execFileAsync("git", ["init", "-b", "main"], { cwd: project });
  await execFileAsync("git", ["config", "user.email", "cake@example.test"], { cwd: project });
  await execFileAsync("git", ["config", "user.name", "Cake Test"], { cwd: project });
  await writeFile(join(project, "README.md"), "fixture\n");
  await execFileAsync("git", ["add", "-A"], { cwd: project });
  await execFileAsync("git", ["commit", "-m", "fixture"], { cwd: project });
  await execFileAsync("git", ["worktree", "add", "-b", "agent/finished", worktreePath], {
    cwd: project,
  });
  const baseCommit = (
    await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: project })
  ).stdout.trim();
  await execFileAsync("git", ["branch", "upstream", baseCommit], { cwd: project });
  await writeFile(join(worktreePath, "README.md"), "old child patch\n");
  await execFileAsync("git", ["add", "-A"], { cwd: worktreePath });
  await execFileAsync("git", ["commit", "-m", "already landed patch"], { cwd: worktreePath });
  const landedSourceCommit = (
    await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: worktreePath })
  ).stdout.trim();
  await execFileAsync("git", ["merge", "--ff-only", "agent/finished"], { cwd: project });
  await execFileAsync("git", ["checkout", "upstream"], { cwd: project });
  await writeFile(join(project, "README.md"), "upstream change\n");
  await execFileAsync("git", ["add", "-A"], { cwd: project });
  await execFileAsync("git", ["commit", "-m", "upstream change"], { cwd: project });
  await execFileAsync("git", ["checkout", "main"], { cwd: project });
  await expect(execFileAsync("git", ["rebase", "upstream"], { cwd: project })).rejects.toThrow();
  await writeFile(join(project, "README.md"), "conflict-resolved old patch and upstream change\n");
  await execFileAsync("git", ["add", "-A"], { cwd: project });
  await execFileAsync("git", ["-c", "core.editor=true", "rebase", "--continue"], { cwd: project });
  const sessionDirectory = cakeWorkspaceSessionDirectory(
    worktreePath,
    join(cakeHome, "pi", "sessions"),
  );
  await mkdir(sessionDirectory, { recursive: true });
  await writeFile(
    join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
    `${sessionEntries(sessionId, worktreePath)
      .map((entry) => JSON.stringify(entry))
      .join("\n")}\n`,
  );
  await mkdir(join(cakeHome, "state"), { recursive: true });
  await writeFile(
    join(cakeHome, "state", "worktrees.json"),
    JSON.stringify({
      schemaVersion: 1,
      records: [
        {
          projectPath: project,
          worktreePath,
          branch: "agent/finished",
          baseBranch: "main",
          baseCommit,
          landedSourceCommit,
          state: "landed",
          createdAt: new Date(0).toISOString(),
        },
      ],
    }),
  );
  await writeFile(
    join(userData, "window-state.json"),
    windowState({ project: worktreePath, sessionId, theme: "system" }),
  );
  await mkdir(join(cakeHome, "state"), { recursive: true });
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
      CAKE_ELECTRON_USER_DATA: userData,
      CAKE_HOME: cakeHome,
      PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });

  try {
    const page = await application.firstWindow();
    // Launch starts in global Cake Chat (40566199); open the seeded Session explicitly.
    await openSession(page, "Finished work");
    await expect(page.getByRole("button", { name: "Resolve", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Land new commit/ })).toHaveCount(0);
    await expect(page.getByText(/new commits? since landing/)).toHaveCount(0);

    await writeFile(join(worktreePath, "scratch.txt"), "uncommitted later work\n");
    // Reload starts in global Cake Chat too; reopen the Session to observe fresh Git state.
    await page.reload();
    await openSession(page, "Finished work");
    await expect(page.getByRole("button", { name: "Commit & land", exact: true })).toBeVisible();
    await expect(page.getByText(/new commits? since landing/)).toHaveCount(0);
    await rm(join(worktreePath, "scratch.txt"));
    await writeFile(join(worktreePath, "follow-up.ts"), "export const followUp = true;\n");
    await execFileAsync("git", ["add", "-A"], { cwd: worktreePath });
    await execFileAsync("git", ["commit", "-m", "follow-up after landing"], { cwd: worktreePath });
    await page.reload();
    await openSession(page, "Finished work");
    const landNewCommit = page.getByRole("button", { name: "Land new commit", exact: true });
    await expect(landNewCommit).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText("1 new commit since landing", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Resolve", exact: true })).toHaveCount(0);
    await landNewCommit.click();
    await expect(page.getByRole("button", { name: "Resolve", exact: true })).toBeVisible({
      timeout: 20_000,
    });
    await expect
      .poll(async () =>
        (await execFileAsync("git", ["log", "-1", "--format=%s"], { cwd: project })).stdout.trim(),
      )
      .toBe("follow-up after landing");
    expect(await readFile(join(project, "README.md"), "utf8")).toBe(
      "conflict-resolved old patch and upstream change\n",
    );

    const composerWorktreeIcon = page.locator('.workbench-composer [data-worktree-state="landed"]');
    await expect(composerWorktreeIcon).toHaveAttribute("aria-label", "Merged worktree");
    await expect(composerWorktreeIcon).toHaveClass(/text-worktree-merged/);
    await expect(page.getByRole("button", { name: "Discard", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Discard & resolve", exact: true })).toHaveCount(
      0,
    );
    await expect(page.getByRole("button", { name: "Commit & merge", exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "Resolve", exact: true }).click();
    // Resolving the viewed Session returns to its owning Project Chat (558a1c58).
    await expect(
      page.getByRole("combobox", { name: "Message Project Chat", exact: true }),
    ).toBeVisible();
    await expect.poll(() => existsSync(worktreePath)).toBe(false);
    // Resolved history lives in the Workspace Sessions list (582d0fc7).
    const workspace = await showSessions(page);
    await workspace.getByRole("button", { name: "Resolved sessions", exact: true }).click();
    const resolvedSession = workspace
      .getByRole("region", { name: "Resolved sessions", exact: true })
      .locator(`.session-item[data-session-id="${sessionId}"]`);
    const restore = resolvedSession.getByRole("button", { name: /^Restore / });
    await expect(restore).toBeVisible();
    await resolvedSession.locator(".session-row").click();
    await expect(page.getByTestId("resolved-session-notice")).toBeVisible();
    await restore.click();
    await expect.poll(() => existsSync(worktreePath)).toBe(true);
    await expect(page.getByText(/Cake could not find session/)).toHaveCount(0);
  } finally {
    await application.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("keeps every paused conflict-repair action inside the composer cap at any width", async () => {
  test.setTimeout(60_000);
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-paused-worktree-pill-"));
  const userData = join(temporaryRoot, "user-data");
  const project = join(temporaryRoot, "project");
  const worktreePath = join(temporaryRoot, "worktree");
  const cakeHome = join(temporaryRoot, "cake-home");
  const sessionId = "paused-conflict-session";
  await Promise.all([mkdir(userData, { recursive: true }), mkdir(project, { recursive: true })]);
  const git = (args: string[], cwd = project) => execFileAsync("git", args, { cwd });
  await git(["init", "-b", "main"]);
  await git(["config", "user.email", "cake@example.test"]);
  await git(["config", "user.name", "Cake Test"]);
  await writeFile(join(project, "README.md"), "fixture\n");
  await git(["add", "-A"]);
  await git(["commit", "-m", "fixture"]);
  await git(["worktree", "add", "-b", "agent/paused-conflict-repair", worktreePath]);
  await writeFile(join(worktreePath, "README.md"), "source change\n");
  await git(["commit", "-am", "source change"], worktreePath);
  await writeFile(join(project, "README.md"), "target change\n");
  await git(["commit", "-am", "target change"]);
  // A rebase conflict left for repair, with the target advancing again during repair, is
  // the widest paused row: Rebase, Commit & merge, Merge & resolve, Retry, Dismiss, Discard.
  await expect(git(["rebase", "main"], worktreePath)).rejects.toThrow();
  await writeFile(join(project, "later.txt"), "target moved during repair\n");
  await git(["add", "later.txt"]);
  await git(["commit", "-m", "target moved during repair"]);
  const sessionDirectory = cakeWorkspaceSessionDirectory(
    worktreePath,
    join(cakeHome, "pi", "sessions"),
  );
  await mkdir(sessionDirectory, { recursive: true });
  await writeFile(
    join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
    `${sessionEntries(sessionId, worktreePath)
      .map((entry) => JSON.stringify(entry))
      .join("\n")}\n`,
  );
  await mkdir(join(cakeHome, "state"), { recursive: true });
  await writeFile(
    join(cakeHome, "state", "worktrees.json"),
    JSON.stringify({
      schemaVersion: 1,
      records: [
        {
          projectPath: project,
          worktreePath,
          branch: "agent/paused-conflict-repair",
          baseBranch: "main",
          state: "active",
          createdAt: new Date(0).toISOString(),
        },
      ],
    }),
  );
  await writeFile(
    join(userData, "window-state.json"),
    windowState({ project: worktreePath, sessionId, theme: "system" }),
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
      CAKE_ELECTRON_USER_DATA: userData,
      CAKE_HOME: cakeHome,
      PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });

  try {
    const page = await application.firstWindow();
    await openSession(page, "Finished work");
    const pill = page.getByTestId("worktree-pill");
    await expect(pill.getByText("Paused — conflict repair required.")).toBeVisible({
      timeout: 20_000,
    });
    const actions = [
      "Rebase",
      "Commit & merge",
      "Merge & resolve",
      "Retry",
      "Dismiss",
      "Discard & resolve",
    ];
    for (const name of actions)
      await expect(pill.getByRole("button", { name, exact: true })).toBeVisible();

    // Wide, roughly the reported width, the label breakpoint, and the narrowest composer.
    for (const width of [900, 680, 560, 450, 320]) {
      await pill.evaluate((element, targetWidth) => {
        element.style.width = `${targetWidth}px`;
        element.style.maxWidth = "none";
        element.style.flex = "none";
      }, width);
      // Start-side overflow never grows scrollWidth, so compare actual geometry: each action
      // stays inside the cap's padding box and clear of the branch status icon.
      await expect
        .poll(() =>
          pill.evaluate((element, names) => {
            const cap = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            const left =
              cap.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
            const right =
              cap.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
            const icon = element
              .querySelector('[data-testid="worktree-branch"] svg')
              ?.getBoundingClientRect();
            const buttons = [...element.querySelectorAll("button")];
            return names.flatMap((name) => {
              const button = buttons.find((item) => item.getAttribute("aria-label") === name);
              if (!button) return [`${name}: missing`];
              const bounds = button.getBoundingClientRect();
              const problems: string[] = [];
              if (bounds.left < left - 0.5 || bounds.right > right + 0.5)
                problems.push(
                  `${name}: outside ${left}–${right} at ${bounds.left}–${bounds.right}`,
                );
              if (
                icon &&
                bounds.left < icon.right &&
                bounds.right > icon.left &&
                bounds.top < icon.bottom &&
                bounds.bottom > icon.top
              )
                problems.push(`${name}: overlaps the branch icon`);
              return problems;
            });
          }, actions),
        )
        .toEqual([]);
    }
  } finally {
    await application.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
