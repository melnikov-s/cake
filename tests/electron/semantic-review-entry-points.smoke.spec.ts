import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { longReviewBranch, seedSessionChanges } from "../fixtures/session-changes";
import {
  fixtureCakeCall,
  fixtureDefaultPreset,
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "./fixtures/fixture-model";
import { chooseNextNativeMenuItem, chosenNativeMenuLabels } from "./fixtures/native-menu";
import { openProjectChat, openSessionById, showSessions } from "./fixtures/workspace-navigation";

const targetId = "session-changes-review";
const elsewhereId = "elsewhere";

test("returns to the reviewed session and reuses only matching saved review discussions", async ({}, info) => {
  test.setTimeout(120_000);
  const followup = "Remember this discussion when I reopen the review.";
  const followupReply = "This answer belongs to the original review.";
  const reviewReply = (index: number) => `Inspect the committed changes in review ${index}.`;
  const dir = await mkdtemp(join(tmpdir(), "cake-semantic-review-entry-points-"));
  const paths = {
    project: join(dir, "project"),
    cakeHome: join(dir, "home"),
    userData: join(dir, "user"),
  };
  const coordinatorReceipts: string[] = [];
  const reviews: Array<{ body: string; tools?: unknown[] }> = [];
  const server = await startFixtureModelServer({
    assistant: (body) => {
      const { messages, tools } = JSON.parse(body) as {
        messages: Array<{ role: string; content: string }>;
        tools?: unknown[];
      };
      const latestUser = JSON.stringify(messages.findLast(({ role }) => role === "user")) ?? "";
      if (latestUser.includes(followup)) return fixtureTextReply(followupReply);
      if (latestUser.includes("Summarize the change and identify the most important tradeoffs")) {
        reviews.push({ body, tools });
        return fixtureTextReply(reviewReply(reviews.length));
      }
      const latest = messages.at(-1);
      if (latest?.role === "tool") coordinatorReceipts.push(latest.content);
      if (coordinatorReceipts.length === 0)
        return fixtureCakeCall("review-help", { command: "sessions.review.help" });
      if (coordinatorReceipts.length === 1)
        return fixtureCakeCall("open-review", {
          command: "sessions.review",
          input: { sessionId: targetId, scope: "tree" },
        });
      return fixtureTextReply("Review request completed.");
    },
  });
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const { worktree } = await seedSessionChanges(paths, "dark", { branch: longReviewBranch });
    const git = (...args: string[]) => promisify(execFile)("git", args, { cwd: worktree });
    const originalTip = (await git("rev-parse", "HEAD")).stdout.trim();
    // A real, different Project Session on the main checkout: reviewing the selected
    // conversation instead of the clicked row cannot produce the target branch or files.
    const timestamp = new Date(0).toISOString();
    const sessions = cakeWorkspaceSessionDirectory(
      paths.project,
      join(paths.cakeHome, "pi/sessions"),
    );
    await mkdir(sessions, { recursive: true });
    await writeFile(
      join(sessions, `1970-01-01T00-00-00-000Z_${elsewhereId}.jsonl`),
      [
        { type: "session", version: 3, id: elsewhereId, timestamp, cwd: paths.project },
        {
          type: "message",
          id: "user",
          parentId: null,
          timestamp,
          message: {
            role: "user",
            content: "This is the selected session, not the review target.",
            timestamp: 0,
          },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n") + "\n",
    );
    const model = { provider: "anthropic", modelId: "fixture" };
    await writeFixtureModels(paths.cakeHome, { ...model, baseUrl: server.baseUrl });
    const statePath = join(paths.cakeHome, "state/application.json");
    const state = JSON.parse(await readFile(statePath, "utf8"));
    Object.assign(state.data, fixtureDefaultPreset(model));
    await writeFile(statePath, JSON.stringify(state));
    const cwd = resolve(import.meta.dirname, "../..");
    const launch = () =>
      electron.launch({
        args: [cwd],
        cwd,
        env: {
          ...process.env,
          CAKE_ELECTRON_SMOKE: "1",
          CAKE_HOME: paths.cakeHome,
          CAKE_ELECTRON_USER_DATA: paths.userData,
          PI_CODING_AGENT_DIR: join(paths.cakeHome, "pi"),
          PI_CODING_AGENT_SESSION_DIR: "",
        },
      });
    app = await launch();
    const page = await app.firstWindow();
    const window = await app.browserWindow(page);
    await window.evaluate((native) => native.setContentSize(760, 640));
    await expect.poll(() => page.evaluate(() => innerWidth)).toBe(760);
    await openSessionById(page, elsewhereId);
    const workspace = await showSessions(page);
    const dialog = page.getByRole("dialog", { name: "Semantic review" });
    const targetRow = workspace.locator(
      `.session-item[data-session-id="${targetId}"] .session-row`,
    );
    await chooseNextNativeMenuItem(app, "Review branch");
    await targetRow.click({ button: "right" });
    const header = dialog.locator("header").first();
    const title = header.getByText(`${longReviewBranch} → main`, { exact: true });
    const counts = header.getByText(/^3 files ·/);
    const complete = header.getByRole("button", { name: "Complete review →" });
    const back = dialog.getByRole("button", { name: "Back to Project Session" });
    await expect(back).toBeFocused();
    await expect(header.getByRole("button")).toHaveCount(1);
    for (const control of [title, counts, back, complete])
      await expect(control).toBeInViewport({ ratio: 1 });
    expect(await title.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    if (process.platform === "darwin") {
      const lights = await window.evaluate((native) => native.getWindowButtonPosition());
      const bounds = (await back.boundingBox())!;
      const bar = (await header.boundingBox())!;
      expect(bar.y + bar.height).toBeGreaterThanOrEqual(lights!.y + 14);
      expect(bounds.y).toBeGreaterThanOrEqual(bar.y + bar.height);
      expect(bounds.x).toBeLessThan(lights!.x + 14);
      await expect(header).toHaveCSS("-webkit-app-region", "drag");
    }
    await expect(back).toHaveCSS("-webkit-app-region", "no-drag");
    await expect(complete).toHaveCSS("-webkit-app-region", "no-drag");
    await complete.click();
    await expect(dialog.getByRole("textbox", { name: "Review output prompt" })).toBeVisible();
    await header.getByRole("button", { name: "← Back to review" }).click();
    await expect(
      dialog
        .getByRole("navigation", { name: "Changed files" })
        .getByRole("button", { name: /review-pane\.ts/ }),
    ).toBeVisible();
    await expect(dialog.getByText(reviewReply(1))).toBeVisible();
    expect(await chosenNativeMenuLabels(app)).toEqual(
      expect.arrayContaining(["Review branch", "Review session tree"]),
    );
    await page.screenshot({ path: info.outputPath("row-branch-review.png") });
    await back.click();
    const reviewedSession = page.locator(
      `[data-slot="session-pane"][data-session-id="${targetId}"]`,
    );
    await expect(reviewedSession).toBeVisible();
    await expect(reviewedSession.getByRole("combobox")).toBeFocused();
    expect(await window.evaluate((native) => native.isMinimized())).toBe(false);

    await window.evaluate((native) => native.setContentSize(1440, 860));
    await page.getByRole("button", { name: "Review changes · 3 commits", exact: true }).click();
    const openBranch = page.getByRole("button", { name: "Review branch", exact: true });
    await openBranch.click();
    await expect(dialog.getByText(reviewReply(1))).toBeVisible();
    expect(reviews).toHaveLength(1);
    const chat = dialog.getByRole("combobox", { name: "Ask Review Chat" });
    await chat.fill(followup);
    await chat.press("Enter");
    await expect(dialog.getByText(followupReply)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(openBranch).toBeFocused();

    await openProjectChat(page, "Cake");
    const projectChat = page.getByRole("combobox", { name: "Message Project Chat" });
    await projectChat.fill("Open Semantic Review for the fixture Project Session.");
    await projectChat.press("Enter");
    await expect(
      dialog.getByText(`${longReviewBranch} · Parent + 0 child sessions`, { exact: true }),
    ).toBeVisible();
    await expect(dialog.getByText(reviewReply(2))).toBeVisible();
    await expect(dialog.getByText(followupReply)).toHaveCount(0);
    await expect.poll(() => coordinatorReceipts.length).toBe(2);
    expect(coordinatorReceipts[0]).toContain("tool-free Review Chat");
    expect(JSON.parse(coordinatorReceipts[1]!)).toEqual({
      ok: true,
      command: "sessions.review",
      opened: { sessionId: targetId, workspacePath: worktree, scope: "tree" },
    });
    expect(reviews).toHaveLength(2);
    for (const { tools } of reviews) expect(tools ?? []).toEqual([]);
    expect(reviews[0]?.body).not.toContain("Show me what’s ready to merge.");
    expect(reviews[1]?.body).toContain("Show me what’s ready to merge.");
    expect(coordinatorReceipts[1]).not.toContain("Show me what’s ready to merge.");
    await page.screenshot({ path: info.outputPath("project-chat-tree-review.png") });
    await back.click();
    await expect(reviewedSession).toBeVisible();
    await expect(reviewedSession.getByRole("combobox")).toBeFocused();

    // Relaunch without a live renderer catalog and reopen from a different session.
    await app.close();
    app = await launch();
    const reopened = await app.firstWindow();
    await openSessionById(reopened, elsewhereId);
    const reopenedDialog = reopened.getByRole("dialog", { name: "Semantic review" });
    const reopenedRow = (await showSessions(reopened)).locator(
      `.session-item[data-session-id="${targetId}"] .session-row`,
    );
    const openSavedBranch = async () => {
      await chooseNextNativeMenuItem(app!, "Review branch");
      await reopenedRow.click({ button: "right" });
    };
    const dismiss = async () => {
      await reopened.keyboard.press("Escape");
      await expect(reopenedDialog).toHaveCount(0);
    };

    await openSavedBranch();
    await expect(reopenedDialog.getByText(followupReply)).toBeVisible();
    expect(reviews).toHaveLength(2);
    await dismiss();

    await writeFile(join(worktree, "fresh.ts"), "export const fresh = true;\n");
    await git("add", "fresh.ts");
    await git("commit", "--only", "fresh.ts", "-m", "Change committed review inputs");
    await openSavedBranch();
    await expect(reopenedDialog.getByText(reviewReply(3))).toBeVisible();
    await expect(reopenedDialog.getByText(followupReply)).toHaveCount(0);
    expect(reviews).toHaveLength(3);
    await dismiss();

    // Restore only HEAD in this isolated fixture (not its index or working tree).
    await git("reset", "--soft", originalTip);
    await openSavedBranch();
    await expect(reopenedDialog.getByText(followupReply)).toBeVisible();
    expect(reviews).toHaveLength(3);
  } finally {
    await app?.close();
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
