import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";
import { openBackgroundWork } from "./fixtures/background-work";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const launchNavigation = (paths: { cakeHome: string; userData: string }) =>
  electron.launch({
    args: [repositoryRoot],
    cwd: repositoryRoot,
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_ELECTRON_USER_DATA: paths.userData,
      CAKE_HOME: paths.cakeHome,
      PI_CODING_AGENT_DIR: join(paths.cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });

async function expectComposerControlsFit(input: Locator) {
  await expect
    .poll(() =>
      input.evaluate((element) => {
        const form = element.closest("form")!;
        const bounds = form.getBoundingClientRect();
        const buttons = [
          ...form.querySelectorAll<HTMLButtonElement>('[data-slot="composer-toolbar"] button'),
        ].filter((button) => button.getBoundingClientRect().width > 0);
        const outside: string[] = [];
        const covered: string[] = [];
        const overlapping: string[] = [];
        for (const [index, button] of buttons.entries()) {
          const rect = button.getBoundingClientRect();
          const name = button.getAttribute("aria-label") ?? button.textContent ?? "button";
          if (
            rect.left < bounds.left - 1 ||
            rect.right > bounds.right + 1 ||
            rect.top < bounds.top - 1 ||
            rect.bottom > bounds.bottom + 1
          )
            outside.push(name);
          const hit = document.elementFromPoint(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2,
          );
          if (hit !== button && !button.contains(hit)) covered.push(name);
          for (const other of buttons.slice(index + 1)) {
            const next = other.getBoundingClientRect();
            if (
              Math.min(rect.right, next.right) - Math.max(rect.left, next.left) > 1 &&
              Math.min(rect.bottom, next.bottom) - Math.max(rect.top, next.top) > 1
            )
              overlapping.push(name);
          }
        }
        return { outside, covered, overlapping };
      }),
    )
    .toEqual({ outside: [], covered: [], overlapping: [] });
}

test("project home and native Browser keep conversation drafts and route To-do context to Project Chat", async ({}, testInfo) => {
  test.setTimeout(120_000);
  const temporary = await mkdtemp(join(tmpdir(), "cake-chat-first-navigation-"));
  const paths = {
    cakeHome: join(temporary, "cake-home"),
    project: join(temporary, "project"),
    userData: join(temporary, "user-data"),
  };
  const scenario = findVisualCaptureScenario("chat-first-navigation")!;
  const cleanup = await scenario.seed(paths, "dark");
  const application = await launchNavigation(paths);
  try {
    const page = await application.firstWindow();
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setContentSize(1000, 900),
    );
    await scenario.prepare(page, "project-todos", application);
    const homeDraft = page.getByRole("combobox", { name: "Message Project Chat", exact: true });
    await homeDraft.click();
    await expect(homeDraft).toBeFocused();
    await expect(page.getByRole("button", { name: "Open Tutor", exact: true })).toHaveCount(0);
    await homeDraft.pressSequentially("Keep the Project Chat draft");
    await expect(homeDraft).toHaveValue("Keep the Project Chat draft");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await expectComposerControlsFit(homeDraft);

    await scenario.prepare(page, "browser", application);
    const workerDraft = page.getByRole("combobox", { name: "Message", exact: true });
    await workerDraft.click();
    await expect(workerDraft).toBeFocused();
    await workerDraft.pressSequentially("Keep the worker conversation draft");
    await expect(workerDraft).toHaveValue("Keep the worker conversation draft");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await expectComposerControlsFit(workerDraft);
    const openDiscussion = async () => {
      await page.getByRole("button", { name: /^Side chats, 1 open/ }).click();
      await page
        .getByRole("region", { name: "Side chats", exact: true })
        .getByRole("button", { name: "Selection-path audit", exact: true })
        .click();
    };
    await openDiscussion();
    await expect(
      page.getByRole("region", { name: "Browser workspace", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("combobox", { name: "Reply to side chat", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Close side chat", exact: true }).click();
    await expect(workerDraft).toHaveValue("Keep the worker conversation draft");
    await page.getByRole("button", { name: "Model configuration", exact: true }).click();
    await expect(
      page.getByRole("dialog", { name: "Model configuration", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
    await page.getByRole("button", { name: "Open Workspace", exact: true }).click();
    await expect(workerDraft).toHaveValue("Keep the worker conversation draft");
    await expect(page.getByRole("navigation", { name: "Conversation identity" })).toContainText(
      "Keyboard Editing & Navigation",
    );

    // The same owning list is available beside the tool and in Main.
    const companionTabs = page.getByRole("group", { name: "Companion content", exact: true });
    await companionTabs.getByRole("button", { name: /^To-dos\b/ }).click();
    await expect(page.getByRole("searchbox", { name: "Search to-dos" })).toBeVisible();
    await page.getByRole("button", { name: "Main", exact: true }).click();
    const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
    await workspace.getByRole("button", { name: /^To-dos/ }).click();
    await workspace
      .getByRole("button", { name: "Review conversation navigation", exact: true })
      .hover();
    await workspace
      .getByRole("button", {
        name: "Attach to-do as context: Review conversation navigation",
        exact: true,
      })
      .click();
    const context = page.getByRole("button", {
      name: "Remove To-do · Review conversation navigation",
      exact: true,
    });
    await expect(homeDraft).toBeVisible();
    await expect(homeDraft).toHaveValue("Keep the Project Chat draft");
    await expect(page.getByRole("button", { name: "Main", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(context).toBeVisible();
    await expect(workerDraft).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("todo-context-in-project-chat.png") });

    await scenario.prepare(page, "side-chat", application);
    await expect(context).toHaveCount(0);
    const discussionBody = page.getByText(
      "The selection-path audit discussion stays focused here, with its original parent in the breadcrumb.",
      { exact: true },
    );
    await expect(discussionBody).toBeVisible();
    const discussionDraft = page.getByRole("combobox", { name: "Reply to side chat", exact: true });
    await discussionDraft.click();
    await expect(discussionDraft).toBeFocused();
    await discussionDraft.pressSequentially("Keep the discussion draft");
    await expect(discussionDraft).toHaveValue("Keep the discussion draft");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await page
      .getByRole("navigation", { name: "Conversation identity" })
      .getByRole("button", { name: "Focus restoration", exact: true })
      .click();
    await expect(workerDraft).toHaveValue("Keep the worker conversation draft");
    await openDiscussion();
    await expect(discussionBody).toBeVisible();
    await expect(discussionDraft).toHaveValue("Keep the discussion draft");
    await page
      .getByRole("navigation", { name: "Conversation identity" })
      .getByRole("button", { name: "Focus restoration", exact: true })
      .click();
    await expect(workerDraft).toHaveValue("Keep the worker conversation draft");
    await expectComposerControlsFit(workerDraft);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(workerDraft).toHaveValue("");
    await expect(
      page.getByText("Keep the worker conversation draft", { exact: true }),
    ).toBeVisible();

    const rail = page.getByRole("navigation", { name: "Projects and global utilities" });
    await rail.getByRole("button", { name: "Open Project Chat for cake", exact: true }).click();
    await expect(homeDraft).toHaveValue("Keep the Project Chat draft");
    await expect(context).toBeVisible();
    await expect(page.getByRole("button", { name: "Main", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
    await expect(rail.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
    await expect(rail.getByRole("button", { name: "Automations", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Open Workspace", exact: true })).toBeVisible();
    const windows = await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((window) => ({
        visible: window.isVisible(),
        focused: window.isFocused(),
      })),
    );
    expect(windows.every((window) => !window.visible && !window.focused)).toBe(true);
  } finally {
    await application.close();
    if (typeof cleanup === "function") await cleanup();
    await rm(temporary, { recursive: true, force: true });
  }
});

test("the macOS close button leaves Usage, Settings and Automations for the conversation they cover, then closes the window", async ({}, testInfo) => {
  test.skip(process.platform !== "darwin", "Only macOS keeps the close button over these views.");
  test.setTimeout(120_000);
  const temporary = await mkdtemp(join(tmpdir(), "cake-close-application-view-"));
  const paths = {
    cakeHome: join(temporary, "cake-home"),
    project: join(temporary, "project"),
    userData: join(temporary, "user-data"),
  };
  const scenario = findVisualCaptureScenario("chat-first-navigation")!;
  const cleanup = await scenario.seed(paths, "dark");
  const application = await launchNavigation(paths);
  // On macOS, Electron implements this as `performClose:`, the action of the red button.
  const pressCloseButton = () =>
    application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.close());
  const windowCount = () =>
    application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  try {
    const page = await application.firstWindow();
    await scenario.prepare(page, "browser", application);
    const draft = page.getByRole("combobox", { name: "Message", exact: true });
    await draft.click();
    await draft.pressSequentially("Keep this draft");
    const browser = page.getByRole("region", { name: "Browser workspace", exact: true });
    await expect(browser).toBeVisible();

    const header = page.locator('[data-slot="workspace-header"]');
    const views = [
      ["Plan usage", "Usage"],
      ["Settings", "Settings"],
      ["Automations", "Automations"],
    ] as const;
    const expectWorkspace = async () => {
      await expect(header).toHaveCount(0);
      await expect(draft).toHaveValue("Keep this draft");
      await expect(browser).toBeVisible();
      expect(await windowCount()).toBe(1);
    };
    // Runs in the main process, so the close follows the very DOM change that shows the view. A
    // notice from the page that the view is open would arrive too late.
    const openAndCloseAtOnce = (name: string, title: string) =>
      application.evaluate(
        async ({ BrowserWindow }, [name, title]) => {
          const window = BrowserWindow.getAllWindows()[0]!;
          await window.webContents.executeJavaScript(`new Promise((shown) => {
            const observer = new MutationObserver(() => {
              const heading = document.querySelector('[data-slot="workspace-header"] strong');
              if (heading?.textContent !== ${JSON.stringify(title)}) return;
              observer.disconnect();
              shown();
            });
            observer.observe(document.body, { childList: true, subtree: true, characterData: true });
            [...document.querySelectorAll("button")]
              .find((button) => (button.ariaLabel ?? button.textContent.trim()) === ${JSON.stringify(name)})
              .click();
          })`);
          window.close();
        },
        [name, title] as const,
      );
    for (const [name, title] of [...views, ...views]) {
      await openAndCloseAtOnce(name, title);
      await expectWorkspace();
    }

    for (const [name, title] of views) {
      await page.getByRole("button", { name, exact: true }).click();
      await expect(header.getByText(title, { exact: true })).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath(`${title}-open.png`) });
      await pressCloseButton();
      await expectWorkspace();
      await page.screenshot({ path: testInfo.outputPath(`${title}-closed.png`) });
    }

    // A reload starts at a conversation, whatever view the page had open.
    await page.getByRole("button", { name: "Plan usage", exact: true }).click();
    await expect(header.getByText("Usage", { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "Plan usage", exact: true })).toBeVisible();
    await pressCloseButton();
    await expect.poll(windowCount).toBe(0);
  } finally {
    await application.close();
    if (typeof cleanup === "function") await cleanup();
    await rm(temporary, { recursive: true, force: true });
  }
});

test("Discussion-owned subagent launches through supported controls and its released history cold-browses without restart", async () => {
  test.setTimeout(180_000);
  const temporary = await mkdtemp(join(tmpdir(), "cake-discussion-worker-"));
  const paths = {
    cakeHome: join(temporary, "cake-home"),
    project: join(temporary, "project"),
    userData: join(temporary, "user-data"),
  };
  const scenario = findVisualCaptureScenario("chat-first-navigation")!;
  const cleanup = await scenario.seed(paths, "dark");
  let application = await launchNavigation(paths);
  try {
    let page = await application.firstWindow();
    // The maintained state submits real Discussion tool calls and validates committed public
    // parent identity before/after subagents.close; no synthetic nested launch metadata.
    await scenario.prepare(page, "discussion-worker", application);
    await expect(page.getByText(/Nested review complete\./)).toBeVisible();
    await application.close();
    application = await launchNavigation(paths);
    page = await application.firstWindow();
    await scenario.prepare(page, "sessions", application);
    const tree = page.getByRole("region", { name: /^(?:Project|All) Sessions$/, exact: true });
    await tree.getByRole("button", { name: /^Focus restoration(?: |$)/ }).click();
    // Open the side chats of the selected session, not the one being replaced.
    await expect(
      page.getByRole("navigation", { name: "Conversation identity" }).getByRole("button").last(),
    ).toHaveText("Focus restoration");
    await page.getByRole("button", { name: /^Side chats/ }).click();
    await page
      .getByRole("dialog", { name: "Open side chats" })
      .getByRole("button", { name: "Selection-path audit", exact: true })
      .click();
    // The released worker's history opens from its delivered report (the Side chats menu
    // lists only side chats since 3eebcea3).
    const discussion = page.getByRole("complementary", { name: "Side chat", exact: true });
    await (
      await openBackgroundWork(discussion)
    )
      .getByRole("region", { name: "Message from another session" })
      .filter({ hasText: "Nested discussion review" })
      .getByRole("link", { name: "Open source", exact: true })
      .click();
    await expect(page.getByText(/Nested review complete\./)).toBeVisible({ timeout: 20_000 });
    await expect(page.getByRole("navigation", { name: "Conversation identity" })).toContainText(
      "Selection-path audit",
    );
    const directory = join(paths.cakeHome, "state", "private-workers");
    const active = await Promise.all(
      (await readdir(directory))
        .filter((file) => file.endsWith(".json"))
        .map(async (file) => {
          const record: { data: { task: string } } = JSON.parse(
            await readFile(join(directory, file), "utf8"),
          );
          return record.data.task;
        }),
    );
    expect(active).not.toContain("Nested discussion review");
  } finally {
    await application.close().catch(() => undefined);
    if (typeof cleanup === "function") await cleanup();
    await rm(temporary, { recursive: true, force: true });
  }
});
