import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { windowState } from "../fixtures/window-state";
import { encodeCrossSessionMessage } from "../../src/contracts/conversations/cross-session-message";
import { recoveryRecordFileName } from "../../src/services/storage/internal/recoveryRecordFiles";
import { showSessions } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");

test("resolves and restores a selected session with an idle queued reply", async ({}, testInfo) => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-sidebar-resolved-smoke-"));
  const userData = join(temporaryRoot, "user-data");
  const project = join(temporaryRoot, "project");
  const cakeHome = join(temporaryRoot, "cake-home");
  const sessionId = "sidebar-resolved-session";
  const projectChatId = `project-chat:${createHash("sha256").update(project).digest("hex")}`;
  const sessionDirectory = cakeWorkspaceSessionDirectory(project, join(cakeHome, "pi", "sessions"));
  const timestamp = new Date(0).toISOString();
  const recoveryDirectory = join(cakeHome, "state", "recovery-intents");
  const recoveryFile = join(recoveryDirectory, recoveryRecordFileName(sessionId));
  const reply = {
    turnId: "12000000-0000-4000-8000-000000000001",
    delivery: "follow-up",
    text: encodeCrossSessionMessage("The work is complete and checked.", {
      version: 1,
      messageId: "12000000-0000-4000-8000-000000000001",
      replyToMessageId: "12000000-0000-4000-8000-000000000002",
      threadId: "12000000-0000-4000-8000-000000000003",
      sequence: 2,
      expectsResponse: false,
      sender: { sessionId: "other-session", title: "Other session", kind: "project-session" },
    }),
    attachments: [],
    markdown: false,
  };
  await Promise.all([
    mkdir(userData, { recursive: true }),
    mkdir(project, { recursive: true }),
    mkdir(sessionDirectory, { recursive: true }),
  ]);
  await writeFile(
    join(userData, "window-state.json"),
    windowState({ project, sessionId, theme: "system" }),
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
  await writeFile(
    join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
    [
      { type: "session", version: 3, id: sessionId, timestamp, cwd: project },
      {
        type: "message",
        id: "user-1",
        parentId: null,
        timestamp,
        message: {
          role: "user",
          content: [{ type: "text", text: "Implement the resolved sidebar" }],
          timestamp: 0,
        },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n") + "\n",
  );

  await mkdir(recoveryDirectory, { recursive: true });
  await writeFile(
    recoveryFile,
    JSON.stringify({
      version: 1,
      data: {
        sessionId,
        workingDirectory: project,
        sessionDirectory: join(cakeHome, "pi", "sessions"),
        profile: "ProjectSession",
        transcriptPersisted: true,
        state: "stopped",
        inputs: [reply],
      },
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
    await expect(page.getByRole("button", { name: "Search sessions" })).toBeVisible({
      timeout: 20_000,
    });
    // Explicit selection keeps this regression independent of startup selection policy.
    await page.getByRole("button", { name: "Search sessions" }).click();
    const search = page.getByRole("dialog", { name: "Search sessions" });
    await search.getByRole("combobox").fill("Implement the resolved sidebar");
    await search.getByRole("option", { name: /Implement the resolved sidebar/ }).click();
    await expect(page.getByRole("combobox", { name: "Message", exact: true })).toBeVisible();
    const workspace = await showSessions(page);

    const resolvedToggle = workspace.getByRole("button", {
      name: "Resolved sessions",
      exact: true,
    });
    const resolvedCount = resolvedToggle.locator('[data-slot="group-count"]');
    await expect(resolvedCount).toHaveText("0");

    const selectedSession = page
      .locator(".session-item.active")
      .filter({ has: page.locator(".session-resolve-action") });
    await expect(selectedSession).toHaveCount(1);
    await expect(selectedSession.locator(".session-time")).toHaveCount(1);
    await expect(selectedSession.locator('[data-slot="avatar"]')).toHaveAttribute(
      "data-variant",
      "square",
    );
    await expect(page.locator('[data-slot="composer-leading-accessory"]')).toHaveCount(0);
    await selectedSession.locator(".session-resolve-action").click();
    await expect(
      page
        .getByRole("navigation", { name: "Conversation identity" })
        .getByRole("button", { name: "project", exact: true }),
    ).toHaveAttribute("aria-current", "page");
    await expect(page.locator('[data-slot="session-pane"]')).toHaveAttribute(
      "data-session-id",
      projectChatId,
    );
    await expect(
      page.getByRole("button", { name: "Open Cake Chat", exact: true }),
    ).not.toHaveAttribute("aria-current", "page");
    await expect(
      page.getByRole("combobox", { name: "Message Project Chat", exact: true }),
    ).toBeVisible();
    await expect(page.getByTestId("resolved-session-notice")).toHaveCount(0);

    await page
      .getByRole("navigation", { name: "Projects and global utilities" })
      .getByRole("button", { name: "Open Project Chat for project", exact: true })
      .click();
    await showSessions(page);
    await expect(resolvedToggle).toHaveAttribute("aria-expanded", "false");
    await expect(resolvedCount).toHaveText("1");
    await resolvedToggle.click();
    const resolvedLane = workspace.getByRole("region", { name: "Resolved sessions" });
    const resolvedSession = resolvedLane.locator(`.session-item[data-session-id="${sessionId}"]`);
    await expect(resolvedSession.getByRole("img", { name: "Resolved session" })).toBeVisible();
    const screenshot = testInfo.outputPath("resolved-queued-reply.png");
    await workspace.screenshot({ path: screenshot });
    await testInfo.attach("Resolved after parking the queued reply", {
      path: screenshot,
      contentType: "image/png",
    });
    await resolvedSession.locator(".session-row").click();
    // Only a resolved session's composer still shows the session face.
    const accessory = page.locator('[data-slot="composer-leading-accessory"]');
    await expect(accessory.getByRole("img", { name: "Resolved session" })).toBeVisible();
    for (const preference of ["no-preference", "reduce"] as const) {
      await page.emulateMedia({ reducedMotion: preference });
      await expect
        .poll(() => accessory.evaluate((element) => getComputedStyle(element).transitionProperty))
        .toBe(preference === "reduce" ? "none" : "opacity, transform");
    }
    await expect(page.getByTestId("resolved-session-notice")).toContainText(
      "Send a message to restore this session",
    );
    await expect(page.getByRole("button", { name: "VS Code", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Terminal/ })).toHaveCount(0);

    const restoreAction = resolvedSession.getByRole("button", { name: /^Restore / });
    await expect(restoreAction).toBeVisible();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await restoreAction.click();
    await expect(restoreAction).toHaveCount(0);
    await expect(resolvedCount).toHaveText("0");
    await expect(page.locator('[data-slot="composer-leading-accessory"]')).toHaveCount(0);
    await expect(selectedSession.locator('[data-slot="avatar"]')).toHaveAttribute(
      "data-variant",
      "square",
    );
    await expect(workspace.locator(`.session-item[data-session-id="${sessionId}"]`)).toHaveCount(1);
    await expect(page.getByRole("combobox", { name: "Message", exact: true })).toBeVisible();
    expect(JSON.parse(await readFile(recoveryFile, "utf8")).data).toMatchObject({
      inputs: [],
      withdrawnInputs: [reply],
    });
  } finally {
    await application.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
