import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { encodeCrossSessionMessage } from "../../src/contracts/conversations/cross-session-message";
import { windowState } from "../fixtures/window-state";
import { openSettings, showSessions } from "./fixtures/workspace-navigation";
import { withSystemClipboard } from "./clipboard-harness";

const repositoryRoot = resolve(import.meta.dirname, "../..");

async function queuedMessagesFixture(
  dictation = false,
  theme: "dark" | "light" = "dark",
  withFutureRepeat = false,
) {
  const root = await mkdtemp(join(tmpdir(), "cake-queued-messages-"));
  const userData = join(root, "user-data"),
    project = join(root, "project"),
    cakeHome = join(root, "cake-home");
  const sessionId = "10000000-0000-4000-8000-000000000001",
    sourceId = "10000000-0000-4000-8000-000000000002";
  const sessions = cakeWorkspaceSessionDirectory(project, join(cakeHome, "pi", "sessions"));
  const responses: ServerResponse[] = [];
  const requests: string[] = [];
  const server = createServer(async (request, response) => {
    request.setEncoding("utf8");
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push(body);
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.flushHeaders();
    responses.push(response);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const port = (server.address() as AddressInfo).port;
  await Promise.all([
    mkdir(userData, { recursive: true }),
    mkdir(sessions, { recursive: true }),
    mkdir(join(cakeHome, "state"), { recursive: true }),
    mkdir(join(project, ".pi", "extensions"), { recursive: true }),
  ]);
  await writeFile(
    join(cakeHome, "pi", "models.json"),
    JSON.stringify({
      providers: {
        "queue-provider": {
          name: "Queue provider",
          baseUrl: `http://127.0.0.1:${port}/v1`,
          apiKey: "fixture",
          api: "openai-completions",
          models: [
            {
              id: "fixture-model",
              name: "Queue fixture",
              reasoning: false,
              input: ["text", "image"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 200_000,
              maxTokens: 1024,
            },
          ],
        },
      },
    }),
  );
  await writeFile(join(userData, "window-state.json"), windowState({ project, sessionId, theme }));
  const timestamp = new Date(0).toISOString();
  const schedulePath = join(cakeHome, "state", "scheduled-messages.json");
  const futureRepeat = {
    id: "10000000-0000-4000-8000-000000000091",
    targetSessionId: sessionId,
    text: "Future repeat: check the build",
    createdAt: new Date().toISOString(),
    sendAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    repeatEverySeconds: 1800,
  };
  const scheduleDocument = JSON.stringify({ version: 1, data: [futureRepeat] });
  if (withFutureRepeat) await writeFile(schedulePath, scheduleDocument);
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      schemaVersion: 1,
      projects: [{ path: project, name: "project", addedAt: timestamp, lastOpenedAt: timestamp }],
    }),
  );
  for (const [id, title, text] of [
    [sessionId, "Queue destination", "Ready for queue testing."],
    [sourceId, "Origin session", "Origin transcript."],
  ]) {
    await writeFile(
      join(sessions, `1970-01-01T00-00-00-000Z_${id}.jsonl`),
      [
        { type: "session", version: 3, id, timestamp, cwd: project },
        {
          type: "message",
          id: "user-1",
          parentId: null,
          timestamp,
          message: {
            role: "user",
            content: [{ type: "text", text: "Initial request" }],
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
            content: [{ type: "text", text }],
            api: "openai-completions",
            provider: "queue-provider",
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
        { type: "session_info", id: "info", parentId: "assistant-1", timestamp, name: title },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n") + "\n",
    );
  }
  const agentMessage = encodeCrossSessionMessage("Agent follow-up", {
    version: 1,
    messageId: "f6debbbd-ced1-4a12-b0f7-fb60c292c623",
    threadId: "8358c2b7-bd3c-42ee-9fec-fcb726b66c18",
    sequence: 1,
    expectsResponse: false,
    sender: { sessionId: sourceId, kind: "project-session", title: "Origin session" },
  });
  await writeFile(
    join(project, ".pi", "extensions", "queue-fixture.ts"),
    `export default function(pi) { pi.registerCommand("fixture-agent", { description: "Queue the agent fixture", handler: async () => { pi.sendUserMessage(${JSON.stringify(agentMessage)}, { deliverAs: "followUp" }); } }); }`,
  );
  const helper = join(root, "dictation-helper");
  const speechFile = join(root, "speech.txt");
  if (dictation) {
    const modelPath = join(userData, "dictation", "model");
    await mkdir(modelPath, { recursive: true });
    await writeFile(join(userData, "dictation", "settings.json"), JSON.stringify({ modelPath }));
    await writeFile(
      helper,
      `#!${process.execPath}
const fs = require('node:fs');
const readline = require('node:readline');
const words = () => { try { return fs.readFileSync(${JSON.stringify(speechFile)}, 'utf8'); } catch { return ''; } };
console.log(JSON.stringify({ ready: true }));
readline.createInterface({ input: process.stdin }).on('line', line => {
  const request = JSON.parse(line);
  console.log(JSON.stringify(request.operation === 'detectSpeech' ? { speech: !!words() } : { text: words() }));
});
`,
    );
    await chmod(helper, 0o755);
  }
  const app = await electron.launch({
    args: [repositoryRoot, "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
    cwd: repositoryRoot,
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_ELECTRON_USER_DATA: userData,
      CAKE_HOME: cakeHome,
      PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
      ...(dictation ? { CAKE_SMOKE_DICTATION_HELPER: helper } : {}),
    },
  });
  // Startup opens global Chat; choose the fixture conversation explicitly.
  const page = await app.firstWindow();
  await page.getByRole("button", { name: "Open Project Chat for project", exact: true }).click();
  await showSessions(page);
  await page.locator(`[data-navigation-item][data-session-id="${sessionId}"]`).click();
  return {
    app,
    responses,
    requests,
    sessionId,
    sourceId,
    futureRepeat,
    scheduleDocument,
    /** What the fake recognizer hears from now on. */
    say: (words: string) => writeFile(speechFile, words),
    readSchedule: () => readFile(schedulePath, "utf8"),
    async dispose() {
      await app.close();
      for (const response of responses) response.destroy();
      await new Promise<void>((done) => server.close(() => done()));
      await rm(root, { recursive: true, force: true });
    },
  };
}

for (const theme of ["dark", "light"] as const) {
  test(`composer annotation spacing below the queue (${theme})`, async () => {
    test.setTimeout(60_000);
    const { app, responses, dispose } = await queuedMessagesFixture(false, theme);
    try {
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1480, height: 900 });
      const prose = page.getByText("Ready for queue testing.", { exact: true });
      await expect(prose).toBeVisible({ timeout: 20_000 });
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      const form = page.locator(".workbench-composer form");
      const input = form.getByRole("combobox", { name: "Message", exact: true });
      const chip = form.getByRole("button", { name: "View 1 annotation", exact: true });
      const queue = form.getByRole("list", { name: "Queued prompts" });
      const inputOffset = () =>
        input.evaluate(
          (element) =>
            element.getBoundingClientRect().top -
            element.closest("form")!.getBoundingClientRect().top,
        );
      const plainOffset = await inputOffset();
      await expect(chip).toHaveCount(0);
      await input.fill("Hold the current response");
      await input.press("Enter");
      await expect.poll(() => responses.length).toBe(1);
      await input.fill("And finally, what would you say about the development plan?");
      await input.press("Enter");
      await expect(queue.getByRole("listitem")).toHaveCount(1);
      await expect(input).toHaveAttribute("placeholder", "Add the next instruction…");

      // Use the real selection and menu action without opening an OS popup.
      await app.evaluate(({ Menu }) => {
        const build = Menu.buildFromTemplate.bind(Menu);
        Menu.buildFromTemplate = (template) => {
          const menu = build(template);
          menu.popup = (options) => {
            const item = menu.items.find((candidate) => candidate.label === "Add annotation");
            if (!item) throw new Error("Annotation action missing");
            item.click(item, options.window!, { triggeredByAccelerator: false });
            options.callback?.();
          };
          return menu;
        };
      });
      await prose.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const selection = window.getSelection()!;
        selection.removeAllRanges();
        selection.addRange(range);
      });
      await prose.dispatchEvent("contextmenu", { bubbles: true, cancelable: true });
      const comment = page.getByLabel("Annotation comment", { exact: true });
      await comment.fill("Follow up on this passage");
      await comment.press("Enter");
      await expect(chip).toBeVisible();
      await expect(input).toHaveValue("");
      const output = join(repositoryRoot, ".visual-captures/composer-annotation-spacing");
      await form.screenshot({ path: join(output, `${theme}-queued.png`) });
      const expectAlignedToInput = async () => {
        const inputTextLeft = await input.evaluate(
          (element) =>
            element.getBoundingClientRect().left +
            parseFloat(getComputedStyle(element).paddingLeft),
        );
        expect((await chip.boundingBox())!.x).toBeCloseTo(inputTextLeft, 0);
      };
      const queuedChip = (await chip.boundingBox())!;
      const queuedList = (await queue.boundingBox())!;
      expect(queuedChip.y - (queuedList.y + queuedList.height)).toBeGreaterThanOrEqual(6);
      await expectAlignedToInput();
      if (theme === "dark") {
        await page.setViewportSize({ width: 920, height: 780 });
        await expectAlignedToInput();
        await page.setViewportSize({ width: 1480, height: 900 });
      }

      await queue.getByRole("button", { name: /^Cancel queued message:/ }).click();
      await expect(queue).toHaveCount(0);
      await expect(input).not.toHaveValue("");
      await input.fill("");
      await expect(chip).toBeVisible();
      if (theme === "dark") await form.screenshot({ path: join(output, "dark-no-queue.png") });

      await input.evaluate((element) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", "Development notes\n".repeat(100));
        element.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
        );
      });
      const tile = form.locator('[data-slot="attachment-tile"]');
      await expect(tile).toBeVisible();
      const chipWithAttachment = (await chip.boundingBox())!;
      const attachment = (await tile.boundingBox())!;
      expect(attachment.y).toBeCloseTo(chipWithAttachment.y, 0);
      expect(attachment.x).toBeGreaterThan(chipWithAttachment.x + chipWithAttachment.width);
      if (theme === "dark") await form.screenshot({ path: join(output, "dark-attachment.png") });
      await tile.getByRole("button", { name: /^Remove Pasted text/ }).click();
      await chip.click();
      const details = page.getByRole("dialog", { name: "1 annotation", exact: true });
      await expect(details.getByText("Follow up on this passage")).toBeVisible();
      await details.getByRole("button", { name: "Remove annotation 1" }).click();
      await expect(chip).toHaveCount(0);
      expect(await inputOffset()).toBeCloseTo(plainOffset, 0);
      if (theme === "dark") await form.screenshot({ path: join(output, "dark-default.png") });
    } finally {
      await dispose();
    }
  });
}

