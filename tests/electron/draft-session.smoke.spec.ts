import { mkdir, mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { openProjectChat, showTodos } from "./fixtures/workspace-navigation";
import { store, windowStateChildren, windowStateDocument } from "../fixtures/window-state";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const repositoryRoot = resolve(import.meta.dirname, "../..");

test("restores, edits, and activates a project draft session", async () => {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-draft-session-smoke-"));
  const userData = join(temporaryRoot, "user-data");
  const project = join(temporaryRoot, "project");
  const cakeHome = join(temporaryRoot, "cake-home");
  const sessionId = "00000000-0000-4000-8000-000000000001";
  await Promise.all([mkdir(userData, { recursive: true }), mkdir(project, { recursive: true })]);
  await writeFile(
    join(userData, "window-state.json"),
    windowStateDocument({
      ...windowStateChildren({ project, sessionId }),
      sessionRegistry: store(
        { targets: [{ sessionId, workspacePath: project }] },
        {
          pendingSessions: store(
            { temporarySessionIds: [sessionId], conversationIds: [sessionId] },
            {
              conversations: [
                {
                  key: sessionId,
                  state: {
                    name: "Planned work",
                    draftPrompt: { text: "Original plan", attachments: [], resolved: false },
                    fallbackTitle: "Planned work",
                    createdAt: new Date(0).toISOString(),
                    modifiedAt: new Date(0).toISOString(),
                    messageCount: 0,
                  },
                  children: {},
                },
              ],
            },
          ),
        },
      ),
    }),
  );
  // Activating starts the Session, which needs a registered default model (81eb383b).
  const server = createServer((_request, response) => {
    const chunk = (delta: object, finish: string | null) =>
      `data: ${JSON.stringify({ id: "draft", object: "chat.completion.chunk", created: 0, model: "fixture-model", choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      chunk({ role: "assistant", content: "Plan noted." }, null) +
        chunk({}, "stop") +
        "data: [DONE]\n\n",
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await mkdir(join(cakeHome, "pi"), { recursive: true });
  await writeFile(
    join(cakeHome, "pi", "models.json"),
    JSON.stringify({
      providers: {
        "draft-provider": {
          baseUrl: `http://127.0.0.1:${port}/v1`,
          apiKey: "fixture",
          api: "openai-completions",
          models: [
            {
              id: "fixture-model",
              name: "Draft fixture",
              reasoning: false,
              input: ["text"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 128000,
              maxTokens: 1024,
            },
          ],
        },
      },
    }),
  );
  await mkdir(join(cakeHome, "state"), { recursive: true });
  const applicationDocument = join(cakeHome, "state", "application.json");
  await writeFile(
    applicationDocument,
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
      modelPresets: [
        {
          id: "10000000-0000-4000-8000-000000000077",
          name: "Draft",
          provider: "draft-provider",
          modelId: "fixture-model",
          thinkingLevel: "off",
          fastMode: false,
        },
      ],
      defaultModelPresetId: "10000000-0000-4000-8000-000000000077",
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
    await page.getByRole("button", { name: "Open Project Chat for project", exact: true }).click();
    await page.getByRole("button", { name: /^(?:Project|All) Sessions ·/ }).click();
    await page
      .locator(`[data-session-id="${sessionId}"]`)
      .getByText("Planned work", { exact: true })
      .click();
    const originalPlan = page
      .getByText("Original plan", { exact: true })
      .and(page.locator('[data-slot="message-content"]'));
    await expect(originalPlan).toBeVisible({ timeout: 20_000 });
    const savedDraftFile = join(cakeHome, "state", "saved-drafts.json");
    await expect
      .poll(async () => {
        try {
          return JSON.parse(await readFile(savedDraftFile, "utf8")).records[0]?.sessionId;
        } catch {
          return undefined;
        }
      })
      .toBe(sessionId);
    const migratedWindow = JSON.parse(await readFile(join(userData, "window-state.json"), "utf8"));
    expect(JSON.stringify(migratedWindow)).not.toContain("Original plan");
    // The Sessions row badges the draft (the composer also offers a "Draft" send choice).
    await expect(
      page
        .locator(`[data-slot="conversation-navigator-row"][data-session-id="${sessionId}"]`)
        .getByText("Draft", { exact: true }),
    ).toBeVisible();
    const draftSidebarItem = page.locator(`[data-navigation-item][data-session-id="${sessionId}"]`);
    await expect(draftSidebarItem.getByText("main", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "Message", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Current checkout" })).toBeVisible();
    await expect(page.getByRole("button", { name: "New worktree" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Draft", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Activate draft" })).toBeVisible();
    const draftAssistant = page.locator('[data-slot="composer-leading-accessory"]');
    await expect(draftAssistant).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+Shift+J");
    const assistantDialog = page.getByRole("dialog", { name: "Quick session assistant" });
    await expect(assistantDialog.getByLabel("Ask session assistant")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(assistantDialog).toHaveCount(0);
    const draftToolbar = page.locator('[data-slot="composer-toolbar"]');
    await expect(draftToolbar).toHaveCSS("border-top-width", "0px");

    // Leave and reopen the draft through the current conversation navigator.
    await page.getByRole("button", { name: "Open Project Chat for project", exact: true }).click();
    await expect(draftSidebarItem).toBeVisible();
    await draftSidebarItem.click();
    await expect(originalPlan).toBeVisible();
    await expect(page.getByRole("button", { name: "Activate draft" })).toBeVisible();

    await expect(page.getByRole("button", { name: "Delete Planned work" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Resolve Planned work" })).toHaveCount(0);

    await originalPlan.hover();
    await page.getByRole("button", { name: "Edit latest prompt" }).click();
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue("Original plan");
    await expect(page.getByRole("button", { name: "Draft", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Back to chat" }).click();
    await expect(page.getByRole("combobox", { name: "Message", exact: true })).toHaveCount(0);
    await expect(originalPlan).toBeVisible();

    await originalPlan.hover();
    await page.getByRole("button", { name: "Edit latest prompt" }).click();
    await expect(composer).toBeFocused();
    await expect(composer).toHaveValue("Original plan");
    await composer.fill("Edited plan");
    await page.getByRole("button", { name: "Save draft" }).click();
    await expect(
      page
        .getByText("Edited plan", { exact: true })
        .and(page.locator('[data-slot="message-content"]')),
    ).toBeVisible();
    await expect
      .poll(async () => JSON.parse(await readFile(savedDraftFile, "utf8")).records[0]?.text)
      .toBe("Edited plan");
    await expect(page.getByRole("combobox", { name: "Message", exact: true })).toHaveCount(0);

    await page.getByRole("button", { name: "Current checkout" }).click();
    await page.getByRole("button", { name: "Activate draft" }).click();
    await expect(draftSidebarItem.getByText("Draft", { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Activate draft" })).toHaveCount(0);
    await expect
      .poll(async () => JSON.parse(await readFile(savedDraftFile, "utf8")).records[0]?.status)
      .toBe("activated");
    await expect(
      page.locator('[data-slot="message-content"]', { hasText: "Edited plan" }),
    ).toBeVisible();
    await expect(draftAssistant).toHaveCount(0);
    await page.keyboard.press("ControlOrMeta+Shift+J");
    await expect(assistantDialog.getByLabel("Ask session assistant")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(assistantDialog).toHaveCount(0);

    await openProjectChat(page, "project");
    const todos = await showTodos(page);
    const task = todos.locator("[data-todo-id]");
    await expect(task).toHaveCount(1);
    await task.getByRole("button", { name: /^Show \d+ links? for Planned work$/ }).click();
    await expect(task.locator(`a[href="cake://session/${sessionId}"]`)).toBeVisible();
    await test.info().attach("activated-session-todo", {
      body: await todos.screenshot({ path: test.info().outputPath("activated-session-todo.png") }),
      contentType: "image/png",
    });
  } finally {
    await application.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
