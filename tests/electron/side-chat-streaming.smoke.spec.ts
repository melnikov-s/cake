import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test, type Locator } from "@playwright/test";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { windowState } from "../fixtures/window-state";
import { openSession } from "./fixtures/workspace-navigation";
import { isUtilityRequest } from "./fixtures/fixture-model";

const repositoryRoot = resolve(import.meta.dirname, "../..");

/** Fraction of `element` that lies inside `scroller`'s visible box, 0 when none. */
const visibleFraction = async (element: Locator, scroller: Locator) => {
  const view = await scroller.elementHandle();
  if (!view) throw new Error("Missing scroller");
  return element.evaluate((node, viewport) => {
    const box = node.getBoundingClientRect();
    const visible = viewport.getBoundingClientRect();
    if (box.height === 0) return 0;
    const top = Math.max(box.top, visible.top);
    const bottom = Math.min(box.bottom, visible.bottom);
    return Math.max(0, bottom - top) / box.height;
  }, view);
};

test("side chat keeps its transcript visible and its composer available while streaming", () =>
  verifySideChat(false));
test("creates a side chat from a work-log selection without a transcript entry ID", () =>
  verifySideChat(true));
test("discovers bare /sidechat and focuses its existing draft composer", () =>
  verifySideChat(false, "menu"));
test("submits bare /sidechat with the slash menu dismissed without stealing draft focus", () =>
  verifySideChat(false, "submitted"));

test("opens an existing human side chat and replies while the parent is held streaming", () =>
  verifySideChat(false, undefined, true));
for (const bare of ["menu", "submitted"] as const) {
  test(`launches bare /sidechat (${bare}) before reopening it during parent streaming`, () =>
    verifySideChat(false, bare, true));
}