test("Stop preserves queued input through tool pruning and returns a working composer", async () => {
  const fixture = await queuedMessagesFixture();
  try {
    const page = await fixture.app.firstWindow();
    await expect(page.getByText("Ready for queue testing.")).toBeVisible({ timeout: 20_000 });
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    const send = async (text: string) => {
      await composer.click();
      await expect(composer).toBeFocused();
      await composer.pressSequentially(text);
      await expect(composer).toHaveValue(text);
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
      await composer.press("Enter");
      await expect(composer).toHaveValue("");
    };
    await send("Hold active request");
    await expect.poll(() => fixture.requests.length).toBe(1);
    await send("Keep first queued input");
    await send("Keep second queued input");
    const queue = page.getByRole("list", { name: "Queued prompts" });
    const labels = () =>
      queue.getByRole("button", { name: /^View queued message:/ }).allTextContents();
    const expected = ["Keep first queued input", "Keep second queued input"];
    await expect.poll(labels).toEqual(expected);
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(page.getByText("Cancellation requested", { exact: true })).toHaveCount(0);
    await expect.poll(labels).toEqual(expected);
    await send("/toolprune");
    await expect.poll(labels).toEqual(expected);
    expect(fixture.requests).toHaveLength(1);
    await send("Human input after compaction");
    await expect.poll(() => fixture.requests.length).toBe(2);
    await expect.poll(labels).toEqual(expected);
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect.poll(labels).toEqual(expected);
  } finally {
    await fixture.dispose();
  }
});

