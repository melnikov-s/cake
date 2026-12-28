import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { windowState } from "../fixtures/window-state";
import { openProjectSettings, showSessions } from "./fixtures/workspace-navigation";
import { readStateDocument } from "../helpers/state-document";

const repositoryRoot = resolve(import.meta.dirname, "../..");

test("session label icons show assigned names without changing picker or row navigation", async () => {
  test.setTimeout(60_000);
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-session-labels-"));
  const userData = join(temporaryRoot, "user-data");
  const project = join(temporaryRoot, "project");
  const cakeHome = join(temporaryRoot, "cake-home");
  const sessionId = "session-labels";
  const timestamp = "2026-01-01T00:00:00.000Z";
  const sessionDirectory = cakeWorkspaceSessionDirectory(project, join(cakeHome, "pi", "sessions"));
  await Promise.all([
    mkdir(userData, { recursive: true }),
    mkdir(project, { recursive: true }),
    mkdir(join(cakeHome, "state"), { recursive: true }),
    mkdir(sessionDirectory, { recursive: true }),
  ]);
  await writeFile(
    join(sessionDirectory, `2026-01-01T00-00-00-000Z_${sessionId}.jsonl`),
    [
      { type: "session", version: 3, id: sessionId, timestamp, cwd: project },
      {
        type: "message",
        id: "user-1",
        parentId: null,
        timestamp,
        message: {
          role: "user",
          content: [{ type: "text", text: "Categorize this work" }],
          timestamp: 0,
        },
      },
      {
        type: "message",
        id: "assistant-1",
        parentId: "user-1",
        timestamp,
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Ready to categorize." }],
          api: "anthropic-messages",
          provider: "anthropic",
          model: "fixture",
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "stop",
          timestamp: 1,
        },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n") + "\n",
  );
  await writeFile(
    join(userData, "window-state.json"),
    windowState({ project, sessionId, theme: "dark" }),
  );
  const applicationDocument = join(cakeHome, "state", "application.json");
  await writeFile(
    applicationDocument,
    JSON.stringify({
      schemaVersion: 1,
      projects: [
        { path: project, name: "Label project", addedAt: timestamp, lastOpenedAt: timestamp },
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
    await page.locator(`[data-session-id="${sessionId}"] .session-row`).click();
    await expect(
      page.locator('[data-slot="message-content"]', { hasText: "Categorize this work" }),
    ).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: /^Session labels/ }).click();
    await expect(page.getByRole("heading", { name: "Global labels" })).toBeVisible();
    await expect(page.getByText("Feature", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Add label" }).click();
    await page.getByLabel("New label name").fill("In review");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page.getByText("In review", { exact: true })).toBeVisible();

    await page.getByRole("button", { name: "Back to chat" }).click();
    await openProjectSettings(application, page, /^Open Project Chat for Label project$/);
    await expect(page.getByRole("heading", { name: "Project-specific labels" })).toBeVisible();
    await page.getByRole("button", { name: "Add label" }).click();
    await page.getByLabel("New label name").fill("Project QA");
    await page.getByRole("button", { name: "Create", exact: true }).click();
    await expect(page.getByText("Project QA", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();

    const sessionItem = page.locator(`.session-item[data-session-id="${sessionId}"]`);
    const picker = sessionItem.getByRole("button", {
      name: "Change session labels. Current labels: Unlabelled",
    });
    await expect(picker).toBeVisible();
    const square = sessionItem.locator('[data-slot="session-leading"] [data-slot="avatar"]');
    await expect(square).toHaveAttribute("data-variant", "square");
    await expect(square).toHaveCSS("width", "8px");
    await expect(square).toHaveCSS("height", "8px");
    await expect(square).toHaveCSS("border-radius", "2px");
    const projectIcon = page
      .getByRole("navigation", { name: "Projects and global utilities" })
      .getByRole("button", { name: "Open Project Chat for Label project", exact: true })
      .locator('[data-slot="avatar"]');
    await expect(projectIcon).toHaveAttribute("data-variant", "artwork");
    await expect(projectIcon).toHaveCSS("width", "28px");
    await expect(projectIcon).toHaveCSS("height", "28px");
    const projectImageSource = await projectIcon.locator("img").getAttribute("src");
    expect(projectImageSource).toBeTruthy();
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await picker.click();
    const popup = page
      .locator('[role="dialog"]')
      .filter({ has: page.getByRole("group", { name: "Session labels" }) });
    // Seek the real Electron animation to its overshoot rather than sleeping.
    const peakScale = await popup.evaluate((element) => {
      const animation = element.getAnimations()[0]!;
      animation.pause();
      animation.currentTime = 252;
      const scale = new DOMMatrix(getComputedStyle(element).transform).a;
      animation.finish();
      return scale;
    });
    expect(peakScale).toBeGreaterThan(1);
    await page.getByRole("checkbox", { name: "In review" }).click();
    await page.getByRole("checkbox", { name: "Project QA" }).click();
    const selectedPicker = sessionItem.getByRole("button", {
      name: "Change session labels. Current labels: In review, Project QA",
    });
    await expect(selectedPicker).toBeVisible();
    const tooltip = page.getByRole("tooltip");
    await selectedPicker.hover();
    await expect(tooltip).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(selectedPicker).toBeFocused();
    // Closing disables the content immediately, then removes the visual shell.
    await expect(page.getByRole("group", { name: "Session labels" })).toHaveCount(0);
    await expect(page.locator('[role="dialog"][data-state="closed"]')).toHaveCount(0);
    const selectSession = sessionItem.locator(".session-row > button");
    await selectSession.hover();
    await selectedPicker.hover();
    await expect(tooltip).toBeVisible();
    await expect(tooltip).toHaveText("In review, Project QA");
    await selectSession.hover();
    await expect(tooltip).toHaveCount(0);
    await selectSession.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(selectedPicker).toBeFocused();
    await expect(tooltip).toHaveText("In review, Project QA");
    await page.keyboard.press("Enter");
    await expect(popup).toBeVisible();
    await expect(tooltip).toHaveCount(0);
    await expect(page.getByRole("checkbox", { name: "In review" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await page.keyboard.press("Escape");
    await expect(page.locator('[role="dialog"][data-state="closed"]')).toHaveCount(0);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await selectedPicker.click();
    expect(await popup.evaluate((element) => element.getAnimations().length)).toBe(0);
    await page.keyboard.press("Escape");
    await expect(page.locator('[role="dialog"][data-state="closed"]')).toHaveCount(0);
    await expect(selectedPicker.locator('[data-slot="avatar"]')).toHaveAttribute(
      "data-session-label-color",
      /^oklch\(/,
    );

    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Appearance", exact: true }).click();
    const charactersToggle = page.getByRole("switch", { name: "Show session characters" });
    await expect(charactersToggle).toHaveAttribute("aria-checked", "false");
    await charactersToggle.click();
    await expect(charactersToggle).toHaveAttribute("aria-checked", "true");
    const savedCharacterPreference = async () => {
      const stored = JSON.parse(await readFile(join(userData, "window-state.json"), "utf8"));
      return stored.data?.children.settingsStore.children.appearance.state.sidebarCharactersEnabled;
    };
    await expect.poll(savedCharacterPreference).toBe(true);
    await page.getByRole("button", { name: "Back to chat" }).click();
    await expect(selectedPicker.locator('[data-slot="avatar"]')).toHaveAttribute(
      "data-variant",
      "artwork",
    );
    await expect(projectIcon).toHaveAttribute("data-variant", "artwork");
    await expect(projectIcon.locator("img")).toHaveAttribute("src", projectImageSource!);
    await expect(selectedPicker.locator('[data-slot="session-character"]')).toBeVisible();
    await selectedPicker.hover();
    await expect(tooltip).toHaveText("In review, Project QA");
    await selectedPicker.click();
    await expect(page.getByRole("checkbox", { name: "In review" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    await page.keyboard.press("Escape");
    await expect(selectedPicker).toBeFocused();
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await charactersToggle.click();
    await expect.poll(savedCharacterPreference).toBe(false);
    await page.getByRole("button", { name: "Back to chat" }).click();
    await expect(selectedPicker.locator('[data-slot="avatar"]')).toHaveAttribute(
      "data-variant",
      "square",
    );
    await expect(projectIcon).toHaveAttribute("data-variant", "artwork");
    await expect(projectIcon.locator("img")).toHaveAttribute("src", projectImageSource!);

    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: /^Session labels/ }).click();
    await page.getByRole("button", { name: "Edit In review", exact: true }).click();
    await page.getByLabel("In review label name").fill("Ready for review");
    await page.getByRole("button", { name: "Done", exact: true }).click();
    await expect(page.getByText("Ready for review", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Back to chat" }).click();

    const renamedLabels = "Ready for review, Project QA";
    await sessionItem
      .getByRole("button", {
        name: `Change session labels. Current labels: ${renamedLabels}`,
      })
      .hover();
    await expect(tooltip).toHaveText(renamedLabels);

    await page.getByRole("button", { name: "Search sessions", exact: true }).click();
    const search = page.getByRole("dialog", { name: "Search sessions", exact: true });
    const searchInput = search.getByRole("combobox", { name: "Search session titles" });
    await searchInput.fill("Categorize");
    await search.getByRole("img", { name: `Labels: ${renamedLabels}` }).hover();
    await expect(tooltip).toHaveText(renamedLabels);
    await expect(searchInput).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(search).toBeHidden();
    await expect(tooltip).toHaveCount(0);

    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Appearance", exact: true }).click();
    await page.getByRole("switch", { name: "Session avatars", exact: true }).click();
    await page.getByRole("button", { name: "Back to chat" }).click();
    await sessionItem.getByRole("img", { name: `Labels: ${renamedLabels}` }).hover();
    await expect(tooltip).toHaveText(renamedLabels);

    await expect
      .poll(async () => {
        const stored = await readStateDocument(applicationDocument);
        const state = stored.data ?? stored;
        const workflow = state.projects[0].workflow;
        const status = state.globalSessionLabels.find(
          (candidate: { name: string }) => candidate.name === "Ready for review",
        );
        const hasProjectStatus = workflow.labels.some(
          (candidate: { name: string }) => candidate.name === "Project QA",
        );
        return (
          hasProjectStatus &&
          workflow.assignments.some(
            (assignment: { sessionId: string; labelIds: string[] }) =>
              assignment.sessionId === sessionId &&
              assignment.labelIds[0] === status?.id &&
              assignment.labelIds.length === 2,
          )
        );
      })
      .toBe(true);
  } finally {
    await application.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
