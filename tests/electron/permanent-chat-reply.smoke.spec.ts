import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { AssistantEntry, Harness, UserEntry, createRegistry } from "@earendil-works/pi-durable";
import { createModels } from "@earendil-works/pi-durable-ai";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";
import { openProjectChat, openSession } from "./fixtures/workspace-navigation";
import { CAKE_CHAT_SESSION_ID } from "../../src/contracts/cake-chats/cake-chat-identity";
import { messageReference } from "../../src/contracts/conversations/message-reference";

const earlierAnswer = (surface: string) =>
  `### Earlier ${surface} answer\n\nKeep the original transcript available so readers can verify which recommendation they are replying to without copying its entire history.`;

const repository = resolve(import.meta.dirname, "../..");

for (const theme of ["dark", "light"] as const)
  test(`permanent chat replies preserve drafts, focus the new line and send readable references (${theme})`, async ({}, testInfo) => {
    test.setTimeout(90_000);
    const root = await mkdtemp(join(tmpdir(), "cake-permanent-chat-reply-"));
    const paths = {
      cakeHome: join(root, "cake"),
      project: join(root, "project"),
      userData: join(root, "user-data"),
    };
    const requests: string[] = [];
    const server = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      requests.push(body);
      const chunk = (delta: object, finish_reason: string | null) =>
        `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        chunk({ role: "assistant", content: "Reply received." }, null) +
          chunk({}, "stop") +
          "data: [DONE]\n\n",
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
    try {
      await findVisualCaptureScenario("assistant-markdown-code")!.seed(paths, theme);
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Missing fixture address");
      await writeFile(
        join(paths.cakeHome, "pi", "models.json"),
        JSON.stringify({
          providers: {
            fixture: {
              baseUrl: `http://127.0.0.1:${address.port}/v1`,
              api: "openai-completions",
              apiKey: "fixture",
              models: [
                {
                  id: "fixture",
                  name: "Fixture",
                  reasoning: false,
                  input: ["text"],
                  contextWindow: 200_000,
                  maxTokens: 4096,
                  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                },
              ],
            },
          },
        }),
      );
      const applicationPath = join(paths.cakeHome, "state", "application.json");
      const state = JSON.parse(await readFile(applicationPath, "utf8"));
      const presetId = "00000000-0000-4000-8000-000000000001";
      state.data.modelPresets = [
        {
          id: presetId,
          name: "Fixture",
          provider: "fixture",
          modelId: "fixture",
          thinkingLevel: "off",
          fastMode: false,
        },
      ];
      state.data.defaultModelPresetId = presetId;
      state.data.cakeChatPreferences = {
        instructions: "",
        memoryViewBytes: 128_000,
        summarizationModel: { source: "inherit" },
      };
      await writeFile(applicationPath, JSON.stringify(state));

      const hash = createHash("sha256").update(paths.project).digest("hex");
      const entryIds = new Map<string, string>();
      for (const [surface, directory] of [
        ["Cake Chat", join(paths.cakeHome, "pi", "global-chat")],
        ["Project Chat", join(paths.cakeHome, "pi", "project-chats", hash)],
      ]) {
        await mkdir(directory!, { recursive: true });
        const storage = await openNodeSqliteStorage(join(directory!, "coordinator.sqlite"));
        const harness = await Harness.open(
          storage,
          { models: createModels(), registry: createRegistry() },
          BACKGROUND_CONTEXT,
        );
        try {
          const conversation = await harness.root(BACKGROUND_CONTEXT);
          await conversation.commit(async (tx) => {
            await tx.appendEntry(UserEntry, conversation.id, {
              model: [{ role: "user", content: "Original question", timestamp: 1 }],
            });
            const entry = await tx.appendEntry(AssistantEntry, conversation.id, {
              model: [
                {
                  role: "assistant",
                  content: [{ type: "text", text: earlierAnswer(surface!) }],
                  timestamp: 2,
                  api: "anthropic-messages",
                  provider: "anthropic",
                  model: "fixture",
                  stopReason: "stop",
                  usage: {
                    input: 0,
                    output: 0,
                    cacheRead: 0,
                    cacheWrite: 0,
                    totalTokens: 0,
                    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                  },
                },
              ],
            });
            entryIds.set(surface!, String(entry.id));
            for (let index = 0; index < 10; index++) {
              await tx.appendEntry(UserEntry, conversation.id, {
                model: [{ role: "user", content: `Later question ${index}`, timestamp: 3 + index }],
              });
              await tx.appendEntry(AssistantEntry, conversation.id, {
                model: [
                  {
                    role: "assistant",
                    content: [
                      {
                        type: "text",
                        text: `Later answer ${index}. ${"More context. ".repeat(30)}`,
                      },
                    ],
                    timestamp: 3 + index,
                    api: "anthropic-messages",
                    provider: "anthropic",
                    model: "fixture",
                    stopReason: "stop",
                    usage: {
                      input: 0,
                      output: 0,
                      cacheRead: 0,
                      cacheWrite: 0,
                      totalTokens: 0,
                      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                    },
                  },
                ],
              });
            }
          }, BACKGROUND_CONTEXT);
        } finally {
          await harness.close(BACKGROUND_CONTEXT);
          await storage.close(BACKGROUND_CONTEXT);
        }
      }
      app = await electron.launch({
        args: [repository],
        cwd: repository,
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
      await page.emulateMedia({ reducedMotion: "reduce" });
      if (theme === "dark") {
        await app.evaluate(({ BrowserWindow }) => {
          BrowserWindow.getAllWindows()[0]!.setContentSize(820, 700);
        });
        await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(820);
      }
      // Launch starts in global Cake Chat (40566199); open the seeded Project Session first.
      await openSession(page, "How should agents capture Cake UI changes?");
      await expect(
        page.getByRole("heading", { name: "Repository-owned visual checks" }),
      ).toBeVisible();
      // The same shared transcript in a regular Project Session must not opt in.
      await expect(
        page.getByRole("button", { name: "Copy response", exact: true }).first(),
      ).toBeAttached();
      await expect(page.getByRole("button", { name: "Reply to message", exact: true })).toHaveCount(
        0,
      );

      for (const surface of ["Cake Chat", "Project Chat"]) {
        if (surface === "Cake Chat")
          await page
            .getByRole("navigation", { name: "Projects and global utilities" })
            .getByRole("button", { name: "Open Cake Chat", exact: true })
            .click();
        else await openProjectChat(page, "visual-capture-project");
        const input = page.getByRole("combobox", { name: `Message ${surface}`, exact: true });
        await expect(input).toBeVisible();
        // Initial positioning is at the newest answer, where the ordinary
        // composer already provides the response action.
        const newest = page.locator("[data-part-id]").filter({
          has: page.getByText(/^Later answer 9\./),
        });
        await expect(newest).toBeVisible();
        await expect(
          newest.getByRole("button", { name: "Reply to message", exact: true }),
        ).toHaveCount(0);
        const id = entryIds.get(surface)!;
        const sessionId = surface === "Cake Chat" ? CAKE_CHAT_SESSION_ID : `project-chat:${hash}`;
        const original = page.locator(`[data-part-id="entry-${id}-text-0"] article`).first();
        const reply = original.getByRole("button", { name: "Reply to message", exact: true });
        // Scroll to an old message using the transcript, not the composer.
        const scroller = page.locator(".transcript");
        await expect(async () => {
          await scroller.hover();
          await page.mouse.wheel(0, -10_000);
          await expect(reply).toBeAttached({ timeout: 1_000 });
        }).toPass();
        const question = page.locator("[data-part-id]").filter({
          has: page.getByText("Original question", { exact: true }),
        });
        await expect(question).toBeVisible();
        await question.hover();
        await expect(
          question.getByRole("button", { name: "Reply to message", exact: true }),
        ).toHaveCount(0);
        await original.hover();
        await expect(reply).toBeVisible();
        const copy = original.getByRole("button", { name: "Copy response", exact: true });
        expect(
          await copy.evaluate((button) => button.nextElementSibling?.getAttribute("aria-label")),
        ).toBe("Reply to message");
        const reference = `> replying to message: ${id}`;
        for (const draft of ["", "Keep my draft", "Keep my draft\n", "Keep my draft\n\n"]) {
          await input.fill(draft);
          await input.press(process.platform === "darwin" ? "Meta+ArrowUp" : "Control+Home");
          await original.hover();
          await reply.click();
          await expect(input).toHaveValue(draft);
          await expect(input).toBeFocused();
          expect(
            await input.evaluate((element: HTMLTextAreaElement) => [
              element.selectionStart,
              element.selectionEnd,
            ]),
          ).toEqual([draft.length, draft.length]);
          const remove = page.getByRole("button", { name: "Remove Reply to message", exact: true });
          await expect(remove).toBeVisible();
          await input.pressSequentially("My reply");
          await expect(input).toHaveValue(`${draft}My reply`);
          await expect(
            input
              .locator("xpath=ancestor::form")
              .getByRole("button", { name: "Send", exact: true }),
          ).toBeEnabled();
          await remove.click();
        }
        // Keyboard replies use the same removable preview and retain actual typed text.
        await input.fill("Keyboard reply");
        await original.hover();
        await reply.focus();
        await reply.press("Enter");
        await expect(input).toBeFocused();
        await input.pressSequentially(" sent");
        const sent = "Keyboard reply sent";
        await expect(input).toHaveValue(sent);
        await input
          .locator("xpath=ancestor::form")
          .getByRole("button", {
            name: `Preview quoted message: Earlier ${surface} answer Keep the original transcript`,
            exact: false,
          })
          .click();
        const quote = page.locator("pre").filter({ hasText: reference });
        await expect(quote).toBeVisible();
        expect(await quote.textContent()).toBe(`${reference}\n\n${earlierAnswer(surface)}`);
        await input.press("Escape");
        await input.focus();
        await input.press("Enter");
        await expect(input).toHaveValue("");
        await expect(
          page.getByRole("button", { name: "Remove Reply to message", exact: true }),
        ).toHaveCount(0);
        await expect
          .poll(() =>
            requests.some((body) => body.includes(sent) && body.includes("Reply to message")),
          )
          .toBe(true);
        const sentMessage = page
          .locator('[data-slot="message-content"]')
          .filter({ hasText: "Keyboard reply sent" });
        await expect(sentMessage).toBeVisible();
        const received = page.locator("[data-part-id]").filter({
          has: page.getByText("Reply received.", { exact: true }),
        });
        await expect(received).toBeVisible();
        await expect(
          received.getByRole("button", { name: "Reply to message", exact: true }),
        ).toHaveCount(0);
        // Even after the response arrives, the user-authored prompt cannot be replied to.
        await expect(
          sentMessage.locator("xpath=ancestor::article").getByRole("button", {
            name: "Reply to message",
            exact: true,
          }),
        ).toHaveCount(0);

        const sentArticle = sentMessage.locator("xpath=ancestor::article");
        const sentLink = sentArticle.getByRole("link", {
          name: `Go to original message: Earlier ${surface} answer Keep the original transcript`,
          exact: false,
        });
        await expect(sentLink).toHaveAttribute("href", messageReference(sessionId, id));
        await expect(sentLink.locator('[data-slot="message-reply-icon"] svg')).toBeVisible();
        const label = sentLink.locator('[data-slot="message-reply-label"]');
        await expect(label).toHaveText(/…$/);
        expect(await label.evaluate((element) => getComputedStyle(element).textOverflow)).toBe(
          "ellipsis",
        );
        await expect(
          sentArticle.getByRole("button", { name: "Copy attachment link" }),
        ).toBeVisible();
        if (surface === "Project Chat") {
          if (theme === "dark") {
            await expect(label).toBeInViewport();
            expect(
              await label.evaluate((element) => ({
                clipped: element.scrollWidth > element.clientWidth,
                whiteSpace: getComputedStyle(element).whiteSpace,
              })),
            ).toEqual({ clipped: true, whiteSpace: "nowrap" });
            await expect(sentLink.locator('[data-slot="message-reply-icon"] svg')).toBeInViewport();
          }
          const path = testInfo.outputPath(`sent-reply-${theme}.png`);
          await page.screenshot({ path, animations: "disabled" });
          await testInfo.attach(`sent-reply-${theme}`, { path, contentType: "image/png" });
        }

        await expect(original).not.toBeInViewport();
        await sentLink.click();
        const selectedOriginal = scroller
          .locator('[data-slot="transcript-item"][aria-current="true"]')
          .locator(`[data-part-id="entry-${id}-text-0"] article`)
          .first();
        await expect(selectedOriginal).toBeInViewport();
        await expect(
          selectedOriginal.getByRole("heading", { name: `Earlier ${surface} answer` }),
        ).toBeVisible();
      }
    } finally {
      await app?.close();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
      await rm(root, { recursive: true, force: true });
    }
  });