test("reorders both lanes, cancels one item, hands off without an error, and links the sender", async () => {
  test.setTimeout(90_000);
  const fixture = await queuedMessagesFixture();
  const { app, responses, sourceId } = fixture;
  try {
    const page = await app.firstWindow();
    await expect(page.getByText("Ready for queue testing.")).toBeVisible({ timeout: 20_000 });
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    const send = async (text: string) => {
      await composer.click();
      await expect(composer).toBeFocused();
      await composer.pressSequentially(text);
      await expect(composer).toHaveValue(text);
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
      await composer.press("Enter");
      await expect(composer).toHaveValue("");
    };
    await send("Start current response");
    await expect.poll(() => responses.length).toBe(1);
    await send("First user");
    const firstRow = page.getByRole("listitem").filter({
      has: page.getByRole("button", { name: "View queued message: First user", exact: true }),
    });
    const expectCompactRow = async () => {
      await expect(firstRow.getByRole("status")).toHaveCount(0);
      await expect
        .poll(() =>
          firstRow.evaluate((row) => {
            const buttons = Array.from(row.querySelectorAll("button"));
            const centers = buttons.map((button) => {
              const bounds = button.getBoundingClientRect();
              return bounds.top + bounds.height / 2;
            });
            return (
              Math.max(...centers) - Math.min(...centers) < 1 && row.scrollWidth <= row.clientWidth
            );
          }),
        )
        .toBe(true);
    };
    await expectCompactRow();
    await send("/fixture-agent");
    // The agent's message waits behind the activity button. A click elsewhere closes its list.
    const activity = page.getByRole("button", {
      name: "1 message",
      exact: true,
    });
    await expect(activity).toBeVisible();
    const messages = page.getByRole("region", { name: "Messages from other sessions" });
    const openMessages = async () => {
      if ((await activity.getAttribute("aria-expanded")) !== "true") await activity.click();
      await expect(messages.getByRole("listitem")).toHaveCount(1);
    };
    await send("Second user");
    const queue = page.getByRole("list", { name: "Queued prompts" });
    const labels = () =>
      queue.getByRole("button", { name: /^View queued message:/ }).allTextContents();
    await expect.poll(labels).toEqual(["First user", "Second user"]);
    await expectCompactRow();
    const initialViewport = await page.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
    }));
    await page.setViewportSize({ width: 640, height: 760 });
    await expectCompactRow();
    await page.setViewportSize(initialViewport);
    await openMessages();
    // Both lists share one delivery order, so moving up passes the user's first message.
    const moveUp = messages.getByRole("button", { name: "Move up: Agent follow-up" });
    await moveUp.click();
    await expect(moveUp).toBeDisabled();
    await expect(queue.getByRole("button", { name: "Move up: First user" })).toBeEnabled();
    await expect.poll(labels).toEqual(["First user", "Second user"]);
    await messages.getByRole("button", { name: "View queued message: Agent follow-up" }).click();
    const dialog = page.getByRole("dialog", { name: "Queued message", exact: true });
    await expect(dialog.getByRole("link", { name: "Origin session" })).toHaveAttribute(
      "href",
      `cake://session/${sourceId}`,
    );
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(messages).toBeVisible();
    await page.getByRole("button", { name: "Send now as steering: First user" }).click();
    await expect(messages).toBeHidden();
    await expect(firstRow.getByRole("status")).toHaveText("Waiting for agent");
    await expect
      .poll(async () => {
        const title = await firstRow
          .getByRole("button", { name: "View queued message: First user", exact: true })
          .boundingBox();
        const status = await firstRow.getByRole("status").boundingBox();
        return (
          title !== null &&
          status !== null &&
          Math.abs(status.y + status.height / 2 - (title.y + title.height / 2)) < 2
        );
      })
      .toBe(true);
    expect(responses.length).toBe(1);
    await page.getByRole("button", { name: "Send now as steering: Second user" }).click();
    await expect.poll(labels).toEqual(["First user", "Second user"]);
    await page.getByRole("button", { name: "Move up: Second user" }).click();
    await expect.poll(labels).toEqual(["Second user", "First user"]);
    await page.getByRole("button", { name: "Cancel steering: Second user" }).click();
    await expect.poll(labels).toEqual(["First user"]);
    await expect(composer).toHaveValue("Second user");
    await composer.fill("");
    await send("Keep queued");
    await openMessages();
    const stopAndSend = messages.getByRole("button", {
      name: "Stop and send now: Agent follow-up",
    });
    await expect(stopAndSend).toHaveCount(0);
    await messages.getByRole("button", { name: "Send now as steering: Agent follow-up" }).click();
    await expect(stopAndSend).toBeVisible();
    await expect(page.getByRole("button", { name: "Stop and send now: Keep queued" })).toHaveCount(
      0,
    );
    expect(responses.length).toBe(1);
    await expect(stopAndSend).toHaveText("Send now");
    await expect(stopAndSend).toHaveAttribute("data-tooltip", "Stop current response and send now");
    for (const list of [queue, messages])
      await expect(list.getByRole("group", { name: "Steering" }).getByRole("status")).toHaveText(
        "Waiting for agent",
      );
    await expect(queue.getByRole("group", { name: "Queued" }).getByRole("status")).toHaveCount(0);
    for (const theme of ["light", "dark"]) {
      await page.mouse.move(1, 1);
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value;
      }, theme);
      const colors = await page.evaluate(() => {
        const reference = document.createElement("span");
        document.body.append(reference);
        reference.style.color = "var(--muted-foreground)";
        const muted = getComputedStyle(reference).color;
        reference.style.color = "var(--foreground)";
        const foreground = getComputedStyle(reference).color;
        reference.remove();
        return { muted, foreground };
      });
      await expect(stopAndSend).toHaveCSS("color", colors.muted);
      await stopAndSend.hover();
      await expect(stopAndSend).toHaveCSS("color", colors.foreground);
    }
    const viewport = await page.evaluate(() => ({
      width: window.innerWidth,
      height: window.innerHeight,
    }));
    await page.setViewportSize({ width: 640, height: 760 });
    await stopAndSend.scrollIntoViewIfNeeded();
    await expect(stopAndSend).toBeInViewport({ ratio: 1 });
    for (const list of [queue, messages])
      expect(await list.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true,
      );
    await page.setViewportSize(viewport);
    await stopAndSend.click();
    await expect.poll(() => responses.length).toBeGreaterThan(1);
    await expect(queue).toContainText("Keep queued");
    await expect(activity).toHaveCount(0);
    await expect(page.getByText("Model request failed", { exact: true })).toHaveCount(0);
    await expect(page.getByText(/Request.*aborted/)).toHaveCount(0);
    // Return to the still-held provenance card and follow the real session navigation link.
    await send("/fixture-agent");
    await openMessages();
    await messages.getByRole("button", { name: "View queued message: Agent follow-up" }).click();
    await page
      .getByRole("dialog", { name: "Queued message", exact: true })
      .getByRole("link", { name: "Origin session" })
      .click();
    // Navigation may leave the transient reader open; close it before inspecting the destination.
    const exit = page.getByRole("button", { name: "Close queued message" });
    await page.keyboard.press("Escape");
    await expect(exit).toHaveCount(0);
    await expect(page.getByText("Origin transcript.")).toBeVisible({ timeout: 15_000 });
  } finally {
    await fixture.dispose();
  }
});

