import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { seedSessionChanges } from "../fixtures/session-changes";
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

test("opens Semantic Review for an unselected row and from Project Chat's Cake tool", async ({}, info) => {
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
      if (body.includes("Summarize the change and identify the most important tradeoffs")) {
        reviews.push({ body, tools });
        return fixtureTextReply("Inspect the committed changes in the review pane.");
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
    const { worktree } = await seedSessionChanges(paths);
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
    app = await electron.launch({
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
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 860 });
    await openSessionById(page, elsewhereId);
    const workspace = await showSessions(page);
    const dialog = page.getByRole("dialog", { name: "Semantic review" });
    const targetRow = workspace.locator(
      `.session-item[data-session-id="${targetId}"] .session-row`,
    );
    await chooseNextNativeMenuItem(app, "Review branch");
    await targetRow.click({ button: "right" });
    await expect(dialog.getByText("agent/changes-review → main", { exact: true })).toBeVisible();
    await expect(
      dialog
        .getByRole("navigation", { name: "Changed files" })
        .getByRole("button", { name: /review-pane\.ts/ }),
    ).toBeVisible();
    await expect(
      dialog.getByText("Inspect the committed changes in the review pane."),
    ).toBeVisible();
    expect(await chosenNativeMenuLabels(app)).toEqual(
      expect.arrayContaining(["Review branch", "Review session tree"]),
    );
    await page.screenshot({ path: info.outputPath("row-branch-review.png") });
    await dialog.getByRole("button", { name: "Close review" }).click();
    await expect(
      page.locator(`[data-slot="session-pane"][data-session-id="${elsewhereId}"]`),
    ).toBeVisible();

    await openProjectChat(page, "Cake");
    const projectChat = page.getByRole("combobox", { name: "Message Project Chat" });
    await projectChat.fill("Open Semantic Review for the fixture Project Session.");
    await projectChat.press("Enter");
    await expect(
      dialog.getByText("agent/changes-review · Parent + 0 child sessions", { exact: true }),
    ).toBeVisible();
    await expect(
      dialog.getByText("Inspect the committed changes in the review pane."),
    ).toBeVisible();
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
    await dialog.getByRole("button", { name: "Close review" }).click();
    await expect(projectChat).toBeVisible();
  } finally {
    await app?.close();
    await server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