async function verifySideChat(
  selection: boolean,
  bare?: "menu" | "submitted",
  parentStreaming = false,
) {
  test.setTimeout(60_000);
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-side-chat-streaming-"));
  const userData = join(temporaryRoot, "user-data");
  const project = join(temporaryRoot, "project");
  const cakeHome = join(temporaryRoot, "cake-home");
  const sessionId = "side-chat-streaming-session";
  const sessionDirectory = cakeWorkspaceSessionDirectory(project, join(cakeHome, "pi", "sessions"));
  const timestamp = new Date(0).toISOString();
  const responses: ServerResponse[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const data of request) body += data;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.flushHeaders();
    // Utility requests (titles, labels, to-do descriptions) are not chat turns; leave them
    // pending so only real Side Chat and parent turns are counted and driven below.
    if (isUtilityRequest(body)) return;
    responses.push(response);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const sendText = (response: ServerResponse, content: string) => {
    response.write(
      `data: ${JSON.stringify({
        id: "stream-fixture",
        object: "chat.completion.chunk",
        created: 0,
        model: "fixture-model",
        choices: [{ index: 0, delta: { content }, finish_reason: null }],
      })}\n\n`,
    );
  };
  const finish = (response: ServerResponse) => {
    response.write(
      `data: ${JSON.stringify({
        id: "stream-fixture",
        object: "chat.completion.chunk",
        created: 0,
        model: "fixture-model",
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      })}\n\ndata: [DONE]\n\n`,
    );
    response.end();
  };
  await Promise.all([
    mkdir(userData, { recursive: true }),
    mkdir(project, { recursive: true }),
    mkdir(sessionDirectory, { recursive: true }),
    mkdir(join(cakeHome, "state"), { recursive: true }),
  ]);
  await writeFile(
    join(cakeHome, "pi", "models.json"),
    JSON.stringify({
      providers: {
        "stream-provider": {
          name: "Stream provider",
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          apiKey: "fixture",
          api: "openai-completions",
          models: [
            {
              id: "fixture-model",
              name: "Stream fixture",
              reasoning: false,
              input: ["text"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 4096,
              maxTokens: 1024,
            },
          ],
        },
      },
    }),
  );
  await writeFile(
    join(userData, "window-state.json"),
    windowState({ project, sessionId, theme: "dark" }),
  );
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      schemaVersion: 1,
      projects: [{ path: project, name: "project", addedAt: timestamp, lastOpenedAt: timestamp }],
    }),
  );
  await writeFile(
    join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
    [
      { type: "session", version: 3, id: sessionId, timestamp, cwd: project },
      // The runtime starts only with a saved model (81eb383b).
      {
        type: "model_change",
        id: "model",
        parentId: null,
        timestamp,
        provider: "stream-provider",
        modelId: "fixture-model",
      },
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
          content: [
            { type: "thinking", thinking: "The configuration remains inspectable." },
            { type: "text", text: "The settings shape is explicit." },
          ],
          api: "openai-completions",
          provider: "stream-provider",
          model: "fixture-model",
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
    // Launch starts in global Cake Chat (40566199); open the seeded Session explicitly.
    await openSession(page, "Show the settings shape");
    await expect(page.getByText("The settings shape is explicit.")).toBeVisible();
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    await composer.click();
    await expect(composer).toBeFocused();
    if (selection) {
      await page.locator('[data-slot="activity-group"] > summary').click();
      await page.getByRole("button", { name: /Reasoning/ }).click();
      const passage = page.getByText("The configuration remains inspectable.", { exact: true });
      await passage.scrollIntoViewIfNeeded();
      const position = await passage.evaluate((element) => {
        const node = element.firstChild!;
        const start = node.textContent!.indexOf("configuration");
        const range = document.createRange();
        range.setStart(node, start);
        range.setEnd(node, start + "configuration".length);
        const rect = range.getBoundingClientRect();
        const bounds = element.getBoundingClientRect();
        return {
          x: rect.left - bounds.left + rect.width / 2,
          y: rect.top - bounds.top + rect.height / 2,
        };
      });
      await passage.dblclick({ position });
      await expect
        .poll(() => page.evaluate(() => window.getSelection()?.toString().trim()))
        .toBe("configuration");
      await application.evaluate(({ Menu }) => {
        const build = Menu.buildFromTemplate.bind(Menu);
        Menu.buildFromTemplate = (template) => {
          const menu = build(template);
          menu.popup = (options) => {
            const item = menu.items.find((candidate) => candidate.label === "Chat about this");
            if (!item?.click) throw new Error("Missing selection chat action");
            item.click(item, options.window!, { triggeredByAccelerator: false });
            options.callback?.();
          };
          return menu;
        };
      });
      await passage.click({ position, button: "right" });
      const draft = page.getByRole("combobox", { name: "Message about selected text" });
      await expect(draft).toBeFocused();
      await draft.pressSequentially("Explain the settings shape in detail");
      await expect(draft).toHaveValue("Explain the settings shape in detail");
      const panel = page.getByRole("complementary", { name: "Side chat" });
      await expect(panel.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
      await draft.press("Enter");
      await expect(draft).toHaveCount(0);
    } else if (bare) {
      await composer.pressSequentially("/side");
      await expect(composer).toHaveValue("/side");
      await expect(
        page.getByRole("option", { name: /sidechat \[prompt\] Start a side chat/ }),
      ).toBeVisible();
      if (bare === "submitted") {
        await composer.fill("/sidechat ");
        await composer.press("Escape");
      }
      await composer.press("Enter");
      // Replacement layout makes the retained parent composer inert/hidden.
      await expect(
        page.getByRole("combobox", { name: "Message", exact: true, includeHidden: true }),
      ).toHaveValue("");
      const draft = page.getByRole("combobox", { name: "Message side chat", exact: true });
      await expect(draft).toBeFocused();
      await draft.pressSequentially("Explain the settings shape in detail");
      await expect(draft).toHaveValue("Explain the settings shape in detail");
      await expect(
        page
          .getByRole("complementary", { name: "Side chat" })
          .getByRole("button", { name: "Send", exact: true }),
      ).toBeEnabled();
      await draft.press("Enter");
    } else {
      await page.keyboard.type("/sidechat Explain the settings shape in detail");
      await expect(composer).toHaveValue("/sidechat Explain the settings shape in detail");
      await page.keyboard.press("Enter");
    }

    const sideChat = page.getByRole("complementary", { name: "Side chat" });
    await expect(sideChat).toBeVisible();
    const sideChatInput = sideChat.getByRole("combobox", {
      name: selection ? "Reply to selection side chat" : "Reply to side chat",
    });
    const streamedAnswer = sideChat.getByText("Side chat streamed answer", { exact: false });
    const header = sideChat.locator(":scope > header");
    const close = header.getByRole("button", { name: "Close side chat", exact: true });
    const actions = sideChat.getByRole("group", { name: "Side chat actions" });
    const actionClose = actions.getByRole("button", { name: "Close and resolve", exact: true });
    if (parentStreaming) {
      // First persist the independent human Side Chat, then hold its parent turn
      // open while reopening it from the real existing-chat menu.
      await expect.poll(() => responses.length).toBe(1);
      sendText(responses[0]!, "The side chat is waiting for your reply.");
      finish(responses[0]!);
      await expect(sideChat.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
      await expect(sideChatInput).toBeVisible();
      await close.click();
      await composer.fill("Keep the parent working");
      await composer.press("Enter");
      await expect.poll(() => responses.length).toBe(2);
      sendText(responses[1]!, "The parent is still working.");
      await expect(page.getByText("The parent is still working.")).toBeVisible();
      await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
      await page
        .getByRole("button", { name: "Conversation options (1 side chat)", exact: true })
        .click();
      // Reopen the existing chat by title from the consolidated options popover.
      await page
        .getByRole("dialog", { name: "Conversation options" })
        .getByRole("button", { name: "Side chat", exact: true })
        .click();
      await expect(sideChatInput).toBeVisible();
      await sideChatInput.fill("My response while the parent runs");
      await sideChatInput.press("Enter");
      await expect.poll(() => responses.length).toBe(3);
      sendText(responses[2]!, "I received your response before the parent finished.");
      finish(responses[2]!);
      await expect(
        sideChat.getByText("I received your response before the parent finished."),
      ).toBeVisible();
      await expect(sideChat.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
      await close.click();
      // No finish() was sent to the parent's SSE response.
      await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
      return;
    }
    const expectHeaderClose = async () => {
      await expect(close).toBeInViewport();
      await expect(actionClose).toBeInViewport();
      // Merge-back is a Cake Chat/Project Chat side-chat action (f9365bcd); Project Session
      // side chats offer only Close and resolve.
      await expect(
        sideChat.getByRole("button", { name: "Merge into main chat", exact: true }),
      ).toHaveCount(0);
      await expect(
        sideChat.getByRole("button", { name: "Close and resolve", exact: true }),
      ).toHaveCount(1);
      const headerBounds = await header.boundingBox();
      const closeBounds = await close.boundingBox();
      expect(headerBounds).not.toBeNull();
      expect(closeBounds).not.toBeNull();
      expect(closeBounds!.y).toBeGreaterThanOrEqual(headerBounds!.y);
      expect(closeBounds!.y + closeBounds!.height).toBeLessThanOrEqual(
        headerBounds!.y + headerBounds!.height,
      );
      expect(closeBounds!.x + closeBounds!.width).toBeLessThanOrEqual(
        headerBounds!.x + headerBounds!.width,
      );
    };
    await expectHeaderClose();

    await expect.poll(() => responses.length).toBe(1);
    const sideChatResponse = responses[0]!;
    sendText(
      sideChatResponse,
      Array.from(
        { length: 12 },
        (_, index) => `${`Side chat streamed answer paragraph ${index}. `.repeat(14)}\n\n`,
      ).join(""),
    );
    await expect(streamedAnswer.first()).toBeVisible();
    await expect(streamedAnswer.last()).toBeVisible();
    // The composer is part of the side chat like any other chat, even while it streams.
    await expect(sideChatInput).toBeVisible();
    await expect(sideChat.getByRole("button", { name: "Stop", exact: true })).toBeVisible();

    // Submitting while the side chat streams queues the prompt instead of being refused.
    await sideChatInput.click();
    await actionClose.focus();
    await page.keyboard.press("Tab");
    await expect(sideChatInput).toBeFocused();
    await sideChatInput.press("Tab");
    await expect(sideChatInput).toBeFocused();
    await page.keyboard.type("And then what?");
    await expect(sideChatInput).toHaveValue("And then what?");
    await expect(sideChat.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await page.keyboard.press("Enter");
    const queued = sideChat.getByRole("list", { name: "Queued prompts" });
    await expect(queued).toContainText("And then what?");
    await expect(sideChatInput).toHaveValue("");

    finish(sideChatResponse);
    // The queued prompt starts the next turn once the first one settles.
    await expect.poll(() => responses.length, { timeout: 15_000 }).toBe(2);
    await expect(queued).toHaveCount(0);
    const followUpResponse = responses[1]!;
    sendText(followUpResponse, "Follow-up streamed answer.");
    await expect(sideChat.getByText("Follow-up streamed answer.")).toBeVisible();
    finish(followUpResponse);
    await expect(sideChat.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    // Side chats do not opt into the permanent-chat message reply action.
    await expect(
      sideChat.getByRole("button", { name: "Reply to message", exact: true }),
    ).toHaveCount(0);

    const contextUsage = sideChat.getByRole("img", { name: "Context usage" });
    await expect(contextUsage).toBeVisible();
    await expect(contextUsage).toContainText("/4.1k");
    await expect(contextUsage).toHaveAttribute("aria-description", /of 4,096 tokens/);

    // Settling the turn must not blank the transcript: the latest answer stays
    // in the side chat's viewport next to the composer.
    await expect(sideChatInput).toBeVisible();
    await expect(sideChat.getByText("Follow-up streamed answer.")).toBeVisible();
    const transcript = sideChat.locator(".transcript");
    await expect
      .poll(() => visibleFraction(sideChat.getByText("Follow-up streamed answer."), transcript))
      .toBeGreaterThan(0.9);
    await expect
      .poll(() =>
        transcript.evaluate(
          (element) => element.scrollHeight - element.clientHeight - element.scrollTop,
        ),
      )
      .toBeLessThanOrEqual(1);

    // Close stays in the header in both wide split and narrow replacement layouts.
    const layout = page.locator('[data-slot="side-chat-layout"]');
    for (const width of [1440, 900]) {
      await application.evaluate(({ BrowserWindow }, width) => {
        BrowserWindow.getAllWindows()[0]!.setSize(width, 900);
      }, width);
      await expect(layout).toHaveAttribute(
        "data-presentation",
        width === 1440 ? "side-by-side" : "replacement",
      );
      await expectHeaderClose();
    }

    // The side chat's response fullscreen control remains independent of closing the pane.
    await sideChat
      .getByRole("button", { name: "View response fullscreen" })
      .first()
      .click({ force: true });
    const fullscreen = page.getByRole("dialog", { name: "Cake", exact: true });
    await expect(fullscreen).toBeVisible();
    const exitFullscreen = fullscreen.getByRole("button", { name: "Exit fullscreen Cake" });
    // With no input in this modal, Tab keeps its current control rather than
    // escaping to either underlying composer.
    await exitFullscreen.focus();
    await page.keyboard.press("Tab");
    await expect(exitFullscreen).toBeFocused();
    await exitFullscreen.click();
    await expect(fullscreen).toHaveCount(0);
    await expectHeaderClose();

    // Transcript scrolling must not move Close out of the header.
    const headerCloseBounds = await close.boundingBox();
    expect(
      await transcript.evaluate((element) => element.scrollHeight > element.clientHeight),
    ).toBe(true);
    await transcript.evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect.poll(() => transcript.evaluate((element) => element.scrollTop)).toBe(0);
    expect(await close.boundingBox()).toEqual(headerCloseBounds);
    await expectHeaderClose();
    await actionClose.focus();
    await expect(actionClose).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(sideChat).toHaveCount(0);
    await page.keyboard.press("Tab");
    await expect(composer).toBeFocused();
  } finally {
    for (const response of responses) response.end();
    await application.close();
    server.closeAllConnections();
    server.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
}