test("queues text and attachments as one project submission and delivers them together after the current response", async () => {
  test.setTimeout(90_000);
  const fixture = await queuedMessagesFixture();
  const { app, responses, requests } = fixture;
  try {
    const page = await app.firstWindow();
    await expect(page.getByText("Ready for queue testing.")).toBeVisible({ timeout: 20_000 });
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    await composer.click();
    await expect(composer).toBeFocused();
    await composer.pressSequentially("Hold the current response");
    await composer.press("Enter");
    await expect.poll(() => responses.length).toBe(1);
    await composer.click();
    await composer.pressSequentially("B queued before the attachments");
    await composer.press("Enter");
    await expect(composer).toHaveValue("");
    await expect(
      page.getByRole("button", { name: "Send now as steering: B queued before the attachments" }),
    ).toBeEnabled();
    const text = "Review the queued screenshot and log together";
    const log = "QUEUED_LOG_START\n" + "details\n".repeat(50);
    const image = (await page.screenshot({ clip: { x: 0, y: 0, width: 32, height: 32 } })).toString(
      "base64",
    );
    await composer.evaluate(
      (element, { log, image }) => {
        const clipboardData = new DataTransfer();
        clipboardData.setData("text/plain", log);
        element.dispatchEvent(
          new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
        );
        const imageData = new DataTransfer();
        imageData.items.add(
          new File(
            [Uint8Array.from(atob(image), (character) => character.charCodeAt(0))],
            "queued.png",
            { type: "image/png" },
          ),
        );
        element.dispatchEvent(
          new ClipboardEvent("paste", {
            clipboardData: imageData,
            bubbles: true,
            cancelable: true,
          }),
        );
      },
      { log, image },
    );
    await expect(page.getByRole("button", { name: "View queued.png enlarged" })).toBeVisible();
    await composer.click();
    await expect(composer).toBeFocused();
    await composer.pressSequentially(text);
    await expect(composer).toHaveValue(text);
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await composer.press("Enter");
    await expect(composer).toHaveValue("");
    const queue = page.getByRole("list", { name: "Queued prompts" });
    await expect(queue.getByRole("listitem")).toHaveCount(2);
    await expect(queue.getByRole("group", { name: "Steering" })).toHaveCount(0);
    await expect(queue.getByRole("button", { name: /^View queued message:/ })).toHaveText([
      "B queued before the attachments",
      text,
    ]);
    await expect(
      queue.getByRole("button", { name: `Send now as steering: ${text}` }),
    ).toBeEnabled();
    const conversation = page.getByLabel("Conversation", { exact: true });
    await expect(conversation.getByText(text, { exact: true })).toHaveCount(0);
    await expect(conversation.getByText("Pasted text · 52 lines", { exact: true })).toHaveCount(0);
    await expect(conversation.getByRole("img")).toHaveCount(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]).not.toContain(text);
    expect(requests[0]).not.toContain("queued.png");
    const chunk = (delta: object, finishReason: string | null = null) =>
      `data: ${JSON.stringify({
        id: "queue-fixture",
        object: "chat.completion.chunk",
        created: 0,
        model: "fixture-model",
        choices: [{ index: 0, delta, finish_reason: finishReason }],
      })}\n\n`;
    responses[0]!.end(
      chunk({ role: "assistant", content: "Current response complete." }) +
        chunk({}, "stop") +
        "data: [DONE]\n\n",
    );
    await expect.poll(() => responses.length).toBe(2);
    await expect(queue.getByRole("button", { name: /^View queued message:/ })).toHaveText([text]);
    expect(requests[1]).toContain("B queued before the attachments");
    expect(requests[1]).not.toContain(text);
    responses[1]!.end(
      chunk({ role: "assistant", content: "B complete." }) + chunk({}, "stop") + "data: [DONE]\n\n",
    );
    await expect.poll(() => responses.length).toBe(3);
    await expect(queue).toHaveCount(0);
    await expect(conversation.getByText(text, { exact: true })).toHaveCount(1);
    await expect(conversation.getByText("Pasted text · 52 lines", { exact: true })).toHaveCount(1);
    await expect(conversation.getByRole("img")).toHaveCount(1);
    const payload: {
      messages: Array<{
        role: string;
        content: string | Array<{ type: string; text?: string; image_url?: { url: string } }>;
      }>;
    } = JSON.parse(requests[2]!);
    const users = payload.messages.filter((message) => message.role === "user");
    expect(users).toHaveLength(4); // Initial fixture, A, B, then the single attached C submission.
    const content = users.at(-1)!.content;
    expect(Array.isArray(content)).toBe(true);
    if (!Array.isArray(content)) throw new Error("Expected multipart user content");
    expect(content.filter((part) => part.type === "image_url")).toHaveLength(1);
    const deliveredText = content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("\n");
    expect(deliveredText).toContain(text);
    expect(deliveredText).toContain("queued.png");
    expect(deliveredText).toContain("Pasted text · 52 lines");
    expect(requests).toHaveLength(3);
  } finally {
    await fixture.dispose();
  }
});

