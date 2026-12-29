import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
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

/** Before it opens a review, Cake compares the whole branch, which takes seconds on a busy Mac. */
const prepared = { timeout: 20_000 };

test("opens branch review from all entry points and reuses only matching preparation and saved discussions", async ({}, info) => {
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
          input: { sessionId: targetId, scope: "branch" },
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
    // Hold either Git operation independently to observe cold and warm opens.
    const bin = join(dir, "bin");
    const gate = join(dir, "hold-review");
    const probeGate = join(dir, "hold-probe");
    const probeLog = `${probeGate}.log`;
    const holdProbe = async () => {
      await writeFile(probeLog, "");
      await writeFile(probeGate, "");
    };
    const preparationLog = join(dir, "preparation.log");
    const realGit = (await promisify(execFile)("/bin/sh", ["-c", "command -v git"])).stdout.trim();
    await mkdir(bin);
    await writeFile(gate, "");
    await writeFile(preparationLog, "");
    await writeFile(
      join(bin, "git"),
      `#!/bin/sh
if [ "$1" = "--literal-pathspecs" ] && [ "$2" = "diff" ] && [ "$7" = "--raw" ]; then
  echo prepare >> "$CAKE_TEST_REVIEW_LOG"
  while [ -e "$CAKE_TEST_REVIEW_GATE" ]; do sleep 0.05; done
fi
if [ "$1" = "merge-base" ] && [ "$#" -eq 3 ] && [ -e "$CAKE_TEST_PROBE_GATE" ]; then
  echo checking >> "$CAKE_TEST_PROBE_GATE.log"
  while [ -e "$CAKE_TEST_PROBE_GATE" ]; do sleep 0.05; done
fi
exec "$CAKE_TEST_REAL_GIT" "$@"
`,
      { mode: 0o755 },
    );
    const preparationCount = async () =>
      (await readFile(preparationLog, "utf8")).trim().split("\n").filter(Boolean).length;
    const cwd = resolve(import.meta.dirname, "../..");
    const launch = () =>
      electron.launch({
        args: [cwd],
        cwd,
        env: {
          ...process.env,
          CAKE_ELECTRON_SMOKE: "1",
          PATH: `${bin}:${process.env.PATH}`,
          CAKE_TEST_REAL_GIT: realGit,
          CAKE_TEST_REVIEW_GATE: gate,
          CAKE_TEST_PROBE_GATE: probeGate,
          CAKE_TEST_REVIEW_LOG: preparationLog,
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
    const openRowReview = async () => {
      await chooseNextNativeMenuItem(app!, "Review branch");
      await targetRow.click({ button: "right" });
    };
    await openRowReview();
    const loading = dialog.getByRole("status", { name: "Preparing branch review in progress" });
    const back = dialog.getByRole("button", { name: "Back to Project Session" });
    await expect(loading).toBeVisible();
    await expect.poll(preparationCount).toBe(1);
    await expect(back).toBeFocused();
    await page.screenshot({ path: info.outputPath("branch-review-loading.png") });
    await back.click();
    await expect(dialog).toHaveCount(0);
    await expect(
      page.locator(`[data-slot="session-pane"][data-session-id="${elsewhereId}"]`),
    ).toBeVisible();
    await openRowReview();
    await expect(loading).toBeVisible();
    await unlink(gate);
    const header = dialog.locator("header").first();
    const title = header.getByText(`${longReviewBranch} → main`, { exact: true });
    const counts = header.getByText(/^3 files/);
    const complete = header.getByRole("button", { name: "Complete review" });
    await expect(complete).toBeVisible();
    await expect(back).toBeFocused();
    await expect(header.getByRole("button")).toHaveCount(2);
    expect((await back.boundingBox())!.width).toBeLessThan(100);
    for (const control of [title, counts, back, complete])
      await expect(control).toBeInViewport({ ratio: 1 });
    expect(await title.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    if (process.platform === "darwin") {
      const lights = await window.evaluate((native) => native.getWindowButtonPosition());
      const bounds = (await back.boundingBox())!;
      const bar = (await header.boundingBox())!;
      expect(bar.y + bar.height).toBeGreaterThanOrEqual(lights!.y + 14);
      expect(bounds.y).toBeLessThan(bar.y + bar.height);
      expect(bounds.x).toBeGreaterThan(lights!.x + 3 * 20);
      await expect(header).toHaveCSS("-webkit-app-region", "drag");
    }
    await expect(back).toHaveCSS("-webkit-app-region", "no-drag");
    await expect(complete).toHaveCSS("-webkit-app-region", "no-drag");
    await expect(dialog.getByText(reviewReply(1))).toBeVisible();
    expect(await preparationCount()).toBe(1);
    expect(
      (await chosenNativeMenuLabels(app)).filter((label) => label.startsWith("Review ")),
    ).toEqual(["Review branch"]);
    await page.screenshot({ path: info.outputPath("row-branch-review.png") });
    await back.click();
    const reviewedSession = page.locator(
      `[data-slot="session-pane"][data-session-id="${targetId}"]`,
    );
    await expect(reviewedSession).toBeVisible();
    await expect(reviewedSession.getByRole("combobox")).toBeFocused();
    expect(await window.evaluate((native) => native.isMinimized())).toBe(false);

    await window.evaluate((native) => native.setContentSize(1440, 860));
    await page.getByRole("button", { name: "Review changes, 3 commits", exact: true }).click();
    const openBranch = page.getByRole("button", { name: "Review branch", exact: true });
    await expect(page.getByRole("button", { name: "Review session tree" })).toHaveCount(0);
    await holdProbe();
    await openBranch.click();
    await expect.poll(() => readFile(probeLog, "utf8")).toContain("checking");
    const originalReply = dialog.getByText(reviewReply(1));
    await expect(originalReply).toBeVisible();
    await expect(loading).toHaveCount(0);
    await expect(complete).toBeDisabled();
    await expect(back).toBeFocused();
    expect(await originalReply.evaluate((node) => !!node.closest("[inert]"))).toBe(true);
    expect(await preparationCount()).toBe(1);
    await page.screenshot({ path: info.outputPath("branch-review-warm-while-checking.png") });
    await unlink(probeGate);
    await expect(complete).toBeEnabled();
    await expect(back).toBeFocused();
    expect(reviews).toHaveLength(1);
    const chat = dialog.getByRole("combobox", { name: "Ask Review Chat" });
    await chat.fill(followup);
    await chat.press("Enter");
    await expect(dialog.getByText(followupReply)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(openBranch).toBeFocused();

    await holdProbe();
    await openBranch.click();
    await expect.poll(() => readFile(probeLog, "utf8")).toContain("checking");
    await expect(dialog.getByText(followupReply)).toBeVisible();
    await expect(complete).toBeDisabled();
    await back.click();
    await expect(dialog).toHaveCount(0);
    await expect(openBranch).toBeFocused();
    await unlink(probeGate);

    await openProjectChat(page, "Cake");
    const projectChat = page.getByRole("combobox", { name: "Message Project Chat" });
    await projectChat.fill("Open Semantic Review for the fixture Project Session.");
    await projectChat.press("Enter");
    await expect(dialog.getByText(`${longReviewBranch} → main`, { exact: true })).toBeVisible();
    await expect(dialog.getByText(followupReply)).toBeVisible();
    expect(await preparationCount()).toBe(1);
    await expect.poll(() => coordinatorReceipts.length).toBe(2);
    expect(coordinatorReceipts[0]).toContain("tool-free Review Chat");
    expect(JSON.parse(coordinatorReceipts[1]!)).toEqual({
      ok: true,
      command: "sessions.review",
      opened: { sessionId: targetId, workspacePath: worktree, scope: "branch" },
    });
    expect(reviews).toHaveLength(1);
    expect(reviews[0]?.tools ?? []).toEqual([]);
    expect(reviews[0]?.body).not.toContain("Show me what’s ready to merge.");
    expect(coordinatorReceipts[1]).not.toContain("Show me what’s ready to merge.");
    await complete.click();
    await expect(dialog.getByRole("textbox", { name: "Review output prompt" })).toBeVisible();
    await back.click();
    await expect(reviewedSession).toBeVisible();
    await expect(reviewedSession.getByRole("combobox")).toBeFocused();
    if (!(await openBranch.isVisible()))
      await page.getByRole("button", { name: "Review changes, 3 commits", exact: true }).click();
    await openBranch.click();
    await expect(dialog.getByText(followupReply)).toBeVisible(prepared);
    expect(await preparationCount()).toBe(2);
    expect(reviews).toHaveLength(1);
    await back.click();

    // A saved session on main has no branch base. Back must restore the origin.
    const sessionsPanel = await showSessions(page);
    const mainRow = sessionsPanel.locator(
      `.session-item[data-session-id="${elsewhereId}"] .session-row`,
    );
    await chooseNextNativeMenuItem(app, "Review branch");
    await mainRow.click({ button: "right" });
    await expect(dialog.getByRole("alert")).toHaveText("No comparison base for this branch.");
    await page.screenshot({ path: info.outputPath("branch-review-error.png") });
    await back.click();
    await expect(dialog).toHaveCount(0);
    await expect(reviewedSession).toBeVisible();
    expect(await preparationCount()).toBe(2);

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
    await expect(reopenedDialog.getByText(followupReply)).toBeVisible(prepared);
    expect(await preparationCount()).toBe(3);
    expect(reviews).toHaveLength(1);
    await dismiss();

    await writeFile(join(worktree, "fresh.ts"), "export const fresh = true;\n");
    await git("add", "fresh.ts");
    await git("commit", "--only", "fresh.ts", "-m", "Change committed review inputs");
    await openSavedBranch();
    await expect(reopenedDialog.getByText(reviewReply(2))).toBeVisible(prepared);
    await expect(reopenedDialog.getByText(followupReply)).toHaveCount(0);
    expect(await preparationCount()).toBe(4);
    expect(reviews).toHaveLength(2);
    await dismiss();

    // Restore only HEAD in this isolated fixture (not its index or working tree).
    await git("reset", "--soft", originalTip);
    await openSavedBranch();
    await expect(reopenedDialog.getByText(followupReply)).toBeVisible(prepared);
    expect(await preparationCount()).toBe(5);
    expect(reviews).toHaveLength(2);
  } finally {
    await Promise.all(
      ["hold-review", "hold-probe"].map((gate) => rm(join(dir, gate), { force: true })),
    );
    await app?.close();
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
