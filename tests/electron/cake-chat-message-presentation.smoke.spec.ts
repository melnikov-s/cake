import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  Harness,
  createRegistry,
  AssistantEntry,
  ToolResultEntry,
  UserEntry,
} from "@earendil-works/pi-durable";
import { createModels } from "@earendil-works/pi-durable-ai";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";
import { CAKE_CHAT_SESSION_ID } from "../../src/contracts/cake-chats/cake-chat-identity";
import { readMessageReference } from "../../src/services/pi/runtime/message-references";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { formatSessionDigestReminder } from "../../src/contracts/cake-chats/session-digest-reminder";
import { durableInputText } from "../../src/services/pi-durable/durable-input-presentation";
import { researchOrigin } from "../fixtures/subagent-report";
import { projectSessionEntries } from "../../src/services/pi/runtime/session-projection";
import { encodeCrossSessionMessage } from "../../src/contracts/conversations/cross-session-message";
import { appendMessageReferences } from "../../src/contracts/conversations/message-reference-forwarding";
import { protectedResponseNotice } from "../../src/contracts/conversations/reference-notification";
import { openCakeChat, openProjectChat, openSession } from "./fixtures/workspace-navigation";

const repository = resolve(import.meta.dirname, "../..");
const usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

for (const [delivery, theme] of [
  ["assistant", "dark"],
  ["assistant", "light"],
  ["subagent", "dark"],
  ["subagent", "light"],
] as const)
  test(`All three chats share title-only ${delivery} links after reload (${theme})`, async () => {
    test.setTimeout(90_000);
    const root = await mkdtemp(join(tmpdir(), "cake-message-presentation-"));
    const paths = {
      cakeHome: join(root, "cake"),
      project: join(root, "project"),
      userData: join(root, "user-data"),
    };
    let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
    try {
      await findVisualCaptureScenario("assistant-markdown-code")!.seed(paths, theme);
      // The producer is not the viewer's active project/workspace.
      const producer = join(root, "producer-workspace");
      await mkdir(join(producer, ".visual-captures"), { recursive: true });
      const applicationPath = join(paths.cakeHome, "state", "application.json");
      const state = JSON.parse(await readFile(applicationPath, "utf8"));
      state.data.projects.push({ ...state.data.projects[0], path: producer, name: "Producer" });
      await writeFile(applicationPath, JSON.stringify(state));
      const pixels =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
      const screenshot = join(producer, ".visual-captures", "report.png");
      await writeFile(screenshot, Buffer.from(pixels, "base64"));
      const source = SessionManager.create(
        producer,
        cakeWorkspaceSessionDirectory(producer, join(paths.cakeHome, "pi", "sessions")),
      );
      const imageId = randomUUID();
      const vault = join(paths.cakeHome, "state", "task-inputs", "inputs");
      await mkdir(join(vault, imageId), { recursive: true });
      const reference = {
        kind: "input",
        id: imageId,
        name: "Attached report.png",
        mimeType: "image/png",
        byteLength: Buffer.from(pixels, "base64").length,
      };
      await writeFile(
        join(vault, `${imageId}.json`),
        JSON.stringify({ ownerSessionId: source.getSessionId(), reference }),
      );
      await writeFile(
        join(vault, imageId, "payload.json"),
        JSON.stringify({
          kind: "image",
          name: reference.name,
          mimeType: "image/png",
          data: pixels,
          inputReference: reference,
        }),
      );
      source.appendSessionInfo("Detailed delegated review");
      source.appendMessage({ role: "user", content: "Review the subsystem", timestamp: 1 });
      const originalText =
        "## Original detailed findings\n\n**Substance stays in Pi.**\n\n```ts\nconst evidence = 'original';\n```\n\n" +
        `![Relative screenshot](.visual-captures/report.png)\n\n![Absolute screenshot](${screenshot})\n\n![Attachment pixels](cake://session/${source.getSessionId()}?attachment=${imageId})\n\n![Missing screenshot](missing.png)\n\n` +
        "Detailed review. ".repeat(1400) +
        "\n\nLast original finding.";
      const entryId = source.appendMessage({
        role: "assistant",
        content: [
          {
            type: "text",
            text: originalText,
          },
        ],
        api: "anthropic-messages",
        provider: "anthropic",
        model: "fixture",
        stopReason: "stop",
        timestamp: 2,
        usage,
      });
      const metadata = readMessageReference(source, { entryId }).message;
      const sourceFile = source.getSessionFile()!;
      const originalFile = await readFile(sourceFile, "utf8");
      const hash = createHash("sha256").update(paths.project).digest("hex");
      const projectId = `project-chat:${hash}`;
      const viewer = SessionManager.create(
        paths.project,
        cakeWorkspaceSessionDirectory(paths.project, join(paths.cakeHome, "pi", "sessions")),
      );
      viewer.appendSessionInfo("Shared response viewer");
      const links = `[Review findings](${metadata.ref}) and [same original](${metadata.ref}).\n\n[Producer session](cake://session/${source.getSessionId()})`;
      const records: {
        kind: "linked" | "notification" | "receipt" | "missing" | "running-only";
        message: Parameters<typeof source.appendMessage>[0];
      }[] = [
        {
          kind: "linked",
          message:
            delivery === "assistant"
              ? {
                  role: "assistant",
                  content: [{ type: "text", text: links }],
                  api: "anthropic-messages",
                  provider: "anthropic",
                  model: "fixture",
                  stopReason: "stop",
                  timestamp: 2,
                  usage,
                }
              : {
                  role: "user",
                  content: durableInputText(
                    `Background subagent complete: ${researchOrigin.task}\n\n${links}`,
                    [],
                    true,
                    false,
                    researchOrigin,
                  ),
                  timestamp: 2,
                },
        },
        {
          kind: "running-only",
          message: {
            role: "user",
            timestamp: 3,
            content:
              "<system-reminder>\nCake session updates\n2 sessions you launched are still running.\n</system-reminder>",
          },
        },
        {
          kind: "notification",
          message: {
            role: "user",
            timestamp: 3,
            content: `${formatSessionDigestReminder({
              lines: [
                {
                  reference: "worker",
                  sessionId: source.getSessionId(),
                  title: "Detailed delegated review",
                  summary: "Review ready",
                  status: "completed",
                  resultMessageRef: metadata.ref,
                },
              ],
            })!.replace(
              "\n</system-reminder>",
              "\n1 session you launched is still running.\n</system-reminder>",
            )}\n\nDiscuss the summary here`,
          },
        },
        {
          kind: "receipt",
          message: {
            role: "user",
            timestamp: 4,
            content: encodeCrossSessionMessage(
              appendMessageReferences(protectedResponseNotice, [metadata.ref]),
              {
                version: 1,
                messageId: randomUUID(),
                threadId: randomUUID(),
                replyToMessageId: randomUUID(),
                sequence: 1,
                expectsResponse: false,
                sender: {
                  sessionId: source.getSessionId(),
                  title: "Detailed delegated review",
                  kind: "project-session",
                },
              },
            ),
          },
        },
        {
          kind: "missing",
          message: {
            role: "toolResult",
            toolName: "cake",
            toolCallId: "missing",
            content: [],
            details: {
              command: "messages.present",
              result: {
                ...metadata,
                sessionId: "deleted-producer",
                ref: "cake://session/deleted-producer?message=deleted-entry",
                link: "cake://session/deleted-producer?message=deleted-entry",
                entryId: "deleted-entry",
              },
            },
            isError: false,
            timestamp: 5,
          },
        },
      ];
      const partIds = new Map<string, Map<string, string>>();
      const ordinaryIds = new Map<string, string>();
      partIds.set(viewer.getSessionId(), ordinaryIds);
      for (const { kind, message } of records) {
        // Pi Project Sessions store ordinary assistant links, not Durable input envelopes.
        const ordinary =
          kind === "linked"
            ? {
                role: "assistant" as const,
                content: [{ type: "text" as const, text: links }],
                api: "anthropic-messages" as const,
                provider: "anthropic",
                model: "fixture",
                stopReason: "stop" as const,
                timestamp: 2,
                usage,
              }
            : message;
        const id = viewer.appendMessage(ordinary);
        if (kind === "running-only") continue;
        const part = projectSessionEntries(viewer.getEntries()).find((part) =>
          kind === "notification"
            ? part.id === `entry-${id}-context-0`
            : kind === "missing"
              ? part.kind === "tool" && part.messageReference
              : part.kind === "text" && part.entryId === id,
        );
        if (!part) throw new Error(`Missing projected ${kind} source`);
        ordinaryIds.set(kind, part.id);
      }
      for (const sessionId of [CAKE_CHAT_SESSION_ID, projectId]) {
        const directory =
          sessionId === CAKE_CHAT_SESSION_ID
            ? join(paths.cakeHome, "pi", "global-chat")
            : join(paths.cakeHome, "pi", "project-chats", hash);
        await mkdir(directory, { recursive: true });
        const storage = await openNodeSqliteStorage(join(directory, "coordinator.sqlite"));
        const harness = await Harness.open(
          storage,
          { models: createModels(), registry: createRegistry() },
          BACKGROUND_CONTEXT,
        );
        const ids = new Map<string, string>();
        partIds.set(sessionId, ids);
        try {
          const conversation = await harness.root(BACKGROUND_CONTEXT);
          await conversation.commit(async (tx) => {
            for (const { kind, message } of records) {
              const entry = await tx.appendEntry(
                message.role === "assistant"
                  ? AssistantEntry
                  : message.role === "toolResult"
                    ? ToolResultEntry
                    : UserEntry,
                conversation.id,
                { model: [message] },
              );
              ids.set(
                kind,
                `entry-${entry.id}-${kind === "notification" ? "context-0" : message.role === "assistant" ? "text-0" : message.role === "toolResult" ? "tool" : "text"}`,
              );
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
      // Keep native clipboard contents untouched while exercising the actual UI.
      const stubClipboard = () =>
        page.evaluate(() => {
          Object.defineProperty(navigator, "clipboard", {
            configurable: true,
            value: {
              writeText: async (text: string) => {
                Reflect.set(window, "copiedMessage", text);
              },
            },
          });
        });
      await app.evaluate(
        ({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]!.setContentSize(width, 1100),
        theme === "light" ? 900 : 1280,
      );
      // Launch starts in global Cake Chat; finish startup before navigating.
      await expect(page.getByRole("combobox", { name: "Message Cake Chat" })).toBeVisible({
        timeout: 20_000,
      });
      await openCakeChat(page);
      const verify = async (inputName: string, sessionId: string) => {
        await expect(page.getByRole("combobox", { name: inputName })).toBeVisible();
        await stubClipboard();
        await expect(page.getByRole("status", { name: "Session results" })).toHaveCount(1);
        await expect(page.getByRole("button", { name: "Cake · session updates" })).toHaveCount(0);
        await expect(
          page.getByText(/\d+ sessions? you launched (?:is|are) still running\./),
        ).toHaveCount(0);
        const surfaces = page.locator('[data-slot="session-message"]');
        const linkedIsIncoming = delivery === "subagent" && sessionId !== viewer.getSessionId();
        await expect(surfaces).toHaveCount(linkedIsIncoming ? 4 : 3);
        const linked = page.locator(
          `[data-part-id="${partIds.get(sessionId)!.get("linked")}"] [data-slot="session-message"]`,
        );
        // Ordinary recap links stay navigable, but never add a second incoming report.
        await expect(linked).toHaveCount(linkedIsIncoming ? 1 : 0);
        const notification = page.locator(
          `[data-part-id="${partIds.get(sessionId)!.get("notification")}"] [data-slot="session-message"]`,
        );
        const receipt = page.locator(
          `[data-part-id="${partIds.get(sessionId)!.get("receipt")}"] [data-slot="session-message"]`,
        );
        const first = linkedIsIncoming ? linked : notification;
        // An incoming worker report names the worker once and starts collapsed (80b5ff44);
        // the exact original sits behind a nested disclosure instead of a second titled header.
        const firstToggle = linkedIsIncoming
          ? first.getByRole("button", { name: "Original response", exact: true })
          : first.getByRole("button", { name: "Detailed delegated review", exact: true });
        if (linkedIsIncoming) {
          const card = first.locator('[data-slot="response-disclosure"]').first();
          await expect(card).toHaveAttribute("aria-label", researchOrigin.task);
          await expect(card).toHaveAttribute("aria-expanded", "false");
          await card.click();
          await expect(card).toHaveAttribute("aria-expanded", "true");
          await expect(firstToggle).toHaveAttribute("aria-expanded", "false");
        }
        for (const source of linkedIsIncoming
          ? [notification, receipt]
          : [first, notification, receipt]) {
          const header = source.locator('[data-slot="response-disclosure"]').first();
          await expect(header).toHaveAttribute("aria-label", "Detailed delegated review");
          await expect(header).toHaveAttribute("aria-expanded", "false");
          await expect(source.locator('[data-slot="message-source"]')).toHaveCount(0);
          expect(await header.evaluate((button) => button.scrollWidth <= button.clientWidth)).toBe(
            true,
          );
        }
        const edges = async (source: typeof first) =>
          source
            .locator('[data-slot="response-header"]')
            .first()
            .evaluate(async (button) => {
              await Promise.all(
                button.getAnimations({ subtree: true }).map((animation) => animation.finished),
              );
              return {
                title: button.querySelector("span")!.getBoundingClientRect().left,
                chevron: button.querySelector("svg")!.getBoundingClientRect().right,
              };
            });
        const verifyHeadingAlignment = async () => {
          const standalone = await edges(first);
          const batched = await edges(notification);
          expect(batched.title).toBeCloseTo(standalone.title, 0);
          expect(batched.chevron).toBeCloseTo(standalone.chevron, 0);
          // Every incoming path uses the same inset, sender-attributed card.
          const nested = await edges(receipt);
          expect(nested.title).toBeCloseTo(standalone.title, 0);
          expect(nested.chevron).toBeCloseTo(standalone.chevron, 0);
        };
        await verifyHeadingAlignment();
        const collapsedEdges = await edges(first);
        const missing = surfaces.filter({
          has: page.getByRole("button", { name: "Source session unavailable", exact: true }),
        });
        await expect(firstToggle).toHaveAttribute("aria-expanded", "false");
        await firstToggle.click();
        await expect
          .poll(() =>
            firstToggle.evaluate((button) => {
              const viewport = button.closest(".transcript")!.getBoundingClientRect();
              return button.getBoundingClientRect().top - viewport.top;
            }),
          )
          .toBeGreaterThanOrEqual(0);
        await expect(
          first.getByRole("heading", { name: "Original detailed findings" }),
        ).toBeVisible();
        // The full-height body can push the other cards out of the virtual range, so compare
        // the open header with its own collapsed edges, which matched every other path.
        const openEdges = await edges(first);
        expect(openEdges.title).toBeCloseTo(collapsedEdges.title, 0);
        expect(openEdges.chevron).toBeCloseTo(collapsedEdges.chevron, 0);
        await expect(first.locator('[data-streamdown="code-block-body"]')).toContainText(
          "const evidence",
        );
        await expect(first.locator('[data-slot="message-source"]')).toHaveAttribute(
          "data-message-reference",
          metadata.ref,
        );
        const verifyImages = async () => {
          for (const name of ["Relative screenshot", "Absolute screenshot", "Attachment pixels"]) {
            const image = first.getByRole("img", { name, exact: true });
            await expect(image).toHaveAttribute("src", `data:image/png;base64,${pixels}`);
            await expect
              .poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth))
              .toBe(1);
          }
          await expect(first.getByText("Image not available: Missing screenshot")).toBeVisible();
        };
        await verifyImages();
        const expandedId = await firstToggle.getAttribute("aria-controls");
        const expanded = page.locator(`[id="${expandedId}"]`);
        // The body starts with the original; the title is not repeated inside it.
        expect(
          await expanded.evaluate((body) => ({
            repeatsTitle: body.textContent!.includes("Detailed delegated review"),
            contentStart: body.querySelector("h2")?.textContent,
          })),
        ).toEqual({ repeatsTitle: false, contentStart: "Original detailed findings" });
        await expect(
          first.getByRole("button", { name: "Copy message", exact: true }),
        ).toBeVisible();
        // The source link lives in the shared message action bar beside Copy (c4afb09e).
        await expect(first.getByRole("link", { name: "Open source", exact: true })).toHaveAttribute(
          "href",
          metadata.ref,
        );
        await page.waitForFunction(() =>
          Array.from(
            document.querySelectorAll<HTMLElement>(
              '[data-slot="message-source"] [data-streamdown="code-block-body"] code span span',
            ),
          ).some((token) => token.style.getPropertyValue("--sdm-c") !== "inherit"),
        );
        // Real Chromium selection remains native in both Markdown prose and highlighted code.
        for (const [target, word] of [
          [first.getByText("Substance stays in Pi."), "Substance"],
          [first.locator('[data-streamdown="code-block-body"] code'), "evidence"],
        ] as const) {
          const point = await target.evaluate((element, word) => {
            const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
            let node: Node | null;
            while ((node = walker.nextNode())) {
              const start = node.textContent!.indexOf(word);
              if (start < 0) continue;
              const range = document.createRange();
              range.setStart(node, start);
              range.setEnd(node, start + word.length);
              const rect = range.getBoundingClientRect();
              const box = element.getBoundingClientRect();
              return { x: rect.x - box.x + rect.width / 2, y: rect.y - box.y + rect.height / 2 };
            }
            throw new Error("Selection word missing");
          }, word);
          // Element-relative, so the word is scrolled into view before the double-click.
          await target.dblclick({ position: point });
          await expect
            .poll(() => page.evaluate(() => window.getSelection()?.toString().trim()))
            .toBe(word);
        }
        // Collapse unmounts image reads; reopening must resolve in the same source context.
        await firstToggle.click();
        // Session-purpose glyphs in the report body are role="img" too; check image elements.
        await expect(first.locator("img")).toHaveCount(0);
        await firstToggle.click();
        await verifyImages();
        await first.getByRole("button", { name: "Next", exact: true }).click();
        await expect(first.getByText(/Last original finding/)).toBeVisible();
        // Message actions belong to the hovered message, as a reader reaches them.
        await first.getByText(/Last original finding/).hover();
        await first.getByRole("button", { name: "Copy message", exact: true }).click();
        await expect(
          first.getByRole("button", { name: "Copied message", exact: true }),
        ).toBeVisible();
        expect(await page.evaluate(() => Reflect.get(window, "copiedMessage"))).toBe(originalText);
        await expect(first.getByText(/Last original finding/)).toBeVisible();
        const fullscreenButton = first.getByRole("button", { name: /^View message fullscreen:/ });
        await first.getByText(/Last original finding/).hover();
        await fullscreenButton.click();
        const fullscreen = page.getByRole("dialog", {
          name: linkedIsIncoming ? researchOrigin.task : "Detailed delegated review",
          exact: true,
        });
        await expect(fullscreen).toBeVisible();
        await expect(
          fullscreen.getByRole("heading", { name: "Original detailed findings" }),
        ).toBeVisible();
        await expect(fullscreen.locator('[data-slot="message-source"]')).toHaveText(
          /Original detailed findings[\s\S]*Last original finding\./,
        );
        await expect(fullscreen.locator('[data-streamdown="strong"]')).toContainText(
          "Substance stays in Pi.",
        );
        await expect(fullscreen.locator('[data-streamdown="code-block-body"]')).toContainText(
          "const evidence",
        );
        await expect(
          fullscreen.getByRole("img", { name: "Relative screenshot", exact: true }),
        ).toHaveAttribute("src", `data:image/png;base64,${pixels}`);
        // The source link lives in the shared message action bar beside Copy (c4afb09e).
        await expect(first.getByRole("link", { name: "Open source", exact: true })).toHaveAttribute(
          "href",
          metadata.ref,
        );
        await fullscreen.getByText(/Last original finding/).scrollIntoViewIfNeeded();
        expect(await fullscreen.locator("main").evaluate((main) => main.scrollTop)).toBeGreaterThan(
          0,
        );
        await page.keyboard.press("Escape");
        await expect(fullscreen).toHaveCount(0);
        await expect(fullscreenButton).toBeFocused();
        // The independent complete reader must not reset the inline page or its disclosure.
        await expect(firstToggle).toHaveAttribute("aria-expanded", "true");
        await expect(first.getByText(/Last original finding/)).toBeVisible();
        await expect(
          first.getByRole("heading", { name: "Original detailed findings" }),
        ).toHaveCount(0);
        await expect(page.getByRole("combobox", { name: inputName })).toBeVisible();
        // Reset the page before checking the notification's original heading; the
        // notification may itself be the canonical preview exercised above.
        await first.getByRole("button", { name: "Previous", exact: true }).click();
        await expect(
          first.getByRole("heading", { name: "Original detailed findings" }),
        ).toBeVisible();
        // Notification-mode source is available without any model-authored relay.
        await firstToggle.click();
        await notification
          .getByRole("button", { name: "Detailed delegated review", exact: true })
          .click();
        await expect(
          notification.getByRole("heading", { name: "Original detailed findings" }),
        ).toBeVisible();
        await notification
          .getByRole("button", { name: "Detailed delegated review", exact: true })
          .click();
        const receiptHeader = receipt.getByRole("button", {
          name: "Detailed delegated review",
          exact: true,
        });
        await receiptHeader.click();
        await expect(
          receipt.getByRole("heading", { name: "Original detailed findings" }),
        ).toBeInViewport();
        await expect(
          receipt.getByRole("link", { name: "Open source", exact: true }),
        ).toHaveAttribute("href", metadata.ref);
        await expect(receipt.getByText("Substance stays in Pi.")).toHaveCount(1);
        await receiptHeader.click();
        await expect(receiptHeader).toHaveAttribute("aria-expanded", "false");
        await receipt.getByRole("button", { name: /^View message fullscreen:/ }).click();
        const receiptFullscreen = page.getByRole("dialog", {
          name: "Detailed delegated review",
          exact: true,
        });
        await expect(receiptFullscreen.getByText(/Last original finding/)).toHaveCount(1);
        await receiptFullscreen
          .getByRole("button", { name: "Exit fullscreen Detailed delegated review" })
          .click();
        await expect(receiptFullscreen).toHaveCount(0);
        await expect(receiptHeader).toHaveAttribute("aria-expanded", "false");
        await expect(receipt.locator('[data-slot="message-source"]')).toHaveCount(0);
        await missing
          .getByRole("button", { name: "Source session unavailable", exact: true })
          .click();
        await expect(missing.getByText("Original response unavailable")).toBeVisible();
        await expect(missing.getByRole("button", { name: "Retry source" })).toBeVisible();
        await expect(page.getByRole("combobox", { name: inputName })).toBeVisible();
      };
      await openSession(page, "Shared response viewer");
      await verify("Message", viewer.getSessionId());
      // Reload starts in global Cake Chat; reopen the viewer explicitly.
      await page.reload();
      await openSession(page, "Shared response viewer");
      await verify("Message", viewer.getSessionId());
      await openCakeChat(page);
      await verify("Message Cake Chat", CAKE_CHAT_SESSION_ID);
      await page.reload();
      await openCakeChat(page);
      await verify("Message Cake Chat", CAKE_CHAT_SESSION_ID);
      await openProjectChat(page, "visual-capture-project");
      await verify("Message Project Chat", projectId);
      await page.reload();
      await openProjectChat(page, "visual-capture-project");
      await verify("Message Project Chat", projectId);
      expect(await readFile(sourceFile, "utf8")).toBe(originalFile);
      await page.getByRole("combobox", { name: "Message Project Chat" }).click();
      await page.keyboard.type("Follow-up stays here");
      await expect(page.getByRole("combobox", { name: "Message Project Chat" })).toHaveValue(
        "Follow-up stays here",
      );
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
      const notification = page.locator(
        `[data-part-id="${partIds.get(projectId)!.get("notification")}"] [data-slot="session-message"]`,
      );
      await notification
        .getByRole("button", { name: "Detailed delegated review", exact: true })
        .click();
      await notification.getByRole("button", { name: /^View message fullscreen:/ }).click();
      const sourceFullscreen = page.getByRole("dialog", {
        name: "Detailed delegated review",
        exact: true,
      });
      await sourceFullscreen.getByRole("button", { name: /^Exit fullscreen/ }).click();
      // Titles are disclosures; the source opens from the action bar link (c4afb09e).
      await notification.getByRole("link", { name: "Open source", exact: true }).click();
      await expect(sourceFullscreen).toHaveCount(0);
      await expect(
        page.locator('[data-slot="conversation-identity-tab"] [aria-current="page"]'),
      ).toHaveText("Detailed delegated review");
      await expect(page.getByRole("heading", { name: "Original detailed findings" })).toBeVisible();
    } finally {
      await app?.close();
      await rm(root, { recursive: true, force: true });
    }
  });