test("multiline queue previews ellipsize responsively and open a bounded keyboard-dismissible popup", async () => {
  const fixture = await queuedMessagesFixture();
  try {
    const page = await fixture.app.firstWindow();
    await expect(page.getByText("Ready for queue testing.")).toBeVisible({ timeout: 20_000 });
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    await composer.fill("Hold the response");
    await composer.press("Enter");
    await expect.poll(() => fixture.responses.length).toBe(1);
    const text = Array.from(
      { length: 40 },
      (_, i) =>
        `Paragraph ${i}: A very long queued instruction with references and detailed review notes.`,
    ).join("\n\n");
    await composer.fill(text);
    await composer.press("Enter");
    const queue = page.getByRole("list", { name: "Queued prompts" });
    const preview = queue.getByRole("button", { name: /^View queued message:/ });
    await expect(queue.getByRole("button", { name: /^Edit queued prompt:/ })).toBeEnabled();
    const widths: number[] = [];
    for (const width of [1200, 640]) {
      await page.setViewportSize({ width, height: 760 });
      await expect(preview.locator("span.truncate")).toBeVisible();
      const bounds = await preview.locator("span.truncate").evaluate((element) => ({
        width: element.clientWidth,
        height: element.getBoundingClientRect().height,
        lineHeight: Number.parseFloat(getComputedStyle(element).fontSize) * 1.6,
        whitespace: getComputedStyle(element).whiteSpace,
        overflow: getComputedStyle(element).textOverflow,
        clipped: element.scrollWidth > element.clientWidth,
      }));
      expect(bounds.height).toBeLessThanOrEqual(bounds.lineHeight + 1);
      expect(bounds.whitespace).toBe("nowrap");
      expect(bounds.overflow).toBe("ellipsis");
      expect(bounds.clipped).toBe(true);
      widths.push(bounds.width);
      await expect(queue.getByRole("button", { name: /^Cancel queued message:/ })).toBeInViewport();
      await expect(queue.getByRole("button", { name: /^Send now as steering:/ })).toBeInViewport();
    }
    expect(widths[0]).toBeGreaterThan(widths[1]!);
    // At 640px the open Workspace accessory overlays the conversation (582d0fc7); close it
    // as a reader would before using the queue.
    await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
    await preview.click();
    const popup = page.getByRole("dialog", { name: "Queued message", exact: true });
    await expect(popup).toContainText("Paragraph 39:");
    const box = await popup.boundingBox();
    expect(box!.height).toBeLessThanOrEqual(760 * 0.7 + 1);
    expect(box!.width).toBeLessThan(640);
    await page.keyboard.press("Escape");
    await expect(preview).toBeFocused();
    await preview.click();
    await popup.getByRole("button", { name: "Edit", exact: true }).click();
    const editor = popup.getByRole("textbox", { name: "Queued message text" });
    await expect(editor).toBeFocused();
    await editor.fill("Discard this edit");
    await popup.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(popup).toContainText("Paragraph 39:");
    expect(fixture.responses).toHaveLength(1);
    await composer.click();
    await expect(popup).toHaveCount(0);
    await expect(composer).toBeFocused();
  } finally {
    await fixture.dispose();
  }
});

