import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { windowState } from "../fixtures/window-state";
import { fixtureModelChange, writeFixtureModels } from "./fixtures/fixture-model";
import { showSessions } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");

test("focuses annotation input and opens a responsive, resizable selection side chat", () =>
  verifyMessageSelection(false));
test("keeps annotation highlights in transcript and fullscreen readers", () =>
  verifyMessageSelection(true));

test("offers annotation and chat after a transcript selection", () =>
  verifyMessageSelection(false, true));

async function verifyMessageSelection(highlightsOnly: boolean, pillOnly = false) {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-message-selection-smoke-"));
  const userData = join(temporaryRoot, "user-data");
  const project = join(temporaryRoot, "project");
  const cakeHome = join(temporaryRoot, "cake-home");
  const sessionId = "message-selection-session";
  const sessionDirectory = cakeWorkspaceSessionDirectory(project, join(cakeHome, "pi", "sessions"));
  const reviewDirectory = join(
    cakeHome,
    "state",
    "reviews",
    digestKey(project),
    digestKey(sessionId),
  );
  const timestamp = new Date(0).toISOString();
  const assistantMarkdown = [
    "The settings shape is explicit:",
    "",
    "```tsx",
    "interface UtilityModePreferences {",
    "  provider: string;",
    "  modelId: string;",
    "}",
    "```",
    "",
    "The unconfigured state stays empty.",
    "The configuration is explicit and remains inspectable throughout the session. ".repeat(70),
  ].join("\n");
  await Promise.all([
    mkdir(userData, { recursive: true }),
    mkdir(project, { recursive: true }),
    mkdir(sessionDirectory, { recursive: true }),
    mkdir(reviewDirectory, { recursive: true }),
  ]);
  await writeFile(
    join(userData, "window-state.json"),
    windowState({ project, sessionId, theme: "dark" }),
  );
  await mkdir(join(cakeHome, "state"), { recursive: true });
  await writeFixtureModels(cakeHome, { baseUrl: "http://127.0.0.1:9/v1" });
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      schemaVersion: 1,
      projects: [{ path: project, name: "project", addedAt: timestamp, lastOpenedAt: timestamp }],
    }),
  );
  // A persisted discussion is backed by its real Pi sidecar, not an orphaned
  // pending comment with no conversation Store to reopen.
  const sidecar = SessionManager.create(
    project,
    join(
      cakeHome,
      "pi",
      "review-sessions",
      digestKey(project),
      digestKey(sessionId),
      digestKey("existing-side-chat"),
    ),
  );
  sidecar.appendMessage({ role: "user", content: "Compare the two approaches", timestamp: 0 });
  sidecar.appendMessage({
    role: "assistant",
    content: [{ type: "text", text: "A saved comparison." }],
    api: "openai-completions",
    // The sidecar reopens with its saved model; Cake never substitutes another (81eb383b).
    provider: "fixture",
    model: "fixture-model",
    stopReason: "stop",
    timestamp: 1,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  });
  await writeFile(
    join(reviewDirectory, `${digestKey("existing-side-chat")}.json`),
    `${JSON.stringify(
      {
        id: "existing-side-chat",
        workspacePath: project,
        sessionId,
        anchor: {
          path: `session:${sessionId}`,
          view: "session",
          start: { diffLine: 0 },
          end: { diffLine: 0 },
          selectedText: "",
          contextBefore: "",
          contextAfter: "",
          diff: "",
        },
        pendingComments: [],
        agentSessionId: sidecar.getSessionId(),
        agentSessionFile: sidecar.getSessionFile(),
        status: "open",
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
    [
      { type: "session", version: 3, id: sessionId, timestamp, cwd: project },
      // The runtime, and with it the side-chat slash command, starts only with a model.
      fixtureModelChange(timestamp),
      {
        type: "message",
        id: "user-1",
        parentId: "model",
        timestamp,
        message: {
          role: "user",
          content: [{ type: "text", text: "Show the settings shape" }],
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
          content: [{ type: "text", text: assistantMarkdown }],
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
    await page
      .locator(`.session-item[data-session-id="${sessionId}"]`)
      .getByRole("button", { name: /^Show the settings shape/ })
      .click();
    // Give the conversation its full width, as before chat-first navigation's Workspace
    // (582d0fc7): a narrow conversation shows Side Chat over it instead (b39d2426).
    await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
    const code = page.locator('[data-streamdown="code-block-body"] code');
    await expect(code).toContainText("UtilityModePreferences", { timeout: 20_000 });
    await page.waitForFunction(() =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-streamdown="code-block-body"] code span span',
        ),
      ).some((token) => token.style.getPropertyValue("--sdm-c") !== "inherit"),
    );

    if (pillOnly) {
      const pill = page.getByRole("group", { name: "Text selection" });
      const prose = page.getByText("The unconfigured state stays empty.");
      const lines = await prose.evaluate((element) => {
        element.scrollIntoView({ block: "start" });
        const range = document.createRange();
        range.selectNodeContents(element);
        return Array.from(range.getClientRects())
          .filter((rect) => rect.width > 100)
          .map((rect) => ({ left: rect.left, right: rect.right, y: rect.top + rect.height / 2 }));
      });
      const start = lines[3]!;
      const end = lines[5]!;
      const drag = async () => {
        await page.mouse.move(start.left + 24, start.y);
        await expect(pill).toHaveCount(0);
        await page.mouse.down();
        await page.mouse.move(end.right - 3, end.y, { steps: 8 });
        await expect(pill).toHaveCount(0);
        await page.mouse.up();
        await expect(pill).toBeVisible();
      };
      await drag();
      const selected = await pill.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const selection = window.getSelection()!;
        const range = selection.getRangeAt(0);
        const bounds = range.getBoundingClientRect();
        const lines = range.getClientRects();
        return {
          text: selection.toString(),
          lines: lines.length,
          clear: rect.top > bounds.bottom || rect.bottom < bounds.top,
          onScreen:
            rect.left > 0 && rect.right < innerWidth && rect.top > 0 && rect.bottom < innerHeight,
          right: rect.right,
          // Centred on the end of the last selected line, which can be shorter than the others.
          expectedRight: Math.min(innerWidth - 8, lines[lines.length - 1]!.right + rect.width / 2),
        };
      });
      expect(selected.lines).toBeGreaterThan(1);
      expect(selected.clear && selected.onScreen).toBe(true);
      expect(Math.abs(selected.right - selected.expectedRight)).toBeLessThan(14);
      await page.screenshot({ path: test.info().outputPath("selection-actions.png") });
      // Intercept at the final event boundary to avoid writing the host clipboard.
      const copy = await page.evaluate(() => {
        let result;
        window.addEventListener(
          "copy",
          (event) => {
            result = { text: window.getSelection()?.toString(), prevented: event.defaultPrevented };
            event.preventDefault();
          },
          { once: true },
        );
        document.execCommand("copy");
        return result;
      });
      expect(copy).toEqual({ text: selected.text, prevented: false });
      await page.keyboard.press("Escape");
      await expect(pill).toHaveCount(0);
      await expect
        .poll(() => page.evaluate(() => window.getSelection()?.toString()))
        .toBe(selected.text);
      await page.mouse.click(start.left, start.y);
      await drag();
      await page.evaluate(() => window.getSelection()?.removeAllRanges());
      await expect(pill).toHaveCount(0);
      await drag();
      await pill.getByRole("button", { name: "Add annotation" }).click();
      const annotation = page.getByLabel("Annotation comment");
      await expect(annotation).toBeFocused();
      await annotation.press("Escape");
      await expect(annotation).toHaveCount(0);
      await page.mouse.click(start.left, start.y);
      await drag();
      await pill.getByRole("button", { name: "Chat about this" }).click();
      const side = page.getByRole("complementary", { name: "Side chat" });
      await expect(side.locator('[data-slot="message-content"]').first()).toHaveText(
        selected.text.trim(),
      );
      await expect(page.getByLabel("Message about selected text")).toBeFocused();
      await side.getByRole("button", { name: "Close side chat" }).click();
      await expect(side).toHaveCount(0);
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.setSize(760, 800),
      );
      await page.waitForFunction(() => innerWidth <= 760);
      // The narrow Workspace has its own open state. Give the selection the window edge.
      const closeWorkspace = page.getByRole("button", { name: "Close Workspace", exact: true });
      if (await closeWorkspace.isVisible()) await closeWorkspace.click();
      await expect(page.getByRole("complementary", { name: "Workspace", exact: true })).toHaveCount(
        0,
      );
      const line = await prose.evaluate((element) => {
        element.scrollIntoView({ block: "start" });
        const range = document.createRange();
        range.selectNodeContents(element);
        const rect = Array.from(range.getClientRects())
          .slice(2, 10)
          .sort((a, b) => b.right - a.right)[0]!;
        return { x: rect.right, y: rect.top + rect.height / 2 };
      });
      await page.mouse.move(line.x - 150, line.y);
      await page.mouse.down();
      await page.mouse.move(line.x - 2, line.y, { steps: 6 });
      await page.mouse.up();
      await expect(pill).toBeVisible();
      const edge = await pill.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const bounds = window.getSelection()!.getRangeAt(0).getBoundingClientRect();
        return { margin: innerWidth - rect.right, clear: rect.top > bounds.bottom };
      });
      await page.screenshot({ path: test.info().outputPath("selection-edge.png") });
      expect(edge).toEqual({ margin: 8, clear: true });
      return;
    }
    await page.getByRole("button", { name: "View response fullscreen" }).click({ force: true });
    const fullscreen = page.getByRole("dialog", { name: "Cake" });
    await expect(fullscreen).toBeVisible();
    await fullscreen.getByRole("button", { name: "Exit fullscreen Cake" }).click();
    await expect(fullscreen).toHaveCount(0);
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    await expect(composer).toBeVisible();
    await composer.fill("/");
    await expect(
      page.getByRole("option", { name: /sidechat \[prompt\] Start a side chat/ }),
    ).toBeVisible();
    await composer.fill("");

    await page.getByText("The settings shape is explicit:").hover();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+Enter" : "Alt+Enter");
    await expect(fullscreen).toBeVisible();
    await fullscreen.getByRole("button", { name: "Exit fullscreen Cake" }).click();
    await expect(fullscreen).toHaveCount(0);

    // With no message hovered, the shortcut opens the current session's latest response.
    await page.mouse.move(0, 0);
    await page.keyboard.press(process.platform === "darwin" ? "Meta+Enter" : "Alt+Enter");
    await expect(fullscreen).toContainText("The settings shape is explicit:");
    await fullscreen.getByRole("button", { name: "Exit fullscreen Cake" }).click();
    await expect(fullscreen).toHaveCount(0);

    // Hovering a user message must not fall through to the latest assistant response.
    await page
      .locator('[data-slot="message-content"]')
      .getByText("Show the settings shape")
      .hover();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+Enter" : "Alt+Enter");
    await expect(fullscreen).toHaveCount(0);

    await code.scrollIntoViewIfNeeded();
    const locateSelection = () =>
      code.evaluate((element, selectedText) => {
        const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const start = node.textContent?.indexOf(selectedText) ?? -1;
          if (start < 0) continue;
          const range = document.createRange();
          range.setStart(node, start);
          range.setEnd(node, start + selectedText.length);
          const rect = range.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        }
        throw new Error(`Could not locate ${selectedText}`);
      }, "UtilityModePreferences");
    let selectionTarget = await locateSelection();

    await page.mouse.dblclick(selectionTarget.x, selectionTarget.y);

    await expect
      .poll(() => page.evaluate(() => window.getSelection()?.toString().trim()))
      .toBe("UtilityModePreferences");
    await application.evaluate(({ Menu }, highlightsOnly) => {
      const buildFromTemplate = Menu.buildFromTemplate.bind(Menu);
      const labels = highlightsOnly
        ? ["Add annotation", "Add annotation"]
        : ["Add annotation", "Chat about this"];
      Menu.buildFromTemplate = (template) => {
        const menu = buildFromTemplate(template);
        for (const label of ["Add annotation", "Chat about this"]) {
          const icon = menu.items.find((candidate) => candidate.label === label)?.icon;
          if (!icon || icon.isEmpty()) throw new Error(`Expected ${label} menu icon`);
          const size = icon.getSize();
          if (size.width !== 16 || size.height !== 16)
            throw new Error(`Expected ${label} icon to occupy a 16-point menu slot`);
          if (!icon.getScaleFactors().includes(2))
            throw new Error(`Expected ${label} icon to supply a Retina representation`);
          const retina = icon.toPNG({ scaleFactor: 2 });
          if (retina.readUInt32BE(16) !== 32 || retina.readUInt32BE(20) !== 32)
            throw new Error(`Expected ${label} icon to contain 32×32 Retina pixels`);
          if (process.platform === "darwin" && !icon.isTemplateImage())
            throw new Error(`Expected ${label} icon to adapt to native menu appearance`);
        }
        menu.popup = (options) => {
          const nextLabel = labels.shift();
          const item = menu.items.find((candidate) => candidate.label === nextLabel);
          if (!item?.click) throw new Error(`Expected ${nextLabel} menu item`);
          if (!item.icon || item.icon.isEmpty())
            throw new Error(`Expected ${nextLabel} menu item to have an icon`);
          item.click(item, options.window!, { triggeredByAccelerator: false });
          options.callback?.();
        };
        return menu;
      };
    }, highlightsOnly);
    const openSelectionMenu = () =>
      page.evaluate(({ x, y }) => {
        const target = document.elementFromPoint(x, y);
        if (!target) throw new Error("Could not resolve selection target");
        target.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            clientX: x,
            clientY: y,
          }),
        );
      }, selectionTarget);

    await openSelectionMenu();
    const annotationDialog = page.getByRole("dialog", { name: "Add annotation" });
    const annotationInput = page.getByLabel("Annotation comment");
    await expect(annotationDialog).toBeVisible();
    await expect(annotationInput).toBeFocused();
    await annotationInput.pressSequentially("Remember this type");
    await expect(annotationInput).toHaveValue("Remember this type");
    await page.mouse.click(1, 1);
    const confirmation = page.getByRole("alertdialog", { name: "Unsubmitted annotation" });
    await expect(confirmation).toBeVisible();
    await expect(annotationInput).toHaveValue("Remember this type");
    await confirmation.getByRole("button", { name: "Keep editing", exact: true }).click();
    await expect(annotationInput).toBeFocused();
    await expect(annotationInput).toHaveValue("Remember this type");
    await expect(annotationDialog.getByRole("button", { name: "Add annotation" })).toBeEnabled();
    await annotationInput.press("Enter");
    await expect(annotationDialog).toHaveCount(0);
    await expect(composer).not.toBeFocused();

    if (highlightsOnly) {
      const highlightedText = (inFullscreen: boolean) =>
        page.evaluate((inFullscreen) => {
          const registry = (CSS as typeof CSS & { highlights: Map<string, Set<Range>> }).highlights;
          return [...(registry.get("cake-message-comment") ?? [])]
            .filter((range) => {
              const element = range.startContainer.parentElement;
              return (
                element?.isConnected && Boolean(element.closest('[role="dialog"]')) === inFullscreen
              );
            })
            .map((range) => range.toString())
            .sort();
        }, inFullscreen);
      await expect.poll(() => highlightedText(false)).toEqual(["UtilityModePreferences"]);

      // The message's own fullscreen button keeps a second, independent range.
      await page.getByRole("button", { name: "View response fullscreen" }).click({ force: true });
      await expect(fullscreen).toBeVisible();
      await page.waitForFunction(() =>
        Array.from(
          document.querySelectorAll<HTMLElement>(
            '[role="dialog"] [data-streamdown="code-block-body"] code span span',
          ),
        ).some((token) => token.style.getPropertyValue("--sdm-c") !== "inherit"),
      );
      await expect.poll(() => highlightedText(true)).toEqual(["UtilityModePreferences"]);
      await expect.poll(() => highlightedText(false)).toEqual(["UtilityModePreferences"]);

      // An annotation created in the reader appears there immediately, including
      // prose as well as the asynchronously highlighted fenced-code selection.
      const proseTarget = await fullscreen
        .getByText("The unconfigured state stays empty.")
        .evaluate((element) => {
          const node = element.firstChild!;
          const start = node.textContent!.indexOf("unconfigured");
          const range = document.createRange();
          range.setStart(node, start);
          range.setEnd(node, start + "unconfigured".length);
          const rect = range.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        });
      await page.mouse.dblclick(proseTarget.x, proseTarget.y);
      await expect
        .poll(() => page.evaluate(() => window.getSelection()?.toString().trim()))
        .toBe("unconfigured");
      await page.mouse.click(proseTarget.x, proseTarget.y, { button: "right" });
      await expect(annotationInput).toBeFocused();
      await annotationInput.pressSequentially("Keep this empty");
      await annotationInput.press("Enter");
      await expect(annotationDialog).toHaveCount(0);
      await expect
        .poll(() => highlightedText(true))
        .toEqual(["UtilityModePreferences", "unconfigured"]);
      await fullscreen.getByRole("button", { name: "Exit fullscreen Cake" }).click();
      await expect.poll(() => highlightedText(true)).toEqual([]);
      await expect
        .poll(() => highlightedText(false))
        .toEqual(["UtilityModePreferences", "unconfigured"]);

      // The no-hover application shortcut has its own reader entry point.
      await page.mouse.move(0, 0);
      await page.keyboard.press(process.platform === "darwin" ? "Meta+Enter" : "Alt+Enter");
      await expect(fullscreen).toBeVisible();
      await expect
        .poll(() => highlightedText(true))
        .toEqual(["UtilityModePreferences", "unconfigured"]);
      await fullscreen.getByRole("button", { name: "Exit fullscreen Cake" }).click();
      await page.getByRole("button", { name: "View annotation 2", exact: true }).click();
      await page.getByRole("button", { name: "Delete annotation", exact: true }).click();
      await expect.poll(() => highlightedText(false)).toEqual(["UtilityModePreferences"]);
      await page.getByRole("button", { name: "View response fullscreen" }).click({ force: true });
      await expect.poll(() => highlightedText(true)).toEqual(["UtilityModePreferences"]);
      await fullscreen.getByRole("button", { name: "Exit fullscreen Cake" }).click();
      await expect.poll(() => highlightedText(true)).toEqual([]);
      return;
    }

    // Adding the annotation changes composer height and transcript geometry.
    // Measure the settled highlighted code again rather than reusing old pixels.
    await code.scrollIntoViewIfNeeded();
    selectionTarget = await locateSelection();
    await page.mouse.dblclick(selectionTarget.x, selectionTarget.y);
    await expect
      .poll(() => page.evaluate(() => window.getSelection()?.toString().trim()))
      .toBe("UtilityModePreferences");
    await openSelectionMenu();

    const dialog = page.getByRole("complementary", { name: "Side chat" });
    const input = page.getByLabel("Message about selected text");
    await expect(dialog).toBeVisible();
    const userMessages = dialog
      .locator('[data-slot="message"]')
      .filter({ has: page.locator('[data-slot="message-label"]', { hasText: "You" }) });
    await expect(userMessages.first().locator('[data-slot="message-content"]')).toHaveText(
      "UtilityModePreferences",
    );
    await expect(userMessages.first().locator('[data-slot="message-label"]')).toHaveText("You");
    await expect(dialog.locator(".chat-layout-compact")).toBeVisible();
    await expect(input).toBeFocused();
    await input.pressSequentially("Why is this interface shaped this way?");
    await expect(input).toHaveValue("Why is this interface shaped this way?");
    await expect(dialog.getByRole("button", { name: "Send" })).toBeEnabled();

    const layout = page.locator('[data-slot="side-chat-layout"]');
    await expect(layout).toHaveAttribute("data-presentation", "side-by-side");
    const resizeHandle = page.getByRole("separator", { name: "Resize side chat" });
    const defaultWidth = await dialog.evaluate((element) => element.getBoundingClientRect().width);
    // The layout allocates 416px including its 1px dividing border.
    expect(Math.round(defaultWidth)).toBe(415);
    await expect(resizeHandle).toHaveAttribute("aria-valuenow", "416");
    await resizeHandle.focus();
    await resizeHandle.press("ArrowLeft");
    await expect
      .poll(() => dialog.evaluate((element) => Math.round(element.getBoundingClientRect().width)))
      .toBe(Math.round(defaultWidth) + 16);

    await expect(dialog.locator(".chat-embedded-workbench-composer")).toBeVisible();

    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]!.setSize(760, 800),
    );
    await expect(layout).toHaveAttribute("data-presentation", "replacement");
    await expect(dialog).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Message", exact: true })).toBeHidden();

    await dialog.getByRole("button", { name: "Close side chat" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole("combobox", { name: "Message", exact: true })).toBeVisible();

    const sideChatsButton = page.getByRole("button", {
      name: "Side chats, 1 open",
      exact: true,
    });
    await sideChatsButton.click();
    const sideChatsList = page
      .getByRole("dialog", { name: "Open side chats" })
      .getByRole("region", { name: "Side chats" });
    // Discussion catalogs carry thread metadata; the live sidecar owns its transcript. Untitled
    // side chats are listed as "Side chat" until named asynchronously (0c5a68ab); the saved
    // reply identifies this one.
    await sideChatsList
      .getByRole("button", { name: "Side chat", exact: true })
      .filter({ hasText: "A saved comparison." })
      .click();
    const existingSideChat = page.getByRole("complementary", { name: "Side chat" });
    await expect(existingSideChat).toBeVisible();
    await expect(
      existingSideChat
        .locator('[data-slot="message-content"]')
        .filter({ hasText: /^Compare the two approaches$/ }),
    ).toBeVisible();
    await expect(existingSideChat.getByText("A saved comparison.", { exact: true })).toBeVisible();
    await existingSideChat.getByRole("button", { name: "Close side chat" }).click();
  } finally {
    await application.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
}

function digestKey(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