test("queued editor forwards edited input through the shared picker without sending or touching the current draft", async () => {
  test.setTimeout(60_000);
  const fixture = await queuedMessagesFixture();
  try {
    const page = await fixture.app.firstWindow();
    await expect(page.getByText("Ready for queue testing.")).toBeVisible({ timeout: 20_000 });
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    await composer.fill("Hold the response");
    await composer.press("Enter");
    await expect.poll(() => fixture.responses.length).toBe(1);
    await composer.fill("Wrong queue");
    await composer.press("Enter");
    await composer.fill("Unrelated source draft");
    await page.getByRole("button", { name: "Edit queued prompt: Wrong queue" }).click();
    const popup = page.getByRole("dialog", { name: "Queued message", exact: true });
    const editor = popup.getByRole("textbox", { name: "Queued message text" });
    await expect(editor).toBeFocused();
    await editor.press("End");
    await page.keyboard.type(" edited");
    const forward = popup.getByRole("button", { name: "Forward to another session", exact: true });
    await expect(forward).toBeEnabled();
    await forward.click();
    const picker = page.getByRole("dialog", { name: "Forward to another session", exact: true });
    await expect(picker).toBeVisible();
    await expect(picker.locator(`[data-session-id="${fixture.sessionId}"]`)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(picker).toHaveCount(0);
    await expect(editor).toHaveValue("Wrong queue edited");
    await forward.click();
    // No highlighted destination: the shared picker opens with every project collapsed.
    await picker.getByRole("button", { name: "Expand project", exact: true }).click();
    await picker.locator(`[data-session-id="${fixture.sourceId}"]`).getByRole("button").click();
    await expect(page.getByText("Origin transcript.")).toBeVisible();
    await expect(composer).toHaveValue("Wrong queue edited");
    await expect(composer).toBeFocused();
    await composer.press("End");
    await page.keyboard.type(" retained");
    await expect(composer).toHaveValue("Wrong queue edited retained");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    expect(fixture.responses).toHaveLength(1);
    await page.locator(`[data-navigation-item][data-session-id="${fixture.sessionId}"]`).click();
    await expect(composer).toHaveValue("Unrelated source draft");
    await expect(page.getByRole("list", { name: "Queued prompts" })).toHaveCount(0);
    expect(fixture.responses).toHaveLength(1);
  } finally {
    await fixture.dispose();
  }
});

for (const dictation of [false, true]) {
  test(`queued popup edits in place and preserves composer focus policy (dictation=${dictation})`, async () => {
    test.skip(dictation && (process.platform !== "darwin" || process.arch !== "arm64"));
    test.setTimeout(60_000);
    const fixture = await queuedMessagesFixture(dictation);
    try {
      const page = await fixture.app.firstWindow();
      await expect(page.getByText("Ready for queue testing.")).toBeVisible({ timeout: 20_000 });
      const composer = page.getByRole("combobox", { name: "Message", exact: true });
      await composer.fill("Hold the response");
      await composer.press("Enter");
      await expect.poll(() => fixture.responses.length).toBe(1);
      const queuedText = "Edit this queued message";
      await composer.fill(queuedText);
      await composer.press("Enter");
      const edit = page.getByRole("button", { name: `Edit queued prompt: ${queuedText}` });
      await expect(edit).toBeVisible();
      const openSettings = async () => {
        await page.getByRole("button", { name: "Settings", exact: true }).click();
        await page.getByRole("button", { name: /Voice & Dictation/ }).click();
      };
      const suppression = page.getByRole("switch", {
        name: "Prevent automatic refocusing while dictating",
      });
      await openSettings();
      await expect(suppression).toBeChecked();
      if (dictation) await page.getByRole("switch", { name: "Dictation mode" }).click();
      await page.getByRole("button", { name: "Back to chat" }).click();
      const anchor = page.getByRole("group", { name: "Press Tab to write", exact: true });
      if (dictation) await expect(anchor).toBeFocused();
      await composer.fill("Unsent composer draft");
      await edit.click();
      const popup = page.getByRole("dialog", { name: "Queued message", exact: true });
      const editor = popup.getByRole("textbox", { name: "Queued message text" });
      await expect(editor).toHaveValue(queuedText);
      await expect(editor).toBeFocused();
      await expect(edit).toHaveCount(1);
      if (dictation) {
        // Only a real layout shows the microphone in this editor rather than in the composer.
        await expect(popup.locator('[data-slot="dictation-indicator"]')).toHaveText("Listening");
        await fixture.say("and check it on my phone");
        await expect(editor).toHaveValue(`${queuedText} and check it on my phone`);
        await popup.screenshot({ path: join(".visual-captures", "queued-dictation.png") });
        await page.screenshot({ path: join(".visual-captures", "queued-dictation-window.png") });
        await fixture.say("");
        await editor.fill(queuedText);
      }
      await editor.press("End");
      await page.keyboard.type(" revised");
      await expect(editor).toHaveValue(`${queuedText} revised`);
      await expect(composer).toHaveValue("Unsent composer draft");
      await popup.getByRole("button", { name: "Save", exact: true }).click();
      const revised = page.getByRole("button", {
        name: `View queued message: ${queuedText} revised`,
        exact: true,
      });
      await expect(revised).toBeVisible();
      expect(fixture.responses).toHaveLength(1);
      await withSystemClipboard(fixture.app, async () => {
        await popup.getByRole("button", { name: "Copy queued message" }).click();
        await expect(popup.getByRole("button", { name: "Copied queued message" })).toBeVisible();
        await expect
          .poll(() => fixture.app.evaluate(({ clipboard }) => clipboard.readText()))
          .toBe(`${queuedText} revised`);
      });
      await page.keyboard.press("Escape");
      await expect(popup).toHaveCount(0);
      await expect(revised).toBeFocused();
      await composer.click();
      await page.keyboard.type(" retained");
      await expect(composer).toHaveValue("Unsent composer draft retained");
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
      await openSettings();
      await expect(page.getByRole("switch", { name: "Dictation mode" })).toBeChecked({
        checked: dictation,
      });
      await expect(suppression).toBeChecked();
      await page.getByRole("button", { name: "Back to chat" }).click();
      // The explicit Edit request must not make subsequent passive requests explicit too.
      if (dictation) {
        await expect(anchor).toBeFocused();
        await expect(composer).not.toBeFocused();
      } else await expect(composer).toBeFocused();
      await expect(composer).toHaveValue("Unsent composer draft retained");
    } finally {
      await fixture.dispose();
    }
  });
}

test("composer Enter targets the latest manual queue item with a future repeat waiting", async ({}, testInfo) => {
  test.setTimeout(60_000);
  const fixture = await queuedMessagesFixture(false, "dark", true);
  try {
    const { app, responses, requests, futureRepeat } = fixture;
    const page = await app.firstWindow();
    await expect(page.getByText("Ready for queue testing.")).toBeVisible({ timeout: 20_000 });
    const input = page.getByRole("combobox", { name: "Message", exact: true });
    const queue = page.getByRole("list", { name: "Queued prompts" });
    const schedule = page.getByRole("region", { name: "Scheduled messages" });
    const summary = page.getByRole("button", { name: "1 scheduled" });
    const submit = async (text: string) => {
      await input.fill(text);
      await input.press("Enter");
      await expect(input).toHaveValue("");
    };
    const older = "Older manual message";
    const middle = "Another manual message";
    const latest = "Latest manual message";
    const steer = (text: string) =>
      queue.getByRole("button", { name: `Send now as steering: ${text}` });
    const promoted = (text: string) =>
      queue.getByRole("button", { name: `Stop and send now: ${text}` });

    await submit("Hold the current response");
    await expect.poll(() => responses.length).toBe(1);
    await submit(older);
    await expect(steer(older)).toBeEnabled();
    // Native Enter on the scheduled summary should operate only that control.
    await summary.focus();
    await page.keyboard.press("Enter");
    await expect(summary).toHaveAttribute("aria-expanded", "true");
    await expect(steer(older)).toBeEnabled();
    await expect(schedule.getByRole("timer").last()).toHaveAttribute(
      "datetime",
      futureRepeat.sendAt,
    );
    await input.fill(middle);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(steer(middle)).toBeEnabled();
    await submit(latest);
    await expect(steer(latest)).toBeEnabled();
    await queue.getByRole("button", { name: `Move up: ${latest}` }).click();
    await expect(queue.getByRole("button", { name: /^View queued message:/ })).toHaveText([
      older,
      latest,
      middle,
    ]);
    await page.keyboard.press("Tab");
    await expect(input).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(promoted(latest)).toBeVisible();
    await expect(steer(older)).toBeEnabled();
    await queue.screenshot({ path: testInfo.outputPath("future-repeat-latest-promoted.png") });
    await page.keyboard.press("Enter");
    await expect.poll(() => responses.length).toBe(2);
    await expect(queue.getByRole("button", { name: `View queued message: ${latest}` })).toHaveCount(
      0,
    );
    expect(requests[1]).toContain(latest);
    expect(requests[1]).not.toContain(older);
    expect(requests[1]).not.toContain(middle);
    expect(requests.join("\n")).not.toContain(futureRepeat.text);
    await expect(steer(older)).toBeEnabled();
    await summary.click();
    await expect(schedule.getByRole("timer").last()).toHaveAttribute(
      "datetime",
      futureRepeat.sendAt,
    );
    expect(await fixture.readSchedule()).toBe(fixture.scheduleDocument);

    await summary.click();
    await input.focus();
    await page.keyboard.press("Enter");
    await expect(steer(older)).toBeEnabled();
    await expect(promoted(older)).toHaveCount(0);
    expect(responses).toHaveLength(2);
    expect(await fixture.readSchedule()).toBe(fixture.scheduleDocument);

    const removed = "Remove this latest manual message";
    await submit(removed);
    await expect(steer(removed)).toBeEnabled();
    await queue.getByRole("button", { name: `Cancel queued message: ${removed}` }).click();
    await expect(
      queue.getByRole("button", { name: `View queued message: ${removed}` }),
    ).toHaveCount(0);
    await expect(input).toHaveValue(removed);
    await input.fill("");
    await input.focus();
    await page.keyboard.press("Enter");
    await expect(steer(older)).toBeEnabled();
    await expect(promoted(older)).toHaveCount(0);
    expect(await fixture.readSchedule()).toBe(fixture.scheduleDocument);
  } finally {
    await fixture.dispose();
  }
});

test("consecutive Enter escalates only the just-sent message without restarting dictation", async () => {
  test.skip(process.platform !== "darwin" || process.arch !== "arm64", "Local dictation platform");
  test.setTimeout(90_000);
  const fixture = await queuedMessagesFixture(true);
  const { app, responses, sessionId, sourceId } = fixture;
  try {
    const page = await app.firstWindow();
    await expect(page.getByText("Ready for queue testing.")).toBeVisible({ timeout: 20_000 });
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    const send = async (text: string) => {
      await composer.click();
      await expect(composer).toBeFocused();
      await composer.pressSequentially(text);
      await expect(composer).toHaveValue(text);
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
      await page.keyboard.press("Enter");
      await expect(composer).toHaveValue("");
    };
    await send("Start held response");
    await expect.poll(() => responses.length).toBe(1);
    await send("Older queued message");
    await openSettings(page);
    await page.getByRole("button", { name: /Voice & Dictation/ }).click();
    await page.getByRole("switch", { name: "Dictation mode" }).click();
    await page.getByRole("button", { name: "Back to chat" }).click();
    const anchor = page.getByRole("group", { name: "Press Tab to write", exact: true });
    await expect(anchor).toBeFocused();
    // Arrival alone must not arm continuation, even with an existing queue.
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("button", { name: "Send now as steering: Older queued message" }),
    ).toBeVisible();
    await page.evaluate(() => {
      const original = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      Reflect.set(window, "continuationCaptures", 0);
      navigator.mediaDevices.getUserMedia = (...args) => {
        Reflect.set(
          window,
          "continuationCaptures",
          Reflect.get(window, "continuationCaptures") + 1,
        );
        return original(...args);
      };
    });
    await send("Just sent message");
    await expect(anchor).toBeFocused();
    await expect(
      page.getByRole("button", { name: "Send now as steering: Just sent message" }),
    ).toBeVisible();
    const captures = await page.evaluate(() => Reflect.get(window, "continuationCaptures"));
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("button", { name: "Cancel steering: Just sent message" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Send now as steering: Older queued message" }),
    ).toBeVisible();
    await expect(anchor).toBeFocused();
    await expect(composer).not.toBeFocused();
    expect(await page.evaluate(() => Reflect.get(window, "continuationCaptures"))).toBe(captures);
    await expect(page.locator('[data-slot="dictation-indicator"]')).toHaveCount(0);
    // Keep the provider response held while testing cancellation. Force-send's RPC
    // intentionally completes with its new turn, so exercise it last.
    await page.keyboard.press("ArrowDown");

    for (const action of ["key", "pointer", "selection", "focus"] as const) {
      const text = `Cancelled by ${action}`;
      await send(text);
      await expect(anchor).toBeFocused();
      await expect(
        page.getByRole("button", { name: `Send now as steering: ${text}` }),
      ).toBeVisible();
      if (action === "key") {
        await page.keyboard.press("ArrowDown");
      } else if (action === "pointer") {
        await page
          .getByRole("list", { name: "Queued prompts" })
          .click({ position: { x: 2, y: 2 } });
      } else if (action === "selection") {
        // A native selection can change without pointer/focus events (e.g. selection tools).
        await page.getByRole("list", { name: "Queued prompts" }).evaluate((element) => {
          window.getSelection()?.selectAllChildren(element);
        });
        await expect
          .poll(() => page.evaluate(() => window.getSelection()?.isCollapsed))
          .toBe(false);
        await page.evaluate(() => window.getSelection()?.removeAllRanges());
      } else if (action === "focus") {
        await page
          .getByRole("navigation", { name: "Projects and global utilities" })
          .getByRole("button", { name: "Settings", exact: true })
          .focus();
        await page.keyboard.press("Enter");
        await expect(page.getByRole("button", { name: "Back to chat", exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Back to chat", exact: true }).click();
      }
      // Returning focus to the anchor is not another send and must not re-arm it.
      await anchor.evaluate((element) => element.focus());
      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("button", { name: `Send now as steering: ${text}` }),
      ).toBeVisible();
      expect(responses.length).toBe(1);
    }

    await send("Held key message");
    await expect(anchor).toBeFocused();
    await page.keyboard.down("Enter");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await expect(
      page.getByRole("button", { name: "Cancel steering: Held key message" }),
    ).toBeVisible();
    expect(responses.length).toBe(1);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("button", { name: "Cancel steering: Held key message" }),
    ).toBeVisible();
    expect(responses.length).toBe(1);

    await send("Tab cancels continuation");
    await expect(anchor).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(composer).toBeFocused();
    await page.keyboard.type("Deliberate new draft");
    await expect(composer).toHaveValue("Deliberate new draft");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await anchor.evaluate((element) => element.focus());
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("button", { name: "Send now as steering: Tab cancels continuation" }),
    ).toBeVisible();
    await expect(composer).toHaveValue("Deliberate new draft");
    await composer.fill("");
    await send("Cancelled by navigation");
    await expect(anchor).toBeFocused();
    await page.locator(`[data-navigation-item][data-session-id="${sourceId}"]`).click();
    await expect(page.getByText("Origin transcript.")).toBeVisible();
    await page.keyboard.press("Enter");
    await page.locator(`[data-navigation-item][data-session-id="${sessionId}"]`).click();
    await expect(anchor).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("button", { name: "Send now as steering: Cancelled by navigation" }),
    ).toBeVisible();
    expect(responses.length).toBe(1);

    await send("Force this exact message");
    await expect(anchor).toBeFocused();
    const finalCaptures = await page.evaluate(() => Reflect.get(window, "continuationCaptures"));
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("button", { name: "Cancel steering: Force this exact message" }),
    ).toBeVisible();
    await page.keyboard.press("Enter");
    await expect.poll(() => responses.length).toBe(2);
    await expect(
      page.getByRole("button", { name: "View queued message: Force this exact message" }),
    ).toHaveCount(0);
    // The forced turn also takes the first message that waited as steering. The next one waits on.
    await expect(
      page.getByRole("button", { name: "View queued message: Just sent message" }),
    ).toHaveCount(0);
    await expect(
      page.locator(".transcript").getByText("Just sent message", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Cancel steering: Held key message" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Send now as steering: Older queued message" }),
    ).toBeVisible();
    await expect(anchor).toBeFocused();
    await expect(composer).not.toBeFocused();
    expect(await page.evaluate(() => Reflect.get(window, "continuationCaptures"))).toBe(
      finalCaptures,
    );
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("button", { name: "Send now as steering: Older queued message" }),
    ).toBeVisible();
  } finally {
    await fixture.dispose();
  }
});
