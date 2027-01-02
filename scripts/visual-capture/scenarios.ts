import { backgroundTurnScenario } from "./background-turn";
import { createActivityPillScenario } from "./activity-pill";
import { createBackgroundJobsScenario } from "./background-jobs";
import { createBackgroundWorkScenario } from "./background-work";
import { createOpenedTodosScenario } from "./opened-todos";
import { settingsHelperScenario } from "./settings-helper";
import {
  createTodoRecommendationScenario,
  interruptedDiscussionScenario,
} from "./todo-recommendation";
import { createIncomingMessagesScenario } from "./incoming-messages";
import { createMergeQueueViewScenario } from "./merge-queue-view";
import { createSourceUpdateScenario } from "./source-update";
import { createSessionWaitsScenario } from "./session-waits";
import { createChatItemErrorsScenario } from "./chat-item-errors";
import { createEphemeralInstructionsScenario } from "./ephemeral-instructions";
import { createStopOptionsScenario } from "./stop-options";
import { createIncomingMessageProposalsScenario } from "./incoming-message-proposals";
import { createSessionOutcomesScenario } from "./session-outcomes";
import { createWorkspacePanelGeometryScenario } from "./workspace-panel-geometry";
import { createTodoResponseFocusScenario } from "./todo-response-focus";
import { createTodoFocusDescriptionScenario } from "./todo-focus-description";
import { createTodoInlineLabelsScenario } from "./todo-inline-labels";
import { createTodoLinksScenario } from "./todo-links";
import { createLinkedMediaScenario } from "./linked-media";
import { createPdfArtifactScenario } from "./pdf-artifact";
import { createFileNavigationScenario } from "./file-navigation";
import { createAnswerButtonsScenario } from "./answer-buttons";
import { createTodoLandingHoldScenario } from "./todo-landing-hold";
import { createTodoResolvedSessionScenario } from "./todo-resolved-session";
import { createServer } from "node:net";
import { sideChatTabsScenario } from "./side-chat-tabs";
import { wrappedWorkerReport } from "../../tests/fixtures/wrapped-worker-report";
import { createChatFirstNavigationScenario } from "./chat-first-navigation.ts";
import { createSessionHeaderTitleScenario } from "./session-header-title.ts";
import { createModelPickerSettingsScenario } from "./model-picker-settings";
import { createIntegrationIconsScenario } from "./integration-icons.ts";
import { createRemoteWorkspaceSessionScenario } from "./remote-workspace-session.ts";
import { createConversationIdentityScenario } from "./conversation-identity.ts";
import { createConversationHistoryScenario } from "./conversation-history.ts";
import { createSidebarSurfacesScenario } from "./sidebar-surfaces.ts";
import { sidebarSessionGroupsScenarios } from "./sidebar-session-groups.ts";
import { createInterfaceIconsScenario, createProjectThumbnailsScenario } from "./interface-icons";
import { browserFavoritesScenario } from "./browser-favorites.ts";
import { projectSetupScenario } from "./project-setup.ts";
import { resolvedWorktreesScenario } from "./resolved-worktrees.ts";
import { addToMergeQueueScenario } from "./add-to-merge-queue";
import { attachSessionScenario } from "./attach-session.ts";
import { serializeModelReference } from "../../src/contracts/model-presets/model-reference.ts";
import { emptyProjectTodos } from "../../src/contracts/projects/project-todos.ts";
import { toolCallRowsScenario } from "./tool-call-rows";
import { workLogTimelineScenario } from "./work-log-timeline";
import {
  createDeltaPrsGroupsScenario,
  createWidgetComposerAttachScenario,
} from "./widget-composer-attach";
import { createWidgetTemplateUpdateScenario } from "./widget-template-update";
import { createWidgetRecordingScenario } from "./widget-recording";
import { createWidgetRepairScenario } from "./widget-repair";
import { createVoiceModeControlsScenario } from "./voice-mode-controls";
import { createWidgetVoiceModeScenario } from "./widget-voice-mode";
import { bundledColorThemes } from "../../src/utils/bundled-color-themes.ts";
import { cakeColorPalettes } from "../../src/utils/cake-color-palettes.ts";
import { mainScreenScenarios } from "./main-screens";
import { planUsageScenario } from "./plan-usage";
import { sessionChangesCompareScenario, sessionChangesScenario } from "./session-changes";
import { semanticReviewHeaderScenario } from "./semantic-review-header";
import { createSessionChangesToolbarScenario } from "./session-changes-toolbar";
import { openAutomations, seedAutomationVisualFixture } from "../../tests/fixtures/automations";
import { chooseNextNativeMenuItem } from "../../tests/electron/fixtures/native-menu";
import { provokeRendererCrash } from "../../tests/electron/renderer-crash-fixture.ts";
import {
  closeBackgroundWork,
  openBackgroundWork,
} from "../../tests/electron/fixtures/background-work";
import { openSideChatList } from "../../tests/electron/fixtures/side-chats";
import {
  createSessionInProject,
  openArtifactLibrary,
  showSessions,
  showTodos,
} from "../../tests/electron/fixtures/workspace-navigation";
import { pointAtWidgetControl } from "../../tests/electron/fixtures/inline-widget.ts";
import {
  seedMessageBoardFixture,
  MESSAGE_BOARD_FIXTURE_ID,
} from "../../tests/fixtures/message-board.ts";
import {
  defaultApplicationState,
  defaultProjectWorkflow,
} from "../../src/contracts/application/application-data.ts";
import {
  CAKE_CHAT_SESSION_ID,
  cakeChatSideChatSessionId,
} from "../../src/contracts/cake-chats/cake-chat-identity.ts";
import { openRequestInspectorFixture } from "./request-inspector-fixture.ts";
import { createTopicHeadingsScenario } from "./topic-headings.ts";
import { createMessageStopsScenario } from "./message-stops.ts";
import { createChatHeaderImageScenario } from "./chat-header-image.ts";
import { createScrollNavigatorStatesScenario } from "./scroll-navigator-states.ts";
import { addResponseModeReminder } from "../../src/contracts/conversations/response-mode-reminders.ts";
import {
  encodeCrossSessionMessage,
  formatCrossSessionNoticeText,
  formatCrossSessionReportText,
} from "../../src/contracts/conversations/cross-session-message.ts";
import { projectChatSessionId } from "../../src/domain/cake-chats/cakeChatLocations.ts";
import { sessionLink } from "../../src/contracts/conversations/message-reference.ts";
import { appendMessageReferences } from "../../src/contracts/conversations/message-reference-forwarding.ts";
import { protectedResponseNotice } from "../../src/contracts/conversations/reference-notification.ts";
import {
  addSessionDigestReminder,
  formatSessionDigestReminder,
} from "../../src/contracts/cake-chats/session-digest-reminder.ts";
import { addPresentationModeReminder } from "../../src/contracts/conversations/presentation-mode-reminders.ts";
import { nestedAssistant, nestedEntries } from "../../tests/fixtures/nested-tool-activity.ts";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { homedir } from "node:os";
import {
  asked,
  dialogue,
  replied,
  reported,
  seedPermanentChat,
  seedPermanentSideChat,
  toolCalled,
  withChatMemory,
} from "../../tests/helpers/permanentChat.ts";
import { investigatorOrigin, investigatorMarkdown } from "../../tests/fixtures/subagent-report.ts";
import { subagentTaskTitle } from "../../src/contracts/subagents/subagent-presentation.ts";
import { expect, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import type { VisualCaptureTheme } from "./arguments.ts";
import type { CakeArtifactV1 } from "../../src/contracts/artifacts/artifact-contract.ts";
import { INITIAL_WIDGET_PREVIEW_LABEL } from "../../src/contracts/widgets/widget-view-evidence.ts";
import { widgetMessageText } from "../../src/contracts/widgets/widget-message.ts";
import { Effect, Layer, Schema } from "effect";
import { NodeFileSystem, NodePath } from "@effect/platform-node-shared";
import { ArtifactStorage } from "../../src/services/storage/ArtifactStorage";
import { makeArtifactStorageLive } from "../../src/services/storage/ArtifactStorageLive";
import { ArtifactLineageId } from "../../src/contracts/artifacts/artifact-lineage";
import { compileInlineWidget } from "../../src/services/widgets/inline-widget-service.ts";
import { WidgetBrowserOutputs } from "../../src/services/widgets/WidgetBrowserOutputs.ts";
import { makeWidgetBrowserOutputsLive } from "../../src/services/widgets/WidgetBrowserOutputsLive.ts";
import {
  emitRendererEvent,
  installLocalModelHttpGuard,
} from "../../tests/electron/main-harness.ts";
import { windowState } from "../../tests/fixtures/window-state";
import { vscodeColorThemeFixture } from "../../tests/fixtures/vscode-color-themes";
import {
  installCaptureMicrophone,
  installCaptureMicrophoneInNewWindows,
  seedCaptureDictation,
  speakToCapture,
} from "../../tests/fixtures/capture-dictation";
import { seedLocalSpeech } from "../../tests/fixtures/local-speech.ts";
import { promptText } from "../../src/services/pi/runtime/user-message-transport.ts";
import { orderingAnnotation, orderingFile } from "../../tests/fixtures/user-message-content.ts";
import { TaskInputStorage } from "../../src/services/storage/TaskInputStorage.ts";
import { makeTaskInputStorageLive } from "../../src/services/storage/TaskInputStorageLive.ts";

interface ScenarioFixturePaths {
  readonly cakeHome: string;
  /** The home folder of the app, if it is not this process's own. */
  readonly home?: string;
  readonly project: string;
  readonly userData: string;
}

export interface VisualCaptureScenario {
  readonly name: string;
  readonly description: string;
  readonly states: readonly string[];
  environment?(paths: ScenarioFixturePaths): Record<string, string>;
  seed(
    paths: ScenarioFixturePaths,
    theme: VisualCaptureTheme,
    artifact?: CakeArtifactV1,
  ): Promise<void | (() => Promise<void>)>;
  prepare(
    page: Page,
    state: string,
    application?: ElectronApplication,
  ): Promise<void | (() => Promise<void>)>;
  region(page: Page, state: string): Locator;
}

const assistantMarkdown = [
  "## Repository-owned visual checks",
  "",
  "Use the capture harness whenever a Cake UI change benefits from a visual review.",
  "",
  "```tsx",
  "interface CaptureResult {",
  "  scenario: string;",
  '  state: "default" | "hover";',
  "  outputPath: string;",
  "}",
  "```",
  "",
  "> Named scenarios keep setup and interaction deterministic.",
].join("\n");

/** A rail click leaves the pointer over the Dynamic rail, which then overlays the conversation;
 * move to the content as a reader would. */
async function leaveRail(page: Page) {
  const { width, height } = await page.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
  }));
  await page.mouse.move(width / 2, height / 2);
}

/** Launch always starts in global Cake Chat; open the seeded Project Session explicitly. */
async function openSeededSession(page: Page, project: string, title: string) {
  await page.getByRole("button", { name: `Open Project Chat for ${project}`, exact: true }).click();
  await page.getByRole("button", { name: "Search sessions", exact: true }).first().click();
  await page.keyboard.type(title);
  await page
    .getByRole("option", { name: new RegExp(title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) })
    .first()
    .click();
}

const assistantMarkdownCode: VisualCaptureScenario = {
  name: "assistant-markdown-code",
  description: "Assistant Markdown with a highlighted TypeScript code block",
  states: [
    "default",
    "hover",
    "selected",
    "user-copy-rest",
    "user-copy-hover",
    "user-copy-focus",
    "resolved",
    "fullscreen",
  ],
  async seed(paths, theme) {
    const sessionId = "visual-assistant-markdown-code";
    const timestamp = new Date(0).toISOString();
    const sessionDirectory = workspaceSessionDirectory(
      paths.project,
      join(paths.cakeHome, "pi", "sessions"),
    );
    await Promise.all([
      mkdir(paths.userData, { recursive: true }),
      mkdir(paths.project, { recursive: true }),
      mkdir(sessionDirectory, { recursive: true }),
      mkdir(join(paths.cakeHome, "state"), { recursive: true }),
    ]);
    await writeFile(
      join(paths.userData, "window-state.json"),
      windowState({ project: paths.project, sessionId, theme }),
    );
    await writeFile(
      join(paths.cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          projects: [
            {
              path: paths.project,
              name: "visual-capture-project",
              addedAt: timestamp,
              lastOpenedAt: timestamp,
            },
          ],
        },
      }),
    );
    await writeFile(
      join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
      `${[
        { type: "session", version: 3, id: sessionId, timestamp, cwd: paths.project },
        {
          type: "message",
          id: "user-1",
          parentId: null,
          timestamp,
          message: {
            role: "user",
            content: [{ type: "text", text: "How should agents capture Cake UI changes?" }],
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
            model: "visual-fixture",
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
        .join("\n")}\n`,
    );
  },
  async prepare(page, state) {
    const code = page.locator('[data-streamdown="code-block-body"] code');
    await openSeededSession(
      page,
      "visual-capture-project",
      "How should agents capture Cake UI changes?",
    );
    await code.waitFor({ state: "visible", timeout: 20_000 });
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.waitForFunction(() =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          '[data-streamdown="code-block-body"] code span span',
        ),
      ).some((token) => token.style.getPropertyValue("--sdm-c") !== "inherit"),
    );

    if (state.startsWith("user-copy-")) {
      const copy = page.getByRole("button", { name: "Copy message", exact: true });
      const message = copy.locator("xpath=ancestor::article");
      const toolbar = message.locator('[data-slot="message-action-toolbar"]');
      await message.scrollIntoViewIfNeeded();
      await page.mouse.move(1, 1);
      await expect(toolbar).toHaveCSS("opacity", "0");
      if (state === "user-copy-hover") {
        await message.hover();
        await expect(toolbar).toHaveCSS("opacity", "1");
      } else if (state === "user-copy-focus") {
        await message.getByRole("button", { name: "Render as Markdown", exact: true }).focus();
        await page.keyboard.press("Shift+Tab");
        await expect(copy).toBeFocused();
        await expect(toolbar).toHaveCSS("opacity", "1");
      }
      return;
    }
    if (state === "fullscreen") {
      await page.mouse.move(1, 1);
      await page.keyboard.press(process.platform === "darwin" ? "Meta+Enter" : "Alt+Enter");
      const reader = page.getByRole("dialog", { name: "Cake", exact: true });
      await expect(reader).toBeVisible();
      await page.mouse.move(1, 1);
      return;
    }
    if (state === "hover") {
      await page
        .locator('[data-slot="code-snippet"]')
        .getByRole("button", { name: "Copy code", exact: true })
        .hover();
      return;
    }
    if (state === "resolved") {
      const workspace = await showSessions(page);
      await workspace.locator(".session-item.active .session-resolve-action").click();
      await workspace.getByRole("button", { name: "Resolved sessions", exact: true }).click();
      const lane = workspace.getByRole("region", { name: "Resolved sessions", exact: true });
      await expect(lane.locator('[data-slot="avatar"][data-resolved="true"]')).toHaveCount(1);
      await page.mouse.move(1, 1);
      return;
    }
    if (state === "selected") {
      // Keyboard selection from the empty composer; hovering reveals the action
      // row so the capture shows the ring stays on the bubble alone.
      await page.getByRole("combobox", { name: "Message", exact: true }).first().click();
      await page.keyboard.press("ArrowUp");
      const selected = page.locator('[data-slot="transcript-item"][aria-current="true"]');
      await selected.waitFor();
      await selected.locator('[data-slot="message-content"]').hover();
      return;
    }
    await page.mouse.move(1, 1);
  },
  region(page, state) {
    if (state.startsWith("user-copy-"))
      return page
        .getByRole("button", { name: "Copy message", exact: true })
        .locator("xpath=ancestor::article");
    if (state === "fullscreen") return page.getByRole("dialog", { name: "Cake", exact: true });
    if (state === "selected")
      return page.locator('[data-slot="transcript-item"][aria-current="true"]');
    if (state === "resolved")
      return page.getByRole("complementary", { name: "Workspace", exact: true });
    const dialog = page.getByRole("dialog");
    const message = page
      .locator('[data-slot="message"]')
      .filter({ has: page.locator('[data-streamdown="code-block-body"]') })
      .locator('[data-slot="message-content"]');
    return dialog.or(message).last();
  },
};

const seedMarkdownCodeWithModel: VisualCaptureScenario["seed"] = async (paths, theme) => {
  await assistantMarkdownCode.seed(paths, theme);
  await seedVisualFixtureModel(paths);
};

const userMessageMarkdown: VisualCaptureScenario = {
  name: "user-message-markdown",
  description: "Inline Markdown toggle on a user message",
  states: ["inactive", "active", "focus"],
  seed: seedMarkdownCodeWithModel,
  async prepare(page, state) {
    await openSeededSession(
      page,
      "visual-capture-project",
      "How should agents capture Cake UI changes?",
    );
    const toggle = page.getByRole("button", { name: "Render as Markdown", exact: true });
    const message = page
      .getByRole("button", { name: "Copy message", exact: true })
      .locator("xpath=ancestor::article");
    const toolbar = message.locator('[data-slot="message-action-toolbar"]');
    await message.scrollIntoViewIfNeeded();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    if (state === "focus") {
      await page.mouse.move(1, 1);
      await message.getByRole("button", { name: "Continue from message in session tree" }).focus();
      // Plain Tab is Cake's composer shortcut; Shift+Tab traverses controls.
      await page.keyboard.press("Shift+Tab");
      await expect(toggle).toBeFocused();
      await expect(toggle).toHaveCSS("outline-style", "solid");
      await expect(toggle).toHaveCSS("outline-width", "2px");
    } else {
      await message.hover();
      if (state === "active") {
        const inactiveColor = await toggle.evaluate((button) => getComputedStyle(button).color);
        await toggle.click();
        await message.hover();
        const active = message.getByRole("button", { name: "Render as plain text", exact: true });
        await expect(active).toBeEnabled();
        await expect(active).toHaveAttribute("aria-pressed", "true");
        await expect(active).not.toHaveCSS("color", inactiveColor);
        await expect(active).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      }
    }
    await expect(toolbar).toHaveCSS("opacity", "1");
    await page.waitForFunction(() => document.fonts.status === "loaded");
  },
  region: (page) =>
    page.locator('[data-slot="transcript-item"]').filter({
      has: page.getByRole("button", { name: "Copy message", exact: true }),
    }),
};

/** Dictated, cleaned up on send, and saved with what was said. */
const messageOriginal: VisualCaptureScenario = {
  name: "message-original",
  description: "What the user said, on a message that Cake cleaned up before sending",
  states: ["default"],
  async seed(paths, theme) {
    await seedMarkdownCodeWithModel(paths, theme);
    const sessionFile = join(
      workspaceSessionDirectory(paths.project, join(paths.cakeHome, "pi", "sessions")),
      "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl",
    );
    const text =
      "Turn on the merge queue once the full interface is here. Until then:\n\n- merge everything directly\n- run one session that fixes what fails";
    const original = {
      text: "um okay so turn on the merge cube once we have, once the full interface is here and until then just merge everything directly and like run one session that fixes what fails",
    };
    const saved = (await readFile(sessionFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const entries = saved.flatMap((entry) =>
      entry.id === "user-1"
        ? [
            {
              type: "custom",
              id: "input-1",
              parentId: entry.parentId,
              timestamp: entry.timestamp,
              customType: "cake.internal-input/v1",
              data: {
                timestamp: 0,
                origin: { _tag: "UserWithReminders", text, notices: [], original },
              },
            },
            {
              ...entry,
              parentId: "input-1",
              message: { ...entry.message, content: [{ type: "text", text }] },
            },
          ]
        : [entry],
    );
    await writeFile(sessionFile, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
  },
  async prepare(page) {
    await openSeededSession(page, "visual-capture-project", "Turn on the merge queue");
    const message = page
      .getByRole("button", { name: "Copy message", exact: true })
      .locator("xpath=ancestor::article");
    await message.scrollIntoViewIfNeeded();
    await message.hover();
    await message.getByRole("button", { name: "Show original", exact: true }).click();
    await page.getByRole("dialog", { name: "Original message" }).waitFor();
    await page.waitForFunction(() => document.fonts.status === "loaded");
  },
  region: (page) => page.locator("body"),
};

const sideChatActions: VisualCaptureScenario = {
  ...assistantMarkdownCode,
  name: "side-chat-actions",
  description: "Named side chat beside its parent, with grouped merge and close/resolve actions",
  states: ["default", "draft"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const { ids } = await seedPermanentChat(paths.cakeHome, dialogue(["Hello", "How can I help?"]));
    await seedPermanentSideChat(paths.cakeHome, {
      at: ids[1]!,
      recordId: "visual-side-chat",
      title: "Quick greeting",
      entries: [asked("hi", 2), replied("Hi! What’s on your mind?", 3)],
    });
  },
  async prepare(page, state) {
    if (state === "draft") {
      await assistantMarkdownCode.prepare(page, "default");
      const composer = page.getByRole("combobox", { name: "Message", exact: true });
      await composer.fill("/sidechat ");
      await composer.press("Escape");
      await composer.press("Enter");
      const conversation = page.getByRole("complementary", { name: "Side chat", exact: true });
      await expect(
        conversation.getByRole("combobox", { name: "Message side chat", exact: true }),
      ).toBeVisible();
      await page.waitForFunction(() => document.fonts.status === "loaded");
      await page.mouse.move(1, 1);
      return;
    }
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    await (
      await openSideChatList(page, 1)
    )
      .getByRole("button", { name: "Quick greeting", exact: true })
      .click();
    const conversation = page.getByRole("complementary", { name: "Quick greeting", exact: true });
    await expect(conversation.getByText("Hi! What’s on your mind?")).toBeVisible();
    const actions = conversation.getByRole("group", { name: "Side chat actions" });
    await expect(
      actions.getByRole("button", { name: "Merge into main chat", exact: true }),
    ).toBeEnabled();
    await expect(
      actions.getByRole("button", { name: "Close and resolve", exact: true }),
    ).toBeVisible();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator('[data-slot="side-chat-layout"]'),
};

const autoMergeToastScenario: VisualCaptureScenario = {
  ...assistantMarkdownCode,
  name: "auto-merge-toast",
  description:
    "Synthetic confirmed auto-merge event using the real application toast path; no merge is run",
  states: ["default"],
  async prepare(page, state, application) {
    if (!application) throw new Error("Auto-merge toast requires Electron");
    // The toast only needs the app shell/event subscription, not transcript syntax highlighting.
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).waitFor();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await emitRendererEvent(application, {
      type: "auto-merge-landed",
      operationId: "visual-auto-merge",
      sessionId: "visual-auto-merged-session",
      title: "Auto-merge success toasts",
    });
    const toast = page.getByRole("status").filter({ hasText: "Session auto-merged" });
    await expect(toast).toContainText("“Auto-merge success toasts” was merged into the project.");
    await toast.evaluate(async (element) => {
      await Promise.all(
        element.getAnimations({ subtree: true }).map((animation) => animation.finished),
      );
    });
    await page.mouse.move(1, 1);
  },
  region(page) {
    return page
      .locator('[aria-live="polite"]')
      .filter({ has: page.getByText("Session auto-merged", { exact: true }) });
  },
};

const toastNotificationsScenario: VisualCaptureScenario = {
  ...assistantMarkdownCode,
  name: "toast-notifications",
  description: "Opaque app and extension toasts over a highlighted conversation in either theme",
  states: ["default"],
  async prepare(page, state, application) {
    if (!application) throw new Error("Toast notifications require Electron");
    await assistantMarkdownCode.prepare(page, state);
    await emitRendererEvent(application, {
      type: "provider-auth-notice",
      provider: "visual-fixture",
      sessionId: "visual-assistant-markdown-code",
      notice: { type: "auth_url", url: "https://example.com/auth" },
    });
    await emitRendererEvent(application, {
      type: "cake-link-open-requested",
      link: "cake://session/visual-missing-session",
    });
    const stack = page.locator('[aria-live="polite"]').filter({
      has: page.getByText("Provider authentication", { exact: true }),
    });
    await expect(stack.getByRole("alert")).toContainText("Could not open link");
    for (const tone of ["info", "warning", "error"] as const) {
      await emitRendererEvent(application, {
        type: "extension-ui-intent",
        sessionId: "visual-assistant-markdown-code",
        intent: {
          kind: "notify",
          id: `visual-toast-${tone}`,
          tone,
          message: `Extension ${tone}: notification text stays readable over the conversation.`,
        },
      });
    }
    await expect(stack.getByText("Extension", { exact: true })).toHaveCount(3);
    await stack.evaluate(async (element) => {
      await Promise.all(
        element.getAnimations({ subtree: true }).map((animation) => animation.finished),
      );
    });
    const surfaces = stack.locator(":scope > [role], :scope > button > div");
    await expect(surfaces).toHaveCount(5);
    const appearances = await surfaces.evaluateAll((elements) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d")!;
      const rgba = (color: string) => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);
        return Array.from(context.getImageData(0, 0, 1, 1).data);
      };
      const luminance = (color: number[]) =>
        color.slice(0, 3).reduce((sum, channel, index) => {
          const value = channel / 255;
          return (
            sum +
            (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4) *
              [0.2126, 0.7152, 0.0722][index]!
          );
        }, 0);
      return elements.map((element) => {
        const style = getComputedStyle(element);
        const background = rgba(style.backgroundColor);
        const text = [element.querySelector("strong")!, ...element.querySelectorAll("span")];
        return {
          background: style.backgroundColor,
          alpha: background[3],
          contrast: text.map((node) => {
            const a = luminance(background);
            const b = luminance(rgba(getComputedStyle(node).color));
            return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
          }),
        };
      });
    });
    for (const appearance of appearances) {
      expect(appearance.alpha, appearance.background).toBe(255);
      for (const contrast of appearance.contrast) expect(contrast).toBeGreaterThanOrEqual(4.5);
    }
    await page.mouse.move(1, 1);
  },
  region(page) {
    return page.locator("body");
  },
};

const conversationEntryOrigin = "http://127.0.0.1:9";

const contextPillsScenario: VisualCaptureScenario = {
  ...assistantMarkdownCode,
  name: "context-pills",
  description: "Grouped prompt sources and inspectable injected context in horizontal pills",
  states: ["default", "expanded", "sources"],
  async seed(paths, theme) {
    await seedMarkdownCodeWithModel(paths, theme);
    await writeFile(
      join(paths.project, "AGENTS.md"),
      "## Project instructions\n\nUse shared UI primitives and keep the conversation primary.",
    );
    const skillDirectory = join(paths.cakeHome, "pi", "skills", "context-fixture");
    await mkdir(skillDirectory, { recursive: true });
    await writeFile(
      join(skillDirectory, "SKILL.md"),
      "---\nname: context-fixture\ndescription: Context disclosure fixture.\n---\n\nRead detailed instructions only when relevant.\n",
    );
    const timestamp = new Date(0).toISOString();
    const file = join(
      workspaceSessionDirectory(paths.project, join(paths.cakeHome, "pi", "sessions")),
      "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl",
    );
    const entries = [
      {
        type: "message",
        id: "context-user",
        parentId: "assistant-1",
        timestamp,
        message: {
          role: "user",
          timestamp: 2,
          content: addResponseModeReminder(
            addPresentationModeReminder(
              "Show me everything being added to my context.",
              "normal",
              "browser",
            ),
            "text",
          ),
        },
      },
      {
        type: "custom_message",
        id: "cake-context",
        parentId: "context-user",
        timestamp,
        customType: "Cake reminder",
        display: false,
        content:
          "## Session guidance\n\nCake injected this **model-facing context**.\n\n- Keep instructions inspectable.\n- Preserve the original transcript.",
      },
      {
        type: "custom_message",
        id: "extension-context",
        parentId: "cake-context",
        timestamp,
        customType: "Extension reminder",
        display: false,
        content: "Extension-injected context is inspectable too.",
      },
    ];
    await writeFile(
      file,
      `${await readFile(file, "utf8")}${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
    );
  },
  async prepare(page, state) {
    await openSeededSession(
      page,
      "visual-capture-project",
      "How should agents capture Cake UI changes?",
    );
    // Reminders inside the message stay above it; messages added after it follow.
    const groups = page.locator('[data-slot="context-group"]');
    await expect(groups).toHaveCount(3, { timeout: 20_000 });
    for (const [index, names] of [
      ["Cake · presentation mode", "Cake · response mode"],
      ["Cake reminder", "Extension reminder"],
    ].entries())
      await expect(groups.nth(index + 1).locator('[data-slot="context-pill"] button')).toHaveText(
        names,
      );
    const sources = groups.first();
    await expect(sources.locator('[data-slot="context-pill"] button')).toHaveText([
      "System",
      "Tools",
      "Skills",
      "AGENTS.md",
    ]);
    const system = sources.getByRole("button", { name: "System", exact: true });
    await system.click();
    await expect(page.locator('[data-part-id="runtime-system-prompt-system"]')).toContainText(
      "coding assistant",
    );
    await expect(
      page
        .locator('[data-part-id="runtime-system-prompt-system"]')
        .getByRole("heading", { name: "Cake", exact: true }),
    ).toBeVisible();
    await system.click();
    const tools = sources.getByRole("button", { name: "Tools", exact: true });
    await tools.click();
    await expect(page.locator('[data-part-id="runtime-system-prompt-tools"]')).toContainText(
      '"name": "read"',
    );
    await tools.click();
    const skills = sources.getByRole("button", { name: "Skills", exact: true });
    await skills.click();
    await expect(page.locator('[data-part-id="runtime-system-prompt-skills"]')).toContainText(
      "context-fixture",
    );
    await skills.click();
    if (state === "sources") {
      await sources.getByRole("button", { name: "AGENTS.md", exact: true }).click();
      await expect(
        page.getByRole("heading", { name: "Project instructions", exact: true }),
      ).toBeVisible();
    }
    if (state === "expanded") {
      await page.getByRole("button", { name: "Cake reminder", exact: true }).click();
      await expect(page.getByRole("heading", { name: "Session guidance" })).toBeVisible();
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
  },
  region(page, state) {
    const groups = page.locator('[data-slot="context-group"]');
    return state === "sources" ? groups.first() : groups.last();
  },
};

const conversationEntryScenario: VisualCaptureScenario = {
  name: "conversation-entry",
  description:
    "Actual Project Session composer with conversation-mode entry and speech error toast",
  states: ["default", "hover", "error-toast"],
  async seed(paths, theme) {
    const sessionId = "visual-conversation-entry";
    const timestamp = new Date(0).toISOString();
    const sessionDirectory = workspaceSessionDirectory(
      paths.project,
      join(paths.cakeHome, "pi", "sessions"),
    );
    await Promise.all([
      mkdir(paths.userData, { recursive: true }),
      mkdir(paths.project, { recursive: true }),
      mkdir(sessionDirectory, { recursive: true }),
      mkdir(join(paths.cakeHome, "state"), { recursive: true }),
    ]);
    await writeFile(
      join(paths.cakeHome, "pi", "settings.json"),
      JSON.stringify({ defaultProvider: "conversation-visual", defaultModel: "fixture" }),
    );
    await writeFile(join(paths.cakeHome, "pi", "auth.json"), "{}");
    // No submission occurs; the dummy loopback endpoint cannot invoke a billed provider.
    await writeFile(
      join(paths.cakeHome, "pi", "models.json"),
      JSON.stringify({
        providers: {
          "conversation-visual": {
            name: "Visual fixture",
            baseUrl: `${conversationEntryOrigin}/v1`,
            apiKey: "fixture-only",
            api: "openai-completions",
            models: [
              {
                id: "fixture",
                name: "Visual fixture",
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
      join(paths.userData, "window-state.json"),
      windowState({ project: paths.project, sessionId, theme }),
    );
    await writeFile(
      join(paths.cakeHome, "state", "application.json"),
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          { path: paths.project, name: "Project", addedAt: timestamp, lastOpenedAt: timestamp },
        ],
      }),
    );
    await writeFile(
      join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
      [
        { type: "session", version: 3, id: sessionId, timestamp, cwd: paths.project },
        {
          type: "model_change",
          id: "model",
          parentId: null,
          timestamp,
          provider: "conversation-visual",
          modelId: "fixture",
        },
        {
          type: "message",
          id: "history",
          parentId: "model",
          timestamp,
          message: { role: "user", content: "Let's discuss this project.", timestamp: 0 },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n") + "\n",
    );
  },
  async prepare(page, state, application) {
    if (!application) throw new Error("Conversation entry requires native Electron");
    expect(await installLocalModelHttpGuard(application, conversationEntryOrigin)).toEqual({
      allowedOrigin: conversationEntryOrigin,
      installed: true,
    });
    await openSeededSession(page, "Project", "Let's discuss this project.");
    const composer = page.locator(".workbench-composer");
    await expect(composer.getByLabel("Message", { exact: true })).toBeVisible({ timeout: 20_000 });
    const entry = composer.getByRole("button", { name: "Enter voice mode", exact: true });
    await expect(entry).toBeEnabled();
    await expect(
      page
        .getByRole("navigation", { name: "Conversation identity" })
        .getByRole("button", { name: "Let's discuss this project.", exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Exit voice mode", exact: true })).toHaveCount(0);
    await page.waitForFunction(() => document.fonts.status === "loaded");
    if (state === "error-toast") {
      await entry.click();
      await expect(
        page.getByRole("alert").filter({ hasText: "Voice mode unavailable" }),
      ).toBeVisible();
      await page.mouse.move(1, 1);
    } else if (state === "hover") {
      await entry.hover();
      await expect(
        page.getByRole("tooltip", { name: "Enter voice mode", exact: true }),
      ).toBeVisible();
    } else {
      await page.mouse.move(1, 1);
    }
  },
  region(page) {
    return page
      .locator(".workbench-composer")
      .or(page.getByRole("alert").filter({ hasText: "Voice mode unavailable" }))
      .last();
  },
};

const modelPickerScenario: VisualCaptureScenario = {
  name: "model-picker",
  description:
    "Project Session model picker with saved presets, their defaults for new sessions and the utility model",
  states: [
    "default",
    "default-menu",
    "temporary-default",
    "stacked-defaults",
    "utility-selected",
    "references",
    "session-references",
    "session-reference-picker",
  ],
  async seed(paths, theme) {
    const sessionId = "visual-model-picker";
    const timestamp = new Date(0).toISOString();
    const sessionDirectory = workspaceSessionDirectory(
      paths.project,
      join(paths.cakeHome, "pi", "sessions"),
    );
    await Promise.all([
      mkdir(paths.userData, { recursive: true }),
      mkdir(paths.project, { recursive: true }),
      mkdir(sessionDirectory, { recursive: true }),
      mkdir(join(paths.cakeHome, "state"), { recursive: true }),
    ]);
    const model = (id: string, name: string) => ({
      id,
      name,
      reasoning: true,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 32_000,
      maxTokens: 1024,
    });
    // No submission occurs; the dummy loopback endpoint cannot invoke a billed provider.
    await writeFile(
      join(paths.cakeHome, "pi", "models.json"),
      JSON.stringify({
        providers: {
          "visual-models": {
            name: "Visual models",
            baseUrl: "http://127.0.0.1:9/v1",
            apiKey: "fixture-only",
            api: "openai-completions",
            models: [
              model("claude-opus", "Claude Opus"),
              model("deepseek-v4p1-flash", "DeepSeek v4p1 Flash"),
            ],
          },
        },
      }),
    );
    await writeFile(
      join(paths.userData, "window-state.json"),
      windowState({ project: paths.project, sessionId, theme }),
    );
    await writeFile(
      join(paths.cakeHome, "state", "application.json"),
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          { path: paths.project, name: "Project", addedAt: timestamp, lastOpenedAt: timestamp },
        ],
        modelPresets: [
          {
            id: "00000000-0000-4000-8000-000000000001",
            name: "Deep review",
            provider: "visual-models",
            modelId: "claude-opus",
            thinkingLevel: "high",
            fastMode: false,
          },
          {
            id: "00000000-0000-4000-8000-000000000002",
            name: "Quick edit",
            provider: "visual-models",
            modelId: "deepseek-v4p1-flash",
            thinkingLevel: "low",
            fastMode: false,
          },
          {
            id: "00000000-0000-4000-8000-000000000003",
            name: "Everyday",
            provider: "visual-models",
            modelId: "claude-opus",
            thinkingLevel: "medium",
            fastMode: false,
          },
        ],
        defaultModelPresetId: "00000000-0000-4000-8000-000000000003",
        utilityModel: {
          provider: "visual-models",
          modelId: "deepseek-v4p1-flash",
          thinkingLevel: "medium",
        },
      }),
    );
    await writeFile(
      join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
      [
        { type: "session", version: 3, id: sessionId, timestamp, cwd: paths.project },
        {
          type: "session_info",
          id: "session-name",
          parentId: null,
          timestamp,
          name: "Composer reference review",
        },
        {
          type: "model_change",
          id: "model",
          parentId: null,
          timestamp,
          provider: "visual-models",
          modelId: "claude-opus",
        },
        {
          type: "message",
          id: "history",
          parentId: "model",
          timestamp,
          message: { role: "user", content: "Model picker fixture ready", timestamp: 0 },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n") + "\n",
    );
  },
  async prepare(page, state) {
    await page.getByRole("button", { name: /^Open Project Chat for / }).click();
    await page
      .getByRole("group", { name: "Workspace content" })
      .getByRole("button", { name: /^Project Sessions,/ })
      .click();
    await page
      .getByLabel("Session conversations", { exact: true })
      .getByText("Composer reference review", { exact: true })
      .click();
    await expect(page.getByLabel("Message", { exact: true }).first()).toBeVisible({
      timeout: 20_000,
    });
    const trigger = page.getByRole("button", { name: "Model configuration" });
    const dialog = page.getByRole("dialog", { name: "Model configuration" });
    const openModels = async () => {
      await trigger.click();
      const search = dialog.getByLabel("Search presets and models");
      const change = dialog.getByRole("button", { name: /Change model/ });
      await expect(search.or(change)).toBeVisible();
      if (await change.isVisible()) await change.click();
      await expect(dialog.getByRole("region", { name: "Model presets" })).toBeVisible();
      await expect(search).toBeFocused();
    };
    if (state === "session-references" || state === "session-reference-picker") {
      await page
        .getByRole("combobox", { name: "Message", exact: true })
        .fill(
          "Ask [Session](cake://session/visual-model-picker) to review the implementation, then follow up with [Session](cake://session/visual-model-picker).",
        );
      const chips = page.getByRole("button", {
        name: "Edit session reference: Composer reference review",
        exact: true,
      });
      await expect(chips).toHaveCount(2);
      if (state === "session-reference-picker") {
        await chips.first().click();
        await expect(page.getByRole("dialog", { name: "Session reference" })).toBeVisible();
      }
      await page.mouse.move(1, 1);
      return;
    }
    if (state === "references") {
      const model = {
        provider: "visual-models",
        modelId: "claude-opus",
        thinkingLevel: "high" as const,
        fastMode: true,
        preset: { id: "00000000-0000-4000-8000-000000000001" },
        presetName: "Deep review",
      };
      await page
        .getByRole("combobox", { name: "Message", exact: true })
        .fill(
          `Use ${serializeModelReference(model)} for the review, and ${serializeModelReference({ provider: "visual-models", modelId: "deepseek-v4p1-flash", thinkingLevel: "medium", fastMode: false })} for tests.`,
        );
      await expect(page.getByRole("button", { name: /Edit model reference/ })).toHaveCount(2);
      await page.mouse.move(1, 1);
      return;
    }
    await openModels();
    const openDefaultMenu = async (preset: string) => {
      await dialog.getByRole("button", { name: `${preset}: Use as default`, exact: true }).click();
      await expect(page.getByRole("menuitem", { name: /^For 5 hours/ })).toBeFocused();
    };
    if (state === "default-menu") await openDefaultMenu("Quick edit");
    if (state === "temporary-default" || state === "stacked-defaults") {
      await openDefaultMenu("Quick edit");
      await page.getByRole("menuitem", { name: "Until I switch back" }).click();
      await expect(dialog).toBeHidden();
      await expect(trigger).toContainText("Quick edit");
      if (state === "temporary-default") await trigger.click();
      else {
        await openModels();
        await openDefaultMenu("Deep review");
        await page.getByRole("menuitem", { name: /^For 5 hours/ }).click();
        await expect(trigger).toContainText("Deep review");
        await openModels();
      }
    }
    if (state === "utility-selected") {
      await dialog.getByRole("button", { name: /^Utility/ }).click();
      await expect(dialog).toBeHidden();
      await expect(trigger).toContainText("DeepSeek v4p1 Flash");
      await openModels();
      await expect(dialog.getByRole("button", { name: /^Utility/ })).toHaveAttribute(
        "aria-current",
        "page",
      );
    }
    await page.mouse.move(1, 1);
    await page.waitForFunction(() => document.fonts.status === "loaded");
  },
  region(page, state) {
    if (state === "session-reference-picker") return page.locator("body");
    return page
      .locator(".workbench-composer")
      .filter({ has: page.getByRole("button", { name: /Edit (model|session) reference/ }) })
      .or(page.getByRole("dialog", { name: "Model configuration" }));
  },
};

/** Enters voice mode on the visible composer and speaks one recognized phrase into it.
 * Only external audio is replaced; the real capture, recognition, Store and Chat remain in use. */
async function speakVisualPhrase(
  page: Page,
  application: ElectronApplication,
  state: string,
  inputLabel: string,
) {
  await page.evaluate((preparing) => {
    const source = new AudioContext();
    const stream = source.createMediaStreamDestination().stream;
    navigator.mediaDevices.getUserMedia = async () => {
      if (preparing) await new Promise(() => {});
      return stream;
    };
    const WorkletNode = AudioWorkletNode;
    globalThis.AudioWorkletNode = class extends WorkletNode {
      constructor(context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
        super(context, name, options);
        this.port.addEventListener("message", (event) => {
          if (event.isTrusted) event.stopImmediatePropagation();
        });
        Object.assign(globalThis, { visualConversationProcessor: this });
      }
    };
  }, state === "preparing");
  await page.getByRole("button", { name: "Enter voice mode" }).click();
  const input = page.getByRole("combobox", { name: inputLabel, exact: true });
  if (state === "preparing") {
    const control = page.getByRole("button", { name: "Preparing voice mode" });
    await expect(control).toHaveAttribute("aria-busy", "true");
    await input.fill("Let’s refine the voice conversation together.");
    await page.mouse.move(1, 1);
    return;
  }
  await expect(page.getByRole("button", { name: "Mute input" })).toBeVisible();
  await page.evaluate(() => {
    const processor = Reflect.get(globalThis, "visualConversationProcessor") as AudioWorkletNode;
    for (let i = 0; i < 8; i++)
      processor.port.dispatchEvent(
        new MessageEvent("message", { data: new Float32Array(1600).fill(0.1) }),
      );
  });
  await expect(input).toHaveValue("Let’s refine the voice conversation together.");
  await page.evaluate(() => {
    const processor = Reflect.get(globalThis, "visualConversationProcessor") as AudioWorkletNode;
    for (let i = 0; i < 12; i++)
      processor.port.dispatchEvent(new MessageEvent("message", { data: new Float32Array(1600) }));
  });
  const cancel = page.getByRole("button", { name: "Cancel automatic send" });
  await expect(cancel).toBeVisible();
  if (state === "cancelled") {
    await cancel.click();
    await expect(page.getByRole("button", { name: "Mute input" })).toBeVisible();
  }
  expect(
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().every((window) => !window.isVisible()),
    ),
  ).toBe(true);
  await page.mouse.move(1, 1);
}

const conversationCountdownScenario: VisualCaptureScenario = {
  name: "conversation-countdown",
  description:
    "Voice preparation spinner and live draft with the cancellable circular send countdown",
  states: ["default", "preparing", "cancelled"],
  environment: (paths) => ({
    CAKE_SMOKE_DICTATION_HELPER: join(paths.userData, "visual-dictation"),
  }),
  async seed(paths, theme) {
    await conversationEntryScenario.seed(paths, theme);
    await seedLocalSpeech({ helperDirectory: paths.userData, userData: paths.userData });
    const model = join(paths.userData, "dictation", "model");
    await mkdir(model, { recursive: true });
    await writeFile(
      join(paths.userData, "dictation", "settings.json"),
      JSON.stringify({ modelPath: model }),
    );
    const helper = join(paths.userData, "visual-dictation");
    await writeFile(
      helper,
      // Speech detection classifies the fixture's nonzero frames as speech; recognition returns one phrase.
      `#!${process.execPath}\nconst readline = require('node:readline');\nprocess.stdout.write(JSON.stringify({ready:true})+'\\n');\nreadline.createInterface({input:process.stdin}).on('line', (line) => {\n  const request = JSON.parse(line);\n  if (request.operation === 'detectSpeech') {\n    const pcm = Buffer.from(request.pcm, 'base64'); let voiced = 0;\n    for (let offset = 0; offset < pcm.length; offset += 4) if (Math.abs(pcm.readFloatLE(offset)) >= 0.015) voiced++;\n    process.stdout.write(JSON.stringify({speech: voiced > pcm.length / 8})+'\\n');\n    return;\n  }\n  process.stdout.write(JSON.stringify({text:'Let’s refine the voice conversation together.'})+'\\n');\n});\n`,
    );
    await chmod(helper, 0o755);
  },
  async prepare(page, state, application) {
    if (!application) throw new Error("Conversation countdown requires Electron");
    await conversationEntryScenario.prepare(page, "default", application);
    await showSessions(page);
    await page
      .locator('[data-navigation-item][data-session-id="visual-conversation-entry"]')
      .click();
    await speakVisualPhrase(page, application, state, "Message");
  },
  region: (page) => page.locator(".workbench-composer"),
};

const speechOutputSettingsScenario: VisualCaptureScenario = {
  name: "speech-output-settings",
  description: "Actual Speech output Settings before the voice download, at normal or full speed",
  states: ["default", "faster"],
  // Slim builds have no speech engine, and Settings offers the download only with one.
  environment: (paths) => ({
    CAKE_SMOKE_DICTATION_HELPER: join(paths.userData, "native", "cake-dictation"),
  }),
  async seed(paths, theme) {
    await conversationEntryScenario.seed(paths, theme);
    await seedLocalSpeech({
      helperDirectory: join(paths.userData, "native"),
      userData: paths.userData,
      installed: false,
    });
  },
  async prepare(page, state, application) {
    await conversationEntryScenario.prepare(page, "default", application);
    if (!application) throw new Error("Speech settings capture requires Electron");
    await expect(async () => {
      const section = page.getByRole("button", { name: /Voice & Dictation/ });
      if (!(await section.isVisible()))
        await page.getByRole("button", { name: "Settings", exact: true }).click();
      await section.dispatchEvent("click");
      await expect(page.locator("#speech-output-title")).toBeVisible({ timeout: 1_000 });
      await page.waitForTimeout(500);
      await expect(page.locator("#speech-output-title")).toBeVisible({ timeout: 100 });
    }).toPass({ timeout: 20_000 });
    await expect(page.getByRole("button", { name: /^(Download|Remove) Phonon/ })).toBeEnabled();
    const slider = page.getByRole("slider", { name: "Speaking speed" });
    if (state === "faster") {
      await slider.focus();
      await slider.press("End");
      await expect(slider).toHaveValue("2");
    }
    await slider.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region(page) {
    return page.locator("#settings-content-scroll");
  },
};

const speechVoicePickerScenario: VisualCaptureScenario = {
  ...speechOutputSettingsScenario,
  name: "speech-voice-picker",
  description: "The open voice picker in Speech output Settings, with Phonon installed",
  states: ["default"],
  async seed(paths, theme) {
    await conversationEntryScenario.seed(paths, theme);
    await seedLocalSpeech({
      helperDirectory: join(paths.userData, "native"),
      userData: paths.userData,
    });
  },
  async prepare(page, state, application) {
    await speechOutputSettingsScenario.prepare(page, state, application);
    await page.getByRole("button", { name: "Voice", exact: true }).click();
    await expect(page.getByRole("button", { name: "Listen to Everly" })).toBeEnabled();
    await expect(page.getByRole("button", { name: /^Azgorath/ })).toBeAttached();
  },
};

const agentNavigationSettingsScenario: VisualCaptureScenario = {
  name: "agent-navigation-settings",
  description: "User-owned window permission for agent-driven Project Session navigation",
  states: ["default", "disabled"],
  seed: assistantMarkdownCode.seed,
  async prepare(page, state, application) {
    await assistantMarkdownCode.prepare(page, "default", application);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: /^Agent$/ }).click();
    const toggle = page.getByRole("switch", { name: "Allow agent session navigation" });
    await expect(toggle).toBeChecked();
    if (state === "disabled") {
      await toggle.click();
      await expect(toggle).not.toBeChecked();
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator('section[aria-labelledby="agent-navigation-title"]'),
};

const compactionSettingsScenario: VisualCaptureScenario = {
  name: "compaction-settings",
  description: "Pi auto-compaction toggle and token settings, read from Pi's settings file",
  states: ["default"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    // Mirrors a user who turned auto-compaction off in Pi; token values stay Pi's defaults.
    await mkdir(join(paths.cakeHome, "pi"), { recursive: true });
    await writeFile(
      join(paths.cakeHome, "pi", "settings.json"),
      JSON.stringify({ compaction: { enabled: false } }),
    );
  },
  async prepare(page, _state, application) {
    await assistantMarkdownCode.prepare(page, "default", application);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: /^Agent$/ }).click();
    const behavior = page.getByRole("region", { name: "Agent behavior" });
    await expect(behavior.getByRole("switch", { name: "Auto-compact" })).not.toBeChecked();
    await expect(behavior.getByRole("textbox", { name: /^Compaction reserve/ })).toHaveValue(
      "16384",
    );
    await expect(behavior.getByRole("textbox", { name: /^Compaction keep recent/ })).toHaveValue(
      "20000",
    );
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator('section[aria-labelledby="behavior-title"]'),
};

const screenCaptureSettingsScenario: VisualCaptureScenario = {
  name: "screen-capture-settings",
  description: "Screen capture shortcut, image resizing, and crop/annotation instructions",
  states: ["default"],
  seed: assistantMarkdownCode.seed,
  async prepare(page, state, application) {
    await assistantMarkdownCode.prepare(page, state, application);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: /^Screen Capture/ }).click();
    await expect(page.locator("#screen-capture-title")).toBeVisible();
    await expect(page.getByLabel("Maximum image dimension")).toHaveValue("2048");
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region(page) {
    return page.locator("#settings-content-scroll");
  },
};

const modelSettingsScenario: VisualCaptureScenario = {
  name: "model-settings",
  description: "Model presets and utility model, with the page's Refresh models action",
  states: ["default"],
  seed: assistantMarkdownCode.seed,
  async prepare(page, state, application) {
    await assistantMarkdownCode.prepare(page, state, application);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(page.getByRole("button", { name: "Refresh models" })).toBeEnabled();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region(page) {
    return page.locator("#settings-content-scroll");
  },
};

const captureOverlayRegions = new WeakMap<Page, Locator>();

/** Talks and draws on a picture of Cake itself, as far as the state needs. */
async function recordScreenCapture(page: Page, state: string, application: ElectronApplication) {
  await openSeededSession(page, "Capture Project", "How should agents capture Cake UI changes?");
  await page.getByRole("combobox", { name: "Message", exact: true }).click();
  const badges = state.startsWith("recording-badges");
  const rail = page.getByRole("navigation", { name: "Projects and global utilities" });
  const icons = badges
    ? await Promise.all(
        ["Activity history", "Settings", "Plan usage"].map(async (name) =>
          rail.getByRole("button", { name, exact: true }).evaluate((button) => {
            const { x, y, width, height } = button.getBoundingClientRect();
            return [(x + width / 2) / innerWidth, (y + height / 2) / innerHeight] as const;
          }),
        ),
      )
    : [];
  const still = (await page.screenshot({ scale: "css" })).toString("base64");
  await application.evaluate(({ desktopCapturer, nativeImage }, data) => {
    const sources = desktopCapturer.getSources;
    desktopCapturer.getSources = async (options) =>
      (await sources(options)).map((source) => ({
        ...source,
        thumbnail: nativeImage.createFromBuffer(Buffer.from(data, "base64")),
      }));
  }, still);
  await installCaptureMicrophoneInNewWindows(application.context());
  const open = async (action: () => Promise<void>) => {
    const opened = application.waitForEvent("window");
    await action();
    return opened;
  };
  /** Follows the fixture's speech from the moment the microphone opens. */
  const talk = async (overlay: Page, until: number) => {
    await speakToCapture(overlay);
    const start = Date.now();
    const { x, y, width, height } = (await overlay.locator("canvas").boundingBox())!;
    const stroke = async (at: number, ...points: readonly (readonly [number, number])[]) => {
      if (at > until) return;
      await overlay.waitForTimeout(Math.max(0, start + at - Date.now()));
      const [first, ...rest] = points.map(([left, top]) => [x + left * width, y + top * height]);
      await overlay.mouse.move(first![0]!, first![1]!);
      await overlay.mouse.down();
      for (const [left, top] of rest) await overlay.mouse.move(left!, top!, { steps: 3 });
      await overlay.mouse.up();
    };
    const loop = (left: number, top: number, w: number, h: number) =>
      Array.from({ length: 17 }, (_, index) => {
        const angle = (index * Math.PI) / 8;
        return [left + w * Math.cos(angle), top + h * Math.sin(angle)] as const;
      });
    if (badges) {
      // Two adjacent marks share a close-up area. Draw the icon between them last, as number 10.
      const icon = (index: number) => loop(...icons[index]!, 15 / width, 15 / height);
      await stroke(500, ...icon(0));
      await overlay.waitForTimeout(1_100);
      await stroke(0, ...icon(1));
      await stroke(0, ...loop(0.94, 0.035, 0.04, 0.024));
      await stroke(0, [0.72, 0.32], [0.62, 0.46]);
      await stroke(0, [0.61, 0.42], [0.62, 0.46], [0.65, 0.45]);
      await stroke(0, ...loop(0.31, 0.12, 0.045, 0.023));
      await stroke(0, [0.32, 0.76], [0.35, 0.74], [0.37, 0.77]);
      await stroke(0, ...loop(0.88, 0.89, 0.02, 0.025));
      await stroke(0, [0.45, 0.9], [0.5, 0.9]);
      await stroke(0, ...loop(0.014, 0.19, 0.012, 0.022));
      await stroke(0, ...icon(2));
      return;
    }
    await stroke(1_900, ...loop(0.93, 0.03, 0.055, 0.035));
    await stroke(4_400, [0.92, 0.09], [0.72, 0.6]);
    await stroke(4_900, [0.755, 0.56], [0.72, 0.6], [0.715, 0.545]);
    await stroke(8_000, [0.03, 0.75], [0.1, 0.85]);
    await stroke(8_400, [0.1, 0.75], [0.03, 0.85]);
    await overlay.waitForTimeout(Math.max(0, start + until - Date.now()));
  };
  const settings = async () => {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: /^Screen Capture/ }).click();
  };
  const start = () => page.getByRole("button", { name: "Capture screenshot", exact: true }).click();
  await settings();
  const overlay = await open(start);
  await expect(overlay.getByRole("button", { name: "Attach full display" })).toBeEnabled();
  await overlay.getByRole("button", { name: "Talk & Draw", exact: true }).click();
  const whole = overlay.getByLabel("Screen capture", { exact: true });
  if (state === "recording" || state === "recording-paused") {
    await talk(overlay, 5_600);
    if (state === "recording-paused") {
      await overlay.getByRole("button", { name: "Pause", exact: true }).click();
      await expect(overlay.getByRole("button", { name: "Resume" })).toBeEnabled();
      await expect(overlay.getByRole("button", { name: "Freehand" })).toBeDisabled();
      await overlay.mouse.move(1, 1);
    }
    captureOverlayRegions.set(page, whole);
    return;
  }
  await talk(overlay, 11_000);
  if (badges) {
    await overlay.getByRole("button", { name: "Stop", exact: true }).click();
    const review = overlay.getByRole("region", { name: "Spoken notes" });
    await expect(review).toHaveAttribute("aria-busy", "false");
    await expect(review.getByRole("button", { name: /^Mark/ })).toHaveCount(10);
    if (state === "recording-badges") {
      await overlay.getByRole("button", { name: "Edit annotation 10", exact: true }).click();
      await expect(review.getByRole("button", { name: "Delete mark" })).toBeVisible();
      await overlay.mouse.move(1, 1);
      captureOverlayRegions.set(page, whole);
    } else {
      await Promise.all([
        overlay.waitForEvent("close"),
        overlay.getByRole("button", { name: "Attach", exact: true }).click(),
      ]);
      const images = page.getByRole("button", { name: /^View .* enlarged$/ });
      await expect(images).toHaveCount(3);
      await images.nth(state === "recording-badges-image" ? 0 : 1).click();
      captureOverlayRegions.set(page, page.getByRole("dialog").locator("img").first());
    }
    return;
  }
  if (state === "recording-review" || state === "recording-move") {
    await overlay.getByRole("button", { name: "Stop", exact: true }).click();
    const review = overlay.getByRole("region", { name: "Spoken notes" });
    await expect(review).toHaveAttribute("aria-busy", "false");
    await expect(review.getByRole("button", { name: /^Mark/ })).toHaveCount(3);
    if (state === "recording-move") {
      await review.getByRole("button", { name: "Mark 1", exact: true }).click();
      await review.getByRole("button", { name: /to “should”$/ }).hover();
    } else await overlay.mouse.move(1, 1);
    captureOverlayRegions.set(page, whole);
    return;
  }
  await Promise.all([
    overlay.waitForEvent("close"),
    overlay.getByRole("button", { name: "Attach & next" }).click(),
  ]);
  if (state === "recording-external") {
    // Simulate a 4:3 tablet beside the original desktop. Only the panel changes size.
    await application.evaluate(({ screen }) => {
      const source = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      const size = { width: 1024, height: 768 };
      screen.getAllDisplays = () => [
        source,
        {
          ...source,
          id: source.id + 1,
          internal: false,
          label: "Fixture iPad",
          bounds: { x: source.bounds.width, y: 0, ...size },
          size,
          scaleFactor: 2,
        },
      ];
    });
  }
  const next = await open(start);
  await expect(next.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await talk(next, 5_600);
  if (state === "recording-external") {
    await expect(next.getByRole("button", { name: "Freehand" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const view = next.getByLabel("Screen capture", { exact: true });
    await expect(view).toHaveCSS("width", "1024px");
    await expect(view).toHaveCSS("height", "768px");
    const canvas = next.locator("canvas");
    const bitmap = await canvas.evaluate((element: HTMLCanvasElement) => [
      element.width,
      element.height,
    ]);
    expect(bitmap).toEqual(await page.evaluate(() => [innerWidth, innerHeight]));
    const box = (await canvas.boundingBox())!;
    expect(box.width / box.height).toBeCloseTo(bitmap[0]! / bitmap[1]!, 3);
    // The second mark starts at (92%, 9%) of the still, not of the tablet.
    const mark = (await next
      .getByRole("button", { name: /^Edit annotation / })
      .last()
      .boundingBox())!;
    expect(Math.abs(mark.x + mark.width / 2 - (box.x + 0.92 * box.width))).toBeLessThan(2);
    expect(Math.abs(mark.y + mark.height / 2 - (box.y + 0.09 * box.height))).toBeLessThan(2);
    captureOverlayRegions.set(page, view);
    return;
  }
  await next.getByRole("button", { name: "Stop", exact: true }).click();
  await Promise.all([
    next.waitForEvent("close"),
    next.getByRole("button", { name: "Attach", exact: true }).click(),
  ]);
  await expect(page.getByRole("button", { name: /^View .* enlarged$/ })).toHaveCount(4);
  if (state !== "recording-draft") {
    const images = page.getByRole("button", { name: /^View .* enlarged$/ });
    await images.nth(state === "recording-sent-image" ? 0 : 1).click();
    captureOverlayRegions.set(page, page.getByRole("dialog").locator("img").first());
    return;
  }
  await page.mouse.move(1, 1);
  captureOverlayRegions.set(page, page.locator(".workbench-composer"));
}

const screenCaptureOverlayScenario: VisualCaptureScenario = {
  name: "screen-capture-overlay",
  description:
    "Capture tools, sidebar destinations, numbered arrows/freehand and the shared annotation composer",
  states: [
    "default",
    "destination",
    "destination-project",
    "annotate",
    "annotation-input",
    "annotation-confirmation",
    "annotation-details",
    "color-picker",
    "capture-preview",
    "recording",
    "recording-paused",
    "recording-external",
    "recording-review",
    "recording-move",
    "recording-draft",
    "recording-sent-image",
    "recording-sent-close-ups",
    "recording-badges",
    "recording-badges-image",
    "recording-badges-close-ups",
  ],
  environment: (paths) => ({
    CAKE_SMOKE_DICTATION_HELPER: join(paths.userData, "capture-dictation"),
  }),
  async seed(paths, theme) {
    await seedMarkdownCodeWithModel(paths, theme);
    await seedCaptureDictation(paths.userData);
    const otherProject = join(paths.project, "other-project");
    await mkdir(otherProject, { recursive: true });
    const timestamp = new Date(0).toISOString();
    await writeFile(
      join(paths.cakeHome, "state", "application.json"),
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          {
            path: paths.project,
            name: "Capture Project",
            addedAt: timestamp,
            lastOpenedAt: timestamp,
          },
          {
            path: otherProject,
            name: "Other Project",
            addedAt: timestamp,
            lastOpenedAt: timestamp,
          },
        ],
      }),
    );
  },
  async prepare(page, state, application) {
    if (!application) throw new Error("Screen capture requires Electron");
    // Capture edits do not depend on the startup conversation or its restored transcript.
    await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
    if (state === "destination-project") {
      // A Project Session interaction preselects it, so only its project opens in the menu.
      await openSeededSession(
        page,
        "Capture Project",
        "How should agents capture Cake UI changes?",
      );
      const composer = page.getByRole("combobox", { name: "Message", exact: true });
      await composer.click();
      await composer.pressSequentially("Look at this");
    }
    const dimensions = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    // Fake only the native still. Never read the user's desktop or show/focus a window.
    await application.evaluate(
      ({ desktopCapturer, nativeImage, screen, systemPreferences }, size) => {
        const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
        screen.getDisplayNearestPoint = () => ({
          ...display,
          size,
          bounds: { x: 0, y: 0, ...size },
          scaleFactor: 1,
        });
        screen.getAllDisplays = () => [display];
        const bitmap = Buffer.alloc(size.width * size.height * 4);
        for (let index = 0; index < bitmap.length; index += 4) {
          const x = (index / 4) % size.width;
          const y = Math.floor(index / 4 / size.width);
          const shade = x < size.width / 3 ? 255 : x < (size.width * 2) / 3 ? 0 : 110;
          bitmap[index] = y < size.height / 4 ? 90 : shade;
          bitmap[index + 1] = y < size.height / 4 ? 100 : shade;
          bitmap[index + 2] = y < size.height / 4 ? 110 : shade;
          bitmap[index + 3] = 255;
        }
        const image = nativeImage.createFromBitmap(bitmap, size);
        desktopCapturer.getSources = async () => [
          {
            id: "screen:fixture",
            name: "Fixture display",
            display_id: String(display.id),
            thumbnail: image,
            appIcon: nativeImage.createEmpty(),
          },
        ];
        systemPreferences.getMediaAccessStatus = () => "granted";
      },
      dimensions,
    );
    if (state.startsWith("recording")) return recordScreenCapture(page, state, application);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: /Voice & Dictation/ }).click();
    await page.getByRole("switch", { name: "Dictation mode" }).click();
    await page.getByRole("button", { name: /^Screen Capture/ }).click();
    const opened = application.waitForEvent("window");
    await page.getByRole("button", { name: "Capture screenshot", exact: true }).click();
    const overlay = await opened;
    const toolbar = overlay.getByRole("toolbar", { name: "Screen capture tools" });
    await expect(overlay.getByRole("button", { name: "Attach full display" })).toBeEnabled();
    await expect
      .poll(() =>
        overlay.locator("canvas").evaluate((canvas) => (canvas as HTMLCanvasElement).width),
      )
      .toBe(dimensions.width);
    if (state === "destination" || state === "destination-project") {
      await overlay.getByRole("button", { name: "Screenshot destination", exact: true }).click();
      await expect(overlay.getByRole("dialog", { name: "Screenshot destination" })).toBeVisible();
      captureOverlayRegions.set(page, overlay.getByLabel("Screen capture", { exact: true }));
      await overlay.mouse.move(1, 1);
      return;
    }
    const annotationState =
      state === "annotate" ||
      state === "annotation-input" ||
      state === "annotation-confirmation" ||
      state === "annotation-details" ||
      state === "color-picker" ||
      state === "capture-preview";
    if (annotationState) {
      await installCaptureMicrophone(overlay);
      await overlay.getByRole("button", { name: "Annotate", exact: true }).click();
      await overlay.mouse.move(dimensions.width * 0.3, dimensions.height * 0.4);
      await overlay.mouse.down();
      await overlay.mouse.move(dimensions.width * 0.6, dimensions.height * 0.65);
      await overlay.mouse.up();
      await expect(overlay.getByRole("textbox", { name: "Annotation comment" })).toBeFocused();
      await overlay.keyboard.type("Point to this first");
      await overlay.keyboard.press("Enter");
      await expect(overlay.getByRole("textbox", { name: "Annotation comment" })).toHaveCount(0);
      await overlay.getByRole("button", { name: "Freehand", exact: true }).click();
      await overlay.mouse.move(dimensions.width * 0.25, dimensions.height * 0.7);
      await overlay.mouse.down();
      await overlay.mouse.move(dimensions.width * 0.4, dimensions.height * 0.8, { steps: 8 });
      await overlay.mouse.move(dimensions.width * 0.5, dimensions.height * 0.7, { steps: 8 });
      await overlay.mouse.up();
      await expect(overlay.getByRole("textbox", { name: "Annotation comment" })).toBeFocused();
      await overlay.keyboard.type("Draw around this area");
      await expect(overlay.locator('[data-slot="dictation-indicator"]')).toHaveText("Listening");
      await expect(
        overlay.getByRole("button", { name: "Add annotation", exact: true }),
      ).toBeEnabled();
      if (state === "annotation-confirmation") {
        await overlay.mouse.click(1, 1);
        await expect(
          overlay.getByRole("alertdialog", { name: "Unsubmitted annotation" }),
        ).toBeVisible();
        const keep = overlay.getByRole("button", { name: "Keep editing", exact: true });
        await expect(keep).toBeEnabled();
        await keep.click();
        const input = overlay.getByRole("textbox", { name: "Annotation comment" });
        await expect(input).toBeFocused();
        await expect(input).toHaveValue("Draw around this area");
        await overlay.mouse.click(1, 1);
        await expect(keep).toBeEnabled();
      } else if (state !== "annotation-input") {
        await overlay.keyboard.press("Enter");
        // The comment is saved once dictation has finished.
        await expect(overlay.getByRole("textbox", { name: "Annotation comment" })).toHaveCount(0);
      }
      if (state === "annotation-details") {
        await overlay.getByRole("button", { name: "Edit annotation 1", exact: true }).click();
        await expect(overlay.getByRole("dialog", { name: "Annotation details" })).toBeVisible();
      }
    }
    if (state === "capture-preview") {
      await overlay.mouse.click(1, 1);
      await overlay.keyboard.down("Enter");
      await expect(overlay.getByRole("group", { name: "Capture bounds" })).toBeVisible();
    }
    if (state === "color-picker") {
      await overlay.getByRole("button", { name: "Annotation color", exact: true }).click();
      await overlay.getByRole("menuitemradio", { name: "cyan" }).click();
      await overlay.getByRole("button", { name: "Annotation color", exact: true }).click();
      await expect(overlay.getByRole("menu", { name: "Annotation color" })).toBeVisible();
    }
    await overlay.waitForFunction(() => document.fonts.status === "loaded");
    await overlay.mouse.move(1, 1);
    captureOverlayRegions.set(
      page,
      state === "default"
        ? toolbar
        : annotationState
          ? overlay.getByLabel("Screen capture", { exact: true })
          : overlay.getByLabel("Screen capture", { exact: true }),
    );
  },
  region(page) {
    const region = captureOverlayRegions.get(page);
    if (!region) throw new Error("Screen capture overlay is missing");
    return region;
  },
};

const inlineLinks: VisualCaptureScenario = {
  name: "inline-links",
  description: "Consistent artifact, workspace, website, session, and exact message links in prose",
  states: ["default", "hover", "message", "original", "attachment"],
  async seed(paths, theme) {
    // The saved session's model must resolve: an unavailable-model error notice docked
    // under the transcript would otherwise move the links while the reader points at them.
    await userMessageMarkdown.seed(paths, theme);
    const sessionId = "visual-assistant-markdown-code";
    const sessionFile = join(
      workspaceSessionDirectory(paths.project, join(paths.cakeHome, "pi", "sessions")),
      `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`,
    );
    const entries = (await readFile(sessionFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const attachmentRefs = await Effect.runPromise(
      Effect.flatMap(TaskInputStorage, (inputs) =>
        inputs.isolate(CAKE_CHAT_SESSION_ID, [
          {
            kind: "text",
            name: "Capture notes.txt",
            text: "Original attachment evidence.\n\nOpen, copy, or forward this exact input reference without adding the file contents to the agent’s context.\n\nThe preview is read only on your request.",
          },
        ]),
      ).pipe(Effect.provide(makeTaskInputStorageLive(join(paths.cakeHome, "state")))),
    );
    const attachmentRef = attachmentRefs[0]!;
    const message = entries.find((entry) => entry.id === "assistant-1");
    entries.splice(entries.indexOf(message), 0, {
      type: "message",
      id: "original-source",
      parentId: null,
      timestamp: new Date(0).toISOString(),
      message: {
        role: "user",
        content:
          "## Original findings\n\nOriginal message evidence from a previous branch.\n\n**Readable Markdown**, not serialized reminder text.\n\n- First finding\n- Second finding",
        timestamp: 0,
      },
    });
    message.message.content = [
      {
        type: "text",
        text: [
          "## Links stay in the conversation",
          "",
          "Created [Collaboration requirements](cake://artifact/visual-link-report), with confirmed requirements and open decisions.",
          "",
          "Review [the implementation](src/main.ts#L12-L24), read [the website](https://example.com/docs) or [HTTP documentation](http://example.com/docs), or return to [this session](cake://session/visual-assistant-markdown-code).",
          "",
          "Open [this request](cake://session/visual-assistant-markdown-code?message=user-1) or inspect [an original request](cake://session/visual-assistant-markdown-code?message=original-source) from a previous branch.",
          "",
          `Read [capture notes](cake://session/${CAKE_CHAT_SESSION_ID}?attachment=${attachmentRef.id}) without sending their contents to an agent.`,
          "",
          "Every destination uses the same clear link style. Hover a link to see where it goes.",
        ].join("\n"),
      },
    ];
    await writeFile(sessionFile, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    await seedArtifact(
      paths,
      {
        protocol: "cake.artifact/v1",
        id: "visual-link-report",
        sessionId,
        revision: 1,
        kind: "markdown",
        title: "Collaboration requirements",
        payload: {
          markdown: "# Collaboration requirements\n\nConfirmed requirements and open decisions.",
        },
        fallback: { markdown: "Collaboration requirements" },
      },
      new Date(0).toISOString(),
    );
  },
  async prepare(page, state) {
    await openSeededSession(
      page,
      "visual-capture-project",
      "How should agents capture Cake UI changes?",
    );
    const artifact = page.getByRole("link", { name: "Collaboration requirements", exact: true });
    await expect(artifact).toBeVisible();
    await expect(page.getByRole("link", { name: "the implementation" })).toBeVisible();
    await expect(page.getByRole("link", { name: "the website" })).toBeVisible();
    await expect(page.getByRole("link", { name: "this session" })).toBeVisible();
    await expect(page.getByRole("link", { name: "this request", exact: true })).toHaveAttribute(
      "href",
      "cake://session/visual-assistant-markdown-code?message=user-1",
    );
    await page.waitForFunction(() => document.fonts.status === "loaded");
    if (state === "message") {
      await page.getByRole("link", { name: "this request", exact: true }).click();
      const selected = page.locator('[data-slot="transcript-item"][aria-current="true"]');
      await expect(selected).toContainText("How should agents capture Cake UI changes?");
      return;
    }
    if (state === "attachment") {
      await page.getByRole("link", { name: "capture notes", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "Capture notes.txt" })).toContainText(
        "Original attachment evidence.",
      );
      await expect(
        page.getByRole("button", { name: "Copy attachment link", exact: true }),
      ).toBeVisible();
      return;
    }
    if (state === "original") {
      await page.getByRole("link", { name: "an original request", exact: true }).click();
      // Links lead to a message in the conversation, not to a separate reader (349cabb37).
      await expect(
        page.getByText("The linked message is unavailable in the current conversation"),
      ).toBeVisible();
      return;
    }
    if (state === "hover") {
      await page.getByRole("link", { name: "the implementation" }).hover();
      await expect(page.getByRole("tooltip")).toHaveText("src/main.ts#L12-L24");
      await expect(page.getByRole("tooltip")).toBeVisible();
    } else {
      await page.mouse.move(1, 1);
    }
  },
  region(page, state) {
    if (state === "attachment") return page.getByRole("dialog", { name: "Capture notes.txt" });
    if (state === "original") return page.locator("body");
    if (state === "message")
      return page.locator('[data-slot="transcript-item"][aria-current="true"]');
    return page
      .locator('[data-slot="message-content"]')
      .filter({ has: page.getByRole("link", { name: "the implementation" }) });
  },
};

const fileOpenFailureToast: VisualCaptureScenario = {
  name: "file-open-failure-toast",
  description: "A failed file-link open reports a dismissible corner toast, not a chat notice",
  states: ["default", "details"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const sessionFile = join(
      workspaceSessionDirectory(paths.project, join(paths.cakeHome, "pi", "sessions")),
      "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl",
    );
    const entries = (await readFile(sessionFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    entries.find((entry) => entry.id === "assistant-1").message.content = [
      {
        type: "text",
        text: "Added [site-directory.test.ts](system/self-healing/app/tests/site-directory.test.ts) for the shared directory read.",
      },
    ];
    await writeFile(sessionFile, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  },
  async prepare(page, state) {
    await openSeededSession(
      page,
      "visual-capture-project",
      "How should agents capture Cake UI changes?",
    );
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.getByRole("link", { name: "site-directory.test.ts" }).click();
    const toast = page.getByRole("alert").filter({ hasText: "Could not open file" });
    await expect(toast).toBeVisible();
    await expect(toast.getByRole("button", { name: "Dismiss notification" })).toBeVisible();
    if (state === "details") await toast.getByText("Technical details").click();
    await page.mouse.move(1, 1);
    // The enter animation starts transparent; visibility checks ignore opacity.
    await toast.evaluate((element) =>
      Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)),
    );
  },
  region: (page) => page.locator("body"),
};

const assistantWebUrls: VisualCaptureScenario = {
  name: "assistant-web-urls",
  description: "Assistant reply with website URLs shows them only inline, with no domain row",
  states: ["default"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const sessionFile = join(
      workspaceSessionDirectory(paths.project, join(paths.cakeHome, "pi", "sessions")),
      "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl",
    );
    const entries = (await readFile(sessionFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    entries.find((entry) => entry.id === "assistant-1").message.content = [
      {
        type: "text",
        text: "Checked [the dashboard](https://delta.example.com/dashboard), https://delta.example.com/runs/1 and https://delta.example.com/runs/2.",
      },
    ];
    await writeFile(sessionFile, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  },
  async prepare(page) {
    await openSeededSession(
      page,
      "visual-capture-project",
      "How should agents capture Cake UI changes?",
    );
    await expect(page.getByRole("link", { name: "the dashboard" })).toBeVisible();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region(page) {
    return page.locator('[data-slot="transcript-item"]').last().locator("xpath=..");
  },
};

const sessionReferencePills: VisualCaptureScenario = {
  name: "session-reference-pills",
  description: "Named session pills in human and assistant prose, alongside model mentions",
  states: ["default", "hover"],
  async seed(paths, theme) {
    await inlineLinks.seed(paths, theme);
    const sessionId = "visual-assistant-markdown-code";
    const sessionFile = join(
      workspaceSessionDirectory(paths.project, join(paths.cakeHome, "pi", "sessions")),
      `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`,
    );
    const entries = (await readFile(sessionFile, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    entries.push({
      type: "session_info",
      id: "session-title",
      parentId: "assistant-1",
      timestamp: new Date(0).toISOString(),
      name: "Strengthen workflow-friction recognition instructions",
    });
    const model = serializeModelReference({
      provider: "anthropic",
      modelId: "claude-sonnet-4-5",
      thinkingLevel: "off",
      fastMode: false,
    });
    entries.find((entry) => entry.id === "user-1").message.content = [
      {
        type: "text",
        text: `[Session](cake://session/${sessionId})can this be resolved now or what?\n\nReview with ${model}.`,
      },
    ];
    entries.find((entry) => entry.id === "assistant-1").message.content = [
      {
        type: "text",
        text: [
          "## Session references",
          `Known title: [Session](cake://session/${sessionId}). The pill stays inline with surrounding prose.`,
          `Authored report: [Full agent response](cake://session/${sessionId}?message=assistant-1).`,
          "Unavailable title: [Session](cake://session/unavailable-session).",
        ].join("\n\n"),
      },
    ];
    await writeFile(sessionFile, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  },
  async prepare(page, state) {
    await page.getByRole("button", { name: "Search sessions", exact: true }).click();
    const search = page.getByRole("dialog", { name: "Search sessions" });
    await search.getByRole("combobox").fill("Strengthen workflow-friction");
    await search.getByRole("option", { name: /Strengthen workflow-friction/ }).click();
    const human = page.locator("article").filter({ hasText: "can this be resolved now or what?" });
    await human.hover();
    await human.getByRole("button", { name: "Render as Markdown", exact: true }).click();
    const named = human.getByRole("link", {
      name: "User Session Strengthen workflow-friction recognition instructions",
      exact: true,
    });
    await expect(named).toBeVisible();
    const answer = page.locator('[data-slot="message-content"]').filter({
      has: page.getByRole("heading", { name: "Session references", exact: true }),
    });
    await expect(answer.locator('[data-slot="session-reference"]')).toHaveCount(3);
    await named.focus();
    await expect(named).toBeFocused();
    await named.press("Enter");
    await expect(human).toBeVisible();
    await expect(
      page.getByRole("link", { name: "Full agent response", exact: true }),
    ).toHaveAttribute("href", "cake://session/visual-assistant-markdown-code?message=assistant-1");
    await page.waitForFunction(() => document.fonts.status === "loaded");
    if (state === "hover") {
      await answer.getByRole("link", { name: "Full agent response", exact: true }).hover();
      await expect(page.getByRole("tooltip")).toContainText(
        "Strengthen workflow-friction recognition instructions",
      );
    } else await page.mouse.move(1, 1);
  },
  region: (page) => page.locator(".transcript"),
};

export async function retainArtifactBrowser(
  paths: Pick<ScenarioFixturePaths, "cakeHome">,
  language: "html" | "react",
  source: string,
) {
  const scrollbarStyles = await readFile(
    new URL("../../src/utils/scrollbars.css", import.meta.url),
    "utf8",
  );
  const compiled = await compileInlineWidget(language, source, "artifact", {
    scrollbarStyles,
  });
  return Effect.runPromise(
    Effect.flatMap(WidgetBrowserOutputs, (outputs) => outputs.retain(compiled)).pipe(
      Effect.provide(
        makeWidgetBrowserOutputsLive(join(paths.cakeHome, "state", "artifacts", "browser-outputs")),
      ),
    ),
  );
}

/**
 * The Markdown embed in an inline seedArtifactScenario reply. Its publishing tool row renders a
 * disclosure too, and virtualized DOM order is not display order (fc455223).
 */
export const inlineArtifactEmbed =
  '[data-part-id="entry-assistant-architecture-text-1"] [data-slot="artifact-disclosure"]';

/** The seeded artifact Session's first request, which is also its searchable title. */
const artifactScenarioSessionTitle = "Explain how Cake's desktop architecture works.";

/** seedArtifactScenario's Session, opened explicitly because launch starts in Cake Chat. */
async function openArtifactScenarioSession(page: Page) {
  await openSeededSession(page, "Cake architecture", artifactScenarioSessionTitle);
}

// A seeded transcript's saved model must resolve when the session runtime starts.
// These fixtures never submit prompts, and the fixture provider points only to loopback.
async function seedVisualFixtureModel(paths: ScenarioFixturePaths) {
  const piDirectory = join(paths.cakeHome, "pi");
  await mkdir(piDirectory, { recursive: true });
  await writeFile(
    join(piDirectory, "models.json"),
    JSON.stringify({
      providers: {
        anthropic: {
          baseUrl: "http://127.0.0.1:9",
          apiKey: "fixture-only",
          api: "anthropic-messages",
          models: [
            {
              id: "visual-fixture",
              name: "Visual fixture",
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
}

export async function seedArtifactScenario(
  paths: ScenarioFixturePaths,
  theme: "light" | "dark",
  artifact: CakeArtifactV1,
  inline = false,
) {
  const sessionId = artifact.sessionId;
  const timestamp = new Date(0).toISOString();
  const sessionDirectory = workspaceSessionDirectory(
    paths.project,
    join(paths.cakeHome, "pi", "sessions"),
  );
  await Promise.all([
    mkdir(paths.userData, { recursive: true }),
    mkdir(paths.project, { recursive: true }),
    mkdir(sessionDirectory, { recursive: true }),
    mkdir(join(paths.cakeHome, "state"), { recursive: true }),
  ]);
  await writeFile(
    join(paths.userData, "window-state.json"),
    windowState({ project: paths.project, sessionId, theme }),
  );
  await writeFile(
    join(paths.cakeHome, "state", "application.json"),
    JSON.stringify({
      schemaVersion: 1,
      projects: [
        {
          path: paths.project,
          name: "Cake architecture",
          addedAt: timestamp,
          lastOpenedAt: timestamp,
        },
      ],
    }),
  );
  await writeFile(
    join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
    `${[
      { type: "session", version: 3, id: sessionId, timestamp, cwd: paths.project },
      {
        type: "message",
        id: "user-architecture",
        parentId: null,
        timestamp,
        message: {
          role: "user",
          content: [{ type: "text", text: artifactScenarioSessionTitle }],
          timestamp: 0,
        },
      },
      {
        type: "message",
        id: "assistant-architecture",
        parentId: "user-architecture",
        timestamp,
        message: {
          role: "assistant",
          content: [
            ...(inline
              ? [
                  {
                    type: "toolCall",
                    id: "inline-publication",
                    name: "cake",
                    arguments: { command: "widgets.present", input: {} },
                  },
                ]
              : []),
            {
              type: "text",
              text: inline
                ? `The [saved visualization](cake://artifact/${artifact.id}) is also available here:\n\n![${artifact.title}](cake://artifact/${artifact.id}@r${artifact.revision})`
                : "Open the source-backed explanation to explore Cake’s process boundaries and who owns the conversation.",
            },
          ],
          api: "anthropic-messages",
          provider: "anthropic",
          model: "visual-fixture",
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: inline ? "toolUse" : "stop",
          timestamp: 1,
        },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n")}\n`,
  );
  await seedVisualFixtureModel(paths);
  await seedArtifact(paths, artifact, timestamp);
  if (inline) {
    const file = join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`);
    const transcript = await readFile(file, "utf8");
    await writeFile(
      file,
      transcript +
        [
          {
            type: "message",
            id: "inline-result",
            parentId: "assistant-architecture",
            timestamp,
            message: {
              role: "toolResult",
              toolCallId: "inline-publication",
              toolName: "cake",
              content: [
                { type: "text", text: "Published" },
                ...(artifact.kind === "widget" && artifact.payload.preview
                  ? [{ type: "image", ...artifact.payload.preview }]
                  : []),
              ],
              details: { artifactId: artifact.id, artifactRevision: artifact.revision },
              isError: false,
              timestamp: 2,
            },
          },
          {
            type: "custom",
            id: "inline-pointer",
            parentId: "inline-result",
            timestamp,
            customType: "cake.artifact/v1",
            data: {
              protocol: "cake.artifact/v1",
              lineageId: artifact.id,
              revision: artifact.revision,
              kind: artifact.kind,
              digest: sha256(`${JSON.stringify(artifact, null, 2)}\n`),
              title: artifact.title,
              stableRef: `cake://artifact/${artifact.id}`,
              exactRef: `cake://artifact/${artifact.id}@r${artifact.revision}`,
              origin: {
                assistantEntryId: "assistant-architecture",
                toolCallId: "inline-publication",
              },
            },
          },
          {
            type: "message",
            id: "inline-finished",
            parentId: "inline-pointer",
            timestamp,
            message: {
              role: "assistant",
              content: [{ type: "text", text: "Both views use the same saved artifact." }],
              api: "anthropic-messages",
              provider: "anthropic",
              model: "visual-fixture",
              usage: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 0,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
              },
              stopReason: "stop",
              timestamp: 3,
            },
          },
        ]
          .map((entry) => JSON.stringify(entry))
          .join("\n") +
        "\n",
    );
  }
}

const inlineArtifactScenario: VisualCaptureScenario = {
  name: "inline-artifact",
  description: "One saved visualization with an inline footer, collapse, and fullscreen",
  states: [
    "default",
    "footer",
    "collapsed",
    "reexpanded",
    "fullscreen",
    "presentation-chat",
    "popup",
    "menu-fullscreen",
    "library",
    "library-fullscreen",
  ],
  async seed(paths, theme) {
    const source = `import React, { useState } from "react";
export default function Visual() {
  const [expanded, setExpanded] = useState(false);
  return <main style={{ height: "100%", minHeight: 0, display: "flex", flexDirection: "column", color: "var(--foreground,CanvasText)", fontFamily: "var(--font-sans,system-ui)" }}>
    <h2 style={{ margin: "0 0 12px", fontSize: 20 }}>One artifact, two views</h2>
    <div data-testid="canvas" style={{ flex: 1, minHeight: 0, display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(140px,1fr))", gap: 12 }}>
      {[["Conversation", "Explain in context"], ["Artifact", "Revisit and explore"]].map(([name, text]) =>
        <section key={name} style={{ padding: 16, border: "1px solid var(--border,GrayText)", borderRadius: 12 }}>
          <strong>{name}</strong><p>{text}</p>
        </section>)}
    </div>
    <button onClick={() => setExpanded(!expanded)} style={{ marginTop: 12, padding: 8, color: "var(--foreground,CanvasText)", background: "var(--muted,Canvas)", border: "1px solid var(--border,GrayText)" }}>
      {expanded ? "Hide detail" : "Explore detail"}
    </button>
    {expanded && <section style={{ paddingTop: 16 }}>Expanded detail stays in this view.</section>}
  </main>;
}`;
    await seedArtifactScenario(
      paths,
      theme,
      {
        protocol: "cake.artifact/v1",
        id: "inline-visual",
        sessionId: "visual-inline-artifact",
        revision: 1,
        kind: "widget",
        title: "Inline visualization",
        payload: {
          language: "react",
          brief: "An interactive comparison using Cake's theme tokens",
          builder: {
            integration: "cake.codex",
            integrationName: "Codex",
            provider: "openai",
            modelId: "gpt-5.5",
            name: "GPT-5.5",
          },
          source,
          browser: await retainArtifactBrowser(paths, "react", source),
          preview: {
            mimeType: "image/png",
            data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
          },
        },
        fallback: {
          markdown: "One durable artifact can appear in the conversation and in the library.",
        },
        interaction: { mode: "present" },
      },
      true,
    );
  },
  async prepare(page, state) {
    if (state === "library" || state === "library-fullscreen") {
      await openArtifactLibrary(page);
      await page
        .getByRole("navigation", { name: "Artifacts", exact: true })
        .getByRole("button", { name: /Inline visualization/ })
        .click();
      const frame = page.locator('[data-artifact-id="inline-visual"] iframe');
      const detail = "Expanded detail stays in this view.";
      const explore = frame.contentFrame().getByRole("button", { name: "Explore detail" });
      await pointAtWidgetControl(explore);
      await explore.click();
      await expect(frame.contentFrame().getByText(detail)).toBeVisible();
      const width = await frame.evaluate((node) => node.clientWidth);
      const open = page.getByRole("button", { name: "View Inline visualization fullscreen" });
      await open.click();
      const viewer = page.getByRole("dialog", { name: "Inline visualization", exact: true });
      const expanded = viewer.locator("iframe");
      await expect(expanded.contentFrame().getByText(detail)).toBeVisible();
      await expect.poll(() => expanded.evaluate((node) => node.clientWidth)).toBeGreaterThan(width);
      if (state === "library") {
        await expanded.contentFrame().getByRole("button", { name: "Hide detail" }).press("Escape");
        await expect(viewer).not.toBeAttached();
        await expect(open).toBeFocused();
        await expect(frame.contentFrame().getByText(detail)).toBeVisible();
        await expect.poll(() => frame.evaluate((node) => node.clientWidth)).toBe(width);
      }
      await page.mouse.move(1, 1);
      return;
    }
    await openArtifactScenarioSession(page);
    await page
      .locator(".transcript")
      .first()
      .evaluate((element) => {
        element.scrollTop = 0;
      });
    const disclosure =
      state === "footer"
        ? page.locator(inlineArtifactEmbed)
        : page.locator('[data-slot="artifact-disclosure"]').first();
    await expect(disclosure).toBeVisible();
    await expect(
      disclosure
        .locator("iframe")
        .contentFrame()
        .getByRole("heading", { name: "One artifact, two views" }),
    ).toBeVisible();
    if (state === "footer") {
      const resize = disclosure.getByRole("separator", { name: "Resize Inline visualization" });
      const preview = disclosure.getByRole("button", {
        name: `${INITIAL_WIDGET_PREVIEW_LABEL} Initial view of r1`,
        exact: true,
      });
      const image = disclosure.getByRole("img", { name: INITIAL_WIDGET_PREVIEW_LABEL });
      await expect(preview).toHaveAttribute("aria-expanded", "false");
      const gripColor = () =>
        resize.evaluate((element) => getComputedStyle(element, "::after").backgroundColor);
      const restingGripColor = await gripColor();
      await resize.focus();
      await resize.press("Shift+ArrowDown");
      await expect(resize).toHaveAttribute("aria-valuenow", "648");
      await expect.poll(gripColor).not.toBe(restingGripColor);
      await resize.press("Shift+ArrowUp");
      await expect(resize).toHaveAttribute("aria-valuenow", "600");
      await preview.focus();
      await expect(preview).toBeFocused();
      await expect(preview).toHaveCSS("outline-style", "solid");
      await preview.press("Enter");
      await expect(preview).toHaveAttribute("aria-expanded", "true");
      await expect(image).toBeVisible();
      await expect(image).toHaveJSProperty("naturalWidth", 1);
      await preview.press("Space");
      await expect(preview).toHaveAttribute("aria-expanded", "false");
      await expect(image).toHaveCount(0);
      await preview.blur();
    }
    if (state === "popup") {
      await page.getByRole("button", { name: "1 artifacts" }).click();
      await expect(
        page
          .getByRole("dialog", { name: "Artifacts", exact: true })
          .getByRole("button", { name: /Inline visualization/ }),
      ).toBeVisible();
    }
    if (state === "menu-fullscreen") {
      await page.getByRole("button", { name: "1 artifacts" }).click();
      await page
        .getByRole("dialog", { name: "Artifacts", exact: true })
        .getByRole("button", { name: /Inline visualization/ })
        .click();
      const accessory = page.getByRole("complementary", {
        name: "Inline visualization",
        exact: true,
      });
      await accessory.getByRole("button", { name: "View Inline visualization fullscreen" }).click();
      const pane = page.getByRole("dialog", { name: "Inline visualization", exact: true });
      await expect(pane).toBeVisible();
      await expect(
        pane
          .locator("iframe")
          .contentFrame()
          .getByRole("heading", { name: "One artifact, two views" }),
      ).toBeVisible();
      await expect(page.getByRole("dialog", { name: "Artifacts", exact: true })).not.toBeAttached();
    }
    if (state === "collapsed" || state === "reexpanded")
      await disclosure.getByRole("button", { name: "Inline visualization Collapse" }).click();
    if (state === "reexpanded") {
      await disclosure.getByRole("button", { name: "Inline visualization Expand" }).click();
      await expect(
        disclosure
          .locator("iframe")
          .contentFrame()
          .getByRole("heading", { name: "One artifact, two views" }),
      ).toBeVisible();
    }
    if (state === "fullscreen" || state === "presentation-chat")
      await disclosure
        .getByRole("button", { name: "View Inline visualization fullscreen" })
        .click();
    if (state === "presentation-chat") {
      const surface = page.getByRole("dialog", { name: "Inline visualization" });
      await surface.getByRole("button", { name: "Open chat" }).click();
      const input = surface.getByRole("combobox", { name: "Message", exact: true });
      await input.focus();
      await input.pressSequentially("edit this artifact");
      await expect(input).toHaveValue("edit this artifact");
      await expect(surface.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
      await surface.evaluate(async (element) => {
        await Promise.all(element.getAnimations().map((animation) => animation.finished));
      });
    }
    await page.mouse.move(1, 1);
  },
  region(page, state) {
    if (state === "library" || state === "library-fullscreen") return page.locator("body");
    if (state === "footer") return page.locator(inlineArtifactEmbed);
    return state === "menu-fullscreen" ||
      state === "popup" ||
      state === "fullscreen" ||
      state === "presentation-chat"
      ? page.getByRole("dialog")
      : page.locator('[data-slot="artifact-disclosure"]').first();
  },
};

const inlineArtifactRevisionsScenario: VisualCaptureScenario = {
  name: "inline-artifact-revisions",
  description: "Old and current widget revision headers, collapsed or reopened",
  states: ["default", "reopened"],
  async seed(paths, theme) {
    await inlineArtifactScenario.seed(paths, theme);
    // Read the seeded revision through artifact storage; its on-disk layout is a catalog now.
    const original = await readSeededArtifact(paths, "inline-visual");
    await seedArtifact(paths, { ...original, revision: 2 }, new Date(0).toISOString());
    const transcript = join(
      workspaceSessionDirectory(paths.project, join(paths.cakeHome, "pi", "sessions")),
      "1970-01-01T00-00-00-000Z_visual-inline-artifact.jsonl",
    );
    const entries = (await readFile(transcript, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const first = entries.find((entry) => entry.id === "assistant-architecture");
    first.message.content = first.message.content.filter(
      (part: { type: string }) => part.type === "toolCall",
    );
    const final = entries.find((entry) => entry.id === "inline-finished");
    final.message.content = [
      { type: "text", text: "![Inline visualization](cake://artifact/inline-visual@r2)" },
    ];
    await writeFile(transcript, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  },
  async prepare(page, state) {
    await openSeededSession(page, "Cake architecture", artifactScenarioSessionTitle);
    const disclosures = page.locator('[data-slot="artifact-disclosure"]');
    const old = disclosures.filter({ hasText: "Old version" });
    const current = disclosures.filter({ has: page.locator('[data-artifact-id="inline-visual"]') });
    await expect(old).toHaveCount(1);
    await expect(old.getByRole("button", { name: /Expand Old version/ })).toBeVisible();
    await expect(
      current
        .locator("iframe")
        .contentFrame()
        .getByRole("heading", { name: "One artifact, two views" }),
    ).toBeVisible();
    await current
      .getByRole("button", { name: "Inline visualization Collapse", exact: true })
      .click();
    if (state === "reopened") {
      await old.getByRole("button", { name: /Expand Old version/ }).click();
      await expect(
        old
          .locator("iframe")
          .contentFrame()
          .getByRole("heading", { name: "One artifact, two views" }),
      ).toBeVisible();
    }
    await page
      .locator(".transcript")
      .first()
      .evaluate((element) => {
        element.scrollTop = 0;
      });
    await page.mouse.move(1, 1);
  },
  region(page) {
    return page.locator(".transcript").first();
  },
};

const automationUiScenario: VisualCaptureScenario = {
  name: "automation-ui",
  description: "Automation hub, settings, memory, history and real regular-Pi run conversations",
  states: [
    "default",
    "activity",
    "settings",
    "event-settings",
    "event-filters",
    "create",
    "history",
    "running",
    "completed",
  ],
  seed: (paths, theme) => seedAutomationVisualFixture(paths, theme),
  async prepare(page, state) {
    await openAutomations(page);
    await expect(page.getByRole("heading", { name: "Automations", exact: true })).toBeVisible();
    await expect(
      page
        .getByRole("table", { name: "Automations", exact: true })
        .getByRole("button", { name: "Morning brief", exact: true }),
    ).toBeVisible();
    if (state === "default") return;
    if (state === "create") {
      await page.getByRole("button", { name: "New automation", exact: true }).click();
      await page.getByRole("button", { name: "Event", exact: true }).click();
      await expect(
        page.getByRole("textbox", { name: "Automation task", exact: true }),
      ).toBeVisible();
      return;
    }
    if (state === "history") {
      await page.getByRole("button", { name: "History", exact: true }).click();
      await expect(page.getByRole("button", { name: /^Open run/ }).first()).toBeVisible();
      return;
    }
    if (state === "activity") {
      for (const name of ["Morning brief", "Review child replies"]) {
        await page
          .getByRole("table", { name: "Automations", exact: true })
          .getByRole("button", { name, exact: true })
          .click();
        await page.getByRole("button", { name: "Run now", exact: true }).click();
        await expect(page.locator('[data-slot="automation-session"]')).toBeVisible();
        await page.getByRole("button", { name: /^(Open a|A)utomation$/ }).click();
        await page.getByRole("button", { name: "Run now", exact: true }).click();
        if (name === "Morning brief")
          await expect(page.getByText(/^(Run|Occurrence) queued$/)).toBeVisible();
        else {
          await expect(page.locator('[data-slot="automation-session"]')).toBeVisible();
          await page.getByRole("button", { name: /^(Open a|A)utomation$/ }).click();
        }
        await page.getByRole("button", { name: "All automations", exact: true }).click();
      }
      await expect(page.getByRole("table", { name: "Automations", exact: true })).toContainText(
        "2 running",
      );
      return;
    }
    await page
      .getByRole("table", { name: "Automations", exact: true })
      .getByRole("button", {
        name:
          state === "event-settings" || state === "event-filters"
            ? "Review child replies"
            : "Morning brief",
        exact: true,
      })
      .click();
    await expect(page.getByRole("textbox", { name: "Automation task", exact: true })).toBeVisible();
    if (state === "event-filters") {
      await page.getByRole("button", { name: /^Filter events/ }).click();
      await expect(page.getByRole("combobox", { name: "From session", exact: true })).toBeVisible();
    } else if (state === "completed") {
      await page
        .getByRole("navigation", { name: "Automation panes" })
        .getByRole("button", { name: "Runs", exact: true })
        .click();
      await expect(page.getByRole("button", { name: /^Open run/ }).first()).toBeVisible();
      if (state === "completed") {
        await page
          .getByRole("button", { name: /^Open run/ })
          .first()
          .click();
        await expect(page.locator('[data-slot="automation-session"]')).toBeVisible();
        await expect(
          page.getByText(
            "The review is complete. Recurring decisions and unresolved work are in this run.",
            { exact: true },
          ),
        ).toBeVisible();
        await page.getByRole("button", { name: "Resolve", exact: true }).click();
        await expect(page.getByRole("button", { name: "Unresolve", exact: true })).toBeVisible();
      }
    } else if (state === "running") {
      await page.getByRole("button", { name: "Run now", exact: true }).click();
      await expect(page.locator('[data-slot="automation-session"]')).toBeVisible();
      await expect(
        page.getByText("Reviewing the latest project changes.", {
          exact: true,
        }),
      ).toBeVisible();
    }
  },
  region: (page) => page.locator("body"),
};

function widgetThemeScenario(language: "html" | "react"): VisualCaptureScenario {
  const id = `widget-theme-${language}`;
  const styles = `
.theme-sample{--p-bg:var(--background);--p-fg:var(--foreground);background:var(--p-bg);color:var(--p-fg);font-family:var(--font-sans);padding:20px;border:1px solid var(--border);border-radius:10px}
.theme-sample h2{margin:0 0 12px}.theme-sample p{color:var(--muted-foreground)}
.theme-sample button,.theme-sample input{font:inherit;color:var(--foreground);background:var(--muted);border:1px solid var(--border);padding:8px;margin:4px}
.theme-sample aside{background:var(--card);color:var(--card-foreground);padding:16px;border-left:2px solid var(--accent)}
.theme-sample .design-color{color:#b44d12}
`;
  return {
    name: id,
    description: `Live host theme and preserved interaction in a retained ${language} widget`,
    states: ["default", "expanded"],
    async seed(paths, theme) {
      const source =
        language === "react"
          ? `import { useState } from "react";
export default function Widget() {
  const [open, setOpen] = useState(false);
  return <main className="theme-sample" data-initial-theme={useState(() => document.documentElement.dataset.theme)[0]}>
    <style>{${JSON.stringify(styles)}}</style>
    <h2>Live Cake theme · React</h2>
    <p>Session updates follow the current appearance.</p>
    <input aria-label="Draft" defaultValue="Keep my draft" />
    <button aria-expanded={open} onClick={() => setOpen(!open)}>Report details</button>
    <aside hidden={!open}>Expanded report stays open.</aside>
    <p className="design-color">Intentional design color</p>
  </main>;
}`
          : `<!doctype html><html><head><style>${styles}</style></head><body>
<main class="theme-sample"><h2>Live Cake theme · HTML</h2>
<p>Session updates follow the current appearance.</p>
<input aria-label="Draft" value="Keep my draft">
<button aria-expanded="false">Report details</button>
<aside hidden>Expanded report stays open.</aside>
<p class="design-color">Intentional design color</p></main>
<script>
document.querySelector("main").dataset.initialTheme = document.documentElement.dataset.theme;
document.querySelector("button").onclick = (event) => {
  const open = event.target.getAttribute("aria-expanded") !== "true";
  event.target.setAttribute("aria-expanded", String(open));
  document.querySelector("aside").hidden = !open;
};
</script></body></html>`;
      await seedArtifactScenario(
        paths,
        theme,
        {
          protocol: "cake.artifact/v1",
          id,
          sessionId: id,
          revision: 1,
          kind: "widget",
          title: "Live widget theme",
          payload: {
            language,
            source,
            brief: "Use live Cake semantic tokens",
            generationSessionId: "visual-theme-generation",
            browser: await retainArtifactBrowser(paths, language, source),
          },
          fallback: { markdown: "Live widget theme" },
          interaction: { mode: "present" },
        },
        true,
      );
    },
    async prepare(page, state) {
      await openArtifactScenarioSession(page);
      const host = page.locator(inlineArtifactEmbed);
      const frame = host.locator("iframe").contentFrame();
      await expect(frame.getByRole("heading", { name: /Live Cake theme/ })).toBeVisible();
      if (state === "expanded") {
        const details = frame.getByRole("button", { name: "Report details" });
        await pointAtWidgetControl(details);
        await details.click();
      }
    },
    region: (page) => page.locator(inlineArtifactEmbed),
  };
}

const messageBoardScenario: VisualCaptureScenario = {
  name: "family-message-board",
  description:
    "Shared family artifact with expandable entries and independent notification/read receipts",
  states: ["default", "expanded", "receipts"],
  seed: (paths, theme) => seedMessageBoardFixture(paths, theme),
  async prepare(page, state) {
    await openSeededSession(page, "Workboard", "Editor isolation");
    await page.getByRole("button", { name: "1 artifacts" }).click();
    await page
      .getByRole("dialog", { name: "Artifacts", exact: true })
      .getByRole("button", { name: /Editor isolation/ })
      .click();
    const board = page.locator(`[data-artifact-id="${MESSAGE_BOARD_FIXTURE_ID}"]`);
    await board.getByRole("button", { name: /^Editor isolation/ }).waitFor();
    if (state !== "default") {
      await board.getByRole("button", { name: /^Editor isolation/ }).click();
      await board.getByText("Finding:", { exact: true }).waitFor();
    }
    if (state === "receipts") {
      await board.getByRole("button", { name: "Agent receipts for #1" }).click();
      await board.getByText(/Notified: .*Read: Not recorded/).waitFor();
    }
    await page.mouse.move(1, 1);
  },
  region(page) {
    return page.locator(`[data-artifact-id="${MESSAGE_BOARD_FIXTURE_ID}"]`);
  },
};

const requestExplanationScenario: VisualCaptureScenario = {
  name: "cake-request-explanation",
  description: "Bespoke sandboxed React explanation of Cake's prompt and authority boundaries",
  states: ["default", "selected", "fullscreen"],
  async seed(paths, theme) {
    const source = await readFile(
      resolve(import.meta.dirname, "../../tests/fixtures/explanations/cake-request.react.txt"),
      "utf8",
    );
    await seedArtifactScenario(paths, theme, {
      protocol: "cake.artifact/v1",
      id: "cake-request-explanation",
      sessionId: "visual-cake-request-explanation",
      revision: 1,
      kind: "widget",
      title: "A prompt through Cake",
      payload: {
        language: "react",
        source,
        brief:
          "Explain the current Electron process and authority boundaries. Manually authored visual prototype; not a generated call trace.",
        generationSessionId: "manual-visual-prototype",
        browser: await retainArtifactBrowser(paths, "react", source),
      },
      fallback: {
        markdown:
          "Cake's sandboxed renderer sends intent over the narrow preload RPC transport. Main owns privileged operations and embeds Pi. Pi owns the agent loop and transcript; renderer Models project validated updates.",
      },
      interaction: { mode: "present" },
    });
  },
  async prepare(page, state) {
    await openArtifactScenarioSession(page);
    await page.getByRole("button", { name: "1 artifacts" }).click();
    await page
      .getByRole("dialog", { name: "Artifacts", exact: true })
      .getByRole("button", { name: /^A prompt through Cake/ })
      .click();
    let frame = page.frameLocator('iframe[title="A prompt through Cake"]');
    await frame.getByRole("heading", { name: "Intent, not privilege.", exact: true }).waitFor();
    if (state === "fullscreen") {
      await page.getByRole("button", { name: "View A prompt through Cake fullscreen" }).click();
      frame = page
        .getByRole("dialog", { name: "A prompt through Cake", exact: true })
        .frameLocator('iframe[title="A prompt through Cake"]');
      await frame.getByRole("heading", { name: "Intent, not privilege.", exact: true }).waitFor();
    }
    if (state !== "default") {
      await frame.getByRole("button", { name: "04 Run" }).click();
      await frame.getByRole("heading", { name: "Pi runs the agent." }).waitFor();
      await frame.getByRole("button", { name: "Inspect evidence" }).click();
    }
    await page.mouse.move(1, 1);
  },
  region(page, state) {
    return page.getByRole(state === "fullscreen" ? "dialog" : "complementary", {
      name: "A prompt through Cake",
      exact: true,
    });
  },
};

const speechCleanupSettingsScenario: VisualCaptureScenario = {
  name: "speech-cleanup-settings",
  description: "Shared dictation and voice cleanup minimum beside the unchanged utility prompt",
  states: ["default"],
  seed: (paths, theme) => cakePromptsSettingsScenario.seed(paths, theme),
  async prepare(page) {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: /Voice & Dictation/ }).click();
    await page.getByRole("combobox", { name: "Text processing" }).selectOption("utility");
    const minimum = page.getByRole("spinbutton", {
      name: "Minimum characters for speech cleanup",
    });
    await expect(minimum).toHaveValue("280");
    await expect(
      page.getByRole("textbox", { name: "Utility cleanup prompt", exact: true }),
    ).toBeVisible();
    await minimum.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region(page) {
    return page.locator("#settings-content-scroll");
  },
};

const cakePromptsSettingsScenario: VisualCaptureScenario = {
  name: "cake-prompts-settings",
  description: "Universal and scoped instructions plus Cake workflow prompts in Settings",
  states: ["default", "message-cleanup", "lower"],
  async seed(paths, theme) {
    const timestamp = new Date(0).toISOString();
    await Promise.all([
      mkdir(paths.userData, { recursive: true }),
      mkdir(paths.project, { recursive: true }),
      mkdir(join(paths.cakeHome, "state"), { recursive: true }),
    ]);
    await writeFile(
      join(paths.userData, "window-state.json"),
      windowState({ project: paths.project, theme }),
    );
    await writeFile(
      join(paths.cakeHome, "state", "application.json"),
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          {
            path: paths.project,
            name: "visual-capture-project",
            addedAt: timestamp,
            lastOpenedAt: timestamp,
          },
        ],
      }),
    );
  },
  async prepare(page, state) {
    await page.getByRole("button", { name: "Settings", exact: true }).waitFor({
      state: "visible",
      timeout: 20_000,
    });
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.waitForTimeout(1_000);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    const prompts = page.getByRole("button", { name: "Instructions & prompts" });
    await prompts.waitFor({ state: "visible", timeout: 20_000 });
    await prompts.click();
    for (const name of [
      "Global instructions",
      "Permanent-chat instructions",
      "User-session instructions",
      "Delegated-session instructions",
    ]) {
      await expect(page.getByRole("textbox", { name, exact: true })).toBeVisible();
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    if (state === "message-cleanup") {
      await page.getByRole("switch", { name: "Post-process prompts on send" }).click();
      await expect(page.getByRole("textbox", { name: "Message cleanup" })).toBeVisible();
    }
    if (state === "lower")
      await page.getByRole("textbox", { name: "Squash commit message" }).scrollIntoViewIfNeeded();
  },
  region(page) {
    return page.locator("#settings-content-scroll");
  },
};

const mcpSettingsScenario: VisualCaptureScenario = {
  name: "mcp-settings",
  description: "Backend-owned native MCP configuration and masked advanced editor",
  states: ["default", "editor", "project"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    await mkdir(join(paths.cakeHome, "pi"), { recursive: true });
    await writeFile(
      join(paths.cakeHome, "pi", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          documentation: {
            url: "https://docs.example.com/mcp",
            enabled: false,
            description: "Search the product documentation",
            exposure: "deferred",
            headers: { Authorization: "${DOCS_TOKEN}" },
            toolExposure: { search: "direct", "delete_*": "hidden" },
          },
        },
      }),
    );
    // A project's own servers appear only in project scope, beside the user's.
    await mkdir(join(paths.project, ".pi"), { recursive: true });
    await writeFile(
      join(paths.project, ".pi", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          "design-tokens": {
            command: "never-launch-this-fixture",
            enabled: false,
            description: "Read this project's design tokens",
            exposure: "codemode",
          },
        },
      }),
    );
  },
  async prepare(page, state) {
    await assistantMarkdownCode.prepare(page, "default");
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: /^MCP servers/ }).click();
    const edit = page.getByRole("button", { name: "Edit documentation", exact: true });
    await edit.waitFor({ state: "visible", timeout: 20_000 });
    if (state === "editor") {
      await edit.click();
      await page
        .getByRole("textbox", { name: "MCP advanced configuration", exact: true })
        .scrollIntoViewIfNeeded();
    }
    if (state === "project") {
      await page
        .getByRole("combobox", { name: "MCP configuration scope", exact: true })
        .selectOption("project");
      await page
        .getByRole("button", { name: "Edit design-tokens", exact: true })
        .waitFor({ state: "visible", timeout: 20_000 });
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: cakePromptsSettingsScenario.region,
};

const localMcpSettingsScenario: VisualCaptureScenario = {
  name: "local-mcp-server",
  description: "Cake's full-control HTTP MCP server and client configuration",
  states: ["default", "running"],
  seed: cakePromptsSettingsScenario.seed,
  async prepare(page, state) {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: /^MCP servers/ }).click();
    const section = page.getByRole("region", { name: "Cake MCP server", exact: true });
    await expect(
      section.getByRole("switch", { name: "Enable MCP server", exact: true }),
    ).toBeEnabled();
    if (state === "running") {
      await section.getByRole("switch", { name: "Enable MCP server", exact: true }).click();
      await expect(section.getByText("Running", { exact: true })).toBeVisible();
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page) => page.getByRole("region", { name: "Cake MCP server", exact: true }),
};

const mcpSettingsLayoutScenario: VisualCaptureScenario = {
  name: "mcp-settings-layout",
  description: "Long MCP descriptions and their actions in a resizable settings pane",
  states: ["default"],
  async seed(paths, theme) {
    await cakePromptsSettingsScenario.seed(paths, theme);
    await mkdir(join(paths.cakeHome, "pi"), { recursive: true });
    await writeFile(
      join(paths.cakeHome, "pi", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          "godot-ai": {
            command: "never-launch-this-layout-fixture",
            enabled: false,
            exposure: "codemode",
            description:
              "Unofficial Godot AI v4.3.0 authenticated local editor bridge. Inspect scenes, editor/game logs and screenshots; editing tools can mutate the open Godot project.",
          },
          ["long-server-name-".repeat(6)]: {
            command: "never-launch-this-layout-fixture",
            enabled: false,
            description: `Documentation and scene inspection bridge with a long reference: https://docs.example.com/${"reference".repeat(24)}`,
          },
        },
      }),
    );
  },
  async prepare(page) {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: /^MCP servers/ }).click();
    await page.getByRole("button", { name: "Edit godot-ai", exact: true }).waitFor();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page) => page.getByRole("region", { name: "MCP configuration", exact: true }),
};

const browserSharingScenario: VisualCaptureScenario = {
  name: "topbar-browser-sharing",
  description:
    "Browser-sharing controls in the real Browser workspace with Workspace open or closed",
  states: ["default", "open", "workspace-closed", "workspace-closed-open"],
  seed: assistantMarkdownCode.seed,
  async prepare(page, state) {
    await assistantMarkdownCode.prepare(page, "default");
    await page.getByRole("button", { name: "Browser", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "Browser address", exact: true })).toBeVisible();
    if (state.startsWith("workspace-closed"))
      await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    const trigger = page.getByRole("button", { name: "Browser sharing: Offline — go online" });
    await expect(trigger).toHaveCount(1);
    await expect(trigger).toBeInViewport();
    if (state.endsWith("open")) {
      await trigger.focus();
      await trigger.press("Enter");
      await expect(page.getByRole("dialog", { name: "Browser sharing" })).toBeVisible();
      await expect(page.getByRole("button", { name: "Go online", exact: true })).toBeFocused();
    }
    await page.mouse.move(1, 1);
  },
  region: (page, state) =>
    state.endsWith("open")
      ? page.getByRole("dialog", { name: "Browser sharing" })
      : page.getByRole("textbox", { name: "Browser address", exact: true }).locator(".."),
};

async function freeLocalPort() {
  const reserve = createServer();
  await new Promise<void>((resolve) => reserve.listen(0, "127.0.0.1", resolve));
  const address = reserve.address();
  if (!address || typeof address === "string") throw new Error("Expected local TCP port");
  await new Promise<void>((resolve) => reserve.close(() => resolve()));
  return address.port;
}

/** Shares an internet address that no tunnel publishes. Nobody can use these passkeys. */
async function seedInternetSharing(
  paths: ScenarioFixturePaths,
  saved: { readonly google?: boolean; readonly passkeys?: boolean },
) {
  const publicOrigin = "https://laptop.your-tailnet.ts.net";
  await writeFile(
    join(paths.userData, "desktop-sharing.json"),
    JSON.stringify({
      version: 1,
      preferences: {
        bind: "127.0.0.1",
        port: await freeLocalPort(),
        publicOrigin,
        ...(saved.google && {
          google: {
            clientId: "personal.apps.googleusercontent.com",
            allowedEmails: ["you@gmail.com"],
          },
        }),
      },
    }),
  );
  if (!saved.passkeys) return;
  const day = 24 * 60 * 60 * 1000;
  const passkey = { credentialId: "AA", publicKey: "AA", counter: 0, synced: true };
  await writeFile(
    join(paths.userData, "remote-access-passkeys.json"),
    JSON.stringify({
      version: 1,
      passkeys: [
        {
          ...passkey,
          id: "phone",
          name: "iPhone",
          origin: publicOrigin,
          addedAt: Date.now() - 12 * day,
          lastUsedAt: Date.now() - day / 8,
        },
        {
          ...passkey,
          id: "tablet",
          name: "Kitchen iPad",
          origin: "https://old-name.your-tailnet.ts.net",
          addedAt: Date.now() - 90 * day,
          lastUsedAt: Date.now() - 30 * day,
        },
      ],
    }),
  );
}

const browserSharingQrScenario: VisualCaptureScenario = {
  name: "topbar-sharing-qr",
  description: "Toolbar access QR of an internet address; no tunnel is published",
  states: ["default"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    await seedInternetSharing(paths, { google: true });
  },
  async prepare(page) {
    await assistantMarkdownCode.prepare(page, "default");
    await page.getByRole("button", { name: "Browser sharing: Offline — go online" }).click();
    const panel = page.getByRole("dialog", { name: "Browser sharing" });
    await panel.getByRole("button", { name: "Go online", exact: true }).click();
    const qr = panel.getByRole("img", { name: "Scan to open Cake" });
    await expect(qr).toBeVisible();
    await expect(qr).toHaveJSProperty("naturalWidth", 224);
    await expect(panel.getByRole("status")).toHaveText("Online");
    await page.mouse.move(1, 1);
  },
  region: (page) => page.getByRole("dialog", { name: "Browser sharing" }),
};

const workLogControlsScenario: VisualCaptureScenario = {
  name: "work-log-controls",
  description: "Work log view and detail in Appearance settings",
  states: ["default", "diff-full"],
  seed: assistantMarkdownCode.seed,
  async prepare(page, state) {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Appearance", exact: true }).click();
    const view = page.getByRole("combobox", { name: "Work log view" });
    const detail = page.getByRole("combobox", { name: "Work log detail" });
    await expect(view).toHaveValue("auto");
    await expect(detail).toHaveValue("collapsed");
    if (state === "diff-full") {
      await view.selectOption("Diff");
      await detail.selectOption("Full");
    }
    await detail.scrollIntoViewIfNeeded();
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator("body"),
};

const modelsSettingsScenario: VisualCaptureScenario = {
  name: "models-settings",
  description: "Models settings on an unconfigured Cake installation",
  states: ["default"],
  async seed() {},
  async prepare(page) {
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    // Models is the first Settings page.
    await expect(page.getByRole("heading", { name: "Model Presets", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "New preset", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Current chat", exact: true })).toHaveCount(0);
    await expect(page.getByText("Default agent model", { exact: true })).toHaveCount(0);
  },
  region: cakePromptsSettingsScenario.region,
};

const appearanceSettingsScenario: VisualCaptureScenario = {
  name: "appearance-settings",
  description: "Session-only sidebar character preference in Cake Appearance settings",
  states: ["default", "characters"],
  seed: assistantMarkdownCode.seed,
  async prepare(page, state) {
    await assistantMarkdownCode.prepare(page, "default");
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Appearance", exact: true }).click();
    const toggle = page.getByRole("switch", { name: "Show session characters" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    if (state === "characters") {
      await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", "true");
    }
    await toggle.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: cakePromptsSettingsScenario.region,
};

/** An approved installed integration, restored through the real startup path. */
const integrationsSettingsScenario: VisualCaptureScenario = {
  name: "integrations-settings",
  description: "Installed integration with in-place Update and Remove actions",
  states: ["default"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const state = join(paths.cakeHome, "state");
    const source = `export default { id: "example", name: "Example agent", async open() { throw new Error("Not connected"); } };\n`;
    await mkdir(join(state, "integrations"), { recursive: true });
    await mkdir(join(state, "integration-approvals"), { recursive: true });
    await writeFile(join(state, "integrations", "example.ts"), source);
    await writeFile(
      join(state, "integration-approvals", "example.json"),
      JSON.stringify({
        version: 1,
        path: "/Users/you/agents/example-agent.ts",
        fingerprint: createHash("sha256").update(source).digest("hex"),
      }),
    );
  },
  async prepare(page, _state, application) {
    await assistantMarkdownCode.prepare(page, "default", application);
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: /^Integrations\b/ }).click();
    await expect(page.getByRole("button", { name: "Update example" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Remove example" })).toBeVisible();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: cakePromptsSettingsScenario.region,
};

const sessionLabelTooltipScenario: VisualCaptureScenario = {
  name: "session-label-tooltip",
  description: "Assigned label name on hover in the Sessions workspace",
  states: ["default"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const file = join(paths.cakeHome, "state", "application.json");
    const document = JSON.parse(await readFile(file, "utf8")) as {
      version: number;
      data: ReturnType<typeof defaultApplicationState>;
    };
    const feature = document.data.globalSessionLabels.find((label) => label.name === "Feature")!;
    const projects = document.data.projects.map((project) => ({
      ...project,
      workflow: {
        ...defaultProjectWorkflow(),
        assignments: [{ sessionId: "visual-assistant-markdown-code", labelIds: [feature.id] }],
      },
    }));
    await writeFile(file, JSON.stringify({ ...document, data: { ...document.data, projects } }));
  },
  async prepare(page) {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page
      .getByRole("button", {
        name: "Open Project Chat for visual-capture-project",
        exact: true,
      })
      .click();
    await expect(page.getByRole("combobox", { name: "Message Project Chat" })).toBeVisible();
    const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
    if (!(await workspace.isVisible())) {
      await page.getByRole("button", { name: "Open Workspace", exact: true }).click();
    }
    await workspace.getByRole("button", { name: /^(?:Project|All) Sessions,/ }).click();
    const session = workspace.locator('[data-session-id="visual-assistant-markdown-code"]');
    const trigger = session.getByRole("button", { name: /Current labels: Feature$/ });
    await trigger.hover();
    const tooltip = page.getByRole("tooltip");
    await expect(tooltip).toHaveText("Feature");
    await expect(tooltip).toBeVisible();
  },
  region: (page) => page.getByRole("complementary", { name: "Workspace", exact: true }),
};

const importedColorThemeScenario: VisualCaptureScenario = {
  name: "imported-color-theme",
  description: "Imported VS Code palettes on Appearance settings and conversation surfaces",
  states: ["light-settings", "dark-settings", "light-chat", "dark-chat"],
  seed: assistantMarkdownCode.seed,
  async prepare(page, state) {
    await assistantMarkdownCode.prepare(page, "default");
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Appearance", exact: true }).click();
    const theme = vscodeColorThemeFixture(state.startsWith("light") ? "light" : "dark");
    await page
      .getByRole("button", { name: theme.type === "light" ? "Light" : "Dark", exact: true })
      .click();
    await page.getByLabel("Import VS Code theme", { exact: true }).setInputFiles({
      name: "color-theme.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(theme)),
    });
    await expect(
      page.getByRole("button", { name: `${theme.name} theme`, exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme.type);
    if (state.endsWith("chat")) {
      await page.getByRole("button", { name: "Back to chat", exact: true }).click();
      const token = page
        .locator('[data-streamdown="code-block-body"] span[style]')
        .filter({ hasText: "interface" })
        .first();
      await expect(token).toHaveCSS(
        "color",
        theme.type === "dark" ? "rgb(199, 146, 234)" : "rgb(131, 85, 181)",
      );
    }
    await page.mouse.move(1, 1);
  },
  region: (page, state) =>
    state.endsWith("chat")
      ? assistantMarkdownCode.region(page, "default")
      : cakePromptsSettingsScenario.region(page, "default"),
};

const themeGalleryScenario: VisualCaptureScenario = {
  name: "theme-gallery",
  description:
    "Visual Cake theme cards with independent saved light/dark palettes and immediate selection",
  states: ["light", "dark", "inactive-selection"],
  seed: assistantMarkdownCode.seed,
  async prepare(page, state) {
    await importedColorThemeScenario.prepare(page, "dark-settings");
    const theme = vscodeColorThemeFixture("light");
    await page.getByLabel("Import VS Code theme", { exact: true }).setInputFiles({
      name: "paper.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(theme)),
    });
    await expect(
      page.getByRole("button", { name: `${theme.name} theme`, exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    for (const [name, color] of [
      ["Light", "rgb(160, 17, 31)"],
      ["Dark", "rgb(249, 117, 131)"],
    ] as const) {
      const gallery = page.getByRole("button", { name: `${name} theme`, exact: true });
      if ((await gallery.getAttribute("aria-expanded")) === "false") await gallery.click();
      const builtin = page.getByRole("button", { name: `Cake ${name} theme`, exact: true });
      await expect(
        builtin.locator("code span[style]").filter({ hasText: "const" }).first(),
      ).toHaveCSS("color", color);
      const imported = vscodeColorThemeFixture(name === "Light" ? "light" : "dark");
      const scene = page
        .getByRole("button", { name: `${imported.name} theme`, exact: true })
        .locator('[data-slot="theme-preview-scene"]');
      await expect(scene).toHaveCSS(
        "background-color",
        name === "Light" ? "rgb(255, 248, 232)" : "rgb(16, 37, 43)",
      );
      await expect(
        scene.locator("code span[style]").filter({ hasText: "const" }).first(),
      ).toHaveCSS("color", name === "Light" ? "rgb(131, 85, 181)" : "rgb(199, 146, 234)");
    }
    const mode = state === "light" ? "Light" : "Dark";
    await page.getByRole("button", { name: mode, exact: true }).click();
    await page.getByRole("button", { name: `Cake ${mode} theme`, exact: true }).click();
    if (state === "inactive-selection") {
      await page.getByRole("button", { name: "Light theme", exact: true }).click();
      await page.getByRole("button", { name: "Warm paper theme", exact: true }).click();
      await expect(
        page.getByText("This theme will apply when Light mode is active.", { exact: true }),
      ).toBeVisible();
    }
    await page.getByRole("button", { name: "System", exact: true }).scrollIntoViewIfNeeded();
    await page.mouse.move(1, 1);
  },
  region: cakePromptsSettingsScenario.region,
};

const bundledColorThemeScenario: VisualCaptureScenario = {
  name: "bundled-color-theme",
  description: "Bundled palettes on the real Cake conversation",
  states: [
    "solarized-light",
    "solarized-dark",
    "lifted-graphite",
    "macos-vibrancy",
    "soft-slate",
    "twilight-steel",
    "warm-titanium",
    ...cakeColorPalettes.map(({ id }) => id),
  ],
  seed: seedMarkdownCodeWithModel,
  async prepare(page, state) {
    await assistantMarkdownCode.prepare(page, "default");
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: "Appearance", exact: true }).click();
    const option = bundledColorThemes.find(({ choice }) => choice === `bundled:${state}`);
    if (!option || typeof option.theme === "string") throw new Error(`Missing palette: ${state}`);
    await page
      .getByRole("button", { name: option.type === "light" ? "Light" : "Dark", exact: true })
      .click();
    const card = page.getByRole("button", { name: `${option.name} theme`, exact: true });
    await card.click();
    await expect(card).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator("html")).toHaveCSS(
      "--background",
      option.theme.colors["editor.background"]!,
    );
    await page.getByRole("button", { name: "Back to chat", exact: true }).click();
    const code = page.locator('[data-streamdown="code-block-body"] span[style]');
    await expect(code.first()).toBeVisible();
    const palette = cakeColorPalettes.find(({ id }) => id === state);
    if (palette) {
      // Theme highlighting is asynchronous; don't capture the unhighlighted fallback.
      const keyword = palette.semanticTokenColors.keyword as string;
      const rgb = [1, 3, 5].map((offset) => parseInt(keyword.slice(offset, offset + 2), 16));
      await expect(code.filter({ hasText: "interface" }).first()).toHaveCSS(
        "color",
        `rgb(${rgb.join(", ")})`,
      );
    }
    await page.mouse.move(1, 1);
  },
  region: assistantMarkdownCode.region,
};

const projectChatTodos: VisualCaptureScenario = {
  name: "project-chat-todos",
  description:
    "Project Chat to-do labels, row actions, focus, reply context and compact work links",
  states: [
    "open",
    "hover",
    "done",
    "label-hover",
    "restore-hover",
    "empty",
    "unselected",
    "multi-focus",
    "continue-hover",
    "reply-context",
    "links-hover",
    "links-focus",
    "search",
    "search-empty",
    "delete",
    "snooze-menu",
    "snooze-custom",
    "snoozed",
    "description-expanded",
  ],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    await writeFile(join(paths.project, "README.md"), "# Startup investigation\n");
    await writeFile(join(paths.project, "startup.ts"), "export const startup = true;\n");
    await seedArtifact(
      paths,
      {
        protocol: "cake.artifact/v1",
        id: "visual-todo-report",
        sessionId: "visual-assistant-markdown-code",
        revision: 1,
        kind: "markdown",
        title: "Startup findings",
        payload: { markdown: "# Startup findings\n\nA focused recommendation." },
        fallback: { markdown: "Startup findings" },
      },
      new Date(0).toISOString(),
    );
    const file = join(paths.cakeHome, "state", "application.json");
    const state = JSON.parse(await readFile(file, "utf8")).data;
    const selectedId = "00000000-0000-4000-8000-000000000011";
    const sessionRoot = join(paths.cakeHome, "pi", "sessions");
    const sessionDirectory = workspaceSessionDirectory(paths.project, sessionRoot);
    const original = await readFile(
      join(sessionDirectory, "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl"),
      "utf8",
    );
    await writeFile(
      join(sessionDirectory, "1970-01-01T00-00-00-000Z_visual-todo-waiting.jsonl"),
      original.replaceAll("visual-assistant-markdown-code", "visual-todo-waiting"),
    );
    const recoveryDirectory = join(paths.cakeHome, "state", "recovery-intents");
    await mkdir(recoveryDirectory, { recursive: true });
    for (const [sessionId, workState] of [
      ["visual-assistant-markdown-code", "complete"],
      ["visual-todo-waiting", "blocked"],
    ] as const) {
      await writeFile(
        join(recoveryDirectory, `${createHash("sha256").update(sessionId).digest("hex")}.json`),
        JSON.stringify({
          version: 1,
          data: {
            sessionId,
            workingDirectory: paths.project,
            sessionDirectory: sessionRoot,
            profile: "ProjectSession",
            transcriptPersisted: true,
            inputs: [],
            state: workState,
            ...(workState === "blocked" ? { issue: "Choose the navigation approach" } : {}),
          },
        }),
      );
    }
    await writeFile(
      file,
      JSON.stringify({
        version: 9,
        data: {
          ...defaultApplicationState(),
          ...state,
          projects: state.projects.map((project: { path: string }) => ({
            ...project,
            todos: {
              selectedId,
              sequence: 0,
              deliveryToken: null,
              pending: [],
              items: [
                {
                  id: selectedId,
                  title: "Startup investigation",
                  description: "Find the startup bottleneck and recommend a focused fix.",
                  status: "Report delivered; awaiting your review",
                  state: "open",
                  revision: 0,
                  associations: [
                    {
                      kind: "session",
                      sessionId: "visual-assistant-markdown-code",
                      title: "Startup investigation session",
                    },
                    {
                      kind: "source",
                      ref: "cake://session/visual-assistant-markdown-code?message=assistant-1",
                      title: "Exact investigation report",
                    },
                    {
                      kind: "source",
                      ref: "https://example.com/startup",
                      title: "Startup reference website",
                    },
                    {
                      kind: "source",
                      ref: "cake://artifact/visual-todo-report",
                      title: "Startup findings artifact",
                    },
                    { kind: "source", ref: "README.md", title: "Investigation notes" },
                    { kind: "source", ref: "startup.ts#L1", title: "Startup implementation" },
                  ],
                },
                {
                  id: "00000000-0000-4000-8000-000000000012",
                  title: "Improve project navigation",
                  description: "Make it easier to move between ongoing project conversations.",
                  status: "Waiting for your input",
                  state: "open",
                  revision: 0,
                  associations: [
                    {
                      kind: "session",
                      sessionId: "visual-todo-waiting",
                      title: "Navigation session",
                    },
                  ],
                },
                {
                  id: "00000000-0000-4000-8000-000000000013",
                  title: "Discuss the next milestone",
                  description: "Agree on the next milestone’s scope and priorities.",
                  status: "Decision recorded",
                  state: "done",
                  revision: 0,
                  associations: [],
                },
              ],
            },
          })),
        },
      }),
    );
  },
  async prepare(page, state) {
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    await page
      .getByRole("button", { name: /^Open Project Chat for / })
      .first()
      .click();
    const input = page.getByRole("combobox", { name: "Message Project Chat" });
    await expect(input).toBeVisible();
    await input.fill("Let’s revisit the startup investigation.");
    const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
    if (!(await workspace.isVisible()))
      await page.locator('[data-slot="shell-workspace-toggle"]').click();
    await workspace.getByRole("button", { name: /^To-dos / }).click();
    await expect(workspace).toBeVisible();
    // Open the window-local conversation through its row.
    const selected = workspace.getByRole("button", {
      name: "Startup investigation",
      exact: true,
    });
    // The row action pill accepts pointer events only while hovered or focused.
    await workspace.getByRole("button", { name: "Startup investigation", exact: true }).hover();
    await selected.click();
    await expect(selected).toHaveAttribute("aria-pressed", "true");
    if (state === "delete") {
      const dialog = page.getByRole("alertdialog");
      const erase = dialog.getByRole("checkbox", { name: /erase memories/ });
      const open = async (title: string) => {
        await workspace
          .getByRole("button", { name: title, exact: true })
          .click({ button: "right" });
        await page.getByRole("menuitem", { name: "Delete to-do…" }).click();
        await expect(dialog).toBeVisible();
        await expect(erase).not.toBeChecked();
      };
      await workspace.getByRole("button", { name: "Show completed" }).click();
      const completed = "Discuss the next milestone";
      await open(completed);
      await dialog.getByRole("button", { name: "Delete to-do" }).click();
      await expect(workspace.getByRole("button", { name: completed, exact: true })).toHaveCount(0);
      await expect(selected).toHaveAttribute("aria-pressed", "true");
      await open("Startup investigation");
      await erase.check();
      await dialog.getByRole("button", { name: "Cancel" }).click();
      await open("Startup investigation");
      await expect(dialog).toContainText("Startup investigation");
      return;
    }
    if (state === "reply-context") {
      await workspace
        .getByRole("button", { name: "Improve project navigation", exact: true })
        .hover();
      await page
        .getByRole("button", {
          name: "Attach to-do as context: Improve project navigation",
          exact: true,
        })
        .click();
      await expect(
        page.getByRole("button", {
          name: "Remove To-do · Improve project navigation",
          exact: true,
        }),
      ).toBeVisible();
      await expect(selected).toHaveAttribute("aria-pressed", "true");
    }
    if (state === "multi-focus") {
      await workspace
        .getByRole("button", { name: "Improve project navigation", exact: true })
        .click();
      await expect(page.locator('[data-todo-id][data-todo-section="Current"]')).toHaveCount(1);
    }
    if (state === "unselected" || state === "empty")
      await page.getByRole("button", { name: "All messages", exact: true }).click();
    if (state === "empty") {
      for (const title of ["Startup investigation", "Improve project navigation"]) {
        await workspace.getByRole("button", { name: title, exact: true }).hover();
        await workspace.getByRole("button", { name: `Mark done: ${title}`, exact: true }).click();
        await expect(workspace.getByRole("button", { name: title, exact: true })).toHaveCount(0);
      }
    }
    if (state === "done" || state === "restore-hover") {
      await workspace.getByRole("button", { name: "Show completed" }).click();
      await expect(
        workspace.getByRole("button", { name: "Reopen: Discuss the next milestone" }),
      ).toBeVisible();
    }
    if (state === "label-hover" || state === "restore-hover") {
      const title =
        state === "label-hover" ? "Improve project navigation" : "Discuss the next milestone";
      const row = workspace.getByRole("button", { name: title, exact: true }).locator("..");
      await row.getByRole("button", { name: /Change label for / }).click();
      await page.getByRole("menuitemradio", { name: "Feature", exact: true }).click();
      const label = row.getByRole("button", { name: /Current label: Feature/ });
      await expect(label).toHaveAttribute("aria-expanded", "false");
      await expect(row.getByRole("button", { name: `${title}`, exact: true })).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      await page.waitForFunction(() => document.fonts.status === "loaded");
      if (state === "label-hover") {
        await label.hover();
        await expect(page.getByRole("tooltip", { name: "Feature", exact: true })).toBeVisible();
        await expect(row.getByRole("button", { name: `Mark done: ${title}` })).toHaveCSS(
          "opacity",
          "1",
        );
      } else {
        const restore = row.getByRole("button", { name: `Reopen: ${title}`, exact: true });
        // The action accepts the pointer only while its row is hovered.
        await row.getByRole("button", { name: title, exact: true }).hover();
        await restore.hover();
        await expect(restore).toHaveCSS("opacity", "1");
        await expect(
          page.getByRole("tooltip", { name: `Reopen: ${title}`, exact: true }),
        ).toBeVisible();
      }
      return;
    }
    if (state === "search" || state === "search-empty") {
      await page
        .getByRole("searchbox", { name: "Search to-dos" })
        .fill(state === "search" ? "STARTUP" : "no matching task");
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
    const report = page.getByRole("link", { name: "Exact investigation report", exact: true });
    if (state === "links-hover" || state === "links-focus")
      await workspace
        .getByRole("button", { name: "Show 6 links for Startup investigation" })
        .click();
    if (state === "links-hover") await report.hover();
    if (state === "links-focus") {
      // Plain Tab returns to the composer, so step back from the next link.
      await page.getByRole("link", { name: "Startup reference website", exact: true }).focus();
      await page.keyboard.press("Shift+Tab");
      await expect(report).toBeFocused();
    }
    if (state === "links-hover" || state === "links-focus")
      await expect(report).toHaveAccessibleDescription(
        /cake:\/\/session\/visual-assistant-markdown-code\?message=assistant-1$/,
      );
    if (state === "snooze-menu" || state === "snooze-custom" || state === "snoozed") {
      const row = page.locator('[data-todo-id="00000000-0000-4000-8000-000000000012"]');
      await row.click({ button: "right" });
      await page.getByRole("menuitem", { name: "Snooze", exact: true }).click();
      if (state === "snooze-custom") {
        await page.getByRole("menuitem", { name: "Custom", exact: true }).click();
        await expect(page.getByRole("dialog", { name: "Custom", exact: true })).toBeVisible();
      } else if (state === "snoozed") {
        await page.getByRole("menuitem", { name: "1 day", exact: true }).click();
        await expect(row.locator("time")).toBeVisible();
        await page.mouse.move(1, 1);
      } else {
        await expect(page.getByRole("menuitem", { name: "Custom", exact: true })).toBeVisible();
      }
      await page.evaluate(async () => {
        await Promise.all(
          document
            .getAnimations()
            .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
            .map((animation) => animation.finished.catch(() => undefined)),
        );
        await new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        );
      });
    }
    if (state === "description-expanded") {
      const disclosure = workspace.getByRole("button", {
        name: "Details: Startup investigation",
        exact: true,
      });
      await disclosure.press("Enter");
      await expect(disclosure).toHaveAttribute("aria-expanded", "true");
      await expect(report).toBeVisible();
    }
    if (state === "continue-hover") {
      const name = "Continue in a new session";
      await page.getByRole("button", { name, exact: true }).hover();
      await expect(page.getByRole("tooltip", { name, exact: true })).toBeVisible();
    }
    if (state === "hover") {
      const row = page.locator('[data-todo-id="00000000-0000-4000-8000-000000000012"]');
      await row.hover();
      // Rows show one leading status indicator; free-form status text is no longer drawn (fd47599d).
      await expect(row.getByRole("img", { name: "Needs your input" })).toBeVisible();
    }
  },
  region: (page, state) =>
    state === "snooze-custom"
      ? page.getByRole("dialog", { name: "Custom", exact: true })
      : state === "snooze-menu"
        ? page.getByRole("menu", { name: "Actions for Improve project navigation", exact: true })
        : state === "label-hover" ||
            state === "restore-hover" ||
            state === "open" ||
            state === "done"
          ? page.getByRole("complementary", { name: "Workspace", exact: true })
          : state === "continue-hover"
            ? page.locator("body")
            : page.locator('[data-slot="side-chat-layout"]'),
};

const projectChatDelegatedCompletion: VisualCaptureScenario = {
  name: "project-chat-delegated-completion",
  description: "Backend recovery surfaces a delegated investigation on its linked to-do",
  states: ["default"],
  async seed(paths, theme) {
    await projectChatTodos.seed(paths, theme);
    const sessionId = "visual-assistant-markdown-code";
    // Seed only the lifecycle outcome, not attention. The isolated backend must project it.
    await writeFile(
      join(paths.cakeHome, "state", "session-families.json"),
      JSON.stringify({
        version: 12,
        data: {
          families: [],
          spawnedSessions: [],
          turns: [],
          sessionPurposes: [
            {
              sessionId,
              projectPath: paths.project,
              purpose: "delegated",
              createdPurpose: "delegated",
              taskCompletion: {
                turnId: "startup-result",
                workspacePath: paths.project,
                settledAt: new Date(0).toISOString(),
              },
            },
          ],
        },
      }),
    );
  },
  async prepare(page) {
    await projectChatTodos.prepare(page, "unselected");
    const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
    await expect(workspace.locator('[data-todo-section-header="attention"]')).toBeVisible();
    await expect(
      workspace
        .locator('[data-todo-id="00000000-0000-4000-8000-000000000011"]')
        .getByRole("img", { name: /^Needs/ }),
    ).toBeVisible();
  },
  region: (page) => page.getByRole("complementary", { name: "Workspace", exact: true }),
};

const globalChatTodos: VisualCaptureScenario = {
  name: "global-chat-todos",
  description:
    "Global Cake Chat shows flat and grouped to-dos, unassigned ideas, and project icons",
  states: ["open", "flat", "project-collapsed"],
  async seed(paths, theme) {
    await projectChatTodos.seed(paths, theme);
    const file = join(paths.cakeHome, "state", "application.json");
    const application = JSON.parse(await readFile(file, "utf8"));
    const first = application.data.projects[0];
    first.name = "Cake";
    first.todos.items = first.todos.items.slice(0, 2);
    first.todos.items[0].needsAttention = true;
    first.todos.items[0].attentionReason = "Review the startup findings";
    const secondPath = join(paths.project, "website");
    await mkdir(secondPath, { recursive: true });
    application.data.projects.push({
      ...first,
      path: secondPath,
      name: "Website",
      todos: {
        ...first.todos,
        selectedId: null,
        items: [
          {
            ...first.todos.items[1],
            id: "00000000-0000-4000-8000-000000000021",
            title: "Review the documentation layout",
            description: "Check the updated documentation navigation.",
            status: "Ready for review",
            associations: [],
          },
        ],
      },
    });
    application.data.cakeChatTodos = {
      ...first.todos,
      selectedId: null,
      items: [
        {
          ...first.todos.items[1],
          id: "00000000-0000-4000-8000-000000000031",
          title: "Plan the next milestone",
          description: "Capture ideas before choosing a project.",
          status: "",
          associations: [],
        },
        {
          ...first.todos.items[1],
          id: "00000000-0000-4000-8000-000000000032",
          title: "Coordinate the release",
          description: "Check the release notes and the documentation rollout.",
          status: "",
          associations: [
            {
              kind: "source",
              ref: sessionLink(projectChatSessionId(first.path)),
              title: "Cake release",
            },
            {
              kind: "source",
              ref: sessionLink(projectChatSessionId(secondPath)),
              title: "Website rollout",
            },
          ],
        },
      ],
    };
    await writeFile(file, JSON.stringify(application));
  },
  async prepare(page, state) {
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    await expect(
      page.getByRole("combobox", { name: "Message Cake Chat", exact: true }),
    ).toBeVisible();
    const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
    if (!(await workspace.isVisible()))
      await page.locator('[data-slot="shell-workspace-toggle"]').click();
    await workspace.getByRole("button", { name: "To-dos 5", exact: true }).click();
    const button = (name: string) => workspace.getByRole("button", { name, exact: true });
    const layout = workspace.getByRole("combobox", { name: "To-do list layout" });
    const release = button("Coordinate the release");
    await expect(layout).toHaveValue("flat");
    await expect(release.locator("[data-todo-project-icon]")).toHaveCount(2);
    if (state === "flat") {
      await expect(workspace.locator("[data-todo-group]")).toHaveCount(0);
      await expect(button("Plan the next milestone")).toBeVisible();
      await page.waitForFunction(() => document.fonts.status === "loaded");
      await button("Startup investigation").locator("[data-todo-project-icon]").hover();
      await expect(page.getByRole("tooltip", { name: "Cake", exact: true })).toBeVisible();
      return;
    }
    await layout.selectOption("project");
    await expect(layout).toHaveValue("project");
    await expect(
      workspace.getByRole("heading", { name: "Multiple projects", exact: true }),
    ).toBeVisible();
    const cake = button("Cake");
    const website = button("Website");
    const documentation = button("Review the documentation layout");
    const startup = button("Startup investigation");
    await expect(cake).toHaveAttribute("aria-expanded", "true");
    await expect(website).toHaveAttribute("aria-expanded", "true");
    await expect(documentation).toBeVisible();
    if (state === "project-collapsed") {
      await startup.press("Shift+Tab");
      await expect(cake).toBeFocused();
      await documentation.press("Enter");
      await expect(documentation).toHaveAttribute("aria-pressed", "true");
      await expect(documentation).toBeFocused();
      await documentation.press("Enter");
      await expect(documentation).toHaveAttribute("aria-pressed", "false");
      await website.press("Enter");
      await expect(website).toHaveAttribute("aria-expanded", "false");
      await expect(website).toBeFocused();
      await expect(documentation).toHaveCount(0);
      await website.press("Space");
      await expect(documentation).toBeVisible();
      await website.click();
      await expect(website).toHaveAttribute("aria-expanded", "false");
      await expect(documentation).toHaveCount(0);
      await website.blur();
    }
    await expect(cake).toHaveAttribute("aria-expanded", "true");
    await expect(workspace.getByRole("heading", { name: "Unassigned", exact: true })).toBeVisible();
    await expect(startup).toBeVisible();
    await expect(button("Plan the next milestone")).toBeVisible();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page) => page.getByRole("complementary", { name: "Workspace", exact: true }),
};

const projectChatAttention: VisualCaptureScenario = {
  name: "project-chat-attention",
  description: "Action-first Needs attention with exclusive Active, Snoozed and Done sections",
  states: ["open", "reason-editor", "focused-hover", "attention-hover"],
  async seed(paths, theme) {
    await projectChatTodos.seed(paths, theme);
    const file = join(paths.cakeHome, "state", "application.json");
    const application = JSON.parse(await readFile(file, "utf8"));
    const items = application.data.projects[0].todos.items;
    items[0].needsAttention = true;
    items[0].attentionReason = "Review the startup findings";
    items[0].description = "The report and proposed fix are ready for review.";
    items[1].needsAttention = true;
    items[1].attentionReason = "Choose sidebar or tabs";
    items.push({
      id: "00000000-0000-4000-8000-000000000014",
      title: "Fix PDF auto-fit",
      description: "Implementation is in progress.",
      status: "",
      state: "open",
      needsAttention: false,
      revision: 0,
      associations: [],
    });
    items.push({
      id: "00000000-0000-4000-8000-000000000015",
      title: "Update deployment credentials",
      description: "Prepare staging access.",
      status: "",
      state: "open",
      needsAttention: true,
      attentionReason: "Review staging access",
      snoozedUntil: "2035-01-01T09:00:00.000Z",
      revision: 0,
      associations: [],
    });
    await writeFile(file, JSON.stringify(application));
  },
  async prepare(page, state) {
    await projectChatTodos.prepare(page, "open");
    const panel = page.getByRole("complementary", { name: "Workspace", exact: true });
    await expect(panel.getByRole("heading", { name: "Needs attention 1" })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Active 1" })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Snoozed 1" })).toBeVisible();
    await expect(panel.getByRole("button", { name: "Show completed" })).toBeVisible();
    if (state === "reason-editor") {
      await panel
        .locator('[data-todo-id="00000000-0000-4000-8000-000000000014"]')
        .click({ button: "right" });
      await page.getByRole("menuitem", { name: "Mark needs attention…", exact: true }).click();
      await expect(page.getByRole("textbox", { name: "What needs your attention?" })).toBeFocused();
    }
    await page.mouse.move(1, 1);
    if (state === "focused-hover" || state === "attention-hover") {
      const focused = state === "focused-hover";
      const title = focused ? "Startup investigation" : "Improve project navigation";
      const row = panel.locator(
        `[data-todo-id="00000000-0000-4000-8000-0000000000${focused ? "11" : "12"}"]`,
      );
      await row.hover();
      await expect(
        row.getByRole("button", { name: `Attach to-do as context: ${title}` }),
      ).toHaveCSS("opacity", "1");
      await expect(
        row.getByRole("button", {
          name: `${focused ? "All messages" : "Dismiss attention"}: ${title}`,
        }),
      ).toHaveCSS("opacity", "1");
    }
  },
  region: (page, state) =>
    state === "reason-editor"
      ? page.getByRole("dialog", { name: "Mark needs attention…", exact: true })
      : page.getByRole("complementary", { name: "Workspace", exact: true }),
};

const projectChatAttentionResults: VisualCaptureScenario = {
  name: "project-chat-attention-results",
  description:
    "Needs attention rows titled by to-do, hiding generic held-result reasons and keeping custom ones",
  states: ["panel", "pills", "merge-details"],
  async seed(paths, theme) {
    await projectChatAttention.seed(paths, theme);
    const file = join(paths.cakeHome, "state", "application.json");
    const application = JSON.parse(await readFile(file, "utf8"));
    const items = application.data.projects[0].todos.items;
    items.push({
      id: "00000000-0000-4000-8000-000000000020",
      title: "Reduce startup time",
      description: "Cached project settings. Startup dropped from 4.2 to 1.8 seconds.",
      status: "",
      state: "open",
      needsAttention: true,
      attentionReason:
        "Task completed without automatic landing. No validated merge readiness was declared. If the task should land, complete fresh validation and declare readiness in a new turn.",
      revision: 0,
      associations: [{ kind: "source", ref: "README.md", title: "Startup benchmarks" }],
    });
    for (const [suffix, title, attentionReason] of [
      ["21", "Clean up title-bar icons", "Open linked result"],
      ["22", "Queued attention items", "Open result: Queued attention items"],
      ["23", "Give the sidebar visual hierarchy", "Open linked result"],
    ])
      items.push({
        id: `00000000-0000-4000-8000-0000000000${suffix}`,
        title,
        description: "A linked session result is ready.",
        status: "",
        state: "open",
        needsAttention: true,
        attentionReason,
        revision: 0,
        associations: [],
      });
    await writeFile(file, JSON.stringify(application));
  },
  async prepare(page, state) {
    await projectChatTodos.prepare(page, "open");
    const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
    await expect(
      workspace.locator('[data-todo-id][data-todo-section="Needs attention"]'),
    ).toHaveCount(5);
    const row = workspace.locator('[data-todo-id="00000000-0000-4000-8000-000000000020"]');
    await expect(row.getByText(/Cached project settings/)).toBeVisible();
    const reason = row.getByText(/No validated merge readiness/);
    await expect(reason).toHaveCount(0);
    if (state === "merge-details") {
      await row.hover();
      await row.getByRole("button", { name: "Details: Reduce startup time", exact: true }).click();
      await expect(reason).toBeVisible();
    }
    await page.mouse.move(1, 1);
  },
  region: (page, state) =>
    state !== "pills"
      ? page.getByRole("complementary", { name: "Workspace", exact: true })
      : page.locator('[data-slot="side-chat-layout"]'),
};

/** Four turns about two to-dos, and one about neither. */
export const taskRailsDialogue = dialogue(
  [
    "Investigate slow project startup.",
    "I’ll trace project loading and compare the slow steps.",
    "Check repeated config reads too.",
    "I’m comparing the trace without changing code.\n\n![Startup trace](cake://artifact/task-rail-trace@r1)",
    "Separately, improve project navigation.",
    "I’ll keep the sidebar compact and preserve the shortcuts.",
    "Back to startup—compare a cold launch too.",
    "I’ll add a cold-launch comparison to the same investigation.",
    "Thanks. What does ⌘K open?",
    "The command menu.",
  ],
  [
    "00000000-0000-4000-8000-000000000011",
    "00000000-0000-4000-8000-000000000011",
    "00000000-0000-4000-8000-000000000012",
    "00000000-0000-4000-8000-000000000011",
    null,
  ],
);

const projectChatTaskRails: VisualCaptureScenario = {
  name: "project-chat-task-rails",
  description:
    "Unbordered task headings, separated message rules, to-do focus and wide widget rule breaks",
  states: ["wide", "narrow", "collapsed", "widget", "return", "pane", "focused", "focused-return"],
  async seed(paths, theme) {
    await projectChatTodos.seed(paths, theme);
    const file = join(paths.cakeHome, "state", "application.json");
    const application = JSON.parse(await readFile(file, "utf8"));
    application.data.projects[0].todos.items[0].title =
      "Investigate slow project startup and repeated configuration reads";
    await writeFile(file, JSON.stringify(application));
    const hash = createHash("sha256").update(paths.project).digest("hex");
    const chatId = `project-chat:${hash}`;
    const source =
      '<main style="font-family:var(--font-sans);color:var(--foreground);background:var(--background);padding:24px"><h3>Cold launch comparison</h3><p>Project loading · Configuration reads · First response</p><div style="height:150px;border:1px solid var(--border);background:var(--muted);padding:20px">Trace visualization</div></main>';
    await seedArtifact(
      paths,
      {
        protocol: "cake.artifact/v1",
        id: "task-rail-trace",
        sessionId: chatId,
        revision: 1,
        kind: "widget",
        title: "Startup trace",
        payload: {
          language: "html",
          source,
          brief: "Wide task grouping verification fixture",
          browser: await retainArtifactBrowser(paths, "html", source),
        },
        fallback: { markdown: "Cold launch trace" },
        interaction: { mode: "present" },
      },
      new Date(0).toISOString(),
    );
    await seedPermanentChat(paths.cakeHome, taskRailsDialogue, { project: paths.project });
  },
  async prepare(page, state) {
    await assistantMarkdownCode.prepare(page, "default");
    await page
      .getByRole("button", { name: /^Open Project Chat for / })
      .first()
      .click();
    await expect(page.getByRole("combobox", { name: "Message Project Chat" })).toBeVisible();
    const transcript = page.locator(".transcript").last();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    const viewport = (await transcript.boundingBox())!;
    await page.mouse.move(viewport.x + viewport.width / 2, viewport.y + 100);
    await page.mouse.wheel(0, -10000);
    await expect
      .poll(async () => {
        await page.mouse.wheel(0, -10000);
        return transcript.evaluate((element) => element.scrollTop);
      })
      .toBeLessThan(1);
    const taskTitle = "Investigate slow project startup and repeated configuration reads";
    const row = page
      .getByText("Investigate slow project startup.", { exact: true })
      .locator('xpath=ancestor::*[@data-slot="transcript-item"]');
    // Virtualized rows are not in display order (fc455223); the heading belongs to its row by
    // index rather than by DOM position.
    const sectionHeader = async (item: Locator) =>
      transcript.locator(
        `[data-slot="task-section-header"][data-transcript-item-index="${await item.getAttribute("data-transcript-item-index")}"]`,
      );
    const header = await sectionHeader(row);
    const first = header.getByRole("button", {
      name: `Focus to-do: ${taskTitle}`,
      exact: true,
    });
    await expect(first).toBeVisible();
    // Headings stay above the rule at every pane width, including wrapping
    // titles and narrower accessory layouts.
    const label = first.locator('xpath=ancestor::*[@data-slot="task-section-label"]');
    const labelBounds = await label.boundingBox();
    const rowBounds = await row.boundingBox();
    const messageBounds = await row.locator('[data-slot="message"]').first().boundingBox();
    expect(labelBounds, "Task label bounds").not.toBeNull();
    expect(rowBounds, "Transcript row bounds").not.toBeNull();
    expect(messageBounds, "Following message bounds").not.toBeNull();
    const transcriptBounds = (await transcript.boundingBox())!;
    expect(labelBounds!.x).toBeGreaterThanOrEqual(transcriptBounds.x);
    expect(labelBounds!.x + labelBounds!.width).toBeLessThanOrEqual(
      rowBounds!.x + rowBounds!.width + 1,
    );
    expect(rowBounds!.y - labelBounds!.y - labelBounds!.height).toBe(12);
    expect(labelBounds!.y + labelBounds!.height).toBeLessThanOrEqual(messageBounds!.y);
    expect(await row.getAttribute("data-task-todo-id")).toBeTruthy();
    expect(Math.abs(rowBounds!.x - labelBounds!.x)).toBeLessThanOrEqual(1);
    expect(await transcript.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
      true,
    );
    if (state === "collapsed") {
      const disclosure = header.getByRole("button", { name: taskTitle, exact: true });
      await disclosure.click();
      await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    }
    if (state === "widget") {
      const widget = page.locator('[data-slot="artifact-disclosure"]').first();
      await widget.scrollIntoViewIfNeeded();
      await expect(widget).toBeVisible();
    }
    if (state === "return") {
      await page.mouse.move(viewport.x + viewport.width / 2, viewport.y + 100);
      await page.mouse.wheel(0, 10000);
      await page
        .getByText("Back to startup—compare a cold launch too.", { exact: true })
        .scrollIntoViewIfNeeded();
      const returnedRow = page
        .getByText("Back to startup—compare a cold launch too.", { exact: true })
        .locator('xpath=ancestor::*[@data-slot="transcript-item"]');
      const returned = (await sectionHeader(returnedRow)).getByRole("button", {
        name: `Focus to-do: ${taskTitle}`,
        exact: true,
      });
      await expect(returned).toBeVisible();
      const previousRow = page
        .getByText("I’ll keep the sidebar compact and preserve the shortcuts.", { exact: true })
        .locator('xpath=ancestor::*[@data-slot="transcript-item"]');
      const previousBounds = (await previousRow.boundingBox())!;
      const nextBounds = (await returnedRow.boundingBox())!;
      expect(nextBounds.y - previousBounds.y - previousBounds.height).toBeGreaterThanOrEqual(32);
    }
    if (state === "pane" || state === "focused" || state === "focused-return") {
      const pane = await showTodos(page);
      await expect(pane.getByRole("button", { name: taskTitle, exact: true })).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      if (state === "focused" || state === "focused-return") {
        await first.click();
        await expect(page.getByRole("button", { name: "All messages", exact: true })).toBeVisible();
        await transcript.evaluate((element) => {
          element.scrollTop = 0;
        });
        if (state === "focused-return") {
          await transcript.hover({ position: { x: 10, y: 100 } });
          await page.mouse.wheel(0, 10000);
          await expect(
            transcript.getByText("Back to startup—compare a cold launch too.", { exact: true }),
          ).toBeVisible();
          await expect(transcript.getByText("The command menu.", { exact: true })).toHaveCount(0);
        }
      }
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator('[data-slot="session-pane"]'),
};

const compactTodoResponses: VisualCaptureScenario = {
  name: "compact-todo-responses",
  description: "Description-only and linked rows, and square task disclosure hover",
  states: ["rows", "disclosure"],
  async seed(paths, theme) {
    await projectChatTaskRails.seed(paths, theme);
    const chatId = projectChatSessionId(paths.project);
    const answers = (
      await withChatMemory(paths.cakeHome, (memory) =>
        memory
          .sources({ chatId })
          .pipe(Effect.flatMap((sources) => memory.sourceMessages(sources[0]!.sessionId))),
      )
    ).filter(({ role }) => role === "assistant");
    const refs = [answers[0]!, answers[3]!].map(
      ({ messageId }) => `cake://session/${encodeURIComponent(chatId)}?message=${messageId}`,
    );
    const file = join(paths.cakeHome, "state", "application.json");
    const application = JSON.parse(await readFile(file, "utf8"));
    const [linked, descriptionOnly] = application.data.projects[0].todos.items;
    linked.associations = [{ kind: "source", ref: "README.md", title: "Investigation notes" }];
    linked.responses = { refs, representative: refs[1], score: 59 };
    descriptionOnly.associations = [];
    await writeFile(file, JSON.stringify(application));
  },
  async prepare(page, state) {
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    await page
      .getByRole("button", { name: /^Open Project Chat for / })
      .first()
      .click();
    await expect(page.getByRole("combobox", { name: "Message Project Chat" })).toBeVisible();
    const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
    if (!(await workspace.isVisible()))
      await page.locator('[data-slot="shell-workspace-toggle"]').click();
    await workspace.getByRole("button", { name: /^To-dos / }).click();
    const details = workspace.getByRole("button", {
      name: "Details: Improve project navigation",
      exact: true,
    });
    await details.press("Enter");
    await expect(details).toHaveAttribute("aria-expanded", "true");
    await workspace
      .getByRole("button", { name: /^Show 3 links for Investigate slow project startup/ })
      .click();
    await expect(
      workspace.getByRole("link", { name: "Agent response", exact: true }),
    ).toBeVisible();
    if (state === "rows") {
      await workspace.getByText("Other responses (1)", { exact: true }).click();
      await expect(workspace.getByRole("link", { name: "Response 1", exact: true })).toBeVisible();
      await workspace.getByText("Other responses (1)", { exact: true }).click();
      await workspace.getByRole("link", { name: "Agent response", exact: true }).click();
      await expect(
        page.getByText("I’ll add a cold-launch comparison to the same investigation.", {
          exact: true,
        }),
      ).toBeVisible();
      await expect(details).toHaveAttribute("aria-expanded", "true");
      await expect(
        workspace.getByRole("button", { name: "Improve project navigation", exact: true }),
      ).toHaveAttribute("aria-pressed", "false");
    } else {
      const disclosure = page.locator('[data-slot="task-section-disclosure"]').last();
      await expect(disclosure).toBeVisible();
      await disclosure.scrollIntoViewIfNeeded();
      const bounds = await disclosure.boundingBox();
      expect(bounds?.width).toBe(24);
      expect(bounds?.height).toBe(24);
      await disclosure.hover();
      await expect(
        page.getByRole("tooltip").filter({ hasText: "Collapse conversation:" }),
      ).toBeVisible();
    }
  },
  region: (page) => page.locator('[data-slot="side-chat-layout"]'),
};

const scrollNavigator = (longHistory = false, reviews = 48): VisualCaptureScenario => ({
  name:
    reviews > 48
      ? "scroll-navigator-paged"
      : longHistory
        ? "scroll-navigator-long"
        : "scroll-navigator",
  description: "Project Chat passage ticks for repeated to-do discussions",
  states: ["default", "expanded"],
  async seed(paths, theme) {
    await projectChatTodos.seed(paths, theme);
    const file = join(paths.cakeHome, "state", "application.json");
    const application = JSON.parse(await readFile(file, "utf8"));
    const [todo, copy, done] = application.data.projects[0].todos.items;
    copy.labelId = application.data.globalSessionLabels[0].id;
    todo.labelId = application.data.globalSessionLabels[1].id;
    copy.title = "Name the Workspace toggle";
    todo.title = "Restore focus when Workspace closes";
    await writeFile(file, JSON.stringify(application));
    const text = [
      "Should the button say ‘Show sidebar’ or ‘Open Workspace’?",
      "Use ‘Open Workspace’. It names the pane, not its position.",
      "Even when the sidebar is on the right?",
      "Yes. The label works on either side.",
      "Where should Escape return focus when Workspace closes?",
      "Restore focus to the Workspace button so the reader can reopen it with the keyboard.",
      "When should we publish the release notes?",
      "Publish them with the next release. Mention the keyboard fix.",
      "Back to the toggle: what should the tooltip say?",
      "Use the same wording for the tooltip.",
    ];
    const titles: (string | null)[] = [
      "Workspace toggle copy",
      "Right-hand layouts",
      "Keyboard focus after closing Workspace",
      "Release note timing",
      "Workspace tooltip",
    ];
    const tasks = [copy.id, copy.id, todo.id, null, copy.id];
    // A question without a title continues the subject before it.
    const topic = (title?: string | null) => (title ? { topic: title } : undefined);
    if (longHistory) {
      for (let i = 0; i < reviews; i++) {
        text.push(`Workspace review ${i + 1}: ${text[i % 2 ? 0 : 4]!}`, text[i % 2 ? 1 : 5]!);
        // Exercise a missing owner next to a real archived owner.
        tasks.push(
          i === 0
            ? "00000000-0000-4000-8000-000000000090"
            : i === 1
              ? done.id
              : i % 2
                ? copy.id
                : todo.id,
        );
        titles.push(`Workspace review ${i + 1}`);
      }
      text.push(
        "How should we describe the shortcut?",
        "Mention Escape in the tooltip.",
        "What about touch screens?",
        "Keep the touch label short.",
      );
      tasks.push(null, null);
      titles.push("Shortcut hints", null);
    }
    const turns = dialogue(
      text.map((line, i) =>
        i % 2 === 0
          ? line
          : [
              line,
              ...Array.from(
                { length: longHistory ? 4 : 14 },
                (_, n) => `Review point ${n + 1}. ${line}`,
              ),
            ].join("\n\n"),
      ),
      tasks.map((todoId, i) => todoId ?? topic(titles[i])),
    );
    const continued = (start: number, count: number, label: string) =>
      reviews > 48
        ? Array.from({ length: count }, (_, i) => replied(`${label} ${i + 1}`, start))
        : [];
    await seedPermanentChat(
      paths.cakeHome,
      [
        ...turns.slice(0, 5),
        ...toolCalled(
          "scroll-navigator-read",
          "read",
          { path: "workspace-panel.tsx" },
          "Workspace button",
          5,
        ),
        ...turns.slice(5, 8),
        ...continued(7, 127, "Cross-boundary context"),
        ...turns.slice(8),
        ...continued(text.length - 1, 231, "Final turn continuation"),
      ],
      { project: paths.project },
    );
    await seedPermanentChat(
      paths.cakeHome,
      dialogue(
        [
          ...text.slice(0, 110),
          ...Array.from({ length: 42 }, (_, index) => `Release follow-up ${index + 1}`),
        ],
        [...titles.slice(0, 55), ...Array<null>(21).fill(null)].map(topic),
      ),
    );
  },
  async prepare(page, state) {
    const project = page.getByRole("button", { name: /^Open Project Chat for / }).first();
    if (reviews > 48) {
      // This fixture exercises input on the navigator; open its isolated shell
      // directly rather than depend on native activation of the project rail.
      const composer = page.getByRole("combobox", { name: "Message Project Chat" });
      if (!(await composer.isVisible()))
        await project.evaluate((button: HTMLButtonElement) => button.click());
      await expect(composer).toBeVisible({ timeout: 15_000 });
      if (state === "default") return;
    } else await project.click();
    const navigator = page.getByRole("navigation", { name: "Scroll Navigator" }).last();
    const mark = navigator
      .getByRole("button", {
        name: "To-do: Restore focus when Workspace closes",
      })
      .first();
    await expect(
      navigator.getByRole("button", { name: "To-do: Name the Workspace toggle" }).first(),
    ).toBeVisible({ timeout: reviews > 48 ? 15_000 : 5_000 });
    await expect(mark).toBeVisible();
    if (state === "expanded") await mark.hover();
    else await page.mouse.move(1, 1);
    await page.waitForFunction(() => document.fonts.status === "loaded");
  },
  region: (page) => page.locator('[data-slot="chat"]').last(),
});

const scrollNavigatorShort: VisualCaptureScenario = {
  name: "scroll-navigator-short",
  description: "Scroll Navigator boundaries around a short, single-section Project Chat",
  states: ["default"],
  async seed(paths, theme) {
    await projectChatTodos.seed(paths, theme);
    await seedPermanentChat(
      paths.cakeHome,
      dialogue(
        [
          "What should we check before publishing?",
          [
            "Check the keyboard shortcut, the toolbar label, and the restored reading position.",
            ...Array.from(
              { length: 7 },
              (_, index) =>
                `Review point ${index + 1}. Check the same behavior with the Workspace pane closed.`,
            ),
          ].join("\n\n"),
        ],
        [{ topic: "Release checklist" }],
      ),
      { project: paths.project },
    );
  },
  async prepare(page) {
    const project = page.getByRole("button", { name: /^Open Project Chat for / }).first();
    await project.evaluate((button: HTMLButtonElement) => button.click());
    await expect(
      page.getByRole("navigation", { name: "Scroll Navigator" }).last(),
    ).toHaveAccessibleDescription("Start of conversation. End of conversation.");
  },
  region: (page) => page.locator('[data-slot="chat"]').last(),
};

const stickyTaskHeadings: VisualCaptureScenario = {
  name: "project-chat-sticky-task-headings",
  description:
    "Virtualized task and topic headings stick through long sections, after the project identity",
  states: ["default", "pinned", "pinned-long", "focused"],
  async seed(paths, theme) {
    await projectChatTodos.seed(paths, theme);
    const file = join(paths.cakeHome, "state", "application.json");
    const application = JSON.parse(await readFile(file, "utf8"));
    const todos = application.data.projects[0].todos.items;
    todos[0].title = "Investigate slow project startup";
    todos[1].title =
      "Improve project navigation and preserve very-long-unbroken-workspace-identifiers-without-clipping-the-transcript";
    await writeFile(file, JSON.stringify(application));
    const texts: string[] = [];
    const subjects: (string | { topic: string } | null)[] = [];
    for (const [name, count, subject] of [
      ["Startup", 12, todos[0].id],
      ["Navigation", 8, todos[1].id],
      ["General", 4, null],
      ["Startup return", 2, todos[0].id],
      ["Release", 3, { topic: "Release checklist" }],
    ] as const) {
      for (let i = 1; i <= count; i++) {
        texts.push(`${name} checkpoint ${i}.`);
        texts.push(
          Array.from(
            { length: 4 },
            (_, paragraph) =>
              `${name} finding ${i}.${paragraph + 1}. The transcript keeps its existing message identity and task context while the reader reviews this section. Navigation and keyboard actions remain available.`,
          ).join("\n\n"),
        );
        subjects.push(subject);
      }
    }
    const hash = createHash("sha256").update(paths.project).digest("hex");
    await seedPermanentChat(paths.cakeHome, dialogue(texts, subjects), { project: paths.project });
  },
  async prepare(page, state) {
    await assistantMarkdownCode.prepare(page, "default");
    await page
      .getByRole("button", { name: /^Open Project Chat for / })
      .first()
      .click();
    await expect(page.getByRole("combobox", { name: "Message Project Chat" })).toBeVisible();
    const transcript = page.locator(".transcript").last();
    const viewport = (await transcript.boundingBox())!;
    await page.mouse.move(viewport.x + viewport.width / 2, viewport.y + 100);
    await expect
      .poll(async () => {
        await page.mouse.wheel(0, -100000);
        return transcript.evaluate((element) => element.scrollTop);
      })
      .toBeLessThan(1);
    await expect(transcript.getByText("Startup checkpoint 1.", { exact: true })).toBeVisible();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    const chat = page.locator('[data-slot="chat"]');
    const identity = page.getByRole("navigation", { name: "Conversation identity" });
    await expect(identity).toHaveText("visual-capture-project");
    await expect(chat).not.toHaveAttribute("data-heading-pinned");
    if (state === "default") return;
    const label =
      state === "pinned-long"
        ? transcript.getByRole("button", { name: /^Focus to-do: Improve project navigation/ })
        : transcript.getByRole("button", { name: /^Focus to-do: Investigate slow/ }).first();
    // Read down in steps; far headings are not mounted until the list reaches them.
    await expect(async () => {
      if (!(await label.count())) await page.mouse.wheel(0, 700);
      await expect(label).toHaveCount(1, { timeout: 100 });
    }).toPass({ timeout: 15_000 });
    await label.evaluate((element) => {
      const scroller = element.closest(".transcript")!;
      scroller.scrollTop +=
        element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + 500;
    });
    await expect(chat).toHaveAttribute("data-heading-pinned");
    const heading = label.locator('xpath=ancestor::*[@data-slot="task-section-label"]');
    await expect(async () => {
      const row = (await heading.boundingBox())!;
      const project = (await identity.boundingBox())!;
      const checkbox = (await heading.getByRole("button").first().boundingBox())!;
      const title = (await label.boundingBox())!;
      const middle = (box: typeof row) => box.y + box.height / 2;
      expect(Math.abs(row.y - (await transcript.boundingBox())!.y)).toBeLessThanOrEqual(1);
      expect(Math.abs(middle(project) - middle(checkbox))).toBeLessThanOrEqual(1);
      expect(project.x + project.width).toBeLessThanOrEqual(checkbox.x);
      expect(checkbox.x + checkbox.width).toBeLessThanOrEqual(title.x);
    }).toPass({ timeout: 15_000 });
    if (state === "focused") {
      await label.click();
      await expect(page.getByRole("button", { name: "All messages", exact: true })).toBeVisible();
      await expect(identity).toHaveCount(1);
      await expect(page.locator('[data-slot="chat-header"]')).toHaveCount(0);
    }
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator('[data-slot="session-pane"]'),
};

const adjacentTaskHeadings: VisualCaptureScenario = {
  name: "project-chat-adjacent-task-headings",
  description: "Adjacent collapsed transcript to-dos followed by a message outside any to-do",
  states: ["default"],
  async seed(paths, theme) {
    await projectChatTodos.seed(paths, theme);
    const file = join(paths.cakeHome, "state", "application.json");
    const application = JSON.parse(await readFile(file, "utf8"));
    const items = application.data.projects[0].todos.items.slice(0, 2);
    items[0].title = "Normalize default-branch worktree labels";
    items[1].title = "Investigate standalone “send it” dictation command failing";
    application.data.projects[0].todos.items = items;
    await writeFile(file, JSON.stringify(application));
    const hash = createHash("sha256").update(paths.project).digest("hex");
    await seedPermanentChat(
      paths.cakeHome,
      dialogue(
        [
          "Normalize the default-branch worktree labels.",
          "I’ll check the worktree label presentation.",
          "Investigate the standalone send it command.",
          "I’ll check how standalone dictation commands are handled.",
          "Thanks. What does ⌘K open?",
          "The command menu.",
        ],
        [items[0].id, items[1].id, null],
      ),
      { project: paths.project },
    );
  },
  async prepare(page) {
    await assistantMarkdownCode.prepare(page, "default");
    await page
      .getByRole("button", { name: /^Open Project Chat for / })
      .first()
      .click();
    const transcript = page.locator(".transcript").last();
    await expect(page.getByRole("combobox", { name: "Message Project Chat" })).toBeVisible();
    // The last message belongs to an open topic, whose section stays expanded.
    const disclosures = transcript.locator(
      '[data-slot="task-section-header"] [data-slot="task-section-disclosure"]',
    );
    await expect(disclosures).toHaveCount(2);
    for (const disclosure of await disclosures.all()) {
      await disclosure.click();
      await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    }
    await transcript.evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator('[data-slot="side-chat-layout"]'),
};

const pdfTaskSwitch: VisualCaptureScenario = {
  name: "project-chat-pdf-task-switch",
  description: "PDF resize follow-ups stay grouped; broader session management ends the group",
  states: ["default"],
  async seed(paths, theme) {
    await projectChatTodos.seed(paths, theme);
    const file = join(paths.cakeHome, "state", "application.json");
    const application = JSON.parse(await readFile(file, "utf8"));
    const todo = application.data.projects[0].todos.items[0];
    todo.title = "Fix PDF auto-fit behavior";
    todo.status = "Open";
    todo.associations = [];
    application.data.projects[0].todos.items = [todo];
    await writeFile(file, JSON.stringify(application));
    const hash = createHash("sha256").update(paths.project).digest("hex");
    await seedPermanentChat(
      paths.cakeHome,
      dialogue(
        [
          "it doesn't resize when it should, like window resize",
          "Auto-fit should recalculate whenever the window or reader area changes size—both shrinking and growing, while preserving manual zoom.",
          "yes, check that too",
          "I’ll include reader-area resizing in the same PDF fix.",
          "merge and resolve and sessions as they finish",
          "I’ll review completed sessions across the project. That is separate from the PDF resize fix.",
        ],
        [todo.id, todo.id, null],
      ),
      { project: paths.project },
    );
  },
  async prepare(page) {
    await assistantMarkdownCode.prepare(page, "default");
    await page
      .getByRole("button", { name: /^Open Project Chat for / })
      .first()
      .click();
    const transcript = page.locator(".transcript").last();
    await expect(
      transcript.getByRole("button", {
        name: "Focus to-do: Fix PDF auto-fit behavior",
        exact: true,
      }),
    ).toHaveCount(1);
    const followup = transcript
      .getByText("yes, check that too", { exact: true })
      .locator('xpath=ancestor::*[@data-slot="transcript-item"]');
    await expect(followup).toHaveAttribute("data-task-todo-id", /.+/);
    const switchRow = transcript
      .getByText("merge and resolve and sessions as they finish", { exact: true })
      .locator('xpath=ancestor::*[@data-slot="transcript-item"]');
    await expect(switchRow).not.toHaveAttribute("data-task-todo-id");
    await expect(
      transcript.getByText(
        "I’ll review completed sessions across the project. That is separate from the PDF resize fix.",
        { exact: true },
      ),
    ).toBeVisible();
    await transcript.evaluate((element) => {
      element.scrollTop = 0;
    });
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator('[data-slot="side-chat-layout"]'),
};

const cakeChatScenario: VisualCaptureScenario = {
  name: "cake-chat",
  description:
    "Permanent coordinator with original history, context settings and Pi context browsing",
  states: [
    "default",
    "settings",
    "inspector",
    "project",
    "project-terminal",
    "project-hover",
    "browser",
  ],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    await seedPermanentChat(
      paths.cakeHome,
      dialogue([
        "I prefer coding tasks to run in their own worktrees.",
        "I'll coordinate the work here and use independent Project Sessions for implementation.",
        "Will I still see my original conversation history?",
        "Yes. Your original messages and replies remain visible here. Topics help the model find relevant originals after the active context resets.",
      ]),
      { home: paths.home },
    );
  },
  async prepare(page, state) {
    await assistantMarkdownCode.prepare(page, "default");
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    await leaveRail(page);
    await expect(page.getByRole("navigation", { name: "Conversation identity" })).toContainText(
      "Cake Chat",
    );
    await expect(
      page.getByText("Will I still see my original conversation history?", { exact: true }),
    ).toBeVisible();
    if (state === "inspector") {
      await page.getByRole("button", { name: "Browse context", exact: true }).click();
      const context = page.getByRole("dialog", { name: "Context", exact: true });
      await expect(context).toContainText("This chat has no session yet.");
    }
    if (state.startsWith("project")) {
      await page
        .getByRole("button", { name: /^Open Project Chat for / })
        .first()
        .click();
      await expect(page.getByRole("combobox", { name: "Message Project Chat" })).toBeVisible();
      await page.getByRole("combobox", { name: "Message Project Chat" }).click();
    }
    if (state === "project-terminal") {
      await page.getByRole("button", { name: "Terminal", exact: true }).click();
      const terminal = page.locator('section[aria-label="Terminal"]');
      await expect(terminal).toHaveAttribute("aria-hidden", "false");
      await terminal.locator(".xterm-screen:visible").click();
      await page.keyboard.type("pwd");
      await page.keyboard.press("Enter");
      await expect(terminal.locator(".xterm-rows:visible")).toContainText("/project");
    }
    if (state === "browser") {
      await page.getByRole("button", { name: "Browser", exact: true }).click();
      await expect(page.getByRole("textbox", { name: "Browser address" })).toBeVisible();
      await expect(
        page.getByText("Will I still see my original conversation history?", { exact: true }),
      ).toBeVisible();
    }
    if (state === "settings") {
      await page.getByRole("button", { name: "Settings", exact: true }).click();
      await page
        .getByLabel("Settings sections")
        .getByRole("button", { name: /^Cake Chat\b/ })
        .click();
      await expect(
        page.getByRole("combobox", { name: "Cake Chat active context limit", exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("alert")).toHaveCount(0);
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    if (state === "project-hover")
      await page
        .getByRole("button", { name: /^Open Project Chat for / })
        .first()
        .hover();
    else await page.mouse.move(1, 1);
  },
  region: (page) => page.locator("body"),
};

/** Every top-bar surface whose controls must share the native traffic lights' centerline. */
const titleBarAlignmentScenario: VisualCaptureScenario = {
  name: "title-bar-alignment",
  description:
    "Project, Browser Mode, VS Code and top terminal title bars, with and without the project sidebar; use --capture native for traffic lights",
  states: [
    "project",
    "project-hover-focus",
    "project-collapsed",
    "browser",
    "browser-collapsed",
    "vscode",
    "vscode-collapsed",
    "terminal",
  ],
  seed: (paths, theme) => cakeChatScenario.seed(paths, theme),
  async prepare(page, state, application) {
    await cakeChatScenario.prepare(page, "project", application);
    if (state.startsWith("browser")) {
      await page.getByRole("button", { name: "Browser", exact: true }).click();
      await expect(page.getByRole("textbox", { name: "Browser address" })).toBeVisible();
    }
    if (state.startsWith("vscode")) {
      if (!application) throw new Error("The VS Code title bar state requires Electron");
      await page.getByRole("button", { name: "VS Code", exact: true }).click();
      await page.getByRole("region", { name: "VS Code workspace" }).waitFor({ state: "visible" });
      await expect
        .poll(
          () =>
            application.evaluate(async ({ webContents }) => {
              for (const contents of webContents.getAllWebContents()) {
                if (!contents.getURL().startsWith("http://127.0.0.1:")) continue;
                if (
                  await contents.executeJavaScript(
                    'Boolean(document.querySelector(".part.titlebar"))',
                  )
                )
                  return true;
              }
              return false;
            }),
          { timeout: 30_000 },
        )
        .toBe(true);
    }
    if (state.startsWith("vscode"))
      await page.waitForFunction(() => document.documentElement.dataset.titleBar === "vscode");
    if (state === "terminal") {
      await page.getByRole("button", { name: "Terminal", exact: true }).click();
      await expect(page.locator('section[aria-label="Terminal"]')).toHaveAttribute(
        "aria-hidden",
        "false",
      );
    }
    if (state.endsWith("-collapsed"))
      await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(700, 600);
    // Let layout-driven native view bounds and traffic-light positions settle.
    await page.waitForTimeout(500);
    if (state !== "terminal") {
      const geometry = await page
        .locator('[data-slot="workspace-native-header"]')
        .evaluate((header) => {
          const box = header.getBoundingClientRect();
          const titleBarHeight = Number.parseFloat(
            getComputedStyle(document.documentElement).getPropertyValue("--title-bar-height"),
          );
          const actions = document.querySelector(
            '[data-slot="chat-actions"], [data-slot="workspace-actions"]',
          )!;
          const row = actions
            .closest('[data-slot="chat-header"], [data-slot="workspace-header"]')!
            .getBoundingClientRect();
          const toggle = document.querySelector('[data-slot="shell-workspace-toggle"]')!;
          const modes = header
            .querySelector('[data-slot="workspace-mode"]')!
            .getBoundingClientRect();
          const navigator = document.querySelector('[data-slot="workspace-navigator"] > header');
          return {
            titleBarHeight,
            headerHeight: box.height,
            border: getComputedStyle(header).borderBottomWidth,
            modesSeparate: modes.right <= toggle.getBoundingClientRect().left,
            actionsBelowTitleBar: row.top >= box.bottom,
            modesCenter: modes.x + modes.width / 2,
            // Only a navigator header sharing the title row must share its bottom rule.
            navigatorBottom:
              navigator && navigator.getBoundingClientRect().top < box.bottom
                ? navigator.getBoundingClientRect().bottom
                : undefined,
            headerBottom: box.bottom,
            modeTray: (() => {
              const group = header.querySelector('[aria-label="Conversation workspace"]')!;
              const bounds = group.getBoundingClientRect();
              const buttons = [...group.querySelectorAll("button")].map((button) =>
                button.getBoundingClientRect(),
              );
              return {
                height: bounds.height,
                bottom: bounds.bottom,
                heights: buttons.map((button) => button.height),
                gaps: buttons.slice(1).map((b, index) => b.left - buttons[index]!.right),
              };
            })(),
            sessionTools: (() => {
              const group = actions.querySelector('[data-slot="session-tools"]')!;
              const buttons = [...group.querySelectorAll("button")];
              const bounds = buttons.map((button) => button.getBoundingClientRect());
              return {
                names: buttons.map((button) => button.getAttribute("aria-label")),
                gaps: bounds.slice(1).map((b, index) => b.left - bounds[index]!.right),
                height: group.getBoundingClientRect().height,
              };
            })(),
            windowCenter: window.innerWidth / 2,
            // Every title-bar control shares one hit-target size and centerline.
            controls: [
              ...document.querySelectorAll('[data-slot="shell-workspace-controls"] button'),
            ].map((button) => {
              const b = button.getBoundingClientRect();
              return {
                name: button.getAttribute("aria-label"),
                x: b.x,
                width: b.width,
                height: b.height,
                center: b.y + b.height / 2,
              };
            }),
            buttonsContained: [...actions.querySelectorAll("button")].every((button) => {
              const b = button.getBoundingClientRect();
              return b.top >= row.top && b.bottom <= row.bottom;
            }),
          };
        });
      expect(geometry.headerHeight).toBe(geometry.titleBarHeight + 1);
      expect(geometry.border).toBe("1px");
      expect(geometry.modesSeparate).toBe(true);
      expect(geometry.actionsBelowTitleBar).toBe(true);
      expect(geometry.buttonsContained).toBe(true);
      expect(geometry.modeTray.height).toBe(28);
      expect(geometry.headerBottom - geometry.modeTray.bottom).toBe(4);
      expect(geometry.modeTray.heights).toEqual([24, 24, 24]);
      expect(geometry.modeTray.gaps).toEqual([2, 2]);
      expect(geometry.sessionTools.height).toBe(28);
      expect(geometry.sessionTools.names).toEqual(["Terminal", "Side chats"]);
      expect(geometry.sessionTools.gaps).toEqual([2]);
      expect(Math.abs(geometry.modesCenter - geometry.windowCenter)).toBeLessThanOrEqual(1);
      for (const control of geometry.controls) {
        expect(control.width, control.name ?? "").toBe(28);
        expect(control.height, control.name ?? "").toBe(28);
        expect(control.center, control.name ?? "").toBe(geometry.titleBarHeight / 2);
      }
      if (geometry.navigatorBottom !== undefined)
        expect(geometry.navigatorBottom).toBe(geometry.headerBottom);
      let nativeCenter: number | undefined;
      if (application && process.platform === "darwin") {
        nativeCenter = await application.evaluate(({ BrowserWindow }) => {
          const lights = BrowserWindow.getAllWindows()[0]!.getWindowButtonPosition();
          if (!lights) throw new Error("Native traffic-light position is unavailable");
          return lights.y + 7;
        });
        expect(nativeCenter).toBe(geometry.titleBarHeight / 2);
      }
      await expect(page.locator('[data-slot="window-controls-drag-region"]')).toHaveCSS(
        "-webkit-app-region",
        "drag",
      );
      console.log("TITLE_BAR_GEOMETRY", JSON.stringify({ ...geometry, nativeCenter }));
    }
    if (state === "project-hover-focus") {
      const modes = page.getByRole("group", { name: "Conversation workspace" });
      const main = modes.getByRole("button", { name: "Main", exact: true });
      const editor = modes.getByRole("button", { name: "VS Code", exact: true });
      const tools = page.getByRole("group", { name: "Session tools" });
      const options = tools.getByRole("button", { name: "Side chats" });
      await expect(main).toHaveAttribute("aria-pressed", "true");
      // Plain Tab returns to the composer; reverse-tab stays in the toolbar.
      await modes.getByRole("button", { name: "Browser", exact: true }).press("Shift+Tab");
      await expect(editor).toBeFocused();
      await expect(editor).toHaveCSS("box-shadow", /0px 0px 0px 3px/);
      const restingBackground = await options.evaluate(
        (button) => getComputedStyle(button).backgroundColor,
      );
      await options.hover();
      await expect(options).not.toHaveCSS("background-color", restingBackground);
    }
  },
  region: (page) => page.locator("body"),
};

/** The chat header's Side chats list, with and without open side chats. */
const chatHeaderSideChatsScenario: VisualCaptureScenario = {
  name: "chat-header-side-chats",
  description:
    "The Side chats list in the chat's header: empty Project Chat, and Cake Chat with one side chat; both offer New side chat",
  states: ["empty", "items"],
  seed: (paths, theme) => sideChatActions.seed(paths, theme),
  async prepare(page, state) {
    await page
      .getByRole("button", {
        name: state === "empty" ? "Open Project Chat for visual-capture-project" : "Open Cake Chat",
        exact: true,
      })
      .click();
    const header = page.locator('[data-slot="chat-header"]');
    const trigger = header.getByRole("button", {
      name: state === "empty" ? "Side chats" : "Side chats, 1 open",
      exact: true,
    });
    await expect(trigger).toBeVisible({ timeout: 20_000 });
    await trigger.click();
    const menu = page.getByRole("dialog", { name: "Open side chats" });
    await expect(menu.getByRole("button", { name: "New side chat", exact: true })).toBeVisible();
    if (state === "empty")
      await expect(
        menu.getByRole("region", { name: "Side chats" }).getByRole("button"),
      ).toHaveCount(1);
    else await expect(menu.getByRole("button", { name: "Quick greeting" })).toBeVisible();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(700, 600);
  },
  region: (page) => page.locator("body"),
};

const cakeChatConversationScenario: VisualCaptureScenario = {
  name: "cake-chat-conversation",
  description:
    "Cake Chat voice mode with a spoken turn's response-mode pill, live draft and send countdown",
  states: ["default", "entry", "preparing", "cancelled"],
  environment: conversationCountdownScenario.environment,
  async seed(paths, theme) {
    await conversationCountdownScenario.seed(paths, theme);
    await seedPermanentChat(paths.cakeHome, [
      asked(addResponseModeReminder("What's running right now?", "voice"), 0),
      replied(
        "Two sessions are running. The release notes draft is waiting on your review, and the test fix is still going.",
        1,
      ),
    ]);
  },
  async prepare(page, state, application) {
    if (!application) throw new Error("Cake Chat conversation requires Electron");
    await conversationEntryScenario.prepare(page, "default", application);
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    await leaveRail(page);
    await expect(page.getByRole("navigation", { name: "Conversation identity" })).toContainText(
      "Cake Chat",
    );
    await expect(page.getByText("What's running right now?", { exact: true })).toBeVisible();
    if (state === "entry") {
      await page.waitForFunction(() => document.fonts.status === "loaded");
      await page.mouse.move(1, 1);
      return;
    }
    await speakVisualPhrase(page, application, state, "Message Cake Chat");
  },
  region: (page) => page.locator("body"),
};

const cakeChatOverlayScenario: VisualCaptureScenario = {
  name: "cake-chat-overlay",
  description:
    "Full-width native drop-down with centered conversation, focused composer and title session switcher",
  states: ["default", "reopen", "destination"],
  seed: cakeChatScenario.seed,
  async prepare(page, state, application) {
    if (!application) throw new Error("Cake Chat overlay requires Electron");
    await cakeChatScenario.prepare(page, "default");
    // Synthetic work area makes display sizes deterministic without changing the desktop.
    await application.evaluate(({ BrowserWindow, screen }) => {
      const [width, height] = BrowserWindow.getAllWindows()[0]!.getContentSize();
      const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
      screen.getDisplayNearestPoint = () => ({
        ...display,
        workArea: { x: 0, y: 25, width: width!, height: height! },
      });
    });
    const toggle = () =>
      application.evaluate(({ Menu }) => {
        const item = Menu.getApplicationMenu()!
          .items.flatMap((entry) => entry.submenu?.items ?? [])
          .find((entry) => entry.label === "Drop-down Cake Chat")!;
        Reflect.apply(item.click, item, [item, undefined, { triggeredByAccelerator: false }]);
      });
    const opened = application.waitForEvent("window");
    await toggle();
    const overlay = await opened;
    const input = overlay.getByRole("combobox", { name: "Message Cake Chat" });
    await expect(input).toBeFocused({ timeout: 20_000 });
    await expect(
      overlay.getByText("Will I still see my original conversation history?", { exact: true }),
    ).toBeVisible();
    if (state === "reopen") {
      await input.pressSequentially(
        "Keep the conversation centered while the window spans the screen.",
      );
      await toggle();
      await toggle();
      await expect(input).toBeFocused();
    }
    await overlay.waitForFunction(() => document.fonts.status === "loaded");
    await overlay.mouse.move(1, 1);
    if (state === "destination") {
      await overlay.getByRole("button", { name: "Chat destination", exact: true }).click();
      await expect(overlay.getByRole("dialog", { name: "Chat destination" })).toBeVisible();
      // The first region capture after opening the popover can precede the native overlay's paint.
      await overlay.screenshot();
    }
  },
  region(page) {
    const overlay = page
      .context()
      .pages()
      .find((candidate) => new URL(candidate.url()).searchParams.has("cakeChatOverlay"));
    if (!overlay) throw new Error("Cake Chat overlay is missing");
    return overlay.locator('[data-slot="cake-chat-overlay"]');
  },
};

const subagentReportsScenario: VisualCaptureScenario = {
  name: "subagent-reports",
  description:
    "Cake Chat failed start and attributed safe Markdown research report from durable originals",
  states: [
    "failed-start",
    "collapsed-report",
    "completed-report",
    "assignment-details",
    "failed-report",
    "aborted-report",
    "side-chat",
  ],
  async seed(paths, theme) {
    await cakeChatScenario.seed(paths, theme);
    await seedPermanentChat(paths.cakeHome, [
      ...toolCalled(
        "failed-start-call",
        "cake",
        {
          command: "subagents.start",
          input: { projectPath: "/missing-project", task: "Inspect a missing project" },
        },
        "That project is not registered. Select an exact project root from app.state.",
        4,
        { isError: true },
      ),
      // A worker started on the incident's inherited configuration: long provider
      // name, extra-high reasoning and Fast mode.
      ...toolCalled(
        "worker-start-call",
        "cake",
        { command: "subagents.start", input: { task: "Build the paper explainer site" } },
        JSON.stringify({
          continuation: "resume",
          handleId: "10000000-0000-4000-8000-000000000005",
          task: "Build the paper explainer site",
          status: "queued",
          fastMode: true,
          resolvedModel: {
            requested: "current",
            source: "current",
            provider: "anthropic-250k-prefer-using-this-one",
            modelId: "claude-opus-5-5",
            thinkingLevel: "xhigh",
            fallbacks: [],
          },
        }),
        5,
      ),
      ...(
        [
          ["complete", investigatorOrigin.handleId, investigatorMarkdown],
          [
            "error",
            "10000000-0000-4000-8000-000000000003",
            "Permission denied reading the requested transcript. No findings could be verified.",
          ],
          [
            "aborted",
            "10000000-0000-4000-8000-000000000004",
            "Investigation cancelled. Partial findings: the session reported passing checks; publication status was not verified.",
          ],
        ] as const
      ).map(([status, handleId, findings]) =>
        reported(
          `Background subagent ${status}: ${investigatorOrigin.task.slice(0, 500)}\n\n${findings}`,
          6,
          { ...investigatorOrigin, handleId, status },
        ),
      ),
    ]);
  },
  async prepare(page, state) {
    await assistantMarkdownCode.prepare(page, "default");
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    await leaveRail(page);
    await expect(page.getByRole("navigation", { name: "Conversation identity" })).toContainText(
      "Cake Chat",
    );
    const heading =
      state === "failed-report"
        ? "Subagent failed"
        : state === "aborted-report"
          ? "Subagent aborted"
          : "Subagent complete";
    await openBackgroundWork(page);
    const report = page.getByRole("article", { name: heading, exact: true });
    const disclosure = report.getByRole("button", {
      name: "Planner workflow update",
      exact: true,
    });
    await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await expect(report.locator('[data-slot="message-content"]')).toHaveCount(0);
    await expect(report.getByRole("link", { name: "Open source", exact: true })).toBeVisible();
    if (state === "collapsed-report") {
      await report.scrollIntoViewIfNeeded();
      // Release the navigation rail's focus/hover without opening the card.
      await disclosure.focus();
      await disclosure.blur();
      await page.waitForFunction(() => document.fonts.status === "loaded");
      await page.mouse.move(1, 1);
      return;
    }
    await disclosure.click();
    await expect(disclosure).toHaveAttribute("aria-expanded", "true");
    const assignment = report.getByRole("button", { name: "Assignment details" });
    await expect(assignment).toHaveAttribute("aria-expanded", "false");
    await assignment.focus();
    await assignment.press("Enter");
    await expect(assignment).toHaveAttribute("aria-expanded", "true");
    await expect(report.getByText(investigatorOrigin.task, { exact: true })).toBeVisible();
    if (state !== "assignment-details") {
      await assignment.press("Space");
      await expect(assignment).toHaveAttribute("aria-expanded", "false");
      await expect(report.getByText(investigatorOrigin.task, { exact: true })).toBeHidden();
      await assignment.blur();
    }
    if (state === "failed-start" || state === "side-chat") await closeBackgroundWork(page);
    if (state === "failed-start") {
      const log = page.locator('[data-slot="activity-group"]').last();
      await log.locator(":scope > summary").click();
      await expect(log).toContainText("failed to start");
      // The same work log can hold a start that succeeded.
      const failed = log.locator('[data-slot="subagent-call"][data-status="failed-to-start"]');
      await expect(failed).toHaveCount(1);
      await expect(failed.getByRole("button", { name: "Open subagent chat" })).toHaveCount(0);
      await log.scrollIntoViewIfNeeded();
    } else if (state === "side-chat") {
      const open = page.getByRole("button", { name: "Open subagent chat" }).last();
      if (!(await open.isVisible()))
        await page.locator('[data-slot="activity-group"] > summary').last().click();
      await open.click();
      // A subagent takes the conversation pane; this report's worker has no saved chat.
      const worker = page.locator('[data-slot="focused-secondary-conversation"]');
      await expect(worker).toHaveAccessibleName("Subagent");
      await expect(worker).toContainText("The full subagent conversation is unavailable");
    } else await report.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page, state) =>
    state === "failed-start" || state === "side-chat"
      ? page.locator("body")
      : page.getByRole("article", {
          name:
            state === "failed-report"
              ? "Subagent failed"
              : state === "aborted-report"
                ? "Subagent aborted"
                : "Subagent complete",
          exact: true,
        }),
};

/** The Electron comparison writes a real Settings capture here before opening Project Chat. */
export async function seedBlindersComparison(paths: ScenarioFixturePaths) {
  await assistantMarkdownCode.seed(paths, "light");
  const chat = join(paths.cakeHome, "pi", "project-chats", sha256(paths.project));
  const scratch = join(chat, "scratch", "captures");
  await mkdir(scratch, { recursive: true });
  await seedPermanentChat(
    paths.cakeHome,
    dialogue([
      "Can you show me the light-theme settings?",
      [
        "Here’s the Appearance panel in light mode.",
        "",
        "![Appearance settings in light mode](captures/appearance-light.png)",
        "",
        "![Second copy of the Appearance settings](captures/appearance-light.png)",
      ].join("\n"),
    ]),
    { project: paths.project },
  );
  return join(scratch, "appearance-light.png");
}

// Agents save screenshots in their scratch directory and link them relatively.
const relativeChatImagesScenario: VisualCaptureScenario = {
  name: "relative-chat-images",
  description:
    "Standalone and inline Project Chat images, their context menu/fullscreen caption, and a missing image naming the paths tried",
  states: ["default", "menu", "fullscreen"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const chat = join(
      paths.cakeHome,
      "pi",
      "project-chats",
      createHash("sha256").update(paths.project).digest("hex"),
    );
    await mkdir(join(chat, "scratch", "pgj"), { recursive: true });
    await writeFile(
      join(chat, "scratch", "pgj", "top-light.png"),
      await readFile(resolve("src/assets/cake.png")),
    );
    await seedPermanentChat(
      paths.cakeHome,
      dialogue([
        "Show me the light-theme capture.",
        [
          "Saved it in my scratch directory:",
          "",
          "![Top bar, light theme](pgj/top-light.png)",
          "",
          "Before ![Inline capture](pgj/top-light.png) after.",
          "",
          "This one was never written:",
          "",
          "![Missing capture](pgj/missing.png)",
        ].join("\n"),
      ]),
      { project: paths.project },
    );
  },
  async prepare(page, state) {
    const nestingWarnings: string[] = [];
    page.on("console", (message) => {
      if (/In HTML|cannot (be a descendant|contain a nested)|hydration error/i.test(message.text()))
        nestingWarnings.push(message.text());
    });
    await page
      .getByRole("button", { name: /^Open Project Chat for / })
      .first()
      .click();
    const transcript = page.locator(".transcript").last();
    await expect(transcript.getByRole("img", { name: "Top bar, light theme" })).toBeVisible({
      timeout: 20_000,
    });
    await expect(transcript.getByText("Image not available: Missing capture")).toBeVisible();
    const inline = transcript.getByRole("button", { name: "View Inline capture enlarged" });
    await expect(inline).toBeVisible();
    for (const name of ["Top bar, light theme", "Inline capture"]) {
      const image = transcript.getByRole("img", { name, exact: true });
      await expect
        .poll(() => image.evaluate((element: HTMLImageElement) => element.naturalWidth))
        .toBeGreaterThan(0);
      const markup = await image.evaluate((element) => {
        const paragraph = element.closest("p");
        const ancestors: string[] = [];
        for (let parent = element.parentElement; parent; parent = parent.parentElement)
          ancestors.push(parent.tagName);
        return {
          ancestors,
          paragraph: paragraph?.tagName ?? null,
          invalid: paragraph?.querySelector("div, figure, figcaption, p")?.tagName ?? null,
        };
      });
      expect(markup.paragraph, JSON.stringify(markup)).toBe("P");
      expect(markup.invalid, JSON.stringify(markup)).toBeNull();
    }
    await inline.click({ button: "right" });
    await expect(page.getByRole("menu", { name: "Image actions" })).toBeVisible();
    await page.keyboard.press("Escape");
    await inline.focus();
    await page.keyboard.press("Shift+F10");
    await expect(page.getByRole("menu", { name: "Image actions" })).toBeVisible();
    if (state !== "menu") await page.keyboard.press("Escape");
    if (state === "fullscreen") {
      await inline.press("Enter");
      const fullscreen = page.getByRole("dialog", { name: "Inline capture", exact: true });
      await expect(fullscreen).toBeVisible();
      await expect(fullscreen.locator("figure > figcaption")).toHaveText("pgj/top-light.png");
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
    expect(nestingWarnings).toEqual([]);
  },
  region: (page, state) =>
    state === "fullscreen"
      ? page.getByRole("dialog", { name: "Inline capture", exact: true })
      : page.locator(".transcript").last(),
};

const resultTodoActionsScenario: VisualCaptureScenario = {
  name: "result-todo-actions",
  description: "Two named to-dos with individual footer links and no completion controls",
  states: ["open", "done", "collapsed", "narrow"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const hash = createHash("sha256").update(paths.project).digest("hex");
    const text = encodeCrossSessionMessage(
      "The build checks passed. Review the findings and verify publication independently.",
      {
        version: 1,
        messageId: "4c5d6e7f-8a9b-4c0d-9e1f-2a3b4c5d6e7f",
        threadId: "8358c2b7-bd3c-42ee-9fec-fcb726b66c18",
        sequence: 1,
        expectsResponse: false,
        sender: {
          sessionId: resultTodoSessionId,
          title: "Build verification",
          kind: "project-session",
        },
      },
    );
    await seedPermanentChat(paths.cakeHome, dialogue([text]), { project: paths.project });
    // Completing a to-do resolves its linked session, so that session has to exist.
    const sessions = workspaceSessionDirectory(
      paths.project,
      join(paths.cakeHome, "pi", "sessions"),
    );
    await writeFile(
      join(sessions, `1970-01-01T00-00-00-000Z_${resultTodoSessionId}.jsonl`),
      `${JSON.stringify({ type: "session", version: 3, id: resultTodoSessionId, timestamp: new Date(0).toISOString(), cwd: paths.project })}\n`,
    );
    const file = join(paths.cakeHome, "state", "application.json");
    const state = JSON.parse(await readFile(file, "utf8"));
    state.version = 9;
    state.data.projects[0].todos = {
      selectedId: null,
      sequence: 0,
      deliveryToken: null,
      pending: [],
      items: ["Review the findings", "Verify publication"].map((title, index) => ({
        id: `00000000-0000-4000-8000-${String(index + 31).padStart(12, "0")}`,
        title,
        description: title,
        status: "Awaiting review",
        state: "open",
        revision: 0,
        associations: [
          { kind: "session", sessionId: resultTodoSessionId, title: "Build verification" },
        ],
      })),
    };
    await writeFile(file, JSON.stringify(state));
  },
  async prepare(page, state) {
    await page
      .getByRole("button", { name: /^Open Project Chat for / })
      .first()
      .click();
    const report = (await openBackgroundWork(page)).locator('[data-slot="session-message"]');
    await expect(report).toBeVisible({ timeout: 20_000 });
    await report.locator('[data-slot="response-disclosure"]').click();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    const entries = report.locator('[data-slot="result-todo-entry"]');
    await expect(entries).toHaveCount(2);
    if (state === "narrow") {
      await report.locator('[data-slot="result-todo-done"]').evaluate((group) => {
        group.style.flex = "0 1 200px";
      });
    }
    for (const title of ["Review the findings", "Verify publication"]) {
      const action = report.getByRole("button", {
        name: `View linked to-do: ${title}`,
        exact: true,
      });
      await expect(action).toBeVisible();
      const geometry = await action.evaluate((button) => {
        const label = button.previousElementSibling!;
        const title = label.getBoundingClientRect();
        const action = button.getBoundingClientRect();
        const entry = button.parentElement!;
        return {
          titleRight: title.right,
          titleHeight: title.height,
          lineHeight: Number.parseFloat(getComputedStyle(label).lineHeight),
          actionLeft: action.left,
          actionRight: action.right,
          entryRight: entry.getBoundingClientRect().right,
          overflow: entry.scrollWidth - entry.clientWidth,
          shrink: getComputedStyle(button).flexShrink,
          inFooter: Boolean(button.closest("footer")),
        };
      });
      expect(geometry.inFooter).toBe(true);
      expect(geometry.titleRight).toBeLessThanOrEqual(geometry.actionLeft);
      expect(Math.abs(geometry.actionRight - geometry.entryRight)).toBeLessThanOrEqual(1);
      expect(geometry.overflow).toBeLessThanOrEqual(1);
      expect(geometry.shrink).toBe("0");
      if (state === "narrow") expect(geometry.titleHeight).toBeGreaterThan(geometry.lineHeight);
    }
    await expect(report.getByRole("button", { name: /^(Mark done|Done|Reopen):/ })).toHaveCount(0);
    if (state === "done") {
      const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
      await workspace.getByRole("button", { name: "Review the findings", exact: true }).hover();
      await workspace
        .getByRole("button", { name: "Mark done: Review the findings", exact: true })
        .click();
      // Done resolves the linked session, which completes the other to-do that waits for it.
      for (const title of ["Review the findings", "Verify publication"])
        await expect(entries.filter({ hasText: title })).toContainText("View completed to-do");
    }
    if (state === "collapsed") {
      await report.locator('[data-slot="response-disclosure"]').click();
      await expect(report.locator("footer")).toHaveCount(0);
      await expect(report.getByRole("button", { name: /^View linked to-do:/ })).toHaveCount(0);
    }
    await report.scrollIntoViewIfNeeded();
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator('[data-slot="session-message"]'),
};

const widgetSentMessageScenario: VisualCaptureScenario = {
  name: "widget-sent-message",
  description:
    "A widget's Project Chat request (Delta PRs Fix) with its single Open source action on hover",
  states: ["default", "hover"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const text =
      "Sergey clicked Fix in the Delta PRs widget. Treat this as his request: please fix this PR in visual-capture-project.\n\n- #2500003 PR maintainer: skip unchanged PRs\n  https://delta.example.com/shop/world/pull/2500003\n  Binks comments: 1 unresolved review thread\n\nThe widget posted nothing to Delta.";
    await seedPermanentChat(
      paths.cakeHome,
      [
        // Sent exactly as an artifact's chat.prompt: an AgentUpdate whose source is the widget.
        {
          ...asked(text, 0),
          origin: {
            _tag: "AgentUpdate",
            update: {
              id: "090a3fd9-501b-48ea-b785-2a148d686553",
              text,
              source: {
                title: "Artifact delta-pr-tracker",
                href: "cake://artifact/delta-pr-tracker",
              },
            },
          },
        },
        replied("I started a Project Session to address the review thread on #2500003.", 1),
      ],
      { project: paths.project },
    );
  },
  async prepare(page, state) {
    await page
      .getByRole("button", { name: /^Open Project Chat for / })
      .first()
      .click();
    const card = page.locator('[data-slot="session-message"]');
    await expect(card).toBeVisible({ timeout: 20_000 });
    await expect(card.getByText("The widget posted nothing to Delta.")).toBeVisible();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
    if (state === "hover") await card.locator('[data-slot="session-message-card"]').hover();
  },
  region: (page) => page.locator(".transcript").last(),
};

const widgetMarkdownMessage: VisualCaptureScenario = {
  ...assistantMarkdownCode,
  name: "widget-markdown-message",
  description: "A Markdown message that the user sent from a widget, with numbered footnotes",
  states: ["default", "footnote"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const widget = {
      lineageId: ArtifactLineageId.make("architecture-drawing"),
      revision: 3,
      title: "Learn Anything · Proposed architecture",
    };
    const text = widgetMessageText({
      widget,
      markdown:
        "Move the scheduler[^1] next to the queue[^2], and keep both out of the renderer.\n\n- The retry arrow[^12] is not needed any more.\n\n[^1]: The box “Scheduler”, at the top right.\n[^2]: The box “Queue”, which the workers read.\n[^12]: The dashed arrow from “Worker” back to “Queue”.",
      userImages: [],
    });
    await seedPermanentChat(
      paths.cakeHome,
      [
        {
          ...asked(text, 0),
          origin: {
            _tag: "UserWithReminders",
            text,
            userText: text,
            notices: [],
            widgetMessage: { widget, sessionId: "visual-widget-message", pictures: [] },
          },
        },
        replied("I moved both boxes and removed the arrow.", 1),
      ],
      { project: paths.project },
    );
  },
  async prepare(page, state) {
    await page
      .getByRole("button", { name: /^Open Project Chat for / })
      .first()
      .click();
    const footnote = page.getByRole("button", { name: "Footnote 12", exact: true });
    await expect(footnote).toBeVisible({ timeout: 20_000 });
    await page.waitForFunction(() => document.fonts.status === "loaded");
    if (state === "footnote") {
      await footnote.click();
      await expect(page.getByRole("dialog", { name: "Footnote 12", exact: true })).toBeVisible();
    } else await page.mouse.move(1, 1);
  },
  region: (page) => page.locator(".transcript").last(),
};

const reportHeaderTitle =
  "Read-only research: why would Cake sessions.list take over a minute? User screenshot investigation and findings";
const reportHeaderCases = [
  ["completed", "complete", undefined, reportHeaderTitle, "Completed"],
  ["failed", "error", undefined, reportHeaderTitle, "Failed"],
  ["failed-start", "error", "start", reportHeaderTitle, "Failed to start"],
  ["aborted", "aborted", undefined, "UnbrokenTitle".repeat(12), "Aborted"],
  ["queued", "queued", undefined, reportHeaderTitle, "Queued"],
  ["running", "running", undefined, reportHeaderTitle, "Running"],
] as const;
const expectingReportTitle = "Install the post-mortem skill for every project";

const reportHeadersScenario: VisualCaptureScenario = {
  name: "report-headers",
  description: "Long linked report titles stay contained beside status and fullscreen controls",
  states: [...reportHeaderCases.map(([state]) => state), "collapsed", "collapsed-expecting"],
  async seed(paths, theme) {
    await cakeChatScenario.seed(paths, theme);
    await seedPermanentChat(paths.cakeHome, [
      ...reportHeaderCases.map(([, status, failurePhase, title], index) => {
        const task = `${title}\n\nKeep the full assignment inspectable.`;
        return reported(
          `Background subagent ${status}: ${task}\n\n## Bottom line\n\nThe report remains readable.\n\n${"The detailed findings preserve the evidence and verification for review. ".repeat(75)}`,
          index + 10,
          {
            ...investigatorOrigin,
            handleId: `10000000-0000-4000-8000-${String(index + 10).padStart(12, "0")}`,
            task,
            status,
            ...(failurePhase ? { failurePhase } : {}),
          },
        );
      }),
      {
        message: {
          role: "user" as const,
          timestamp: 20,
          content: encodeCrossSessionMessage(
            formatCrossSessionReportText(
              "expecting-report",
              "blocked",
              `The report remains readable.\n\n${"The installer needs a decision. ".repeat(200)}`,
            ),
            {
              version: 1,
              messageId: "0b6d3c8e-5f0a-4d7e-9a61-2c4b8e1f7a93",
              threadId: "8358c2b7-bd3c-42ee-9fec-fcb726b66c18",
              sequence: 1,
              expectsResponse: true,
              sender: {
                sessionId: "expecting-report",
                title: expectingReportTitle,
                kind: "project-session",
              },
            },
          ),
        },
      },
    ]);
  },
  async prepare(page, state) {
    await assistantMarkdownCode.prepare(page, "default");
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    await leaveRail(page);
    const closed = state.startsWith("collapsed");
    const expecting = state === "collapsed-expecting";
    const [, , , task, status] =
      reportHeaderCases.find(([name]) => name === state) ?? reportHeaderCases[0];
    const badge = expecting ? "Reply expected" : status;
    // Worker display titles are intentionally capped independently of CSS truncation.
    const title = expecting ? expectingReportTitle : subagentTaskTitle(task);
    const card = page
      .locator('[data-slot="session-message"]:not([data-slot="content-transition-outgoing"] *)')
      .filter({
        has: page.getByRole("button", { name: title, exact: true }),
      })
      .filter({ has: page.getByText(badge, { exact: true }) });
    await openBackgroundWork(page);
    const scroller = page.locator(".transcript").last();
    const disclosure = card.locator('[data-slot="response-disclosure"]');
    // A mounted tall card can have its header thousands of pixels outside the
    // viewport. Reveal the actual header with reader input, not DOM presence.
    await scroller.hover({ position: { x: 20, y: 100 } });
    await page.mouse.wheel(0, -20_000);
    await expect
      .poll(
        async () => {
          const geometry = await disclosure.evaluateAll((buttons) => {
            const button = buttons[0];
            const scroller = button?.closest(".transcript");
            if (!button || !scroller) return undefined;
            const rect = button.getBoundingClientRect();
            const viewport = scroller.getBoundingClientRect();
            return {
              top: rect.top,
              bottom: rect.bottom,
              start: viewport.top,
              end: viewport.bottom,
            };
          });
          if (geometry && geometry.top >= geometry.start && geometry.bottom <= geometry.end)
            return true;
          await page.mouse.wheel(0, geometry && geometry.top < geometry.start ? -400 : 400);
          return false;
        },
        { intervals: [50], timeout: 15_000 },
      )
      .toBe(true);
    await expect(disclosure).toHaveAttribute("data-tooltip", title);
    // Incoming subagent reports start collapsed (80b5ff44); the reader opens the others.
    if (!closed) await disclosure.click();
    await expect(disclosure).toHaveAttribute("aria-expanded", String(!closed));
    // Card actions share one action bar (c4afb09e): inline in a collapsed card's row, below an
    // open card, revealed on hover or focus.
    await card.hover();
    await expect(
      card.locator(`a[aria-label="${expecting ? "Open session" : "Open source"}"]`),
    ).toHaveAttribute(
      "href",
      expecting ? "cake://session/expecting-report" : /cake:\/\/subagent\//,
    );
    await expect(card.locator('[data-slot="response-header"] a')).toHaveCount(0);
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await disclosure.focus();
    const geometry = await card
      .locator('[data-slot="response-header"] span.block')
      .evaluate((element) => {
        const row = element.closest('[data-slot="session-message-card"]')!.firstElementChild!;
        const status = row.querySelector('[data-slot="session-message-badges"]')!;
        const bounds = element.getBoundingClientRect();
        const rowBounds = row.getBoundingClientRect();
        const badge = status.getBoundingClientRect();
        const style = getComputedStyle(element);
        const actions = row.querySelector('[data-slot="message-action-toolbar"]');
        return {
          top: bounds.top,
          bottom: bounds.bottom,
          right: bounds.right,
          width: bounds.width,
          naturalWidth: element.scrollWidth,
          actionsWidth: actions?.getBoundingClientRect().width ?? 0,
          rowLeft: rowBounds.left,
          rowTop: rowBounds.top,
          rowBottom: rowBounds.bottom,
          rowRight: rowBounds.right,
          badgeLeft: badge.left,
          badgeTop: badge.top,
          badgeBottom: badge.bottom,
          badgeRight: badge.right,
          height: bounds.height,
          lineHeight: parseFloat(style.lineHeight),
          textOverflow: style.textOverflow,
          clipped: element.scrollWidth > element.clientWidth,
        };
      });
    expect(geometry.top).toBeGreaterThanOrEqual(geometry.rowTop);
    expect(geometry.bottom).toBeLessThanOrEqual(geometry.rowBottom);
    expect(geometry.height).toBeLessThanOrEqual(geometry.lineHeight + 1);
    expect(geometry.right).toBeLessThanOrEqual(geometry.badgeLeft);
    expect(geometry.badgeTop).toBeGreaterThanOrEqual(geometry.rowTop);
    expect(geometry.badgeBottom).toBeLessThanOrEqual(geometry.rowBottom);
    expect(geometry.textOverflow).toBe("ellipsis");
    // The shorter title fits whole in a wide window.
    if (!expecting) expect(geometry.clipped).toBe(true);
    expect(geometry.width).toBeGreaterThan(0);
    expect(geometry.badgeRight).toBeLessThanOrEqual(geometry.rowRight);
    const fullscreen = card.getByRole("button", { name: `View message fullscreen: ${title}` });
    // Beside a closed card's actions, its title needs 40px or its whole width; its chevron,
    // paddings and gaps take 52px.
    const actionsFit =
      geometry.badgeLeft - geometry.rowLeft - geometry.actionsWidth - 52 >=
      Math.min(geometry.naturalWidth, 40);
    if (closed) {
      const labels = () =>
        card
          .locator('[data-slot="message-action-toolbar"]')
          .locator("a, button")
          .evaluateAll((actions) => actions.map((action) => action.getAttribute("aria-label")));
      const closedLabels = await labels();
      expect(closedLabels.length).toBeGreaterThan(1);
      await expect(fullscreen).toBeVisible({ visible: actionsFit });
      expect(geometry.width).toBeGreaterThanOrEqual(39);
      await disclosure.click();
      await expect(disclosure).toHaveAttribute("aria-expanded", "true");
      expect(await labels()).toEqual(closedLabels);
      await expect(fullscreen).toBeVisible();
      if (actionsFit) await disclosure.click();
    }
    const fullscreenBounds = (await fullscreen.boundingBox())!;
    // An open card's actions take 128px; its disclosure and title need 48px, with 12px of gaps.
    if (closed && !actionsFit) {
      // The open card offers them; the open states below check where.
    } else if (closed || geometry.badgeLeft - geometry.rowLeft >= 188) {
      // Between the title and the status badge, within the header row.
      expect(fullscreenBounds.x).toBeGreaterThanOrEqual(geometry.right);
      expect(fullscreenBounds.x + fullscreenBounds.width).toBeLessThanOrEqual(geometry.badgeLeft);
      expect(fullscreenBounds.y).toBeGreaterThanOrEqual(geometry.rowTop - 1);
      expect(fullscreenBounds.y + fullscreenBounds.height).toBeLessThanOrEqual(
        geometry.rowBottom + 1,
      );
    } else {
      // Both cannot fit, so the actions follow the report and the title keeps the row.
      const cardBounds = (await card.locator('[data-slot="session-message-card"]').boundingBox())!;
      const top = (await fullscreen.boundingBox())!.y;
      expect(top).toBeGreaterThanOrEqual(cardBounds.y + cardBounds.height);
    }
    await fullscreen.click();
    const reader = page.getByRole("dialog", { name: title, exact: true });
    await expect(reader).toContainText("The report remains readable.");
    await reader.getByRole("button", { name: `Exit fullscreen ${title}` }).click();
    if (closed && !actionsFit) await disclosure.click();
    await expect(disclosure).toHaveAttribute("aria-expanded", String(!closed));
    if (!closed) {
      await card.getByRole("button", { name: "Assignment details" }).click();
      await expect(
        card.getByText(`${task}\n\nKeep the full assignment inspectable.`, { exact: true }),
      ).toBeVisible();
      await card.getByRole("button", { name: "Assignment details" }).click();
    }
    await card.evaluate((element) =>
      element.scrollIntoView({ block: "center", behavior: "instant" }),
    );
    await disclosure.focus();
    await page.mouse.move(1, 1);
  },
  region: (page, state) => {
    const [, , , , status] =
      reportHeaderCases.find(([name]) => name === state) ?? reportHeaderCases[0];
    const badge = state === "collapsed-expecting" ? "Reply expected" : status;
    return page
      .locator('[data-slot="session-message"]')
      .filter({ has: page.getByText(badge, { exact: true }) });
  },
};

const resultTodoSessionId = "3d4e5f6a-7b8c-4d9e-8f01-2a3b4c5d6e71";
const resultTodoNoticeSessionId = "5f6a7b8c-9d0e-4f1a-8b2c-3d4e5f6a7b82";

function numberedIconButtonsScenario(count: number): VisualCaptureScenario {
  return {
    name:
      count === 35
        ? "numbered-icon-buttons"
        : count === 1000
          ? "numbered-icon-buttons-large"
          : `numbered-icon-buttons-${count}`,
    description: "Compact artifact count bubble in a session's real header",
    states: ["default", "hover", "focus"],
    async seed(paths, theme) {
      await assistantMarkdownCode.seed(paths, theme);
      for (let index = 0; index < count; index++) {
        await seedArtifact(
          paths,
          {
            protocol: "cake.artifact/v1",
            id: `numbered-button-report-${index}`,
            sessionId: "visual-assistant-markdown-code",
            revision: 1,
            kind: "markdown",
            title: `Report ${index + 1}`,
            payload: { markdown: "Numbered toolbar fixture" },
            fallback: { markdown: "Numbered toolbar fixture" },
          },
          new Date(0).toISOString(),
        );
      }
    },
    async prepare(page, state) {
      await assistantMarkdownCode.prepare(page, "default");
      const header = page.locator('[data-slot="chat-header"]');
      const artifact = header.getByRole("button", { name: `${count} artifacts`, exact: true });
      const chats = header.getByRole("button", { name: "Side chats", exact: true });
      await expect(artifact).toBeVisible({ timeout: 20_000 });
      if (count > 0)
        await expect(
          artifact.getByText(count > 99 ? "99+" : String(count), { exact: true }),
        ).toBeVisible();
      else await expect(artifact.locator('[data-slot="count-badge"]')).toHaveCount(0);
      await expect(chats).toBeVisible();
      // Check actual CSS and geometry, not only the intended utility strings.
      for (const trigger of count > 0 ? [artifact] : []) {
        const geometry = await trigger.evaluate((button) => {
          const badge = button.querySelector('[data-slot="count-badge"]')!;
          const b = badge.getBoundingClientRect();
          const t = button.getBoundingClientRect();
          const icon = button.querySelector("svg")!.getBoundingClientRect();
          const text = document.createRange();
          text.selectNodeContents(badge);
          const digits = text.getBoundingClientRect();
          const neighbors = button.closest('[data-slot="chat-header"]')!.querySelectorAll("button");
          return {
            background: getComputedStyle(badge).backgroundColor,
            fontSize: getComputedStyle(badge).fontSize,
            fontWeight: getComputedStyle(badge).fontWeight,
            badgeHeight: b.height,
            iconSize: [icon.width, icon.height],
            glyphBesideBadge: icon.right <= b.left,
            textFits:
              digits.left >= b.left &&
              digits.right <= b.right &&
              digits.top >= b.top &&
              digits.bottom <= b.bottom,
            separated: Array.from(neighbors).every((neighbor) => {
              if (neighbor === button) return true;
              const n = neighbor.getBoundingClientRect();
              return (
                n.width === 0 ||
                n.height === 0 ||
                n.right <= t.left ||
                n.left >= t.right ||
                n.bottom <= t.top ||
                n.top >= t.bottom
              );
            }),
            width: t.width,
            height: t.height,
            // Session counts stay entirely inside their button, which widens to hold them.
            contained:
              b.left >= t.left &&
              b.right <= t.right &&
              b.top >= t.top &&
              b.bottom <= t.bottom &&
              Array.from(neighbors).every((neighbor) => {
                const glyph = neighbor === button ? null : neighbor.querySelector("svg");
                if (!glyph) return true;
                const g = glyph.getBoundingClientRect();
                return (
                  g.right <= b.left || g.left >= b.right || g.bottom <= b.top || g.top >= b.bottom
                );
              }),
          };
        });
        expect(geometry.fontSize).toBe("14px");
        expect(geometry.fontWeight).toBe("600");
        expect(geometry.badgeHeight).toBe(20);
        expect(geometry.background).not.toMatch(/\/|rgba|transparent/);
        // Counted triggers keep the shared 28px title-bar height.
        expect(geometry.width).toBeGreaterThan(28);
        expect(geometry.height).toBe(28);
        expect(geometry.contained).toBe(true);
        expect(geometry.textFits).toBe(true);
        expect(geometry.separated).toBe(true);
        expect(geometry.iconSize).toEqual([18, 18]);
        expect(geometry.glyphBesideBadge).toBe(true);
      }
      const layout = await header.evaluate((element) => {
        const group = element.querySelector('[data-slot="session-tools"]')!;
        const identity = element.querySelector('[data-slot="chat-identity"]')!;
        const buttons = [...group.querySelectorAll("button")];
        const bounds = buttons.map((button) => button.getBoundingClientRect());
        const g = group.getBoundingClientRect();
        const row = element.getBoundingClientRect();
        return {
          names: buttons.map((button) => button.getAttribute("aria-label")),
          heights: bounds.map((b) => b.height),
          centers: bounds.map((b) => b.y + b.height / 2),
          gaps: bounds.slice(1).map((b, index) => b.left - bounds[index]!.right),
          fullyVisible: g.right <= row.right && g.top >= row.top && g.bottom <= row.bottom,
          clearsTitle: identity.getBoundingClientRect().right <= g.left,
        };
      });
      expect(layout.names).toEqual([`${count} artifacts`, "Terminal", "Side chats"]);
      expect(layout.heights).toEqual([28, 28, 28]);
      expect(new Set(layout.centers).size).toBe(1);
      expect(layout.gaps).toEqual([2, 2]);
      expect(layout.fullyVisible).toBe(true);
      expect(layout.clearsTitle).toBe(true);
      console.log("SESSION_TOOLS_GEOMETRY", JSON.stringify(layout));
      await artifact.click();
      await expect(page.getByRole("dialog", { name: "Artifacts", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(artifact).toBeFocused();
      await chats.click();
      await expect(page.getByRole("dialog", { name: "Open side chats" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(chats).toBeFocused();
      if (state === "hover") {
        await artifact.hover();
        await expect(
          page.getByRole("tooltip", { name: `${count} artifacts`, exact: true }),
        ).toBeVisible();
      } else if (state === "focus") {
        // Plain Tab intentionally returns to the composer; reverse-tab passes Terminal.
        await page.keyboard.press("Shift+Tab");
        await page.keyboard.press("Shift+Tab");
        await expect(artifact).toBeFocused();
        expect(await artifact.evaluate((button) => button.matches(":focus-visible"))).toBe(true);
      } else {
        await chats.blur();
        await page.mouse.move(1, 1);
      }
      await page.waitForFunction(() => document.fonts.status === "loaded");
    },
    region: (page) => page.locator('[data-slot="chat-header"]'),
  };
}

const incomingTaskSectionsScenario: VisualCaptureScenario = {
  name: "incoming-task-sections",
  description: "Incoming Cake Chat result disclosures with task sections and the shared To-do pane",
  states: ["report", "session", "done", "pane", "dropdowns", "done-tooltip"],
  async seed(paths, theme) {
    await subagentReportsScenario.seed(paths, theme);
    const sourceDirectory = workspaceSessionDirectory(
      paths.project,
      join(paths.cakeHome, "pi", "sessions"),
    );
    const seedEntries = (
      await readFile(
        join(sourceDirectory, "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl"),
        "utf8",
      )
    )
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const sourceMessage = seedEntries.find(
      (entry) => entry.type === "message" && entry.message.role === "assistant",
    ).message;
    const sourceRef = `cake://session/${resultTodoSessionId}?message=build-result`;
    await writeFile(
      join(sourceDirectory, `1970-01-01T00-00-00-000Z_${resultTodoSessionId}.jsonl`),
      [
        { ...seedEntries[0], id: resultTodoSessionId },
        {
          type: "session_info",
          id: "build-title",
          parentId: null,
          timestamp: seedEntries[0].timestamp,
          name: "Fix the flaky build",
        },
        {
          type: "message",
          id: "build-result",
          parentId: "build-title",
          timestamp: seedEntries[0].timestamp,
          message: {
            ...sourceMessage,
            content: [
              {
                type: "text",
                text:
                  "## Build fixed\n\nThe flaky `pnpm test` step now waits for the server port. Three clean CI runs in a row.\n\n```ts\nconst ready = true;\n```\n\n" +
                  "The server readiness check completed before the test step in every verified CI run. ".repeat(
                    65,
                  ),
              },
            ],
          },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n") + "\n",
    );
    const threadId = "8358c2b7-bd3c-42ee-9fec-fcb726b66c18";
    const reply = encodeCrossSessionMessage(
      formatCrossSessionReportText(
        resultTodoSessionId,
        "completed",
        appendMessageReferences(protectedResponseNotice, [sourceRef]),
      ),
      {
        version: 1,
        messageId: "4c5d6e7f-8a9b-4c0d-9e1f-2a3b4c5d6e7f",
        threadId,
        replyToMessageId: threadId,
        sequence: 2,
        expectsResponse: false,
        sender: {
          sessionId: resultTodoSessionId,
          title: "Fix the flaky build",
          kind: "project-session",
          projectName: "Cake",
        },
      },
    );
    const notice = formatSessionDigestReminder({
      lines: [
        {
          reference: "s:5f6a7b82",
          sessionId: resultTodoNoticeSessionId,
          title: "Draft the release notes",
          status: "completed",
          summary: "Draft ready for review",
        },
      ],
    });
    await seedPermanentChat(paths.cakeHome, [
      // A report is shown under the subject of the reply to it.
      asked(reply, 20, { todoId: "00000000-0000-4000-8000-000000000022" }),
      replied("The build fix is ready for your review.", 21),
      asked(addSessionDigestReminder("What else is left this week?", notice), 22, {
        topic: "Work left this week",
      }),
    ]);
    const file = join(paths.cakeHome, "state", "application.json");
    const state = JSON.parse(await readFile(file, "utf8"));
    const todo = (id: string, title: string, description: string, associations: unknown[]) => ({
      id,
      title,
      description,
      status: "Report delivered; awaiting your review",
      state: "open",
      revision: 0,
      associations,
    });
    await writeFile(
      file,
      JSON.stringify({
        version: 9,
        data: {
          ...defaultApplicationState(),
          ...state.data,
          cakeChatTodos: {
            selectedId: null,
            sequence: 0,
            deliveryToken: null,
            pending: [],
            items: [
              todo(
                "00000000-0000-4000-8000-000000000021",
                "Research the publication check",
                "Find out whether the release session actually published its findings.",
                [
                  {
                    kind: "subagent",
                    parentSessionId: CAKE_CHAT_SESSION_ID,
                    handleId: investigatorOrigin.handleId,
                    title: "Investigator",
                  },
                ],
              ),
              todo(
                "00000000-0000-4000-8000-000000000022",
                "Fix the flaky build",
                "Make the CI test step reliable again.",
                [{ kind: "session", sessionId: resultTodoSessionId, title: "Build fix session" }],
              ),
              todo(
                "00000000-0000-4000-8000-000000000023",
                "Draft the release notes",
                "Write the release notes for this week's changes.",
                [
                  {
                    kind: "session",
                    sessionId: resultTodoNoticeSessionId,
                    title: "Release notes session",
                  },
                ],
              ),
            ],
          },
        },
      }),
    );
  },
  async prepare(page, state) {
    await assistantMarkdownCode.prepare(page, "default");
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    await leaveRail(page);
    await expect(page.getByRole("navigation", { name: "Conversation identity" })).toContainText(
      "Cake Chat",
    );
    await openBackgroundWork(page);
    const report = page.getByRole("article", { name: "Subagent complete", exact: true });
    await expect(report).toBeVisible({ timeout: 20_000 });
    if (state === "pane" || state === "done" || state === "done-tooltip") {
      const title = "Research the publication check";
      const panel = page.getByRole("complementary", { name: "Workspace", exact: true });
      await panel.getByRole("button", { name: title, exact: true }).hover();
      const done = panel.getByRole("button", { name: `Mark done: ${title}`, exact: true });
      if (state === "done") await done.click();
      if (state === "done-tooltip") {
        await done.hover();
        await expect(page.getByRole("tooltip")).toHaveText(
          "Mark done: Research the publication check",
        );
      }
    }
    // The Workspace To-dos list also names "Draft the release notes"; scope to the card.
    const releaseNotesCard = page
      .locator('[data-slot="session-message"]')
      .getByRole("button", { name: "Draft the release notes", exact: true });
    if (state === "dropdowns") {
      for (const body of await page
        .locator('[data-slot="session-message"] [data-slot="response-disclosure"]')
        .all())
        if ((await body.getAttribute("aria-expanded")) === "true") await body.click();
      await releaseNotesCard.scrollIntoViewIfNeeded();
    } else if (state === "session") await releaseNotesCard.scrollIntoViewIfNeeded();
    else if (state === "report") await report.scrollIntoViewIfNeeded();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    if (state !== "done-tooltip") await page.mouse.move(1, 1);
  },
  region: (page) => page.locator("body"),
};

const sessionArtifactScenario: VisualCaptureScenario = {
  name: "session-artifact",
  description: "A session's artifact in the shared accessory pane, with optional fullscreen",
  states: ["default", "fullscreen"],
  async seed(paths, theme) {
    await cakeChatScenario.seed(paths, theme);
    for (const [id, sessionId] of [
      ["coordinator-report", "visual-assistant-markdown-code"],
      ["unrelated-report", CAKE_CHAT_SESSION_ID],
    ] as const) {
      await seedArtifact(
        paths,
        {
          protocol: "cake.artifact/v1",
          id,
          sessionId,
          revision: 1,
          kind: "markdown",
          title: id === "coordinator-report" ? "Coordinator report" : "Unrelated project report",
          payload: {
            markdown:
              "## Session artifact\n\nThis report belongs to this conversation.\n\n- Keep the conversation visible.\n- Open the library only when browsing all artifacts.\n\n" +
              Array.from(
                { length: 30 },
                (_, index) =>
                  `### Section ${index + 1}\n\nReport details remain readable in the accessory pane and fullscreen.`,
              ).join("\n\n") +
              "\n\n## Report conclusion\n\nEnd of the report.",
          },
          fallback: { markdown: "A session-scoped report." },
        },
        new Date(0).toISOString(),
      );
    }
  },
  async prepare(page, state) {
    await assistantMarkdownCode.prepare(page, "default");
    await page.getByRole("button", { name: "1 artifacts" }).click();
    const menu = page.getByRole("dialog", { name: "Artifacts", exact: true });
    await expect(
      menu.getByRole("navigation", { name: "Artifact list" }).getByRole("button"),
    ).toHaveCount(1);
    await menu.getByRole("button", { name: /Coordinator report/ }).click();
    const surface = page.getByRole("complementary", { name: "Coordinator report", exact: true });
    await expect(surface).toBeVisible();
    if (state === "fullscreen") {
      await surface.getByRole("button", { name: "View Coordinator report fullscreen" }).click();
      await expect(
        page.getByRole("dialog", { name: "Coordinator report", exact: true }),
      ).toBeVisible();
      return;
    }
    await expect(
      surface.getByRole("heading", { name: "Session artifact", exact: true }),
    ).toBeVisible();
  },
  region: (page) => page.locator("body"),
};

const sessionMessagesScenario: VisualCaptureScenario = {
  name: "session-messages",
  description: "Attributed incoming session report beside genuine system context in both chats",
  states: ["default", "project"],
  async seed(paths, theme) {
    await cakeChatScenario.seed(paths, theme);
    const timestamp = new Date(0).toISOString();
    const sessionDirectory = workspaceSessionDirectory(
      paths.project,
      join(paths.cakeHome, "pi", "sessions"),
    );
    const sourceId = "visual-report-source";
    const sourceTitle = "Add and globally install manual post-mortem skill";
    await writeFile(
      join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sourceId}.jsonl`),
      [
        { type: "session", version: 3, id: sourceId, timestamp, cwd: paths.project },
        { type: "session_info", id: "source-title", parentId: null, timestamp, name: sourceTitle },
        {
          type: "message",
          id: "source-input",
          parentId: "source-title",
          timestamp,
          message: { role: "user", content: "Install the skill.", timestamp: 0 },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n") + "\n",
    );
    const report = encodeCrossSessionMessage(
      "## Completed\n\nInstalled the **manual post-mortem skill** and verified it is available globally.\n\n- Preserved the existing skills.\n- Focused verification passed.\n\nNo repository merge was performed.",
      {
        version: 1,
        messageId: "f6debbbd-ced1-4a12-b0f7-fb60c292c623",
        threadId: "8358c2b7-bd3c-42ee-9fec-fcb726b66c18",
        sequence: 1,
        expectsResponse: false,
        sender: {
          sessionId: sourceId,
          // Real completion reports can carry an ID-only title when backend catalog lookup fails.
          title: `Session ${sourceId}`,
          kind: "project-session",
          projectName: "Cake",
        },
      },
    );
    const messages = [
      {
        role: "user" as const,
        timestamp: 10,
        content: addResponseModeReminder("Report received below.", "text"),
      },
      { role: "user" as const, timestamp: 11, content: report },
    ];
    const file = join(
      sessionDirectory,
      "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl",
    );
    await writeFile(
      file,
      `${await readFile(file, "utf8")}${messages
        .map((message, index) =>
          JSON.stringify({
            type: "message",
            id: `incoming-${index}`,
            parentId: index === 0 ? "assistant-1" : "incoming-0",
            timestamp,
            message,
          }),
        )
        .join("\n")}\n`,
    );
    await seedPermanentChat(
      paths.cakeHome,
      messages.map((message) => ({ message })),
    );
  },
  async prepare(page, state) {
    await assistantMarkdownCode.prepare(page, "default");
    if (state !== "project") {
      await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
      await expect(page.getByRole("navigation", { name: "Conversation identity" })).toContainText(
        "Cake Chat",
      );
      await openBackgroundWork(page);
    }
    await expect(
      page.getByRole("region", { name: "Message from another session" }).first(),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: /^View message fullscreen:/ })).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Cake · response mode", exact: true }),
    ).toBeVisible();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page, state) => page.locator(state === "project" ? ".transcript" : "body"),
};

const projectChatSourceCards: VisualCaptureScenario = {
  name: "project-chat-source-cards",
  description: "Consecutive exact-source cards below one Project Chat response",
  states: ["default", "expanded"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const source = "cake://session/visual-assistant-markdown-code?message=";
    await seedPermanentChat(
      paths.cakeHome,
      dialogue([
        "Include the original request.",
        `Here is the [original request](${source}user-1).`,
        "Can I also see the response?",
        `Here are the [request](${source}user-1) and [response](${source}assistant-1).`,
      ]),
      { project: paths.project },
    );
  },
  async prepare(page, state) {
    await page
      .getByRole("button", { name: /^Open Project Chat for / })
      .first()
      .click();
    const transcript = page.locator(".transcript").last();
    const row = (text: string) =>
      transcript.locator('[data-slot="transcript-item"]').filter({ hasText: text });
    const singleRow = row("Here is the original request.");
    const pairRow = row("Here are the request and response.");
    const cards = '[data-slot="session-message-card"]';
    const single = singleRow.locator(cards);
    const pair = pairRow.locator(cards);
    const disclosures = transcript.locator('[data-slot="response-disclosure"]');
    await expect(single).toHaveCount(1);
    await expect(pair).toHaveCount(2);
    await expect(disclosures).toHaveCount(3);
    for (const disclosure of await disclosures.all())
      await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    await page.waitForFunction(() => document.fonts.status === "loaded");

    const [first, second] = await pair.evaluateAll((elements) =>
      elements.map((element) => element.getBoundingClientRect().toJSON()),
    );
    // Read both edges in the same frame while the transcript settles its scroll position.
    const [singleBox, messageBox] = await singleRow.evaluate((element, cardSelector) => {
      const box = (selector: string) =>
        element.querySelector(selector)!.getBoundingClientRect().toJSON();
      return [box(cardSelector), box('[data-slot="message"]')];
    }, cards);
    expect(second.top - first.bottom).toBeCloseTo(8, 0);
    expect(singleBox.top - messageBox.bottom).toBeCloseTo(0, 0);
    expect(first.height).toBeCloseTo(singleBox.height, 0);
    expect(second.height).toBeCloseTo(singleBox.height, 0);

    if (state === "expanded") {
      const disclosure = pair.first().locator('[data-slot="response-disclosure"]');
      await disclosure.click();
      await expect(disclosure).toHaveAttribute("aria-expanded", "true");
      await expect(pair.first()).toContainText("How should agents capture Cake UI changes?");
      await expect(pair.nth(1).locator('[data-slot="response-disclosure"]')).toHaveAttribute(
        "aria-expanded",
        "false",
      );
      // An expanded card's actions sit below its body and stay hidden while that footer is
      // out of view (message-action-placement). Whether expansion keeps the transcript at the
      // bottom varies with timing, so scroll to the end with the wheel, as a reader does.
      const transcriptBox = await transcript.boundingBox();
      if (!transcriptBox) throw new Error("The Project Chat transcript is not painted");
      await page.mouse.move(
        transcriptBox.x + transcriptBox.width / 2,
        transcriptBox.y + transcriptBox.height / 2,
      );
      await page.mouse.wheel(0, 5_000);
      await expect(
        pairRow.getByRole("link", { name: "Open source", exact: true }).first(),
      ).toHaveAttribute("href", /\?message=user-1$/);
      await disclosure.evaluate((button) => button.blur());
    }
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator(".transcript").last(),
};

const historicalReportSources: VisualCaptureScenario = {
  name: "historical-report-sources",
  description:
    "Assistant-linked historical reports with a resolved name, linked to-do or missing source",
  states: ["default"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const archivedId = "59b989fa-bc53-422b-b6a4-16eb938a37cd";
    const taskId = "00000000-0000-4000-8000-000000000021";
    const missingId = "00000000-0000-4000-8000-000000000022";
    const timestamp = new Date(0).toISOString();
    const projectName = "visual-capture-project";
    const title = "Fix report source labels and collapsed card spacing";
    const task = "Hold the next queued message while it is being edited";
    const workingDirectory = join(paths.project, "retired-checkout");
    const activeRoot = join(paths.cakeHome, "pi", "sessions");
    const resolvedRoot = join(paths.cakeHome, "pi", "resolved-sessions");
    const archiveRoot = join(paths.cakeHome, "state", "resolved-project-metadata");
    const projectHash = sha256(paths.project);
    const sessionHash = sha256(archivedId);
    const projectIndex = join(archiveRoot, "projects", projectHash);
    const sessionIndex = join(archiveRoot, "sessions", sessionHash.slice(0, 2));
    await Promise.all([
      mkdir(projectIndex, { recursive: true }),
      mkdir(sessionIndex, { recursive: true }),
    ]);
    await Promise.all([
      writeFile(
        join(archiveRoot, "resolution.json"),
        JSON.stringify({
          version: 1,
          directories: { [workspaceSessionDirectory(workingDirectory, activeRoot)]: [archivedId] },
        }),
      ),
      writeFile(
        join(sessionIndex, `${sessionHash}.json`),
        JSON.stringify({
          version: 1,
          projectPath: paths.project,
        }),
      ),
      writeFile(
        join(projectIndex, `${sessionHash}.json`),
        JSON.stringify({
          version: 2,
          sessionId: archivedId,
          projectPath: paths.project,
          projectName,
          workingDirectory,
          activeRoot,
          resolvedRoot,
          createdAt: timestamp,
          modifiedAt: timestamp,
          title,
        }),
      ),
      writeFile(
        join(paths.cakeHome, "state", "application.json"),
        JSON.stringify({
          version: 11,
          data: {
            ...defaultApplicationState(),
            projects: [
              {
                path: paths.project,
                name: projectName,
                addedAt: timestamp,
                lastOpenedAt: timestamp,
                todos: {
                  ...emptyProjectTodos(),
                  items: [
                    {
                      id: "00000000-0000-4000-8000-000000000023",
                      title: task,
                      description: "",
                      status: "",
                      state: "done",
                      revision: 0,
                      createdAt: timestamp,
                      associations: [
                        {
                          kind: "source",
                          ref: sessionLink(taskId, "old-report"),
                          title: "Queue-edit report",
                        },
                      ],
                    },
                  ],
                },
              },
            ],
          },
        }),
      ),
    ]);
    await seedPermanentChat(
      paths.cakeHome,
      dialogue([
        "Which historical reports should I review?",
        `Here are the [resolved review](${sessionLink(archivedId, "old-review")}), the [queue-edit report](${sessionLink(taskId, "old-report")}), and an [older reference](${sessionLink(missingId, "old-reference")}).`,
      ]),
      { project: paths.project },
    );
  },
  async prepare(page) {
    await page
      .getByRole("button", { name: /^Open Project Chat for / })
      .first()
      .click();
    const transcript = page.locator(".transcript").last();
    for (const label of [
      "Fix report source labels and collapsed card spacing",
      "Hold the next queued message while it is being edited",
      "Source session unavailable",
    ]) {
      const disclosure = transcript.getByRole("button", { name: label, exact: true });
      await expect(disclosure).toBeVisible();
      await expect(disclosure).toHaveAttribute("aria-expanded", "false");
    }
    await expect(transcript.locator('[data-slot="message-source"]')).toHaveCount(0);
    const viewport = (await transcript.boundingBox())!;
    await page.mouse.move(viewport.x + viewport.width / 2, viewport.y + 24);
    await expect(page.locator('[data-slot="project-rail"]')).toHaveAttribute(
      "data-expanded",
      "false",
    );
    await page.waitForFunction(() => document.fonts.status === "loaded");
  },
  region: (page) => page.locator(".transcript").last(),
};

const compactReportSourcesScenario: VisualCaptureScenario = {
  name: "compact-report-sources",
  description:
    "Catalog-named report, Project Chat report and genuinely unnamed source in compact cards",
  states: ["collapsed", "expanded", "keyboard"],
  async seed(paths, theme) {
    await sessionMessagesScenario.seed(paths, theme);
    const directory = workspaceSessionDirectory(
      paths.project,
      join(paths.cakeHome, "pi", "sessions"),
    );
    const file = join(directory, "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl");
    const projectChatId = `project-chat:${createHash("sha256").update(paths.project).digest("hex")}`;
    const content = formatSessionDigestReminder({
      lines: [
        {
          reference: "source-review",
          sessionId: "visual-report-source",
          title: "Session visual-report-source",
          status: "completed",
          summary:
            "Installed the manual post-mortem skill. Focused verification passed; no merge performed.",
        },
        {
          reference: "project-chat-report",
          sessionId: projectChatId,
          title: "cake / Project Chat",
          status: "completed",
          summary:
            "Reviewed the implementation and retained the remaining product decisions in Project Chat.",
        },
        {
          reference: "unnamed-review",
          sessionId: "unnamed-review",
          title: "Session unnamed-review",
          status: "blocked",
          summary:
            "Historical source has no recorded name. Publication still needs independent verification.",
        },
      ],
    })!;
    await writeFile(
      file,
      `${await readFile(file, "utf8")}${JSON.stringify({
        type: "message",
        id: "compact-report-batch",
        parentId: "incoming-1",
        timestamp: new Date(0).toISOString(),
        message: { role: "user", content, timestamp: 12 },
      })}\n`,
    );
  },
  async prepare(page, state) {
    await openSeededSession(
      page,
      "visual-capture-project",
      "How should agents capture Cake UI changes?",
    );
    const blocked = page.locator(".transcript").getByRole("status", { name: "Session results" });
    const activity = page.getByRole("group", { name: "Background work", exact: true });
    const batch = activity.getByRole("status", { name: "Session results" });
    const cards = batch.locator('[data-slot="session-message"]');
    // The detailed catalog is demand-loaded by Sessions, not by the title-only search dialog.
    const openWorkspace = page.getByRole("button", { name: "Open Workspace", exact: true });
    if (await openWorkspace.isVisible()) await openWorkspace.click();
    await page
      .getByRole("complementary", { name: "Workspace", exact: true })
      .getByRole("button", { name: /^(?:Project|All) Sessions,/ })
      .click();
    await expect(
      page
        .getByRole("region", { name: /^(?:Project|All) Sessions$/ })
        .getByRole("button", { name: /^Add and globally install manual post-mortem skill/ }),
    ).toBeVisible();
    await expect(
      page.locator(
        '[data-slot="conversation-navigator-row"][data-session-id="visual-report-source"]',
      ),
    ).toHaveCount(1);
    // The blocked update is shown, and the two finished ones are minimized.
    await expect(blocked.locator('[data-slot="session-message"]')).toHaveCount(1);
    await openBackgroundWork(page);
    await expect(cards).toHaveCount(2);
    await expect(cards.first().locator('[data-slot="response-disclosure"]')).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(
      await cards
        .locator('[data-slot="response-disclosure"]')
        .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))),
    ).toContain("Add and globally install manual post-mortem skill");
    await expect(
      blocked.getByRole("button", { name: "Source session unavailable", exact: true }),
    ).toBeVisible();
    await expect(batch.locator('[data-slot="message-action-clearance"]')).toHaveCount(0);
    for (const card of await cards.all()) {
      expect((await card.boundingBox())!.height).toBeLessThanOrEqual(60);
      await expect(card.locator('[data-placement="inline"]')).toHaveCSS("opacity", "1");
    }
    const disclosure = cards.first().locator('[data-slot="response-disclosure"]');
    await disclosure.click();
    await expect(cards.first().getByText(/Installed the manual post-mortem skill/)).toBeVisible();
    // The header holds the open card's actions, so no row above it moves the header.
    await expect(cards.first().locator('[data-slot="message-action-clearance"]')).toHaveCount(0);
    await expect(cards.first().locator('[data-slot="session-message-actions-room"]')).toHaveCount(
      1,
    );
    if (state !== "expanded") await disclosure.click();
    if (state === "keyboard") {
      // Plain Tab is Cake's writing shortcut; Shift+Tab traverses native controls.
      await cards.nth(1).locator('[data-slot="response-disclosure"]').focus();
      await page.keyboard.press("Shift+Tab");
      await expect(
        cards.first().getByRole("link", { name: "Open session", exact: true }),
      ).toBeFocused();
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await batch.evaluate((element) =>
      element.scrollIntoView({ block: "center", behavior: "instant" }),
    );
    const composer = page.locator('[data-slot="composer-dock"] .workbench-composer').last();
    expect(
      (await batch.boundingBox())!.y + (await batch.boundingBox())!.height,
    ).toBeLessThanOrEqual((await composer.boundingBox())!.y);
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator("body"),
};

const incomingReportRecapScenario: VisualCaptureScenario = {
  name: "incoming-report-recap",
  description: "One sender-attributed incoming report, with a recap link but no duplicate source",
  states: ["default", "expanded", "hover", "fullscreen"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const directory = workspaceSessionDirectory(
      paths.project,
      join(paths.cakeHome, "pi", "sessions"),
    );
    const file = join(directory, "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl");
    const entries = (await readFile(file, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const sourceId = "visual-incoming-report";
    const title = "Side-chat shared to-dos and merge-back memory";
    const ref = `cake://session/${sourceId}?message=original-result`;
    const original = {
      ...entries[2],
      id: "original-result",
      parentId: "source-title",
      message: {
        ...entries[2].message,
        content: [
          {
            type: "text",
            text:
              "## Proposed plan\n\nThe plan is ready for **review**, not approval.\n\n- Preserve source identity and Markdown.\n- Keep history and to-dos intact.\n\n```ts\nconst merged = false;\n```\n\nFixture only; no code changed and nothing merged.\n\n" +
              "Review the original findings and verification before deciding whether to proceed. ".repeat(
                65,
              ),
          },
        ],
      },
    };
    await writeFile(
      join(directory, `1970-01-01T00-00-00-000Z_${sourceId}.jsonl`),
      [
        { ...entries[0], id: sourceId },
        {
          type: "session_info",
          id: "source-title",
          parentId: null,
          timestamp: entries[0].timestamp,
          name: title,
        },
        original,
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n") + "\n",
    );
    const incoming = encodeCrossSessionMessage(
      appendMessageReferences(protectedResponseNotice, [ref]),
      {
        version: 1,
        messageId: "f6debbbd-ced1-4a12-b0f7-fb60c292c623",
        threadId: "8358c2b7-bd3c-42ee-9fec-fcb726b66c18",
        replyToMessageId: "8358c2b7-bd3c-42ee-9fec-fcb726b66c18",
        sequence: 1,
        expectsResponse: false,
        sender: { sessionId: sourceId, title, kind: "project-session" },
      },
    );
    await writeFile(
      file,
      [
        entries[0],
        {
          ...entries[1],
          message: {
            role: "user",
            content: "Check this report without approving or merging anything.",
            timestamp: 0,
          },
        },
        { ...entries[2], message: { role: "user", content: incoming, timestamp: 1 } },
        {
          ...entries[2],
          id: "recap",
          parentId: entries[2].id,
          message: {
            ...entries[2].message,
            timestamp: 2,
            content: [
              {
                type: "text",
                text: `No code has changed. Shall we review the plan?\n\n[Full agent response](${ref})`,
              },
            ],
          },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n") + "\n",
    );
  },
  async prepare(page, state) {
    await openSeededSession(
      page,
      "visual-capture-project",
      "Check this report without approving or merging anything.",
    );
    await openBackgroundWork(page);
    await expect(page.locator('[data-slot="session-message"]')).toHaveCount(1);
    const disclosure = page.locator('[data-slot="response-disclosure"]');
    await expect(disclosure).toHaveCount(1);
    await expect(disclosure).toHaveAttribute(
      "aria-label",
      "Side-chat shared to-dos and merge-back memory",
    );
    await expect(page.getByRole("link", { name: "Full agent response" })).toBeVisible();
    if (state === "expanded" || state === "hover") {
      await disclosure.click();
      await expect(page.getByRole("heading", { name: "Proposed plan" })).toBeVisible();
    } else if (state === "fullscreen") {
      // The source stays lazy until opened; its full length enables text fullscreen.
      await expect(page.getByRole("button", { name: /^View message fullscreen:/ })).toHaveCount(0);
      await disclosure.click();
      await expect(page.getByRole("heading", { name: "Proposed plan" })).toBeVisible();
      await disclosure.click();
      await page.getByRole("button", { name: /^View message fullscreen:/ }).click();
      await expect(page.getByRole("heading", { name: "Proposed plan" })).toBeVisible();
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
    // A click leaves the disclosure focused; clear it for an honest resting capture.
    await disclosure.evaluate((button) => button.blur());
    if (state === "hover") await page.locator('[data-slot="session-message"]').hover();
  },
  region: (page, state) =>
    state === "fullscreen" ? page.getByRole("dialog") : page.locator("body"),
};

const projectSessionStopScenario: VisualCaptureScenario = {
  name: "project-session-stop",
  description: "A Project Session's attributed stop notice, with its linked source and reason",
  states: ["default"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const file = join(
      workspaceSessionDirectory(paths.project, join(paths.cakeHome, "pi", "sessions")),
      "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl",
    );
    const [header] = (await readFile(file, "utf8")).split("\n");
    const timestamp = new Date(0).toISOString();
    const entries = [
      {
        type: "message",
        id: "user",
        parentId: null,
        timestamp,
        message: { role: "user", content: "Update the Auto-merge controls.", timestamp: 1 },
      },
      {
        type: "custom",
        id: "stop",
        parentId: "user",
        timestamp,
        customType: "cake.turn-stop/v1",
        data: {
          timestamp: 2,
          stop: {
            by: "conversation",
            source: {
              title: "visual-capture-project / Project Chat",
              href: sessionLink(projectChatSessionId(paths.project)),
            },
            reason: "Keep Auto-merge in Sessions only.",
          },
        },
      },
      {
        type: "message",
        id: "assistant",
        parentId: "stop",
        timestamp,
        message: {
          ...nestedAssistant,
          content: [],
          timestamp: 2,
          stopReason: "error",
          errorMessage: "This operation was aborted",
        },
      },
    ];
    await writeFile(
      file,
      `${header}\n${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`,
    );
  },
  async prepare(page) {
    await openSeededSession(page, "visual-capture-project", "Update the Auto-merge controls.");
    const notice = page.getByRole("status").filter({ hasText: "Stopped by" });
    const source = notice.getByRole("link", { name: "visual-capture-project / Project Chat" });
    await expect(source).toHaveAttribute("href", /^cake:\/\/session\/project-chat%3A/);
    await source.click();
    await expect(page.getByRole("navigation", { name: "Conversation identity" })).toHaveText(
      "visual-capture-project",
    );
    await expect(notice).toHaveCount(0);
    await openSeededSession(page, "visual-capture-project", "Update the Auto-merge controls.");
    await expect(notice.getByText("Keep Auto-merge in Sessions only.")).toBeVisible();
    await expect(page.getByText("Model request failed", { exact: true })).toHaveCount(0);
    await page.waitForFunction(() => document.fonts.status === "loaded");
  },
  region: (page) => page.getByRole("status").filter({ hasText: "Stopped by" }),
};

const sessionMessageVariantsScenario: VisualCaptureScenario = {
  name: "session-message-variants",
  description:
    "Incoming reply, lifecycle notice, and Cake Chat request attribution with copy-only actions",
  states: [
    "default",
    "project",
    "hover",
    "reference",
    "original",
    "project-reference",
    "project-original",
  ],
  async seed(paths, theme) {
    await sessionMessagesScenario.seed(paths, theme);
    const timestamp = new Date(0).toISOString();
    const sourceId = "visual-report-source";
    const threadId = "8358c2b7-bd3c-42ee-9fec-fcb726b66c18";
    const source = {
      sessionId: sourceId,
      title: "Add and globally install manual post-mortem skill",
      kind: "project-session" as const,
      projectName: "Cake",
    };
    const blocked = encodeCrossSessionMessage(
      formatCrossSessionReportText(
        sourceId,
        "blocked",
        "The skill installer needs write access to `~/.pi/agent/skills`.\n\nShould I install it **per project** instead?",
      ),
      {
        version: 1,
        messageId: "0b6d3c8e-5f0a-4d7e-9a61-2c4b8e1f7a93",
        threadId,
        sequence: 1,
        expectsResponse: true,
        replyToMessageId: threadId,
        sender: source,
      },
    );
    const stopped = encodeCrossSessionMessage(
      formatCrossSessionNoticeText(sourceId, { kind: "canceled" }),
      {
        version: 1,
        messageId: "5e2f8a1c-7b3d-4c9e-8f60-1a2b3c4d5e6f",
        threadId,
        sequence: 1,
        expectsResponse: false,
        generatedNotice: true,
        sender: source,
      },
    );
    const request = encodeCrossSessionMessage(
      "Please add a **post-mortem** section to the release checklist and tell me when it lands.",
      {
        version: 1,
        messageId: "9c1e4b7a-2d5f-4e8b-a3c6-7f0d1e2b3c4a",
        threadId: "9c1e4b7a-2d5f-4e8b-a3c6-7f0d1e2b3c4a",
        sequence: 1,
        expectsResponse: true,
        resultDelivery: "notification",
        sender: { sessionId: CAKE_CHAT_SESSION_ID, title: "Cake Chat", kind: "cake-chat" },
      },
    );
    const sourceFile = join(
      workspaceSessionDirectory(paths.project, join(paths.cakeHome, "pi", "sessions")),
      `1970-01-01T00-00-00-000Z_${sourceId}.jsonl`,
    );
    const original = {
      type: "message",
      id: "original-result",
      parentId: "source-input",
      timestamp,
      message: {
        role: "assistant",
        content: [
          {
            type: "text",
            text: "## Skill installed\n\nThe **manual post-mortem skill** is available globally. Existing skills are unchanged.\n\nFocused verification passed; no repository merge was performed.",
          },
        ],
        api: "anthropic-messages",
        provider: "anthropic",
        model: "visual-fixture",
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
    };
    await writeFile(
      sourceFile,
      `${await readFile(sourceFile, "utf8")}${JSON.stringify(original)}\n`,
    );
    const referenceReply = encodeCrossSessionMessage(
      appendMessageReferences(protectedResponseNotice, [
        `cake://session/${sourceId}?message=original-result`,
      ]),
      {
        version: 1,
        messageId: "2e1f8a1c-7b3d-4c9e-8f60-1a2b3c4d5e6f",
        threadId,
        replyToMessageId: threadId,
        sequence: 2,
        expectsResponse: false,
        sender: source,
      },
    );
    const messages = [
      { role: "user" as const, timestamp: 12, content: blocked },
      { role: "user" as const, timestamp: 13, content: stopped },
      { role: "user" as const, timestamp: 14, content: referenceReply },
    ];
    // Project Sessions also receive Cake Chat requests; Cake Chat never messages itself.
    const projectMessages = [
      ...messages,
      { role: "user" as const, timestamp: 14, content: request },
    ];
    const file = join(
      workspaceSessionDirectory(paths.project, join(paths.cakeHome, "pi", "sessions")),
      "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl",
    );
    await writeFile(
      file,
      `${await readFile(file, "utf8")}${projectMessages
        .map((message, index) =>
          JSON.stringify({
            type: "message",
            id: `variant-${index}`,
            parentId: index === 0 ? "incoming-1" : `variant-${index - 1}`,
            timestamp,
            message,
          }),
        )
        .join("\n")}\n`,
    );
    await seedPermanentChat(
      paths.cakeHome,
      messages.map((message) => ({ message })),
    );
  },
  async prepare(page, state) {
    if (state === "default" || state === "reference" || state === "original") {
      await page.getByRole("button", { name: "Open Cake Chat", exact: true }).first().click();
      await expect(page.getByRole("navigation", { name: "Conversation identity" })).toContainText(
        "Cake Chat",
      );
    } else
      await openSeededSession(
        page,
        "visual-capture-project",
        "How should agents capture Cake UI changes?",
      );
    // Reports, the notice and the answers are background work.
    const activity = await openBackgroundWork(page);
    await expect(
      activity.getByRole("region", { name: "Notice about another session" }).first(),
    ).toBeVisible();
    const newest = activity.getByRole("region", { name: "Message from another session" }).last();
    if (state.endsWith("reference") || state.endsWith("original")) {
      const response = newest.locator('[data-slot="response-disclosure"]');
      await response.scrollIntoViewIfNeeded();
      await expect(response).toHaveAttribute(
        "aria-label",
        "Add and globally install manual post-mortem skill",
      );
      if (state.endsWith("original")) {
        await response.click();
        await expect(page.getByRole("heading", { name: "Skill installed" })).toBeVisible();
      }
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    if (state === "hover") {
      await newest.hover();
    } else {
      await page.mouse.move(1, 1);
    }
  },
  region: (page) => page.locator("body"),
};

const sessionUpdateReportsScenario: VisualCaptureScenario = {
  name: "session-update-reports",
  description:
    "Deduplicated title-only batch entries with lazy exact reports and a unique ongoing note",
  states: ["default", "expanded", "note", "wrapped", "technical"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    await mkdir(join(paths.cakeHome, "pi", "global-chat"), { recursive: true });
    const timestamp = new Date(0).toISOString();
    const sourceId = "visual-session-update-reports";
    const reports = [
      {
        id: "wrapped",
        title: "Share catalog change computation and remove redundant events",
        text: wrappedWorkerReport,
      },
      {
        id: "merge",
        title: "Review and land ready Cake changes",
        text: "Landed 8 workstreams through Cake and resolved their owners.",
      },
      {
        id: "prompts",
        title: "Simplify Cake prompts with progressive disclosure across every chat surface",
        text: "Implemented prompt simplification with progressive disclosure and committed as `d58aa9b5`.\n\nCore instructions remain immediately available. More detailed guidance is disclosed where it is relevant instead of repeating the same instructions throughout the prompt.\n\nWorktree clean; ready for review. No merge, resolution, or restart.",
      },
      {
        id: "toasts",
        title: "Make toast notifications opaque",
        text: "Committed as `b6333290`. Toast backgrounds are fully opaque in both themes, including extension notifications.\n\nPlacement, timing, and interactions are unchanged.",
      },
      {
        id: "contrast",
        title: "Fix highlighted diagram node contrast",
        text: "Ready: committed as `6ab252a9`; worktree clean.\n\nHighlighted node text remains readable while preserving selection and hover.",
      },
    ];
    const directory = workspaceSessionDirectory(
      paths.project,
      join(paths.cakeHome, "pi", "sessions"),
    );
    const originals = [
      ...reports,
      { id: "standalone", text: "An exact original presented independently of the update batch." },
    ];
    await writeFile(
      join(directory, `1970-01-01T00-00-00-000Z_${sourceId}.jsonl`),
      [
        { type: "session", version: 3, id: sourceId, timestamp, cwd: paths.project },
        {
          type: "session_info",
          id: "title",
          parentId: null,
          timestamp,
          name: "Cake change reports",
        },
        ...originals.map((report, index) => ({
          type: "message",
          id: report.id,
          parentId: index === 0 ? "title" : originals[index - 1]!.id,
          timestamp,
          message: {
            role: "assistant",
            content: [{ type: "text", text: report.text }],
            api: "anthropic-messages",
            provider: "anthropic",
            model: "visual-fixture",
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
        })),
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n") + "\n",
    );
    const lines = [reports[0]!, ...reports].map((report) => ({
      reference: sourceId,
      sessionId: sourceId,
      title: report.title,
      summary: report.text,
      status: "completed" as const,
      resultMessageRef: `cake://session/${sourceId}?message=${report.id}`,
    }));
    const reminder = formatSessionDigestReminder({
      lines: [
        ...lines,
        {
          reference: "keyboard",
          sessionId: sourceId,
          title: "Keyboard navigation review continues",
          summary:
            "The agent is still checking focus order and disclosure keyboard behavior. No final report yet.",
          status: "completed",
        },
      ],
    });
    // Standalone cards come from messages.present; Markdown links stay links.
    // Use an original outside the batch rather than duplicating an incoming report.
    const ref = `cake://session/${sourceId}?message=standalone`;
    await seedPermanentChat(paths.cakeHome, [
      ...toolCalled(
        "present-standalone",
        "cake",
        { command: "messages.present", input: { ref } },
        JSON.stringify({ ref }),
        9,
        {
          details: {
            command: "messages.present",
            result: {
              ref,
              link: ref,
              sessionId: sourceId,
              entryId: "standalone",
              parentId: "contrast",
              timestamp,
              role: "assistant",
              active: true,
              inputRefs: [],
              hasImages: false,
            },
          },
        },
      ),
      asked(addSessionDigestReminder("Show me the updates.", reminder), 10),
    ]);
  },
  async prepare(page, state) {
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).first().click();
    await leaveRail(page);
    // A message the agent presented stays in the chat.
    if (state === "expanded")
      await page
        .locator('.transcript [data-slot="session-message"]')
        .first()
        .locator('[data-slot="response-disclosure"]')
        .click();
    const batch = (await openBackgroundWork(page)).getByRole("status", { name: "Session results" });
    await expect(batch.getByRole("button")).toHaveCount(6);
    await page.getByRole("combobox", { name: "Message Cake Chat", exact: true }).focus();
    await page.mouse.move(1, 1);
    // Long titles truncate within their single row rather than wrapping or overflowing.
    const verifyRows = async () => {
      for (const button of await batch.locator('[data-slot="response-disclosure"]').all())
        expect(await button.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(
          false,
        );
    };
    await verifyRows();
    if (state === "expanded") {
      await batch
        .getByRole("button", { name: "Simplify Cake prompts with progressive disclosure" })
        .click();
      await expect(batch.getByText(/Core instructions remain immediately available/)).toBeVisible();
    } else if (state === "wrapped" || state === "technical") {
      await batch
        .getByRole("button", {
          name: "Share catalog change computation and remove redundant events",
        })
        .click();
      await expect(batch.getByText(/Scoped validation surfaced baseline debt/)).toBeVisible();
      await expect(batch.getByText(/Cake has not checked that this command ran/)).toBeVisible();
      if (state === "technical")
        await batch.getByRole("button", { name: "View technical details" }).click();
    } else if (state === "note") {
      await batch.getByRole("button", { name: "Keyboard navigation review continues" }).click();
      await expect(batch.getByText(/No final report yet/)).toBeVisible();
    }
    await verifyRows();
    const expanded = batch.locator('[data-slot="response-disclosure"][aria-expanded="true"]');
    if (await expanded.count()) {
      const inset = await expanded.evaluate((button) => {
        const body = document.getElementById(button.getAttribute("aria-controls")!)!;
        return (
          body.firstElementChild!.getBoundingClientRect().left - button.getBoundingClientRect().left
        );
      });
      expect(inset).toBeGreaterThan(0);
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator("body"),
};

const longAssistantAnswer = [
  "## Release review",
  "",
  ...Array.from({ length: 22 }, (_, index) =>
    [
      `### Area ${index + 1}`,
      "",
      "The change keeps the conversation primary and moves every message action into one shared group. " +
        "Copy, reply and the fullscreen reader stay together, and the group floats to the nearest visible edge " +
        "of the message while you read, so it never needs a separate control at the top of the message.",
      "",
    ].join("\n"),
  ),
].join("\n");

/** Hovered message actions: one shared group for assistant and session messages. */
const messageActionBarScenario: VisualCaptureScenario = {
  name: "message-action-bar",
  description:
    "Shared hover action group on an assistant answer, minimized and expanded session updates, and a tall composer",
  states: ["assistant", "session-minimized", "session-expanded", "tall-composer"],
  async seed(paths, theme) {
    await sessionUpdateReportsScenario.seed(paths, theme);
    const directory = workspaceSessionDirectory(
      paths.project,
      join(paths.cakeHome, "pi", "sessions"),
    );
    // A long exact original makes the minimized update offer the fullscreen reader too.
    const reports = join(directory, "1970-01-01T00-00-00-000Z_visual-session-update-reports.jsonl");
    await writeFile(
      reports,
      (await readFile(reports, "utf8"))
        .trim()
        .split("\n")
        .map((line) => {
          const entry = JSON.parse(line);
          if (entry.id === "toasts")
            entry.message.content = [
              { type: "text", text: `${entry.message.content[0].text}\n\n${longAssistantAnswer}` },
            ];
          return JSON.stringify(entry);
        })
        .join("\n") + "\n",
    );
    const file = join(directory, "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl");
    const entries = (await readFile(file, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const [user, assistant] = entries.filter((entry) => entry.type === "message");
    await writeFile(
      file,
      [
        ...entries,
        {
          ...user,
          id: "user-long",
          parentId: assistant.id,
          message: { ...user.message, content: [{ type: "text", text: "Review the release." }] },
        },
        {
          ...assistant,
          id: "assistant-long",
          parentId: "user-long",
          message: { ...assistant.message, content: [{ type: "text", text: longAssistantAnswer }] },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n") + "\n",
    );
  },
  async prepare(page, state) {
    const hoverVisible = async (message: Locator) => {
      // Hover inside the part of the message the chat header and the composer do not cover.
      const point = await message.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const transcript = element.closest(".transcript")!.getBoundingClientRect();
        return { x: box.left + 40, y: Math.max(box.top + 24, transcript.top + 64) };
      });
      await page.mouse.move(point.x, point.y);
    };
    if (state === "assistant" || state === "tall-composer") {
      await openSeededSession(
        page,
        "visual-capture-project",
        "How should agents capture Cake UI changes?",
      );
      const answer = page
        .locator('[data-slot="message"]')
        .filter({ has: page.getByRole("heading", { name: "Release review" }) });
      await expect(answer).toHaveCount(1);
      await page.waitForFunction(() => document.fonts.status === "loaded");
      const toolbar = answer.locator('[data-slot="message-action-toolbar"]');
      await expect(
        toolbar.getByRole("button", { name: "View response fullscreen", exact: true }),
      ).toBeAttached();
      if (state === "tall-composer") {
        // Grow the draft, then read slightly above the end so the tall composer
        // covers the answer's last lines and its footer row.
        const composer = page.getByRole("combobox", { name: "Message", exact: true }).first();
        await composer.fill(
          Array.from({ length: 16 }, (_, index) => `Draft line ${index + 1}`).join("\n"),
        );
        await composer.blur();
        const transcript = page.locator(".transcript").first();
        const box = (await transcript.boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + 80);
        await page.mouse.wheel(0, -260);
        await expect
          .poll(() =>
            transcript.evaluate(
              (element) => element.scrollHeight - element.clientHeight - element.scrollTop,
            ),
          )
          .toBeGreaterThan(200);
      }
      await page.mouse.move(1, 1);
      await hoverVisible(answer);
      await expect(toolbar).toHaveCSS("opacity", "1");
      if (state === "tall-composer") {
        await expect(toolbar).not.toHaveAttribute("data-placement", "footer");
        const [toolbarBottom, composerTop] = await Promise.all([
          toolbar.evaluate((element) => element.getBoundingClientRect().bottom),
          page
            .locator(".workbench-composer")
            .first()
            .evaluate((element) => element.getBoundingClientRect().top),
        ]);
        expect(toolbarBottom).toBeLessThanOrEqual(composerTop);
      } else await expect(toolbar).toHaveAttribute("data-placement", "footer");
      return;
    }
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).first().click();
    await leaveRail(page);
    const batch = (await openBackgroundWork(page)).getByRole("status", { name: "Session results" });
    await expect(batch.getByRole("button")).toHaveCount(6);
    const title =
      state === "session-expanded"
        ? "Simplify Cake prompts with progressive disclosure across every chat surface"
        : "Make toast notifications opaque";
    const disclosure = batch.getByRole("button", { name: title, exact: true });
    const card = page
      .locator('[data-slot="session-message"]')
      .filter({ has: page.getByRole("button", { name: title, exact: true }) });
    // Opening reads the exact original, which enables Copy; minimized keeps it loaded.
    await disclosure.click();
    await expect(card.getByRole("button", { name: "Copy message", exact: true })).toBeAttached();
    if (state === "session-minimized") await disclosure.click();
    await disclosure.evaluate((button) => button.blur());
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
    await hoverVisible(card);
    const toolbar = card.locator('[data-slot="message-action-toolbar"]');
    await expect(toolbar).toHaveCSS("opacity", "1");
    await expect(toolbar.getByRole("link", { name: "Open source", exact: true })).toBeVisible();
    if (state === "session-minimized")
      await expect(
        toolbar.getByRole("button", { name: /^View message fullscreen:/ }),
      ).toBeVisible();
  },
  region: (page) => page.locator(".transcript").first(),
};

const compactUpdateFixtures = [
  {
    sessionId: "e37674d0-0000-4000-8000-000000000001",
    title: "Sticky transcript to-do labels across merged-session updates",
    merged: true,
    resolved: true,
  },
  {
    sessionId: "8ac9f5fc-0000-4000-8000-000000000002",
    title: "Header",
    merged: true,
    resolved: true,
  },
  {
    sessionId: "1b1baa0d-0000-4000-8000-000000000003",
    title:
      "Protect unsent annotations from accidental dismissal when switching between long-running sessions",
    merged: true,
    resolved: false,
  },
  {
    sessionId: "d792be41-0000-4000-8000-000000000004",
    title: "Fix transcript links",
    merged: false,
    resolved: false,
  },
] as const;

const sessionUpdateSpacingScenario: VisualCaptureScenario = {
  name: "session-update-spacing",
  description:
    "Four mixed-length compact updates with aligned outcomes and verified to-do/session destinations",
  states: ["default", "narrow"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const directory = workspaceSessionDirectory(
      paths.project,
      join(paths.cakeHome, "pi", "sessions"),
    );
    const timestamp = new Date(0).toISOString();
    for (const { sessionId, title } of compactUpdateFixtures) {
      await writeFile(
        join(directory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
        [
          { type: "session", version: 3, id: sessionId, timestamp, cwd: paths.project },
          { type: "session_info", id: "title", parentId: null, timestamp, name: title },
          {
            type: "message",
            id: "result",
            parentId: "title",
            timestamp,
            message: { role: "user", content: `Result for ${title}`, timestamp: 0 },
          },
        ]
          .map((entry) => JSON.stringify(entry))
          .join("\n") + "\n",
      );
    }
    const reminder = formatSessionDigestReminder({
      lines: compactUpdateFixtures.map(({ sessionId, title, merged, resolved }) => ({
        reference: sessionId,
        sessionId,
        title,
        status: "completed",
        summary: "Auto-merge backend outcome",
        autoMergeOutcome: {
          merged,
          resolutionSucceeded: resolved,
          targetBranch: "main",
          ...(merged ? { landedCommit: "a".repeat(40) } : {}),
          message: resolved
            ? "Auto-merged and resolved"
            : merged
              ? "Changes landed, but resolution failed. Review the session before retrying."
              : "Merge conflict in transcript links. Resolve the conflict before continuing.",
        },
      })),
    })!;
    const hash = createHash("sha256").update(paths.project).digest("hex");
    await seedPermanentChat(paths.cakeHome, dialogue([reminder]), { project: paths.project });
    const file = join(paths.cakeHome, "state", "application.json");
    const state = JSON.parse(await readFile(file, "utf8"));
    state.data.projects[0].todos = {
      selectedId: null,
      sequence: 0,
      deliveryToken: null,
      pending: [],
      items: compactUpdateFixtures.slice(0, 2).map(({ sessionId, title, resolved }, index) => ({
        id: `00000000-0000-4000-8000-${String(index + 71).padStart(12, "0")}`,
        title,
        description: `Review ${title}`,
        status: resolved ? "Completed" : "Needs review",
        state: resolved ? "done" : "open",
        revision: 0,
        associations: [{ kind: "session", sessionId, title }],
      })),
    };
    await writeFile(file, JSON.stringify(state));
  },
  async prepare(page, state) {
    const openChat = async () => {
      await page
        .getByRole("button", { name: /^Open Project Chat for / })
        .first()
        .click();
      await openBackgroundWork(page);
      await expect(page.getByRole("status", { name: "Session results" })).toBeVisible();
      await page.getByRole("combobox", { name: "Message Project Chat", exact: true }).focus();
      await page.mouse.move(1, 1);
    };
    await openChat();
    const batch = page.getByRole("status", { name: "Session results" });
    await expect(batch.locator('[data-slot="session-system-update"]')).toHaveCount(4);
    await expect(batch.getByRole("button", { name: "System details" })).toHaveCount(0);
    await expect(batch.locator('footer, [data-slot="result-todo-done"]')).toHaveCount(0);
    await expect(batch).not.toContainText(/Open session|Open source|To-do ·|View to-do/);
    await expect(batch.getByText("Merged and resolved", { exact: true })).toHaveCount(2);
    await expect(batch.getByText("Merged, not resolved", { exact: true })).toBeVisible();
    await expect(batch.getByText("Merge blocked", { exact: true })).toBeVisible();
    await expect(
      batch.getByText("Changes landed, but resolution failed. Review the session before retrying."),
    ).toBeVisible();
    await expect(
      batch.getByText(
        "Merge conflict in transcript links. Resolve the conflict before continuing.",
      ),
    ).toBeVisible();
    const verifyGeometry = async () => {
      const rows = await batch
        .locator('[data-slot="session-system-update"]')
        .evaluateAll((elements) =>
          elements.map((element) => {
            const titleElement = element.firstElementChild!.firstElementChild!;
            const title = titleElement.getBoundingClientRect();
            // A session link leads with its session-kind glyph (1d32332f); measure the text.
            const titleText = titleElement.lastElementChild!;
            const titleStyle = getComputedStyle(titleText);
            const outcomeElement = element.querySelector('[data-slot="session-update-outcome"]')!;
            const outcome = outcomeElement.getBoundingClientRect();
            const link = element
              .querySelector('a[aria-label="Open session"]')!
              .getBoundingClientRect();
            return {
              titleIsButton: titleElement.tagName === "BUTTON",
              titleHeight: title.height,
              titleLeft: title.left,
              titleRight: title.right,
              titleTruncated: titleText.scrollWidth > titleText.clientWidth,
              titleOverflow: titleStyle.textOverflow,
              titleWhiteSpace: titleStyle.whiteSpace,
              statusWhiteSpace: getComputedStyle(outcomeElement).whiteSpace,
              controlsShrink: getComputedStyle(outcomeElement.parentElement!).flexShrink,
              statusLeft: outcome.left,
              statusRight: outcome.right,
              statusHeight: outcome.height,
              statusWidth: outcome.width,
              rightEdge:
                element.getBoundingClientRect().right -
                parseFloat(getComputedStyle(element).paddingRight),
              actionLeft: link.left,
              actionRight: link.right,
              actionHeight: link.height,
              overflow: element.scrollWidth > element.clientWidth,
            };
          }),
        );
      for (const row of rows) {
        if (row.titleIsButton) expect(row.titleHeight).toBeCloseTo(28, 2);
        else expect(row.titleHeight).toBeLessThanOrEqual(28);
        expect(row.actionHeight).toBeCloseTo(28, 2);
        expect(row.actionRight).toBeCloseTo(row.rightEdge, 2);
        expect(row.titleOverflow).toBe("ellipsis");
        expect(row.titleWhiteSpace).toBe("nowrap");
        expect(row.statusWhiteSpace).toBe("nowrap");
        expect(row.controlsShrink).toBe("0");
        expect(row.overflow).toBe(false);
        expect(Math.abs(row.titleLeft - rows[0]!.titleLeft)).toBeLessThanOrEqual(1);
        expect(row.titleRight).toBeLessThanOrEqual(row.statusLeft);
        expect(row.statusRight).toBeLessThanOrEqual(row.actionLeft);
        expect(Math.abs(row.statusRight - rows[0]!.statusRight)).toBeLessThanOrEqual(1);
        expect(Math.abs(row.actionRight - rows[0]!.actionRight)).toBeLessThanOrEqual(1);
      }
      return rows;
    };
    const wideRows = await verifyGeometry();
    for (const [index, { title, sessionId }] of compactUpdateFixtures.entries()) {
      if (index < 2) {
        await batch
          .getByRole("button", { name: `View linked to-do: ${title}`, exact: true })
          .click();
        const todo = page.locator(
          `[data-todo-id="00000000-0000-4000-8000-${String(index + 71).padStart(12, "0")}"]`,
        );
        await expect(todo).toBeVisible();
        // Revealing a linked to-do does not focus it; Focus is its row action (3977f22d).
        await expect(todo.getByRole("button", { name: `${title}`, exact: true })).toHaveAttribute(
          "aria-pressed",
          "false",
        );
        await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
        await openBackgroundWork(page);
      }
      const link = batch.getByRole("link", { name: "Open session", exact: true }).nth(index);
      await expect(link).toHaveText("");
      await expect(link).toHaveAttribute("href", `cake://session/${sessionId}`);
      if (index >= 2)
        // Session links lead with their session-kind glyph, part of the name (1d32332f).
        await expect(
          batch.getByRole("link", { name: `User Session ${title}`, exact: true }),
        ).toHaveAttribute("href", `cake://session/${sessionId}`);
      if (index === 2)
        await batch.getByRole("link", { name: `User Session ${title}`, exact: true }).click();
      else await link.click();
      await expect(
        page.locator(".transcript").getByText(`Result for ${title}`, { exact: true }),
      ).toBeVisible();
      await openChat();
    }
    await expect(page.getByText("Could not open link", { exact: true })).toHaveCount(0);
    // Verify navigation at native window sizes first. Electron's window minimum
    // is 760px; use a 480px renderer viewport for the final responsive proof.
    if (state === "narrow") await page.setViewportSize({ width: 480, height: 700 });
    const finalRows = await verifyGeometry();
    if (state === "narrow") {
      // Both the to-do button and the direct session title must actually ellipsize.
      expect(finalRows[0]!.titleTruncated).toBe(true);
      expect(finalRows[2]!.titleTruncated).toBe(true);
      for (const [index, row] of finalRows.entries()) {
        expect(row.statusHeight).toBeCloseTo(wideRows[index]!.statusHeight, 2);
        expect(row.statusWidth).toBeCloseTo(wideRows[index]!.statusWidth, 2);
        expect(row.actionRight - row.actionLeft).toBeCloseTo(
          wideRows[index]!.actionRight - wideRows[index]!.actionLeft,
          2,
        );
      }
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator("body"),
};

const compactSessionReportsScenario: VisualCaptureScenario = {
  name: "compact-session-reports",
  description:
    "Aligned report badges and icon-only exact-source navigation with retained original content",
  states: ["default", "narrow"],
  async seed(paths, theme) {
    await sessionUpdateSpacingScenario.seed(paths, theme);
    const hash = createHash("sha256").update(paths.project).digest("hex");
    const reports = compactUpdateFixtures.slice(0, 3).map(({ sessionId, title }, index) => {
      const threadId = randomUUID();
      return encodeCrossSessionMessage(
        appendMessageReferences(
          formatCrossSessionReportText(
            sessionId,
            index === 2 ? "blocked" : "completed",
            protectedResponseNotice,
          ),
          [`cake://session/${sessionId}?message=result`],
        ),
        {
          version: 1,
          messageId: randomUUID(),
          threadId,
          replyToMessageId: threadId,
          sequence: 1,
          expectsResponse: false,
          sender: { sessionId, title, kind: "project-session" },
        },
      );
    });
    await seedPermanentChat(
      paths.cakeHome,
      dialogue([reports[0]!, "Reports received.", reports[1]!, "Header received.", reports[2]!]),
      { project: paths.project },
    );
  },
  async prepare(page, state) {
    const openChat = async () => {
      await page
        .getByRole("button", { name: /^Open Project Chat for / })
        .first()
        .click();
      await page.getByRole("combobox", { name: "Message Project Chat", exact: true }).focus();
      await page.mouse.move(1, 1);
    };
    await openChat();
    await openBackgroundWork(page);
    const cards = page.getByRole("region", { name: "Message from another session" });
    await expect(cards).toHaveCount(3);
    const reports = compactUpdateFixtures.slice(0, 3).map((report) => ({
      ...report,
      card: cards.filter({ has: page.getByRole("button", { name: report.title, exact: true }) }),
    }));
    for (const { sessionId, title, card } of reports) {
      await openBackgroundWork(page);
      await expect(card).not.toContainText(/Open source|Open session/);
      const disclosure = card.getByRole("button", { name: title, exact: true });
      await disclosure.click();
      await expect(card.getByText(`Result for ${title}`, { exact: true })).toBeVisible();
      // An expanded card moves its actions to the shared hover action bar (1a4dacc9). That bar needs
      // room in view, and centring a tall card would put it under the section heading.
      await disclosure.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await disclosure.hover();
      const link = card.getByRole("link", { name: "Open source", exact: true });
      await expect(link).toHaveText("");
      await expect(link.locator("svg")).toHaveCount(1);
      await expect(link).toHaveAttribute("href", `cake://session/${sessionId}?message=result`);
      await link.click();
      await expect(
        page.locator('[data-slot="transcript-item"][aria-current="true"]'),
      ).toContainText(`Result for ${title}`);
      await openChat();
    }
    await openBackgroundWork(page);
    // Compact rows are the collapsed cards: title, the inline source action, then badges at the
    // trailing edge (1a4dacc9).
    await expect(cards).toHaveCount(3);
    // By title: the list reuses its rows, so their order in the document can change on a collapse.
    for (const { title, card } of reports) {
      if ((await card.getAttribute("data-state")) === "open")
        await card.getByRole("button", { name: title, exact: true }).click();
      await expect(card).toHaveAttribute("data-state", "closed");
    }
    await openBackgroundWork(page);
    if (state === "narrow") await page.setViewportSize({ width: 480, height: 700 });
    const geometry = await cards.evaluateAll((elements) =>
      elements.map((element) => {
        const title = element
          .querySelector('[data-slot="response-header"]')!
          .getBoundingClientRect();
        const badge = element
          .querySelector('[data-slot="session-message-badges"]')!
          .getBoundingClientRect();
        const link = element.querySelector('a[aria-label="Open source"]')!.getBoundingClientRect();
        return {
          titleRight: title.right,
          badgeLeft: badge.left,
          badgeRight: badge.right,
          linkLeft: link.left,
          linkRight: link.right,
          overflow: element.scrollWidth > element.clientWidth,
        };
      }),
    );
    for (const row of geometry) {
      expect(row.overflow).toBe(false);
      expect(row.titleRight).toBeLessThanOrEqual(row.linkLeft);
      expect(row.linkRight).toBeLessThanOrEqual(row.badgeLeft);
      expect(Math.abs(row.badgeRight - geometry[0]!.badgeRight)).toBeLessThanOrEqual(1);
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator("body"),
};

/** Start real work against the held local provider, then return to its owning conversation. */
async function startActivityFixtureSession(page: Page, title: string) {
  await page.getByRole("button", { name: "Search sessions", exact: true }).click();
  const search = page.getByRole("dialog", { name: "Search sessions", exact: true });
  await search.getByRole("combobox", { name: "Search session titles" }).fill(title);
  const option = search.getByRole("option").filter({ hasText: title });
  const sessionId = await option
    .locator("xpath=ancestor::*[@data-session-id]")
    .getAttribute("data-session-id");
  await option.click();
  // A previous Project Session also has a Message composer: wait for this selected pane.
  await expect(page.locator('[data-slot="session-pane"]')).toHaveAttribute(
    "data-session-id",
    sessionId!,
  );
  await expect(page.getByText("Loading messages", { exact: true })).not.toBeVisible();
  await expect(page.getByRole("combobox", { name: "Message", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Model configuration", exact: true }).click();
  const changeModel = page.getByRole("button", { name: "Change model", exact: true });
  const modelSearch = page.getByLabel("Search presets and models");
  await expect(changeModel.or(modelSearch)).toBeVisible();
  if (await changeModel.isVisible()) await changeModel.click();
  await modelSearch.fill("Inspection fixture");
  await page
    .getByRole("button", { name: /Inspection fixture/ })
    .first()
    .click();
  const input = page.getByRole("combobox", { name: "Message", exact: true });
  await input.fill("Review the shared Activity UI components.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
}

const cakeChatSessionUpdatesScenario: VisualCaptureScenario = {
  name: "cake-chat-session-updates",
  description:
    "Attached composer activity for sessions Cake Chat launched and a digest reminder on the next user message",
  states: ["default", "open"],
  async seed(paths, theme) {
    await cakeChatScenario.seed(paths, theme);
    const timestamp = new Date(0).toISOString();
    const sessionDirectory = workspaceSessionDirectory(
      paths.project,
      join(paths.cakeHome, "pi", "sessions"),
    );
    const launched = [
      {
        sessionId: "4f1c2b3a-5d6e-4f70-8a9b-0c1d2e3f4a51",
        title: "quake-global-cake-chat-hotkey",
        lastReport: { status: "completed", summary: "Landed abc123; needs restart" },
      },
      {
        sessionId: "6a7b8c9d-0e1f-4a2b-9c3d-4e5f6a7b8c92",
        title: "fix-x",
        lastReport: { status: "failed", summary: "Typecheck failed in src/app.ts" },
      },
      {
        sessionId: "2b3c4d5e-6f70-4a81-9b2c-3d4e5f6a7b84",
        title: "rename-pass",
        lastReport: { status: "stopped", summary: "Stopped by Cake Chat (the user asked to stop)" },
      },
      { sessionId: "8c9d0e1f-2a3b-4c4d-8e5f-6a7b8c9d0e13", title: "docs-pass" },
    ] as const;
    for (const session of launched)
      await writeFile(
        join(sessionDirectory, `1970-01-01T00-00-00-000Z_${session.sessionId}.jsonl`),
        [
          { type: "session", version: 3, id: session.sessionId, timestamp, cwd: paths.project },
          { type: "session_info", id: "title", parentId: null, timestamp, name: session.title },
          {
            type: "message",
            id: "input",
            parentId: "title",
            timestamp,
            message: { role: "user", content: "Assignment from Cake Chat.", timestamp: 0 },
          },
        ]
          .map((entry) => JSON.stringify(entry))
          .join("\n") + "\n",
      );
    await mkdir(join(paths.cakeHome, "state"), { recursive: true });
    await writeFile(
      join(paths.cakeHome, "state", "session-families.json"),
      JSON.stringify({
        version: 7,
        data: {
          families: [],
          turns: [],
          spawnedSessions: launched.map((session, index) => ({
            sessionId: session.sessionId,
            projectPath: paths.project,
            workingDirectory: paths.project,
            requester: { sessionId: CAKE_CHAT_SESSION_ID, kind: "cake-chat", title: "Cake Chat" },
            reportDelivered: "lastReport" in session,
            handoffSettled: true,
            reportPolicy: "digest",
            launchedAt: new Date(index * 60_000).toISOString(),
            ...("lastReport" in session
              ? { lastReport: { ...session.lastReport, reportedAt: timestamp } }
              : null),
          })),
        },
      }),
    );
    const reminder = formatSessionDigestReminder({
      lines: launched.flatMap((session) =>
        "lastReport" in session
          ? [
              {
                reference: `s:${session.sessionId.replaceAll("-", "").slice(-8)}`,
                sessionId: session.sessionId,
                title: session.title,
                status: session.lastReport.status,
                summary: session.lastReport.summary,
              },
            ]
          : [],
      ),
    });
    await seedPermanentChat(paths.cakeHome, [
      asked(addSessionDigestReminder("Can you draft the release notes?", reminder), 10),
    ]);
    return openRequestInspectorFixture(paths, { holdResponse: true });
  },
  async prepare(page, state) {
    await assistantMarkdownCode.prepare(page, "default");
    await startActivityFixtureSession(page, "docs-pass");
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    await leaveRail(page);
    const activity = page.getByRole("button", { name: "1 working" });
    await expect(activity).toBeVisible();
    if (state === "open") {
      await activity.click();
      await expect(
        page.getByRole("region", { name: "Background activity", exact: true }),
      ).toBeVisible();
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator("body"),
};

const activityLongPromptTask = [
  "Read-only investigation: find why the Workspace Activity section renders a subagent's entire initial prompt.",
  "Trace which component renders each Activity entry and which field it shows (task, initial prompt, latest message).",
  "Check whether the same preview is reused in the header, message box and workspace controls.",
  "Do not edit files. Report the exact files, line numbers and the smallest fix, with any related tests that cover the row.",
].join("\n");

const activityLongPromptTitle = "Trace full prompts in Activity rows";

/** A real Project Session starts a Temporary subagent whose task is a long multi-line prompt;
 * the utility model then names it, replacing the trimmed preview as the row label. */
const activityLongPromptScenario: VisualCaptureScenario = {
  name: "activity-long-prompt",
  description:
    "Open composer Activity with a running subagent titled by the utility model from its long prompt",
  states: ["default"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    let started = false;
    return openRequestInspectorFixture(paths, {
      script(body) {
        const request = JSON.parse(body) as {
          tools?: { function: { name: string } }[];
          messages: { role: string }[];
        };
        const tools = new Set(request.tools?.map((tool) => tool.function.name));
        // The subagent keeps streaming so Activity shows it as running.
        if (tools.has("message_parent")) return "hold";
        // Utility-model naming: the subagent's task gets its own short Activity title.
        if (body.includes("Title this coding-agent session"))
          return [
            {
              role: "assistant",
              content: body.includes("Read-only investigation")
                ? activityLongPromptTitle
                : "Investigate Activity rows",
            },
          ];
        if (!tools.has("cake")) return undefined;
        if (started || request.messages.some((message) => message.role === "tool"))
          return [{ role: "assistant", content: "Subagent started." }];
        started = true;
        return [
          {
            role: "assistant",
            tool_calls: [
              {
                index: 0,
                id: "start-long-prompt-subagent",
                type: "function",
                function: {
                  name: "cake",
                  arguments: JSON.stringify({
                    command: "subagents.start",
                    input: { task: activityLongPromptTask },
                  }),
                },
              },
            ],
          },
        ];
      },
    });
  },
  async prepare(page) {
    await assistantMarkdownCode.prepare(page, "default");
    await page.getByRole("button", { name: "Model configuration", exact: true }).click();
    const changeModel = page.getByRole("button", { name: "Change model", exact: true });
    const modelSearch = page.getByLabel("Search presets and models");
    await expect(changeModel.or(modelSearch)).toBeVisible();
    if (await changeModel.isVisible()) await changeModel.click();
    await modelSearch.fill("Inspection fixture");
    await page
      .getByRole("button", { name: /Inspection fixture/ })
      .first()
      .click();
    await page
      .getByRole("combobox", { name: "Message", exact: true })
      .fill("Investigate the Activity rows.");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await page.getByRole("button", { name: "1 working" }).click({ timeout: 20_000 });
    const activity = page.getByRole("region", { name: "Background activity", exact: true });
    await expect(activity).toBeVisible();
    await expect(
      activity.getByRole("button", { name: `Inspect subagent: ${activityLongPromptTitle}` }),
    ).toBeVisible({ timeout: 20_000 });
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator('[data-slot="composer-dock"]'),
};

const activityWorktreeScenario: VisualCaptureScenario = {
  name: "activity-worktree",
  description: "The activity pill above real worktree tools",
  states: ["default", "open"],
  async seed(paths, theme) {
    const cleanup = await cakeChatSessionUpdatesScenario.seed(paths, theme);
    if (cleanup) await cleanup();
    const worktreePath = resolve(paths.project, "../worktree");
    const git = (args: string[]) => promisify(execFile)("git", args, { cwd: paths.project });
    await git(["init", "-b", "main"]);
    await git(["config", "user.email", "cake@example.test"]);
    await git(["config", "user.name", "Cake Visual Fixture"]);
    await writeFile(join(paths.project, "README.md"), "Visual capture fixture\n");
    await git(["add", "-A"]);
    await git(["commit", "-m", "fixture"]);
    await git(["worktree", "add", "-b", "agent/activity-bar-above-input", worktreePath]);
    await writeFile(join(paths.project, "target.txt"), "Advance the target branch\n");
    await git(["add", "-A"]);
    await git(["commit", "-m", "advance target"]);
    await assistantMarkdownCode.seed({ ...paths, project: worktreePath }, theme);
    const timestamp = new Date(0).toISOString();
    await writeFile(
      join(paths.cakeHome, "state", "worktrees.json"),
      JSON.stringify({
        schemaVersion: 1,
        records: [
          {
            projectPath: paths.project,
            worktreePath,
            branch: "agent/activity-bar-above-input",
            baseBranch: "main",
            state: "active",
            createdAt: timestamp,
          },
        ],
      }),
    );
    const familyPath = join(paths.cakeHome, "state", "session-families.json");
    const families = JSON.parse(await readFile(familyPath, "utf8"));
    families.data.families = [
      {
        familyId: "visual-activity-family",
        parentSessionId: "visual-assistant-markdown-code",
        projectPath: paths.project,
        workingDirectory: worktreePath,
        managedWorktreePath: worktreePath,
        createdAt: timestamp,
        children: [
          {
            sessionId: "6a7b8c9d-0e1f-4a2b-9c3d-4e5f6a7b8c92",
            parentSessionId: "visual-assistant-markdown-code",
            requestId: "visual-activity-request",
            workingDirectory: paths.project,
            createdAt: timestamp,
          },
        ],
      },
    ];
    await writeFile(familyPath, JSON.stringify(families));
    return openRequestInspectorFixture(paths, { holdResponse: true });
  },
  async prepare(page, state, application) {
    await assistantMarkdownCode.prepare(page, "default");
    await startActivityFixtureSession(page, "fix-x");
    await page.getByRole("button", { name: "Search sessions", exact: true }).click();
    const search = page.getByRole("dialog", { name: "Search sessions", exact: true });
    await search.getByRole("combobox", { name: "Search session titles" }).fill("How should agents");
    await search.getByRole("option").first().click();
    const cap = page.getByTestId("worktree-pill");
    await expect(cap.getByRole("button", { name: "Rebase", exact: true })).toBeVisible();
    const activity = page.getByRole("button", { name: "1 working" });
    await expect(activity).toBeVisible();
    await expect(activity).toHaveAttribute("aria-expanded", "false");
    // Auto-merge belongs to the opened list.
    const toggle = page
      .locator('[data-slot="composer-dock"]')
      .getByRole("switch", { name: /^Auto-merge:/ });
    await expect(toggle).toHaveCount(0);
    await activity.click();
    await expect(page.getByRole("region", { name: "Background activity" })).toBeVisible();
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(activity).toHaveAttribute("aria-expanded", "true");
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(activity).toHaveAttribute("aria-expanded", "true");
    if (state === "default") {
      await activity.click();
      await expect(activity).toHaveAttribute("aria-expanded", "false");
      await expect(toggle).toHaveCount(0);
    }
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator('[data-slot="composer-dock"]'),
};

const worktreePromptConfirmationScenario: VisualCaptureScenario = (() => {
  let requests: string[] = [];
  return {
    name: "worktree-prompt-confirmation",
    description:
      "Manual commit request with a large cold context and deterministic tool-prune choice",
    states: ["default", "cancel", "run", "tool-prune", "enter", "timeout"],
    async seed(paths, theme) {
      const cleanup = await activityWorktreeScenario.seed(paths, theme);
      if (cleanup) await cleanup();
      requests = [];
      const worktreePath = resolve(paths.project, "../worktree");
      await writeFile(join(worktreePath, "pending.txt"), "Uncommitted fixture change\n");
      const transcript = join(
        workspaceSessionDirectory(worktreePath, join(paths.cakeHome, "pi", "sessions")),
        "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl",
      );
      const original = await readFile(transcript, "utf8");
      const entries = original
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      const timestamp = new Date(0).toISOString();
      const assistant = entries.findLast(
        (entry) => entry.type === "message" && entry.message.role === "assistant",
      ).message;
      const additions = [
        {
          type: "message",
          id: "large-tool-call",
          parentId: entries.at(-1).id,
          timestamp,
          message: {
            ...assistant,
            content: [
              {
                type: "toolCall",
                id: "large-tool",
                name: "read",
                arguments: { path: "fixture.log" },
              },
            ],
          },
        },
        {
          type: "message",
          id: "large-tool-result",
          parentId: "large-tool-call",
          timestamp,
          message: {
            role: "toolResult",
            toolCallId: "large-tool",
            toolName: "read",
            content: [{ type: "text", text: "Fixture tool output. ".repeat(30_000) }],
            isError: false,
            timestamp: 0,
          },
        },
        {
          type: "message",
          id: "ready-for-commit",
          parentId: "large-tool-result",
          timestamp,
          message: {
            ...assistant,
            content: [{ type: "text", text: "The change is ready to commit." }],
          },
        },
        {
          type: "session_info",
          id: "confirmation-title",
          parentId: "ready-for-commit",
          timestamp,
          name: "Manual commit confirmation",
        },
      ];
      await writeFile(
        transcript,
        original + additions.map((entry) => JSON.stringify(entry)).join("\n") + "\n",
      );
      return openRequestInspectorFixture(paths, {
        holdResponse: true,
        beforeResponse: async (body) => {
          // Label classification is a separate utility request. Count only the
          // actual automatic agent turn, identified by its exact final user input.
          const parsed = JSON.parse(body);
          if (parsed.messages?.at(-1)?.content?.[0]?.text === "Commit this change.")
            requests.push(body);
        },
      });
    },
    async prepare(page, state) {
      await page.getByRole("button", { name: "Search sessions", exact: true }).click();
      const search = page.getByRole("dialog", { name: "Search sessions", exact: true });
      await search
        .getByRole("combobox", { name: "Search session titles" })
        .fill("Manual commit confirmation");
      await search.getByRole("option").filter({ hasText: "Manual commit confirmation" }).click();
      await page.getByRole("button", { name: "Model configuration", exact: true }).click();
      const changeModel = page.getByRole("button", { name: "Change model", exact: true });
      const modelSearch = page.getByLabel("Search presets and models");
      await expect(changeModel.or(modelSearch)).toBeVisible();
      if (await changeModel.isVisible()) await changeModel.click();
      await modelSearch.fill("Inspection fixture");
      await page
        .getByRole("button", { name: /Inspection fixture/ })
        .first()
        .click();
      const cap = page.getByTestId("worktree-pill");
      await cap.getByRole("button", { name: /^(?:Commit & merge|Merge)$/ }).click();
      await expect(cap.getByText("Run this agent request?")).toBeVisible();
      for (const name of ["Run", "Cancel", "Tool prune and run"])
        await expect(cap.getByRole("button", { name, exact: true })).toBeEnabled();
      if (state === "cancel") {
        await cap.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(cap.getByText("Run this agent request?")).toHaveCount(0);
        await expect(cap.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
        expect(requests).toHaveLength(0);
      } else if (state !== "default") {
        if (state === "enter")
          await cap.getByRole("group", { name: "Agent request confirmation" }).press("Enter");
        else if (state !== "timeout")
          await cap
            .getByRole("button", {
              name: state === "tool-prune" ? "Tool prune and run" : "Run",
              exact: true,
            })
            .click();
        await expect.poll(() => requests.length, { timeout: 20_000 }).toBe(1);
        expect(requests[0]).toContain("Commit this change.");
        expect(requests[0]).toContain("How should agents capture Cake UI changes?");
        expect(requests[0]).toContain("The change is ready to commit.");
        if (state === "tool-prune") expect(requests[0]).not.toContain("Fixture tool output.");
        else expect(requests[0]).toContain("Fixture tool output.");
        await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
        await expect(cap.getByText("Run this agent request?")).toHaveCount(0);
      }
      await page.mouse.move(1, 1);
    },
    region: (page) => page.locator('[data-slot="composer-dock"]'),
  };
})();

const pausedWorktreeScenario: VisualCaptureScenario = {
  name: "paused-worktree",
  description: "Real conflicted managed worktree, parked without active resolving presentation",
  states: ["default"],
  async seed(paths, theme) {
    const cleanup = await activityWorktreeScenario.seed(paths, theme);
    const worktreePath = resolve(paths.project, "../worktree");
    const git = (cwd: string, args: string[]) => promisify(execFile)("git", args, { cwd });
    await writeFile(join(worktreePath, "README.md"), "source change\n");
    await git(worktreePath, ["add", "README.md"]);
    await git(worktreePath, ["commit", "-m", "source change"]);
    await writeFile(join(paths.project, "README.md"), "target change\n");
    await git(paths.project, ["add", "README.md"]);
    await git(paths.project, ["commit", "-m", "target change"]);
    await git(worktreePath, ["rebase", "main"]).catch(() => undefined);
    if (
      (await git(worktreePath, ["diff", "--name-only", "--diff-filter=U"])).stdout.trim() !==
      "README.md"
    )
      throw new Error("Paused worktree fixture did not produce the intended README conflict");
    const storagePath = join(paths.cakeHome, "state", "worktrees.json");
    const storage = JSON.parse(await readFile(storagePath, "utf8"));
    storage.records[0].pendingStrategy = "preserve";
    storage.records[0].pendingAutomaticLanding = true;
    await writeFile(storagePath, JSON.stringify(storage));
    const transcript = join(
      workspaceSessionDirectory(worktreePath, join(paths.cakeHome, "pi", "sessions")),
      "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl",
    );
    await writeFile(
      transcript,
      `${await readFile(transcript, "utf8")}${JSON.stringify({
        type: "session_info",
        id: "paused-title",
        parentId: "assistant-1",
        timestamp: new Date(0).toISOString(),
        name: "Paused queue recovery",
      })}\n`,
    );
    return cleanup;
  },
  async prepare(page) {
    await page.getByRole("button", { name: "Search sessions", exact: true }).click();
    const search = page.getByRole("dialog", { name: "Search sessions", exact: true });
    await search
      .getByRole("combobox", { name: "Search session titles" })
      .fill("Paused queue recovery");
    await search.getByRole("option").filter({ hasText: "Paused queue recovery" }).click();
    const cap = page.getByTestId("worktree-pill");
    await expect(
      cap.getByText("Paused — conflict repair and fresh validation required."),
    ).toBeVisible();
    await expect(cap.getByRole("button", { name: "Resolving conflicts…" })).toHaveCount(0);
    await expect(cap.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator('[data-slot="composer-dock"]'),
};

/** Manual rebase conflict with the target advanced again: the widest paused action row. */
const pausedConflictWorktreeScenario: VisualCaptureScenario = {
  name: "paused-conflict-worktree",
  description: "Manual conflict pause showing every paused worktree action in the composer cap",
  states: ["default"],
  async seed(paths, theme) {
    const cleanup = await activityWorktreeScenario.seed(paths, theme);
    const worktreePath = resolve(paths.project, "../worktree");
    const git = (cwd: string, args: string[]) => promisify(execFile)("git", args, { cwd });
    await writeFile(join(worktreePath, "README.md"), "source change\n");
    await git(worktreePath, ["add", "README.md"]);
    await git(worktreePath, ["commit", "-m", "source change"]);
    await writeFile(join(paths.project, "README.md"), "target change\n");
    await git(paths.project, ["add", "README.md"]);
    await git(paths.project, ["commit", "-m", "target change"]);
    await git(worktreePath, ["rebase", "main"]).catch(() => undefined);
    if (
      (await git(worktreePath, ["diff", "--name-only", "--diff-filter=U"])).stdout.trim() !==
      "README.md"
    )
      throw new Error("Paused conflict fixture did not produce the intended README conflict");
    // Advance the target during repair so Rebase joins the paused actions.
    await writeFile(join(paths.project, "later.txt"), "Target moved during repair\n");
    await git(paths.project, ["add", "later.txt"]);
    await git(paths.project, ["commit", "-m", "target moved during repair"]);
    const transcript = join(
      workspaceSessionDirectory(worktreePath, join(paths.cakeHome, "pi", "sessions")),
      "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl",
    );
    await writeFile(
      transcript,
      `${await readFile(transcript, "utf8")}${JSON.stringify({
        type: "session_info",
        id: "paused-conflict-title",
        parentId: "assistant-1",
        timestamp: new Date(0).toISOString(),
        name: "Paused conflict repair",
      })}\n`,
    );
    return cleanup;
  },
  async prepare(page) {
    await page.getByRole("button", { name: "Search sessions", exact: true }).click();
    const search = page.getByRole("dialog", { name: "Search sessions", exact: true });
    await search
      .getByRole("combobox", { name: "Search session titles" })
      .fill("Paused conflict repair");
    await search.getByRole("option").filter({ hasText: "Paused conflict repair" }).click();
    const cap = page.getByTestId("worktree-pill");
    await expect(cap.getByText("Paused — conflict repair required.")).toBeVisible();
    for (const name of [
      "Rebase",
      "Commit & merge",
      "Merge & resolve",
      "Retry",
      "Dismiss",
      "Discard & resolve",
    ])
      await expect(cap.getByRole("button", { name, exact: true })).toBeVisible();
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator('[data-slot="composer-dock"]'),
};

const existingWorktreeTitles = [
  [
    "quick-run-route-guards-523811",
    "Quick-proxy run guards: log site failures and keep the proxy alive",
  ],
  [
    "run-pages-via-api-53c116",
    "Run pages: read run data through the public API instead of the store",
  ],
  ["team-capacity-c48410", "Team capacity (replace per-slice estimates with weekly capacity)"],
  [
    "planner-goal-prior-unified-ranking-9f2a71",
    "Planner tuning: per-goal first-visit priors and unified ranking",
  ],
  [
    "goal-activity-tab-prototypes-ef0b12",
    "Goal page Activity tab: HTML prototypes for the timeline",
  ],
  [
    "staging2-demo-combined-e31c4d",
    "Temp demo branch: all no-migration changes combined for staging",
  ],
  ["task-pr-state-machine-530341", "State machine library choice + task PR lifecycle states"],
  ["stats-whitespace-flower-sway-77ad20", "Stats page trailing whitespace + flower sway animation"],
  ["record-rejection-cause-b8e911", "Record rejection cause on rejected suggestions"],
  ["settings-search-keyboard-0c4f88", "Settings search keyboard navigation"],
  ["sidebar-unread-badges-14e7a2", "Sidebar unread badges for background sessions"],
  ["pdf-export-margins-6d2b90", "PDF export: respect page margins in print preview"],
  ["fix", "Fix"],
  ["dark-mode-chart-contrast-a1c3e5", "Dark mode chart contrast"],
] as const;

const existingWorktreePickerScenario: VisualCaptureScenario = {
  name: "existing-worktree-picker",
  description: "New-session existing worktree picker with a long list, filtering and no matches",
  states: ["default", "filtered", "empty", "keyboard"],
  async seed(paths, theme) {
    const git = (args: string[]) => promisify(execFile)("git", args, { cwd: paths.project });
    const sessionsRoot = join(paths.cakeHome, "pi", "sessions");
    await Promise.all([
      mkdir(paths.userData, { recursive: true }),
      mkdir(paths.project, { recursive: true }),
      mkdir(join(paths.cakeHome, "state"), { recursive: true }),
    ]);
    await git(["init", "-b", "main"]);
    await git(["config", "user.email", "cake@example.test"]);
    await git(["config", "user.name", "Cake Visual Fixture"]);
    await writeFile(join(paths.project, "README.md"), "Visual capture fixture\n");
    await git(["add", "-A"]);
    await git(["commit", "-m", "fixture"]);
    const records = [];
    for (const [index, [branch, title]] of existingWorktreeTitles.entries()) {
      const worktreePath = resolve(paths.project, `../worktrees/${branch}`);
      await git(["worktree", "add", "-b", `agent/${branch}`, worktreePath]);
      const timestamp = new Date(Date.UTC(2026, 0, 1) - index * 60_000).toISOString();
      const sessionId = `visual-existing-worktree-${index}`;
      const sessionDirectory = workspaceSessionDirectory(worktreePath, sessionsRoot);
      await mkdir(sessionDirectory, { recursive: true });
      await writeFile(
        join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
        [
          { type: "session", version: 3, id: sessionId, timestamp, cwd: worktreePath },
          { type: "session_info", id: "title", parentId: null, timestamp, name: title },
          {
            type: "message",
            id: "input",
            parentId: "title",
            timestamp,
            message: { role: "user", content: title, timestamp: 0 },
          },
        ]
          .map((entry) => JSON.stringify(entry))
          .join("\n") + "\n",
      );
      records.push({
        projectPath: paths.project,
        worktreePath,
        branch: `agent/${branch}`,
        baseBranch: "main",
        state: "active",
        createdAt: timestamp,
      });
    }
    await writeFile(
      join(paths.cakeHome, "state", "worktrees.json"),
      JSON.stringify({ schemaVersion: 1, records }),
    );
    await writeFile(
      join(paths.userData, "window-state.json"),
      windowState({ project: paths.project, theme }),
    );
    const timestamp = new Date(0).toISOString();
    await writeFile(
      join(paths.cakeHome, "state", "application.json"),
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          { path: paths.project, name: "project", addedAt: timestamp, lastOpenedAt: timestamp },
        ],
      }),
    );
  },
  async prepare(page, state) {
    await createSessionInProject(page, /^project\b/);
    const trigger = page.getByRole("button", { name: "Choose existing worktree" });
    await expect(trigger).toBeEnabled({ timeout: 20_000 });
    await trigger.click();
    await expect(existingWorktreePopover(page)).toBeVisible();
    const filter = page.getByRole("combobox", { name: "Filter worktrees" });
    if (state === "filtered") await filter.fill("run");
    if (state === "empty") await filter.fill("missing");
    if (state === "keyboard") {
      await filter.fill("page");
      await page.keyboard.press("ArrowDown");
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator("body"),
};

function existingWorktreePopover(page: Page) {
  return page
    .getByRole("dialog", { name: "Existing worktrees" })
    .or(page.getByRole("menu", { name: "Existing worktrees" }));
}

const contextOutlineScenario: VisualCaptureScenario = {
  name: "context-outline",
  description: "Cake Chat and Project Chat context sources, topic recall and active messages",
  states: ["default", "system", "project-chat", "composer", "composer-hover"],
  async seed(paths, theme) {
    await cakeChatScenario.seed(paths, theme);
    return openRequestInspectorFixture(paths);
  },
  async prepare(page, state) {
    await cakeChatScenario.prepare(page, "default");
    if (state === "project-chat") {
      await page
        .getByRole("button", { name: "Open Project Chat for visual-capture-project", exact: true })
        .click();
      await leaveRail(page);
    }
    const composer = page.getByRole("combobox", {
      name: state === "project-chat" ? "Message Project Chat" : "Message Cake Chat",
      exact: true,
    });
    await composer.fill("Keep the context view quiet and simple.");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(
      page.getByText("Request captured by the local inspection fixture.", { exact: true }),
    ).toBeVisible();
    const trigger = page.getByRole("button", { name: "Browse context", exact: true });
    if (state === "composer" || state === "composer-hover") {
      // Cake knows no cache lifetime for the local fixture's provider.
      await expect(trigger).toHaveAttribute("data-cache-state", "unknown");
      if (state === "composer-hover") {
        await trigger.hover();
        await expect(page.getByRole("tooltip")).toBeVisible();
      } else await page.mouse.move(1, 1);
      return;
    }
    await trigger.click();
    const dialog = page.getByRole("dialog", { name: "Context", exact: true });
    await expect(dialog.getByRole("button", { name: "Close context", exact: true })).toBeFocused();
    await dialog.getByRole("button", { name: "Model context", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "System prompt", exact: true })).toBeVisible();
    if (state === "system")
      await dialog.getByRole("button", { name: "System prompt", exact: true }).click();
    if (state === "project-chat") {
      await dialog.getByRole("button", { name: "Messages", exact: true }).click();
      await expect(dialog).toContainText("Keep the context view quiet and simple.");
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page, state) =>
    state === "composer" || state === "composer-hover"
      ? page.locator(".workbench-composer")
      : page.locator('[data-slot="context-inspector"]'),
};

const queuedPromptsScenario: VisualCaptureScenario = {
  name: "queued-prompts",
  description: "Quiet pending-message status and bounded queue above the shared chat composer",
  states: ["default", "bottom", "steering", "queued", "mixed", "popup", "edit"],
  async seed(paths, theme) {
    await cakeChatScenario.seed(paths, theme);
    return openRequestInspectorFixture(paths, { holdResponse: true });
  },
  async prepare(page, state) {
    await cakeChatScenario.prepare(page, "default");
    const input = page.getByRole("combobox", { name: "Message Cake Chat", exact: true });
    await input.fill("Review the implementation while I queue follow-up instructions.");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    const queue = page.getByRole("list", { name: "Queued prompts" });
    if (["steering", "queued", "mixed", "popup", "edit"].includes(state)) {
      const text =
        "Please review the queued-message UI refinement and preserve the original queue ordering, attachments, reference metadata and delivery behavior.\n\n" +
        "The preview should stay on one line, even when the full message contains several paragraphs. Open a compact popup to read or edit the entire message.\n\n" +
        "Keep the composer draft intact, and verify keyboard dismissal and both themes.";
      await input.fill(text);
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(queue.getByRole("listitem")).toHaveCount(1);
      if (state === "steering" || state === "mixed") {
        await queue.getByRole("button", { name: `Send now as steering: ${text}` }).click();
      }
      if (state === "steering" || state === "mixed") {
        await expect(queue.getByRole("status")).toHaveText("Waiting for agent");
      } else {
        await expect(queue.getByRole("status")).toHaveCount(0);
      }
      if (state === "popup" || state === "edit") {
        await queue.getByRole("button", { name: /^View queued message:/ }).click();
        const popup = page.getByRole("dialog", { name: "Queued message", exact: true });
        await expect(popup).toBeVisible();
        if (state === "edit") {
          await popup.getByRole("button", { name: "Edit", exact: true }).click();
          await expect(popup.getByRole("textbox", { name: "Queued message text" })).toBeFocused();
        }
      }
      if (state === "mixed") {
        await input.fill("Then verify queued follow-ups stay in FIFO order.");
        await page.getByRole("button", { name: "Send", exact: true }).click();
        await expect(queue.getByRole("listitem")).toHaveCount(2);
      }
    } else {
      for (let index = 1; index <= 20; index++) {
        await input.fill(`Follow-up ${index}: verify the implementation and report the results.`);
        await page.getByRole("button", { name: "Send", exact: true }).click();
        await expect(queue.getByRole("listitem")).toHaveCount(index);
      }
    }
    if (state === "bottom") {
      await queue.hover();
      await page.mouse.wheel(0, 2000);
      await expect(queue.getByRole("listitem").last()).toBeInViewport();
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page, state) =>
    state === "steering" || state === "queued" || state === "mixed"
      ? page.locator(".workbench-composer")
      : page.locator("body"),
};

const queuedAttentionScenario: VisualCaptureScenario = {
  name: "queued-attention",
  description:
    "A Needs attention pill opened while the agent runs queues as its named item; X restores it",
  states: ["default", "restored"],
  async seed(paths, theme) {
    const fixture = await queuedPromptsScenario.seed(paths, theme);
    const file = join(paths.cakeHome, "state", "application.json");
    const state = JSON.parse(await readFile(file, "utf8"));
    const cakeChatTodos = {
      selectedId: null,
      sequence: 0,
      deliveryToken: null,
      pending: [],
      items: [
        {
          id: "00000000-0000-4000-8000-000000000031",
          title: "Review the merge fix",
          description: "The worker finished; findings are ready.",
          status: "",
          state: "open",
          needsAttention: true,
          attentionReason: "Review the merge fix findings",
          revision: 0,
          associations: [],
        },
      ],
    };
    await writeFile(
      file,
      JSON.stringify({
        version: 9,
        data: { ...defaultApplicationState(), ...state.data, cakeChatTodos },
      }),
    );
    return fixture;
  },
  async prepare(page, state) {
    const input = page.getByRole("combobox", { name: "Message Cake Chat", exact: true });
    await expect(input).toBeVisible({ timeout: 20_000 });
    await input.fill("Review the implementation while I open an attention item.");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    // Click only once the agent runs the message, so the opened item queues behind it.
    await expect(page.getByText(/, sending$/)).toHaveCount(0, { timeout: 20_000 });
    await page.getByRole("button", { name: "Open attention: Review the merge fix" }).click();
    const queue = page.getByRole("list", { name: "Queued prompts" });
    await expect(
      queue.getByRole("button", {
        name: "View queued message: Needs attention: Review the merge fix",
      }),
    ).toBeVisible();
    await expect(queue.getByRole("img", { name: "Needs attention item" })).toBeVisible();
    if (state === "restored") {
      await queue
        .getByRole("button", {
          name: "Cancel queued message: Needs attention: Review the merge fix",
        })
        .click();
      await expect(
        page.getByRole("button", { name: "Open attention: Review the merge fix" }),
      ).toBeVisible();
      await expect(page.getByRole("list", { name: "Queued prompts" })).toHaveCount(0);
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page, state) =>
    state === "restored" ? page.locator("body") : page.locator(".workbench-composer"),
};

const queuedAgentPromptsScenario: VisualCaptureScenario = {
  ...assistantMarkdownCode,
  name: "queued-agent-prompts",
  description: "Incoming and scheduled messages alongside the user’s queue",
  states: ["default", "scheduled"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    // Resume on the local provider rather than the markdown fixture's display-only model.
    const transcript = join(
      workspaceSessionDirectory(paths.project, join(paths.cakeHome, "pi", "sessions")),
      "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl",
    );
    await writeFile(
      transcript,
      (await readFile(transcript, "utf8")).replace(
        '"api":"anthropic-messages","provider":"anthropic","model":"visual-fixture"',
        '"api":"openai-completions","provider":"inspection-fixture","model":"inspection-fixture"',
      ),
    );
    const directory = join(paths.project, ".pi", "extensions");
    await mkdir(directory, { recursive: true });
    const message = encodeCrossSessionMessage("Background subagent complete: Read-only research", {
      version: 1,
      messageId: "f6debbbd-ced1-4a12-b0f7-fb60c292c623",
      threadId: "8358c2b7-bd3c-42ee-9fec-fcb726b66c18",
      sequence: 1,
      expectsResponse: false,
      sender: { kind: "project-session", sessionId: "reviewer", title: "Reviewer" },
    });
    // The same real Pi extension boundary used by queued-messages.smoke.spec.ts.
    await writeFile(
      join(directory, "queue-fixture.ts"),
      `export default function(pi) { pi.registerCommand("fixture-agent", { description: "Queue the agent fixture", handler: async () => { pi.sendUserMessage(${JSON.stringify(message)}, { deliverAs: "followUp" }); } }); }`,
    );
    return openRequestInspectorFixture(paths, { holdResponse: true });
  },
  async prepare(page, state) {
    await assistantMarkdownCode.prepare(page, "default");
    const input = page.getByRole("combobox", { name: "Message", exact: true });
    const send = async (text: string) => {
      await input.fill(text);
      await input.press("Enter");
      await expect(input).toHaveValue("");
    };
    await send("Review the implementation while I queue follow-ups.");
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    await send("/fixture-agent");
    if (state === "scheduled") {
      await send("/schedule 20m Check the review comments.");
      await send("/schedule 1h Verify the build and report any failures.");
      await send("Please check the queued follow-up controls.");
      await expect(
        page.getByRole("list", { name: "Queued prompts" }).getByRole("listitem"),
      ).toHaveCount(1);
      await page.getByRole("button", { name: "1 message, 2 scheduled" }).click();
      await expect(
        page.getByRole("region", { name: "Scheduled messages" }).getByRole("listitem"),
      ).toHaveCount(2);
      await page.mouse.move(1, 1);
      return;
    }
    await page.getByRole("button", { name: "1 message", exact: true }).click();
    const messages = page.getByRole("region", { name: "Messages from other sessions" });
    const queue = page.getByRole("list", { name: "Queued prompts" });
    const indicator = messages.getByRole("img", { name: "Agent-generated message" });
    await expect(indicator).toBeVisible();
    await send("Please check the queued follow-up controls.");
    await expect(queue.getByRole("listitem")).toHaveCount(1);
    const edit = queue.getByRole("button", { name: /^Edit queued prompt:/ });
    await expect(edit).toBeVisible();
    // Both rows give their marker or edit button the same space.
    expect((await indicator.boundingBox())?.width).toBe((await edit.boundingBox())?.width);
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator("body"),
};

const scheduledPromptsScenario: VisualCaptureScenario = {
  name: "scheduled-prompts",
  description:
    "Cake Chat's own scheduled and recurring check-ins behind the activity button (states: idle, running, running-expanded)",
  states: ["idle", "running", "running-expanded"],
  async seed(paths, theme) {
    await cakeChatScenario.seed(paths, theme);
    // Durable schedules relative to launch; countdown digits vary by a few seconds per run.
    const now = Date.now();
    const at = (milliseconds: number) => new Date(now + milliseconds).toISOString();
    await writeFile(
      join(paths.cakeHome, "state", "scheduled-messages.json"),
      `${JSON.stringify({
        version: 1,
        data: [
          {
            id: "6f0e3c43-9d0a-4f4e-8a55-0d5a3b7c2a11",
            targetSessionId: CAKE_CHAT_SESSION_ID,
            text: "Check the PR status and report progress.",
            sendAt: at(10 * 60_000),
            createdAt: at(0),
            createdBySessionId: CAKE_CHAT_SESSION_ID,
            repeatEverySeconds: 600,
          },
          {
            id: "8de1a807-dc99-49ee-8d35-7a3ed20bef06",
            targetSessionId: CAKE_CHAT_SESSION_ID,
            text: "Post the daily summary to the Workboard.",
            sendAt: at(80 * 60_000),
            createdAt: at(0),
            createdBySessionId: CAKE_CHAT_SESSION_ID,
          },
        ],
      })}\n`,
    );
    return openRequestInspectorFixture(paths, { holdResponse: true });
  },
  async prepare(page, state) {
    await cakeChatScenario.prepare(page, "default");
    const group = page.getByRole("region", { name: "Scheduled messages" });
    const pill = page.getByRole("button", { name: "2 scheduled" });
    await expect(pill).toBeVisible();
    if (state !== "idle") {
      const input = page.getByRole("combobox", { name: "Message Cake Chat", exact: true });
      await input.fill("Review the implementation while I queue follow-up instructions.");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
      await input.fill("Then rebase onto main and rerun the focused tests.");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(pill).toBeVisible();
      // Follow-ups queue by default; explicitly steer this one for the mixed-lane capture.
      await page
        .getByRole("button", {
          name: "Send now as steering: Then rebase onto main and rerun the focused tests.",
        })
        .click();
      await expect(page.getByRole("group", { name: "Steering" }).getByRole("listitem")).toHaveCount(
        1,
      );
      await expect(group.getByRole("listitem")).toHaveCount(0);
    }
    if (state === "running-expanded") await pill.click();
    await expect(group.getByRole("listitem")).toHaveCount(state === "running-expanded" ? 2 : 0);
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator("body"),
};

const taskInputAttachmentsScenario: VisualCaptureScenario = {
  name: "task-input-attachments",
  description: "Shared screenshot and large-paste attachments with a private text preview",
  states: ["default", "preview", "project"],
  async seed(paths, theme) {
    await cakeChatScenario.seed(paths, theme);
  },
  async prepare(page, state) {
    await assistantMarkdownCode.prepare(page, "default");
    // A screenshot of this isolated fixture, never the user's actual desktop.
    const screenshot = (await page.screenshot({ animations: "disabled", type: "png" })).toString(
      "base64",
    );
    if (state !== "project") {
      await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
      await expect(page.getByRole("navigation", { name: "Conversation identity" })).toContainText(
        "Cake Chat",
      );
    }
    const input = page.getByRole("combobox", {
      name: state === "project" ? "Message" : "Message Cake Chat",
      exact: true,
    });
    await input.evaluate((element, data) => {
      const clipboardData = new DataTransfer();
      clipboardData.items.add(
        new File(
          [Uint8Array.from(atob(data), (character) => character.charCodeAt(0))],
          "build-screenshot.png",
          { type: "image/png" },
        ),
      );
      element.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    }, screenshot);
    await expect(
      page.getByRole("button", { name: "View build-screenshot.png enlarged", exact: true }),
    ).toBeVisible();
    const log = Array.from({ length: 72 }, (_, index) => {
      const time = `10:42:${String(index % 60).padStart(2, "0")}`;
      return index === 14
        ? `[${time}] ERROR build: Cannot resolve './config/runtime.json'`
        : `[${time}] ${index < 14 ? "INFO" : "DEBUG"} build step ${index + 1}: ${index < 14 ? "checking module dependencies" : "collecting diagnostic context"}`;
    }).join("\n");
    await input.evaluate((element, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      element.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    }, log);
    await expect(input).toHaveValue("");
    await input.fill(
      state === "project"
        ? "Find the cause of this build failure and recommend a fix."
        : "Investigate this build failure in a Project Session.",
    );
    const pastedChip = page.getByRole("button", { name: /^Pasted text/ });
    await expect(pastedChip).toBeVisible();
    if (state === "preview") {
      await pastedChip.click();
      await expect(page.locator('[data-cake-private-preview="true"]')).toContainText(
        "Opening this preview does not change what the model can read.",
      );
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator(".workbench-composer"),
};

const newSessionScenario: VisualCaptureScenario = {
  name: "new-session",
  description: "Searchable Cake Chat and Project destination dialog",
  states: ["default", "hover", "selected-hover", "filtered", "empty"],
  async seed(paths, theme) {
    await cakePromptsSettingsScenario.seed(paths, theme);
    const timestamp = new Date(0).toISOString();
    await writeFile(
      join(paths.cakeHome, "state", "application.json"),
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          { path: paths.project, name: "Cake", addedAt: timestamp, lastOpenedAt: timestamp },
          {
            path: resolve(paths.project, "../website"),
            name: "Website",
            addedAt: timestamp,
            lastOpenedAt: timestamp,
          },
          {
            path: resolve(paths.project, "../research"),
            name: "Research",
            addedAt: timestamp,
            lastOpenedAt: timestamp,
          },
        ],
      }),
    );
  },
  async prepare(page, state) {
    // Launch always opens global Cake Chat (40566199).
    await page
      .getByRole("combobox", { name: "Message Cake Chat", exact: true })
      .waitFor({ state: "visible", timeout: 20_000 });
    await page.keyboard.press(process.platform === "darwin" ? "Meta+N" : "Control+N");
    const filter = page.getByRole("combobox", { name: "Filter projects" });
    await expect(filter).toBeFocused();
    if (state === "filtered" || state === "empty")
      await filter.fill(state === "filtered" ? "web" : "missing");
    await page.waitForFunction(() => document.fonts.status === "loaded");
    if (state === "hover") {
      await page.getByRole("option", { name: /^Research/ }).hover();
    } else if (state === "selected-hover") {
      await page.keyboard.press("ArrowDown");
      await page.getByRole("dialog").getByRole("option", { selected: true }).hover();
    } else {
      await page.mouse.move(1, 1);
    }
  },
  region(page) {
    return page.getByRole("dialog", { name: "New session", exact: true }).locator(":scope > div");
  },
};

async function writeSearchSession(
  paths: ScenarioFixturePaths,
  project: string,
  sessionId: string,
  title: string,
) {
  const timestamp = new Date(0).toISOString();
  const directory = workspaceSessionDirectory(project, join(paths.cakeHome, "pi", "sessions"));
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
    [
      { type: "session", version: 3, id: sessionId, timestamp, cwd: project },
      { type: "session_info", id: "title", parentId: null, timestamp, name: title },
      {
        type: "message",
        id: "user-1",
        parentId: "title",
        timestamp,
        message: {
          role: "user",
          content: [{ type: "text", text: `Work on ${title}` }],
          timestamp: 0,
        },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n") + "\n",
  );
}

const sessionSearchScenario: VisualCaptureScenario = {
  name: "session-search",
  description: "Deterministic session title picker across registered projects",
  states: ["default", "filtered", "empty"],
  async seed(paths, theme) {
    await cakePromptsSettingsScenario.seed(paths, theme);
    const website = resolve(paths.project, "../website");
    const timestamp = new Date(0).toISOString();
    await mkdir(website, { recursive: true });
    await writeFile(
      join(paths.cakeHome, "state", "application.json"),
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          { path: paths.project, name: "Cake", addedAt: timestamp, lastOpenedAt: timestamp },
          { path: website, name: "Website", addedAt: timestamp, lastOpenedAt: timestamp },
        ],
      }),
    );
    for (const [index, title] of [
      "Session search",
      "Search dialog keyboard",
      "Workspace layout",
      "Website search",
    ].entries()) {
      await writeSearchSession(
        paths,
        index === 3 ? website : paths.project,
        `visual-session-search-${index}`,
        title,
      );
    }
  },
  async prepare(page, state) {
    await page
      .getByRole("navigation", { name: "Projects and global utilities" })
      .getByRole("button", { name: "Search sessions", exact: true })
      .click();
    const filter = page.getByRole("combobox", { name: "Search session titles" });
    await expect(filter).toBeFocused();
    await expect(page.getByRole("listbox", { name: "Sessions" }).getByRole("option")).toHaveCount(
      4,
    );
    if (state === "filtered" || state === "empty")
      await filter.fill(state === "filtered" ? "srch dlg" : "missing");
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region(page) {
    return page
      .getByRole("dialog", { name: "Search sessions", exact: true })
      .locator(":scope > div");
  },
};

/** Composer entry points of the shared session destination picker, opened from a Project Session. */
const sessionDestinationPickersScenario: VisualCaptureScenario = {
  name: "session-destination-pickers",
  description:
    "Shared project/session picker from Move draft and Insert session reference, with projects collapsed",
  states: ["draft-move", "session-reference"],
  async seed(paths, theme) {
    await sessionSearchScenario.seed(paths, theme);
    const docs = resolve(paths.project, "../docs");
    const website = resolve(paths.project, "../website");
    const timestamp = new Date(0).toISOString();
    await mkdir(docs, { recursive: true });
    await writeFile(
      join(paths.cakeHome, "state", "application.json"),
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          { path: paths.project, name: "Cake", addedAt: timestamp, lastOpenedAt: timestamp },
          { path: docs, name: "Docs", addedAt: timestamp, lastOpenedAt: timestamp },
          { path: website, name: "Website", addedAt: timestamp, lastOpenedAt: timestamp },
        ],
      }),
    );
    await writeSearchSession(paths, docs, "visual-session-destination-docs", "Update guide");
  },
  async prepare(page, state, application) {
    if (!application) throw new Error("Composer native menus require Electron");
    await openSeededSession(page, "Cake", "Session search");
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    await expect(composer).toBeVisible({ timeout: 20_000 });
    await composer.fill("Draft to route to another session");
    const action = state === "draft-move" ? "Move draft to session…" : "Insert session reference";
    // Choose the native menu item without showing an OS popup.
    await application.evaluate(({ Menu }, label) => {
      const build = Menu.buildFromTemplate.bind(Menu);
      Menu.buildFromTemplate = (template) => {
        const menu = build(template);
        const item = menu.items.find((entry) => entry.label === label);
        if (item)
          menu.popup = (options) => {
            item.click();
            options?.callback?.();
          };
        return menu;
      };
    }, action);
    await composer.click({ button: "right" });
    const name = state === "draft-move" ? "Move draft to session" : "Session reference";
    await expect(page.getByRole("dialog", { name })).toBeVisible();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region(page) {
    return page.locator("body");
  },
};

const sessionSearchHeightQueries = [
  { state: "one", query: "keyboard", count: 1 },
  { state: "few", query: "release", count: 5 },
  { state: "many", query: "", count: 20 },
  { state: "empty", query: "missing", count: 0 },
] as const;

const sessionSearchHeightScenario: VisualCaptureScenario = {
  name: "session-search-height",
  description: "Session search dialog frame with one, a few, many and no matching sessions",
  states: sessionSearchHeightQueries.map(({ state }) => state),
  async seed(paths, theme) {
    await sessionSearchScenario.seed(paths, theme);
    for (const [index, title] of [
      "Release notes draft",
      "Release checklist",
      "Release build fix",
      "Release tagging",
      "Release announcement",
      "Sidebar polish",
      "Composer attachments",
      "Model picker",
      "Terminal workflow",
      "Theme gallery",
      "Browser sharing",
      "Dictation input",
      "Project settings",
      "Workboard cards",
      "Activity rows",
      "Title bar alignment",
    ].entries())
      await writeSearchSession(paths, paths.project, `visual-session-search-extra-${index}`, title);
  },
  async prepare(page, state) {
    const target = sessionSearchHeightQueries.find((entry) => entry.state === state);
    if (!target) throw new Error(`Unknown session-search-height state: ${state}`);
    const { query, count } = target;
    await page
      .getByRole("navigation", { name: "Projects and global utilities" })
      .getByRole("button", { name: "Search sessions", exact: true })
      .click();
    const filter = page.getByRole("combobox", { name: "Search session titles" });
    await expect(filter).toBeFocused();
    const options = page.getByRole("dialog").getByRole("option");
    await expect(options).toHaveCount(20);
    await filter.fill(query);
    await expect(options).toHaveCount(count);
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page
      .getByRole("dialog", { name: "Search sessions", exact: true })
      .evaluate((dialog) =>
        Promise.all(
          dialog.getAnimations({ subtree: true }).map((animation) => animation.finished),
        ).then(() => undefined),
      );
    await page.mouse.move(1, 1);
  },
  region: (page, state) => sessionSearchScenario.region(page, state),
};

const projectCustomInstructionsScenario: VisualCaptureScenario = {
  name: "project-custom-instructions",
  description: "Personal project instructions in the Project Settings dialog",
  states: ["default", "browser"],
  seed: (paths, theme) => cakePromptsSettingsScenario.seed(paths, theme),
  async prepare(page, state, application) {
    if (!application) throw new Error("Project settings capture requires Electron");
    await application.evaluate(({ Menu }) => {
      const build = Menu.buildFromTemplate.bind(Menu);
      Menu.buildFromTemplate = (template) => {
        const menu = build(template);
        const settings = menu.items.find((item) => item.label === "Project Settings…");
        if (settings) {
          Menu.buildFromTemplate = build;
          menu.popup = (options) => {
            settings.click(settings, options!.window!, { triggeredByAccelerator: false });
            options?.callback?.();
          };
        }
        return menu;
      };
    });
    await page
      .getByRole("navigation", { name: "Projects and global utilities" })
      .getByRole("button", { name: /^Open Project Chat for / })
      .first()
      .click({ button: "right" });
    await page.getByRole("dialog", { name: /settings/ }).waitFor({ state: "visible" });
    await page.waitForFunction(() => document.fonts.status === "loaded");
    if (state === "browser") {
      await page.getByRole("textbox", { name: "Home page", exact: true }).scrollIntoViewIfNeeded();
    }
  },
  region(page) {
    return page.getByRole("dialog", { name: /settings/ });
  },
};

const dictationInputScenario: VisualCaptureScenario = {
  name: "dictation-input",
  description: "Real Chat composer with dictation and voice mode in the leading toolbar",
  states: ["default", "preparing", "error", "speaking", "wrapped", "muted"],
  environment: conversationCountdownScenario.environment,
  seed: conversationCountdownScenario.seed,
  async prepare(page, state, application) {
    await conversationEntryScenario.prepare(page, "default", application);
    // Replace only the browser audio boundary; drive the real dictation workflow and PCM meter.
    await page.evaluate((state) => {
      const source = new AudioContext();
      const stream = source.createMediaStreamDestination().stream;
      navigator.mediaDevices.getUserMedia = async () => {
        if (state === "preparing") await new Promise(() => {});
        if (state === "error") throw new Error("Microphone unavailable");
        return stream;
      };
      const WorkletNode = AudioWorkletNode;
      globalThis.AudioWorkletNode = class extends WorkletNode {
        constructor(context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
          super(context, name, options);
          this.port.addEventListener("message", (event) => {
            if (event.isTrusted) event.stopImmediatePropagation();
          });
          Object.assign(globalThis, { visualDictationProcessor: this });
        }
      };
    }, state);
    // Startup can finish opening the seeded session after its transcript is visible.
    // Retry navigation if that one-time completion returns us to chat.
    await expect(async () => {
      const section = page.getByRole("button", { name: /Voice & Dictation/ });
      if (!(await section.isVisible()))
        await page.getByRole("button", { name: "Settings", exact: true }).click();
      await section.click({ timeout: 1000 });
      await expect(page.getByRole("switch", { name: "Dictation mode" })).toBeVisible({
        timeout: 1000,
      });
    }).toPass({ timeout: 15_000 });
    await page.getByRole("switch", { name: "Dictation mode" }).click();
    await page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await page
      .getByRole("navigation", { name: "Projects and global utilities" })
      .getByRole("button", { name: "Search sessions", exact: true })
      .click();
    await page
      .getByRole("dialog", { name: "Search sessions", exact: true })
      .locator('[data-session-id="visual-conversation-entry"]')
      .getByRole("option")
      .click();
    const input = page.getByRole("combobox", { name: "Message", exact: true });
    await input.fill(
      state === "wrapped"
        ? "Let’s refine the voice conversation together. The dictation bars sit in the bottom-left toolbar, while this longer dictated message wraps at the normal left edge of the input."
        : "Let’s refine the voice conversation together.",
    );
    if (state === "preparing") {
      const control = page.getByRole("button", { name: "Mute dictation", exact: true });
      await expect(control).toHaveAttribute("aria-busy", "true");
      await expect(control.locator('[role="status"]')).toBeVisible();
      await page.mouse.move(1, 1);
      return;
    }
    if (state === "error") {
      const control = page.getByRole("button", { name: "Retry dictation", exact: true });
      await expect(control).toHaveClass(/text-destructive/);
      await expect(
        page.locator('[data-slot="dictation-indicator"] [aria-live="polite"]'),
      ).toHaveText("Microphone unavailable");
      await page.mouse.move(1, 1);
      return;
    }
    await expect(page.locator('[data-slot="dictation-indicator"]')).toHaveText("Listening");
    await expect(page.locator('[data-slot="voice-meter"]')).toBeVisible();
    if (state === "muted") {
      await page.getByRole("button", { name: "Mute dictation", exact: true }).click();
      await expect(
        page.getByRole("button", { name: "Unmute dictation", exact: true }),
      ).toBeVisible();
      await page.mouse.move(1, 1);
      return;
    }
    await page.evaluate((speaking) => {
      const processor = Reflect.get(globalThis, "visualDictationProcessor") as AudioWorkletNode;
      processor.port.dispatchEvent(
        new MessageEvent("message", { data: new Float32Array(800).fill(speaking ? 0.09 : 0) }),
      );
    }, state === "speaking");
    await expect
      .poll(() =>
        page
          .locator('[data-slot="voice-meter-bar"]')
          .evaluateAll((bars) =>
            Math.max(...bars.map((bar) => bar.getBoundingClientRect().height)),
          ),
      )
      .toBeCloseTo(state === "speaking" ? 9.25 : 2.16, 0);
    await page.mouse.move(1, 1);
  },
  region: conversationEntryScenario.region,
};

const compactComposerScenario: VisualCaptureScenario = {
  name: "compact-composer",
  description: "Annotation composer alignment and native expansion",
  states: ["annotation-placeholder", "annotation-text", "annotation-multiline"],
  environment: dictationInputScenario.environment,
  async seed(paths, theme) {
    await dictationInputScenario.seed(paths, theme);
    // Composer fixtures exercise writing controls, not model onboarding.
    const stateFile = join(paths.cakeHome, "state", "application.json");
    const state = JSON.parse(await readFile(stateFile, "utf8"));
    await writeFile(
      stateFile,
      JSON.stringify({
        ...state,
        utilityModel: { provider: "conversation-visual", modelId: "fixture", thinkingLevel: "off" },
      }),
    );
    const directory = workspaceSessionDirectory(
      paths.project,
      join(paths.cakeHome, "pi", "sessions"),
    );
    const file = join(directory, "1970-01-01T00-00-00-000Z_visual-conversation-entry.jsonl");
    await writeFile(
      file,
      (await readFile(file, "utf8")) +
        JSON.stringify({
          type: "message",
          id: "compact-composer-passage",
          parentId: "history",
          timestamp: new Date(0).toISOString(),
          message: {
            role: "assistant",
            content: [
              { type: "text", text: "widgets.instantiate accepts a skillTemplate plus content." },
            ],
            api: "openai-completions",
            provider: "conversation-visual",
            model: "fixture",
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
          },
        }) +
        "\n",
    );
  },
  async prepare(page, state, application) {
    await dictationInputScenario.prepare(page, "default", application);
    // Each writing target stops its previous capture. Give the next target fresh tracks.
    await page.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () =>
        new AudioContext().createMediaStreamDestination().stream;
    });
    await page.getByRole("button", { name: "Mute dictation", exact: true }).click();
    if (!application) throw new Error("Annotation selection requires Electron");
    // Keep the real selection and context-menu workflow; replace only the native popup.
    await chooseNextNativeMenuItem(application, "Add annotation");
    const message = page.getByText("widgets.instantiate accepts a skillTemplate plus content.", {
      exact: true,
    });
    // Select a plain word (the first is a file link) and open its real context menu there.
    const word = await message.evaluate((element) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const offset = node.textContent?.indexOf("plus") ?? -1;
        if (offset < 0) continue;
        const range = document.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + 4);
        const word = range.getBoundingClientRect();
        const box = element.getBoundingClientRect();
        return {
          x: word.left - box.left + word.width / 2,
          y: word.top - box.top + word.height / 2,
        };
      }
      throw new Error("Missing annotation target word");
    });
    await message.dblclick({ position: word });
    await message.click({ button: "right", position: word });
    const dialog = page.getByRole("dialog", { name: "Add annotation", exact: true });
    const input = dialog.getByRole("textbox", { name: "Annotation comment", exact: true });
    await input.fill("");
    await expect(input).toBeFocused();
    if (state === "annotation-text")
      await input.pressSequentially("whats the difference between this");
    if (state === "annotation-multiline")
      await input.fill("First line\nSecond line\nThird line\nFourth line");
    await page.mouse.move(1, 1);
  },
  region: (page) => page.getByRole("dialog", { name: "Add annotation", exact: true }),
};

const dictationSettingsScenario: VisualCaptureScenario = {
  name: "voice-dictation-settings",
  description:
    "Shared voice/dictation recognition, processing mode and local custom vocabulary settings",
  states: ["default", "vocabulary", "vocabulary-edit"],
  seed: assistantMarkdownCode.seed,
  async prepare(page, state) {
    await assistantMarkdownCode.prepare(page, "default");
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: /Voice & Dictation/ }).click();
    await page.getByRole("heading", { name: "Voice & Dictation", exact: true }).waitFor();
    if (state !== "default") {
      await page.getByRole("button", { name: "Add word", exact: true }).click();
      await page.getByLabel("Preferred spelling", { exact: true }).fill("Binks");
      await page
        .getByLabel("Aliases / common misrecognitions (optional)", { exact: true })
        .fill("Banks");
      if (state === "vocabulary") {
        await page.getByRole("button", { name: "Save word", exact: true }).click();
        await expect(page.getByRole("button", { name: "Edit Binks", exact: true })).toBeVisible();
      }
      await page
        .locator("#setting-dictation-vocabulary")
        .evaluate((element) => element.scrollIntoView({ block: "start" }));
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
  },
  region: cakePromptsSettingsScenario.region,
};

const speechInputSettingsScenario: VisualCaptureScenario = {
  name: "speech-input-settings",
  description: "Speech input sensitivity and cohesive advanced controls at resizable pane widths",
  states: ["default", "collapsed", "lower", "interruptions-off"],
  seed: assistantMarkdownCode.seed,
  async prepare(page, state) {
    await dictationSettingsScenario.prepare(page, "default");
    const disclosure = page.getByRole("button", { name: "Advanced speech input", exact: true });
    if (state !== "collapsed") await disclosure.click();
    await page
      .locator("#speech-input-settings-title")
      .evaluate((element) => element.scrollIntoView({ block: "start" }));
    const interruptions = page.getByRole("switch", { name: "Let speech interrupt answers" });
    if (state === "lower") {
      await interruptions.click();
      await page
        .getByRole("switch", { name: "Allow short interruption commands" })
        .scrollIntoViewIfNeeded();
    }
    if (state === "interruptions-off") {
      await expect(interruptions).not.toBeChecked();
      await page
        .getByRole("button", { name: "Reset speech input settings" })
        .scrollIntoViewIfNeeded();
    }
    await page.mouse.move(1, 1);
  },
  region: cakePromptsSettingsScenario.region,
};

async function openNetworkSettings(page: Page) {
  await page.getByRole("button", { name: "Settings", exact: true }).waitFor({ timeout: 20_000 });
  await page.waitForFunction(() => document.fonts.status === "loaded");
  await page.waitForTimeout(1_000);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const network = page.getByRole("button", { name: "Network & privacy" });
  // Below 620 px a select replaces the list of sections.
  const sections = page.getByRole("combobox", { name: "Settings section", exact: true });
  await network.or(sections).first().waitFor({ state: "visible", timeout: 20_000 });
  if (await sections.isVisible()) await sections.selectOption({ label: "Network & privacy" });
  else await network.click();
}

const serverClientSettingsScenario: VisualCaptureScenario = {
  name: "server-client-settings",
  description: "Real local backend selection and browser sharing controls in Network & privacy",
  states: ["backend", "sharing", "sharing-google", "sharing-google-confirm"],
  seed: (paths, theme) => cakePromptsSettingsScenario.seed(paths, theme),
  async prepare(page, state) {
    await openNetworkSettings(page);
    const section =
      state === "backend"
        ? page.getByRole("region", { name: "Cake backend" })
        : page.locator("#setting-browser-sharing");
    await section.waitFor({ state: "visible", timeout: 20_000 });
    await section.scrollIntoViewIfNeeded();
    if (state.startsWith("sharing-google")) {
      await page
        .getByLabel("Browser sharing port", { exact: true })
        .fill(String(await freeLocalPort()));
      await page
        .getByLabel("Internet address", { exact: true })
        .fill("https://laptop.your-tailnet.ts.net");
      await page.getByRole("switch", { name: "Google sign-in" }).click();
      await page
        .getByRole("textbox", { name: "Google web client ID" })
        .fill("personal.apps.googleusercontent.com");
      await page.getByRole("textbox", { name: "Allowed Google accounts" }).fill("you@gmail.com");
      await page.getByRole("button", { name: "Save allowed accounts" }).click();
      const confirm = page.getByRole("button", { name: "Give full access", exact: true });
      await confirm.waitFor();
      if (state === "sharing-google") {
        await confirm.click();
        await page.getByRole("switch", { name: "Enable browser sharing" }).click();
        await expect(section.getByRole("status")).toContainText("Serving — ");
        await section.scrollIntoViewIfNeeded();
      }
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
  },
  region(page, state) {
    return state.endsWith("-confirm")
      ? page.getByRole("alertdialog")
      : page.locator("#settings-content-scroll");
  },
};

const passkeySettingsScenario: VisualCaptureScenario = {
  name: "passkey-settings",
  description: "Passkeys in Network & privacy, from no device to adding, renaming and removing one",
  states: [
    "default",
    "empty",
    "add",
    "rename",
    "remove",
    "address",
    "google-off",
    "address-google-off",
  ],
  async seed(paths, theme) {
    await cakePromptsSettingsScenario.seed(paths, theme);
    await seedInternetSharing(paths, { google: true, passkeys: true });
  },
  async prepare(page, state) {
    await openNetworkSettings(page);
    const share = page.getByRole("switch", { name: "Enable browser sharing" });
    await expect(share).toBeEnabled();
    const passkeys = page.getByRole("region", { name: "Passkeys" });
    if (state === "address") {
      await page
        .getByLabel("Internet address", { exact: true })
        .fill("https://studio.your-tailnet.ts.net");
      await page.getByRole("button", { name: "Save changes" }).click();
      await page.getByRole("alertdialog", { name: "Change the internet address?" }).waitFor();
    } else if (state === "address-google-off") {
      await page
        .getByLabel("Internet address", { exact: true })
        .fill("https://old-name.your-tailnet.ts.net");
      await page.getByRole("switch", { name: "Google sign-in" }).click();
      await page.getByRole("button", { name: "Save changes" }).click();
      await page.getByRole("alertdialog", { name: "Change who can sign in?" }).waitFor();
    } else if (state === "google-off") {
      await page.getByRole("switch", { name: "Google sign-in" }).click();
      await page.getByRole("button", { name: "Save changes" }).click();
      await page.getByRole("alertdialog", { name: "Turn off Google sign-in?" }).waitFor();
    } else {
      await share.click();
      await expect(share).toBeChecked();
    }
    if (state === "empty")
      for (const name of ["iPhone", "Kitchen iPad"]) {
        await passkeys.getByRole("button", { name: `Remove ${name}` }).click();
        await page.getByRole("button", { name: "Remove", exact: true }).click();
        await expect(passkeys.getByText(name, { exact: true })).toHaveCount(0);
      }
    if (state === "add") {
      await passkeys.getByRole("button", { name: "Add a device" }).click();
      const code = page.getByRole("img", { name: "Code that adds one device" });
      await expect(code).toHaveJSProperty("naturalWidth", 224);
    }
    if (state === "rename") await passkeys.getByRole("button", { name: "Rename iPhone" }).click();
    if (state === "remove") await passkeys.getByRole("button", { name: "Remove iPhone" }).click();
    if (["default", "empty"].includes(state)) await passkeys.scrollIntoViewIfNeeded();
    await page.mouse.move(1, 1);
    await page.waitForFunction(() => document.fonts.status === "loaded");
  },
  region: (page, state) =>
    ["default", "empty"].includes(state)
      ? page.locator("#settings-content-scroll")
      : page.getByRole(["add", "rename"].includes(state) ? "dialog" : "alertdialog"),
};

export const widgetAttachmentsScenario: VisualCaptureScenario = {
  name: "widget-attachments",
  description: "One saved widget shared through four resizable chat slots",
  states: ["default"],
  async seed(paths, theme) {
    const source = `import { useState } from "react";
import { useArtifactState, useCurrentSession, usePolling } from "@cake/artifact-sdk";
export default function Dashboard() {
  const state = useArtifactState({ count: 0 });
  const session = useCurrentSession();
  const [poll, setPoll] = useState("Waiting");
  usePolling({ key: "sessions", command: "sessions.list", input: { limit: 5 }, intervalMs: 1000 }, (update) => setPoll(update.ok ? "Structured JSON: " + typeof update.result : update.error));
  return <main style={{ color: "var(--foreground)", display: "grid", gap: 8 }}>
    <strong>Shared count: {state.value.count}</strong>
    <nav style={{display: "flex", gap: 8}}>
      <button disabled={!state.hydrated} onClick={() => state.save({count: state.value.count + 1})}>Save count</button>
      <button onClick={() => { throw new Error("Widget fixture crash"); }}>Crash widget</button>
    </nav>
    <output>{poll}</output>
    <small>Current session: {session?.sessionId ?? "None"}</small>
  </main>;
}`;
    await seedArtifactScenario(paths, theme, {
      protocol: "cake.artifact/v1",
      id: "shared-dashboard",
      sessionId: "visual-widget-attachments",
      revision: 1,
      kind: "widget",
      title: "Shared dashboard",
      payload: {
        language: "react",
        brief: "Shared state and view-owned updates",
        source,
        browser: await retainArtifactBrowser(paths, "react", source),
      },
      fallback: { markdown: "Shared dashboard" },
    });
    const timestamp = new Date(0).toISOString();
    await writeFile(
      join(paths.cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 11,
        data: {
          ...defaultApplicationState(),
          projects: [
            {
              path: paths.project,
              name: "Widget workspace",
              addedAt: timestamp,
              lastOpenedAt: timestamp,
            },
          ],
          widgetAttachments: (["top", "bottom", "left", "right"] as const).map((slot, order) => ({
            id: "dashboard-" + slot,
            lineageId: "shared-dashboard",
            target: { kind: "global" },
            slot,
            order,
            hidden: false,
          })),
        },
      }),
    );
  },
  async prepare(page, _state, application) {
    if (application) {
      await page
        .getByRole("combobox", { name: /^Message/ })
        .first()
        .waitFor();
      await emitRendererEvent(application, {
        type: "cake-link-open-requested",
        link: "cake://session/visual-widget-attachments",
      });
    }
    await expect(page.locator("[data-widget-attachment] iframe")).toHaveCount(4);
    await expect(
      page
        .locator('[data-widget-slot="left"] iframe')
        .contentFrame()
        .getByRole("button", { name: "Save count" }),
    ).toBeEnabled();
  },
  region: (page) => page.locator('[data-slot="chat"]').first().locator("..").locator(".."),
};

/** Workspace pane widths for the tab strip's collapse stages. */
const projectWidgetsScenario: VisualCaptureScenario = {
  name: "project-widgets",
  description:
    "Project Chat with the Widgets directory and an interactive palette, pinned or linked, in its pane and fullscreen",
  states: ["list", "open", "linked", "fullscreen"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const sessionId = `project-chat:${sha256(paths.project)}`;
    await seedPermanentChat(
      paths.cakeHome,
      dialogue([
        "Can you make a few color studies for the new project icons?",
        "I made three palettes. Each has five swatches you can select to compare the colors.",
        "Which one would you use for the sidebar?",
        "I’d start with **Orchard**. Its warm colors stand apart from the blue selection highlight, and the mint green stays distinct from both.",
      ]),
      { project: paths.project },
    );
    for (const [id, title, colors, data] of [
      [
        "orchard",
        "Orchard",
        "ef808b fcc076 75c8ae 74a6ee a293ee",
        "iVBORw0KGgoAAAANSUhEUgAAACgAAAAeCAIAAADRv8uKAAAAQklEQVR4nGN439CNFf05UIYVlZ5YhxWVLHuHFS2ajB0xjFo8avGoxaMWj1o8avGoxaMWj1o8avGoxaMWj1o8eC0GAMRQnmiaF2tHAAAAAElFTkSuQmCC",
      ],
      [
        "tide",
        "Tide pool",
        "265f72 469395 88ceb3 ffd77b e08651",
        "iVBORw0KGgoAAAANSUhEUgAAACgAAAAeCAIAAADRv8uKAAAAQklEQVR4nGNQiy/CitwmT8WKOs5txor+X6/Gih60BWJFDKMWj1o8avGoxaMWj1o8avGoxaMWj1o8avGoxaMWD16LAbvU7wqdoshqAAAAAElFTkSuQmCC",
      ],
      [
        "dusk",
        "Dusk",
        "434b81 7d78ce b398ef e9abd8 ffccbb",
        "iVBORw0KGgoAAAANSUhEUgAAACgAAAAeCAIAAADRv8uKAAAAQ0lEQVR4nGNw9m7EimorzmFFm2e8x4perr6BFf0/sxsrYhi1eNTiUYtHLR61eNTiUYtHLR61eNTiUYtHLR61ePBaDAAOoV6ohDUr6wAAAABJRU5ErkJggg==",
      ],
    ] as const) {
      const source = `<style>body{margin:16px;font:14px var(--font-sans);color:var(--foreground)}section{display:flex;overflow:hidden;border-radius:12px;margin:16px 0 24px}i{flex:1;height:116px}button{display:flex;align-items:center;gap:12px;width:100%;background:none;border:none;font:inherit;color:inherit;border-radius:8px;padding:8px}button:hover,button:focus{background:var(--muted)}span{width:32px;height:32px;border-radius:7px}output{font-size:18px;font-weight:600}</style>
        <output>Palette</output><section>${colors
          .split(" ")
          .map((color) => `<i style="background:#${color}"></i>`)
          .join("")}</section>
        ${colors
          .split(" ")
          .map(
            (color) =>
              `<button><span style="background:#${color}"></span>#${color.toUpperCase()}</button>`,
          )
          .join("")}
        <script>document.querySelectorAll('button').forEach(button=>button.onclick=()=>document.querySelector('output').textContent=button.textContent)</script>`;
      await seedArtifact(
        paths,
        {
          protocol: "cake.artifact/v1",
          id,
          sessionId,
          revision: 1,
          kind: "widget",
          title,
          description: "Palette",
          payload: {
            language: "html",
            source,
            brief: "Interactive palette",
            browser: await retainArtifactBrowser(paths, "html", source),
            preview: { mimeType: "image/png", data },
          },
          fallback: { markdown: title },
        },
        new Date().toISOString(),
      );
    }
    const path = join(paths.cakeHome, "state", "application.json");
    const application = JSON.parse(await readFile(path, "utf8"));
    application.data.widgetAttachments = [
      {
        id: "palette",
        lineageId: "orchard",
        slot: "tab",
        target: { kind: "session", sessionId },
        order: 0,
        hidden: false,
      },
    ];
    await writeFile(path, JSON.stringify(application));
  },
  async prepare(page, state, application) {
    await openSeededProjectChat(page);
    const pane = page.getByRole("complementary", { name: "Workspace", exact: true });
    await pane.getByRole("button", { name: "Widgets", exact: true }).click();
    await expect(pane.getByRole("heading", { name: "Recent in this project" })).toBeVisible();
    await expect(pane.locator('[data-slot="widget-thumbnail"]')).toHaveCount(3);
    if (state !== "list") {
      const linked = state === "linked";
      const title = linked ? "Tide pool" : "Orchard";
      const color = linked ? "#88CEB3" : "#75C8AE";
      await pane.getByRole("button", { name: title, exact: true }).click();
      const inPane = linked
        ? pane.locator("iframe")
        : page.locator('[data-widget-attachment="palette"] iframe');
      const frame = inPane.contentFrame();
      const swatch = frame.getByRole("button", { name: color });
      await pointAtWidgetControl(swatch);
      await swatch.click();
      await expect(frame.locator("output")).toHaveText(color);
      const width = await inPane.evaluate((node) => node.clientWidth);
      const open = page.getByRole("button", { name: `View ${title} fullscreen`, exact: true });
      const viewer = page.getByRole("dialog", { name: title, exact: true });
      const expanded = viewer.locator("iframe");
      for (const exit of ["Escape", "button"]) {
        await open.click();
        await expect(expanded.contentFrame().locator("output")).toHaveText(color);
        await expect
          .poll(() => expanded.evaluate((node) => node.clientWidth))
          .toBeGreaterThan(width);
        if (state === "fullscreen") break;
        if (exit === "Escape")
          await expanded.contentFrame().getByRole("button", { name: color }).press("Escape");
        else await viewer.getByRole("button", { name: `Exit fullscreen ${title}` }).click();
        await expect(viewer).not.toBeAttached();
        await expect(open).toBeFocused();
        await expect(frame.locator("output")).toHaveText(color);
        await expect.poll(() => inPane.evaluate((node) => node.clientWidth)).toBe(width);
      }
      if (application && state !== "fullscreen") {
        const [own] = await Promise.all([
          application.waitForEvent("window"),
          page.getByRole("button", { name: `Open ${title} in its own window` }).click(),
        ]);
        const palette = own.locator("iframe").contentFrame();
        await expect(palette.getByRole("button", { name: color })).toBeVisible();
        await own.close();
        await expect(frame.locator("output")).toHaveText(color);
      }
    }
    await page.mouse.move(520, 240);
  },
  region: (page) => page.locator("body"),
};

const widgetTabStripWidths = { wide: 512, medium: 368, narrow: 288, "very-narrow": 240 };

export const widgetTabsScenario: VisualCaptureScenario = {
  name: "widget-tabs",
  description:
    "Global widget panes with persistent view state and background polling; width states collapse the tab strip",
  states: ["default", "menu", "switched", "own-window", ...Object.keys(widgetTabStripWidths)],
  async seed(paths, theme) {
    const source = `import { useState } from "react";
import { useArtifactState, useCurrentSession, usePolling } from "@cake/artifact-sdk";
export default function Monitor() {
  const saved = useArtifactState({count: 0});
  const session = useCurrentSession();
  const [draft, setDraft] = useState(0);
  const [updates, setUpdates] = useState(0);
  usePolling({key: "sessions", command: "sessions.list", input: {limit: 5}, intervalMs: 1000}, () => setUpdates(n => n + 1));
  return <main style={{color: "var(--foreground)", display: "grid", gap: 12, padding: 12}}>
    <h2>Widget activity fixture</h2>
    <p>Saved count: {saved.value.count}</p>
    <button disabled={!saved.hydrated} onClick={() => saved.save({count: saved.value.count + 1})}>Save count</button>
    <p>Local count: {draft}</p>
    <button onClick={() => setDraft(n => n + 1)}>Change local count</button>
    <output>Background updates: {updates}</output>
    <small>Current session: {session?.sessionId ?? "None"}</small>
  </main>;
}`;
    const browser = await retainArtifactBrowser(paths, "react", source);
    const artifact: CakeArtifactV1 = {
      protocol: "cake.artifact/v1",
      id: "activity-monitor",
      sessionId: "visual-widget-tabs",
      revision: 1,
      kind: "widget",
      title: "Activity monitor",
      payload: {
        language: "react",
        source,
        brief: "State and background activity fixture",
        browser,
      },
      fallback: { markdown: "Activity monitor" },
    };
    await seedArtifactScenario(paths, theme, artifact);
    await seedArtifact(
      paths,
      {
        ...artifact,
        id: "second-monitor",
        title: "A second monitor with a long title for overflow inspection",
      },
      new Date(0).toISOString(),
    );
    await seedArtifact(
      paths,
      {
        ...artifact,
        id: "chat-monitor",
        title: "Chat-slot monitor",
      },
      new Date(0).toISOString(),
    );
    const otherProject = join(paths.project, "other");
    await mkdir(otherProject, { recursive: true });
    const timestamp = new Date(0).toISOString();
    await writeFile(
      join(paths.cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 11,
        data: {
          ...defaultApplicationState(),
          projects: [
            {
              path: paths.project,
              name: "Widget workspace",
              addedAt: timestamp,
              lastOpenedAt: timestamp,
              // Two-digit counts, as in a busy project, for the collapsed tab badges.
              todos: {
                ...emptyProjectTodos(),
                items: Array.from({ length: 21 }, (_, index) => ({
                  id: `20000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
                  title: `Widget workspace follow-up ${index + 1}`,
                  description: "",
                  status: "",
                  state: "open",
                  revision: 0,
                  createdAt: timestamp,
                  associations: [],
                })),
              },
            },
            {
              path: otherProject,
              name: "Other widget workspace",
              addedAt: timestamp,
              lastOpenedAt: timestamp,
            },
          ],
          widgetAttachments: [
            {
              id: "activity-tab",
              lineageId: "activity-monitor",
              target: { kind: "global" },
              slot: "tab",
              order: 0,
              hidden: false,
            },
            {
              id: "second-tab",
              lineageId: "second-monitor",
              target: { kind: "global" },
              slot: "tab",
              order: 1,
              hidden: false,
            },
            {
              id: "chat-slot",
              lineageId: "chat-monitor",
              target: { kind: "global" },
              slot: "bottom",
              order: 0,
              hidden: false,
            },
          ],
        },
      }),
    );
  },
  async prepare(page, state, application) {
    await page
      .getByRole("combobox", { name: /^Message/ })
      .first()
      .waitFor();
    if (application) {
      await openSeededSession(page, "Widget workspace", artifactScenarioSessionTitle);
      await expect(
        page.locator('[data-slot="session-pane"][data-session-id="visual-widget-tabs"]'),
      ).toBeVisible();
    }
    await page.getByRole("button", { name: "Widget tabs", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "Activity monitor", exact: true }).click();
    await expect(
      page
        .locator('[data-widget-attachment="activity-tab"] iframe')
        .contentFrame()
        .getByRole("button", { name: "Save count" }),
    ).toBeEnabled();
    if (state === "menu")
      await page.getByRole("button", { name: "Widget tabs", exact: true }).click();
    if (state === "own-window" && application) {
      const pane = page.locator('[data-widget-attachment="activity-tab"]');
      const frame = pane.locator("iframe").contentFrame();
      await frame.getByRole("button", { name: "Save count" }).click();
      await expect(frame.getByText("Saved count: 1", { exact: true })).toBeVisible();
      // This chat has no link to the widget: only the pinned placement can read its saved state.
      await page
        .getByRole("button", { name: "Open Project Chat for Other widget workspace", exact: true })
        .click();
      await expect(frame.getByText(/^Current session: project-chat:/)).toBeVisible();
      const [own] = await Promise.all([
        application.waitForEvent("window"),
        pane.getByRole("button", { name: "Open Activity monitor in its own window" }).click(),
      ]);
      const inWindow = own.locator("iframe").contentFrame();
      await expect(inWindow.getByText("Saved count: 1", { exact: true })).toBeVisible();
      await inWindow.getByRole("button", { name: "Save count" }).click();
      await expect(frame.getByText("Saved count: 2", { exact: true })).toBeVisible();
      await own.close();
    }
    if (state === "switched")
      await page
        .getByRole("complementary", { name: "Workspace", exact: true })
        .getByRole("button", { name: /To-dos/ })
        .click();
    const width = widgetTabStripWidths[state as keyof typeof widgetTabStripWidths];
    if (width === undefined) return;
    // Resize through the real handle (16px keyboard steps from its 240px minimum).
    const handle = page.getByRole("separator", { name: "Resize Workspace", exact: true });
    await handle.focus();
    await page.keyboard.press("Home");
    for (let current = 240; current < width; current += 16) await page.keyboard.press("ArrowLeft");
    await handle.blur();
    await expect(handle).toHaveAttribute("aria-valuenow", String(width));
    await page.mouse.move(1, 1);
    const strip = page.locator('[data-slot="workspace-tab-strip"]');
    const geometry = await strip.evaluate((node) => {
      const bounds = node.getBoundingClientRect();
      const boxes = Array.from(
        node.querySelectorAll<HTMLElement>(
          ':scope > [role="group"] > button, :scope > button, :scope > div:not([aria-hidden]) > button',
        ),
        (button) => {
          const box = button.getBoundingClientRect();
          return { name: button.getAttribute("aria-label") ?? button.textContent, box };
        },
      );
      return {
        stage: node.dataset.stage,
        strip: { left: bounds.left, right: bounds.right },
        tabs: boxes.map(({ name, box }) => ({ name, left: box.left, right: box.right })),
      };
    });
    console.log("WORKSPACE_TAB_STRIP", JSON.stringify({ width, ...geometry }));
    const tabs = [...geometry.tabs].sort((left, right) => left.left - right.left);
    for (const [index, tab] of tabs.entries()) {
      expect(tab.left).toBeGreaterThanOrEqual(geometry.strip.left - 0.5);
      expect(tab.right).toBeLessThanOrEqual(geometry.strip.right + 0.5);
      if (index) expect(tab.left).toBeGreaterThanOrEqual(tabs[index - 1]!.right - 0.5);
    }
  },
  region: (page, state) =>
    state in widgetTabStripWidths
      ? page.locator('[data-slot="workspace-navigator-surface"] header')
      : page.locator('[data-slot="workspace-navigator"]'),
};

const widgetSpeechArticle =
  "Cake can read widgets aloud. Press Play to hear this article in your configured voice. Pause keeps your place, and Resume continues from the same word. Stop ends reading.";

/** Inline and attached widgets share the same sandbox and read-aloud bridge. */
export const widgetSpeechScenario: VisualCaptureScenario = {
  name: "widget-speech",
  description: "Inline and attached widgets using Cake read-aloud",
  states: ["default"],
  async seed(paths, theme) {
    const source = `<!doctype html><html><head><style>
main{display:grid;gap:12px;color:var(--foreground);font-family:var(--font-sans)}
mark{background:color-mix(in srgb,var(--primary) 24%,transparent);color:inherit}
nav{display:flex;flex-wrap:wrap;gap:8px}
</style></head><body><main>
<h2>Article reader</h2>
<p id="article">${widgetSpeechArticle}</p>
<nav><button id="play">Play</button><button id="pause">Pause</button><button id="stop">Stop</button></nav>
<output id="status" aria-live="polite">idle</output>
</main><script>
const speech = globalThis.cakeSpeech;
const text = ${JSON.stringify(widgetSpeechArticle)};
const article = document.getElementById("article");
const status = document.getElementById("status");
const pause = document.getElementById("pause");
const render = () => {
  const state = speech.getSnapshot();
  status.textContent = state.status === "error" ? "error: " + state.error : state.status + (state.chunks ? " " + (state.chunk + 1) + "/" + state.chunks : "");
  pause.textContent = state.status === "paused" ? "Resume" : "Pause";
  const reading = state.status === "playing" || state.status === "paused";
  article.innerHTML = "";
  if (reading) article.append(text.slice(0, state.start), Object.assign(document.createElement("mark"), { textContent: text.slice(state.start, state.end) }), text.slice(state.end));
  else article.append(text);
};
speech.subscribe(render);
document.getElementById("play").onclick = () => speech.speak(text).catch(() => undefined);
pause.onclick = () => (speech.getSnapshot().status === "paused" ? speech.resume() : speech.pause());
document.getElementById("stop").onclick = () => speech.stop();
</script></body></html>`;
    await seedArtifactScenario(
      paths,
      theme,
      {
        protocol: "cake.artifact/v1",
        id: "article-reader",
        sessionId: "visual-widget-speech",
        revision: 1,
        kind: "widget",
        title: "Article reader",
        payload: {
          language: "html",
          brief: "An article reader with Play, Pause/Resume and Stop",
          generationSessionId: "visual-widget-speech-generation",
          source,
          browser: await retainArtifactBrowser(paths, "html", source),
        },
        fallback: { markdown: widgetSpeechArticle },
        interaction: { mode: "present" },
      },
      true,
    );
    // Present the reader once (from the tool result), not again as a reply embed.
    const transcript = join(
      workspaceSessionDirectory(paths.project, join(paths.cakeHome, "pi", "sessions")),
      "1970-01-01T00-00-00-000Z_visual-widget-speech.jsonl",
    );
    const entries = (await readFile(transcript, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const reply = entries.find((entry) => entry.id === "assistant-architecture");
    reply.message.content = reply.message.content.filter(
      (part: { type: string }) => part.type === "toolCall",
    );
    await writeFile(transcript, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
    const sourceStep =
      'import { useSpeech } from "@cake/artifact-sdk";\nexport default function StepReader() {\n  const speech = useSpeech();\n  const busy = speech.status === "loading" || speech.status === "playing" || speech.status === "paused";\n  return <section>\n    <button data-variant="primary" onClick={() => speech.speak("Step one. Open the settings.").catch(() => undefined)}>Read step</button>{" "}\n    <button disabled={!busy} onClick={() => speech.status === "paused" ? speech.resume() : speech.pause()}>{speech.status === "paused" ? "Resume step" : "Pause step"}</button>{" "}\n    <button disabled={!busy} onClick={speech.stop}>Stop step</button>{" "}\n    <output>{speech.status === "error" ? "error: " + speech.error : "widget " + speech.status}</output>\n  </section>;\n}';
    await seedArtifact(
      paths,
      {
        protocol: "cake.artifact/v1",
        id: "step-reader",
        sessionId: "visual-widget-speech",
        revision: 1,
        kind: "widget",
        title: "Step reader",
        payload: {
          language: "react",
          source: sourceStep,
          brief: "Read the current step",
          browser: await retainArtifactBrowser(paths, "react", sourceStep),
        },
        fallback: { markdown: "Step reader" },
      },
      new Date(0).toISOString(),
    );
    const timestamp = new Date(0).toISOString();
    await writeFile(
      join(paths.cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 11,
        data: {
          ...defaultApplicationState(),
          projects: [
            {
              path: paths.project,
              name: "Read aloud",
              addedAt: timestamp,
              lastOpenedAt: timestamp,
            },
          ],
          widgetAttachments: [
            {
              id: "step-reader",
              lineageId: "step-reader",
              target: { kind: "session", sessionId: "visual-widget-speech" },
              slot: "bottom",
              order: 0,
              hidden: false,
            },
          ],
        },
      }),
    );
  },
  region(page) {
    return page.locator(".transcript").first();
  },
  async prepare(page, _state, application) {
    if (application) {
      await page
        .getByRole("combobox", { name: /^Message/ })
        .first()
        .waitFor();
      await emitRendererEvent(application, {
        type: "cake-link-open-requested",
        link: "cake://session/visual-widget-speech",
      });
    }
    await expect(
      page
        .locator('[data-slot="artifact-disclosure"] iframe')
        .first()
        .contentFrame()
        .getByRole("button", { name: "Play" }),
    ).toBeVisible();
    await expect(
      page.frameLocator('iframe[title="Step reader"]').getByRole("button", { name: "Read step" }),
    ).toBeVisible();
  },
};

let sourceSelectionProject = "";

const sourceSelectionScenario: VisualCaptureScenario = {
  name: "source-selection",
  description: "IDE source context in the composer and in a submitted message",
  states: ["draft", "sent"],
  async seed(paths, theme) {
    sourceSelectionProject = paths.project;
    const sessionId = "visual-source-selection";
    const timestamp = new Date(0).toISOString();
    const directory = workspaceSessionDirectory(
      paths.project,
      join(paths.cakeHome, "pi", "sessions"),
    );
    await Promise.all([
      mkdir(paths.userData, { recursive: true }),
      mkdir(join(paths.project, "src"), { recursive: true }),
      mkdir(directory, { recursive: true }),
      mkdir(join(paths.cakeHome, "state"), { recursive: true }),
    ]);
    await writeFile(join(paths.project, "src", "example.ts"), "export const answer = 42;\n");
    await writeFile(
      join(paths.userData, "window-state.json"),
      windowState({ project: paths.project, sessionId, theme }),
    );
    await writeFile(
      join(paths.cakeHome, "state", "application.json"),
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          {
            path: paths.project,
            name: "source-selection",
            addedAt: timestamp,
            lastOpenedAt: timestamp,
          },
        ],
      }),
    );
    const attachment = {
      kind: "source" as const,
      name: "src/example.ts",
      location: {
        path: "src/example.ts",
        range: { start: { line: 0 }, end: { line: 0 } },
      },
    };
    await writeFile(
      join(directory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
      `${[
        { type: "session", version: 3, id: sessionId, timestamp, cwd: paths.project },
        {
          type: "message",
          id: "user-1",
          parentId: null,
          timestamp,
          message: {
            role: "user",
            content: [{ type: "text", text: "Show me the source context" }],
            timestamp: 0,
          },
        },
        {
          type: "message",
          id: "user-2",
          parentId: "user-1",
          timestamp,
          message: {
            role: "user",
            content: [
              {
                type: "text",
                text: `What does this line do?\n\n<cake-source-attachment>${JSON.stringify(attachment)}</cake-source-attachment>`,
              },
            ],
            timestamp: 1,
          },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n")}\n`,
    );
  },
  async prepare(page, state, application) {
    if (!application) throw new Error("The source selection scenario requires Electron");
    const sessionId = "visual-source-selection";
    await openSeededSession(page, "source-selection", "Show me the source context");
    await page.getByLabel("Message", { exact: true }).waitFor({ state: "visible" });
    await page
      .locator("article")
      .getByText("Show me the source context", { exact: true })
      .waitFor({ state: "visible" });
    await emitRendererEvent(application, {
      type: "project-session-control-requested",
      sessionId,
      controlRequestId: randomUUID(),
      invocation: { _tag: "InvokeAppControl", command: "vscode.enter", input: {} },
    });
    await page.getByRole("region", { name: "VS Code workspace" }).waitFor({ state: "visible" });
    await page.locator("aside article").first().waitFor({ state: "visible" });
    if (state === "draft") {
      await emitRendererEvent(application, {
        type: "project-session-control-requested",
        sessionId,
        controlRequestId: randomUUID(),
        invocation: {
          _tag: "InvokeAppControl",
          command: "vscode.selections.add",
          input: { selections: [{ path: "src/example.ts", line: 1, endLine: 1 }] },
        },
      });
      await page.locator('[aria-label="Editor selections"]').waitFor({ state: "visible" });
      const selection = page.locator("form").getByRole("button", { name: /src\/example\.ts/ });
      // The real editor reports that nothing is selected once it has started.
      await expect(async () => {
        await emitRendererEvent(application, {
          type: "embedded-editor-selection",
          workspacePath: sourceSelectionProject,
          path: "src/example.ts",
          startLine: 0,
          endLine: 0,
        });
        await expect(selection.first()).toBeVisible({ timeout: 1_000 });
      }).toPass({ timeout: 30_000 });
      await page.getByLabel("Message", { exact: true }).fill("Could you explain this selection?");
      await page.locator("aside article").last().scrollIntoViewIfNeeded();
    } else {
      await expect(page.getByText("What does this line do?", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: /Open src\/example\.ts/ })).toBeVisible();
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
  },
  region(page) {
    return page.locator("aside").last();
  },
};

const vscodeTerminalScenario: VisualCaptureScenario = {
  name: "vscode-terminal",
  description: "Native VS Code with the terminal open above it or docked below it",
  states: ["top", "bottom"],
  async seed(paths, theme) {
    await sourceSelectionScenario.seed(paths, theme);
    await writeFile(
      join(paths.project, "src", "example.ts"),
      [
        "export interface Project {",
        "  name: string;",
        "  workingDirectory: string;",
        "}",
        "",
        "export function describeProject(project: Project): string {",
        "  return `${project.name} — ${project.workingDirectory}`;",
        "}",
        "",
        "export const example: Project = {",
        '  name: "Cake",',
        '  workingDirectory: "~/dev/cake",',
        "};",
        "",
      ].join("\n"),
    );
  },
  async prepare(page, state, application) {
    if (!application) throw new Error("The VS Code terminal scenario requires Electron");
    await sourceSelectionScenario.prepare(page, "draft", application);
    await expect
      .poll(
        () =>
          application.evaluate(async ({ webContents }) => {
            for (const contents of webContents.getAllWebContents()) {
              if (!contents.getURL().startsWith("http://127.0.0.1:")) continue;
              if (
                await contents.executeJavaScript(
                  'Boolean(document.querySelector(".monaco-editor .view-lines"))',
                )
              )
                return true;
            }
            return false;
          }),
        { timeout: 20_000 },
      )
      .toBe(true);
    await application.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()
        ?.items.flatMap((entry) => entry.submenu?.items ?? [])
        .find((entry) => entry.label === "Toggle Terminal");
      if (!item) throw new Error("Toggle Terminal menu item missing");
      item.click({}, undefined);
    });
    const terminal = page.locator('section[aria-label="Terminal"]');
    await expect(terminal).toHaveAttribute("aria-hidden", "false");
    await terminal.locator(".xterm-screen:visible").click();
    await page.keyboard.type("printf 'Terminal ready alongside VS Code\\n'");
    await page.keyboard.press("Enter");
    await expect(terminal.locator(".xterm-rows:visible")).toContainText(
      "Terminal ready alongside VS Code",
    );
    if (state === "bottom")
      await terminal.getByRole("button", { name: "Pin terminal to bottom" }).click();
    await expect
      .poll(async () => {
        const bounds = (await terminal.boundingBox())!;
        return application.evaluate(
          ({ BrowserWindow, WebContentsView }, panel) => {
            const window = BrowserWindow.getAllWindows()[0];
            if (!window) throw new Error("Cake capture window is missing");
            const editor = window.contentView.children
              .find(
                (child) =>
                  child instanceof WebContentsView &&
                  child.webContents.getURL().startsWith("http://127.0.0.1:"),
              )
              ?.getBounds();
            if (!editor) return false;
            return panel.state === "top"
              ? editor.y >= panel.y + panel.height
              : editor.y + editor.height <= panel.y + 1;
          },
          { ...bounds, state },
        );
      })
      .toBe(true);
  },
  region(page) {
    return page.locator("body");
  },
};

const emptyAssistantScenario: VisualCaptureScenario = {
  ...assistantMarkdownCode,
  name: "metadata-only-assistant",
  description: "Whitespace left after hidden attribution, followed by a work log and final answer",
  states: ["default"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const sessionId = "visual-assistant-markdown-code";
    const timestamp = new Date(0).toISOString();
    const sessionDirectory = workspaceSessionDirectory(
      paths.project,
      join(paths.cakeHome, "pi", "sessions"),
    );
    // Use the current document shape rather than migrating a current fixture as v7.
    await writeFile(
      join(paths.cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 11,
        data: {
          ...defaultApplicationState(),
          projects: [
            {
              path: paths.project,
              name: "visual-capture-project",
              addedAt: timestamp,
              lastOpenedAt: timestamp,
            },
          ],
        },
      }),
    );
    const message = (id: string, parentId: string | null, body: object) => ({
      type: "message",
      id,
      parentId,
      timestamp,
      message: body,
    });
    await writeFile(
      join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
      [
        { type: "session", version: 3, id: sessionId, timestamp, cwd: paths.project },
        message("user-1", null, {
          role: "user",
          content: "Please check how to create a session.",
          timestamp: 0,
        }),
        // This is the attribution filter's output for metadata followed by newlines.
        message("hidden", "user-1", {
          ...nestedAssistant,
          content: [{ type: "text", text: " \n\n " }],
          timestamp: 1,
        }),
        message("call", "hidden", {
          ...nestedAssistant,
          content: [
            {
              type: "toolCall",
              id: "help",
              name: "cake",
              arguments: { command: "sessions.create.help" },
            },
          ],
          stopReason: "toolUse",
          timestamp: 2,
        }),
        message("result", "call", {
          role: "toolResult",
          toolCallId: "help",
          toolName: "cake",
          content: [{ type: "text", text: "Create a Project Session with an assigned task." }],
          isError: false,
          timestamp: 3,
        }),
        message("final", "result", {
          ...nestedAssistant,
          content: [
            { type: "text", text: "Session creation help is available. No session was created." },
          ],
          timestamp: 4,
        }),
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n") + "\n",
    );
  },
  async prepare(page) {
    await page
      .getByRole("complementary", { name: "Workspace", exact: true })
      .getByRole("button", { name: /^(?:Project|All) Sessions,/ })
      .click();
    await page.locator('[data-session-id="visual-assistant-markdown-code"] .session-row').click();
    await expect(
      page.getByText("Session creation help is available. No session was created.", {
        exact: true,
      }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('[data-slot="activity-group"]')).toBeVisible();
    await expect(page.locator('[data-slot="message-content"]')).toHaveCount(2);
  },
  region(page) {
    return page.locator('[aria-label="Conversation"]');
  },
};

const nestedToolActivityScenario: VisualCaptureScenario = {
  name: "nested-tool-activity",
  description: "Script source, returned error, and metadata-only restored child tool activity",
  states: ["script", "children"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const sessionId = "visual-assistant-markdown-code";
    const timestamp = new Date(0).toISOString();
    const sessionDirectory = workspaceSessionDirectory(
      paths.project,
      join(paths.cakeHome, "pi", "sessions"),
    );
    const entries = nestedEntries();
    entries[0]!.parentId = "user-1";
    await writeFile(
      join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
      `${[
        { type: "session", version: 3, id: sessionId, timestamp, cwd: paths.project },
        {
          type: "message",
          id: "user-1",
          parentId: null,
          timestamp,
          message: {
            role: "user",
            content: "Show the script and its nested tool calls.",
            timestamp: 0,
          },
        },
        ...entries,
        {
          type: "message",
          id: "final",
          parentId: "result",
          timestamp,
          message: {
            ...nestedAssistant,
            content: [{ type: "text", text: "Script tool activity restored." }],
            stopReason: "stop",
            timestamp: 3,
          },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n")}\n`,
    );
  },
  async prepare(page, state) {
    await openSeededSession(
      page,
      "visual-capture-project",
      "Show the script and its nested tool calls.",
    );
    const log = page.locator('[data-slot="activity-group"]');
    await expect(log).toBeVisible();
    await log.locator(":scope > summary").click();
    const parent = page.locator('[data-part-id="tool-script"]');
    await parent.getByRole("button", { name: /^codemode/ }).click();
    await expect(parent).toContainText("Script failed");
    if (state === "children") {
      const activity = parent.getByRole("region", { name: "Nested tool activity" });
      for (const child of await activity.locator('[data-slot="tool"]').all()) {
        await child.getByRole("button").first().click();
        await expect(child.getByText(/Output unavailable in saved history/)).toBeVisible();
      }
    }
    await log
      .locator('[data-slot="work-log-content"]')
      .evaluate(
        (element, state) =>
          element.scrollTo({ top: state === "children" ? element.scrollHeight : 0 }),
        state,
      );
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await log.scrollIntoViewIfNeeded();
  },
  region(page) {
    return page.locator('[data-slot="activity-group"]');
  },
};

const readImageToolScenario: VisualCaptureScenario = {
  ...assistantMarkdownCode,
  name: "read-image-tool",
  description: "Image file read shown inside its expanded work-log entry, not beneath the log",
  states: ["collapsed", "expanded"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const sessionId = "visual-assistant-markdown-code";
    const timestamp = new Date(0).toISOString();
    const sessionDirectory = workspaceSessionDirectory(
      paths.project,
      join(paths.cakeHome, "pi", "sessions"),
    );
    const data = (await readFile(resolve("src/assets/cake.png"))).toString("base64");
    const imagePath = join(paths.project, ".visual-captures", "cake.png");
    await writeFile(
      join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
      `${[
        { type: "session", version: 3, id: sessionId, timestamp, cwd: paths.project },
        {
          type: "message",
          id: "user-1",
          parentId: null,
          timestamp,
          message: { role: "user", content: "Check the captured image.", timestamp: 0 },
        },
        {
          type: "message",
          id: "assistant",
          parentId: "user-1",
          timestamp,
          message: {
            ...nestedAssistant,
            content: [
              { type: "toolCall", id: "read-image", name: "read", arguments: { path: imagePath } },
            ],
          },
        },
        {
          type: "message",
          id: "result",
          parentId: "assistant",
          timestamp,
          message: {
            role: "toolResult",
            toolCallId: "read-image",
            toolName: "read",
            content: [
              { type: "text", text: "Read image file [image/png]" },
              { type: "image", data, mimeType: "image/png" },
            ],
            isError: false,
            timestamp: 2,
          },
        },
        {
          type: "message",
          id: "final",
          parentId: "result",
          timestamp,
          message: {
            ...nestedAssistant,
            content: [{ type: "text", text: "The capture shows the Cake icon." }],
            stopReason: "stop",
            timestamp: 3,
          },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n")}\n`,
    );
  },
  async prepare(page, state) {
    await openSeededSession(page, "visual-capture-project", "Check the captured image.");
    const log = page.locator('[data-slot="activity-group"]');
    await expect(log).toBeVisible();
    await log.locator(":scope > summary").click();
    if (state === "expanded") {
      await log.getByRole("button", { name: /^read/ }).click();
      await expect(log.getByRole("img", { name: "cake.png" })).toBeVisible();
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await log.scrollIntoViewIfNeeded();
  },
  region(page) {
    return page.locator("body");
  },
};

const rendererCrash: VisualCaptureScenario = {
  ...assistantMarkdownCode,
  name: "renderer-crash",
  description: "Fatal error above an existing modal and native view, with copyable diagnostics",
  states: ["default"],
  async prepare(page, _state, application) {
    if (!application) throw new Error("Renderer crash capture requires Electron");
    await provokeRendererCrash(page, application);
    await expect(
      page.getByRole("dialog", { name: "Cake encountered an error", exact: true }),
    ).toBeVisible();
  },
  region: (page) => page.getByRole("dialog", { name: "Cake encountered an error", exact: true }),
};

const assistantMarkdownPlainLines: VisualCaptureScenario = {
  name: "assistant-markdown-plain-lines",
  description: "Finished code blocks without line numbers beside a numbered one",
  states: ["default"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const file = join(
      workspaceSessionDirectory(paths.project, join(paths.cakeHome, "pi", "sessions")),
      "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl",
    );
    const transcript = await readFile(file, "utf8");
    const markdown = [
      "Highlighted, without line numbers:",
      `\`\`\`ts noLineNumbers\n${plainLinesCode}\n\`\`\``,
      "Plain text, without line numbers:",
      `\`\`\`text noLineNumbers\n${plainLinesCode}\n\`\`\``,
      "With line numbers:",
      `\`\`\`ts\n${plainLinesCode}\n\`\`\``,
    ].join("\n\n");
    await writeFile(
      file,
      transcript.replace(JSON.stringify(assistantMarkdown), JSON.stringify(markdown)),
    );
  },
  async prepare(page) {
    await openSeededSession(
      page,
      "visual-capture-project",
      "How should agents capture Cake UI changes?",
    );
    const blocks = page.locator('[data-streamdown="code-block-body"] code');
    await expect(blocks).toHaveCount(3);
    for (const index of [0, 2])
      await expect(blocks.nth(index).locator('[style*="--shiki-dark"]').first()).toBeVisible();
    // Selecting and copying by hand must keep the lines too, not only the copy button.
    const selected = await blocks.evaluateAll((elements) =>
      elements.map((element) => {
        const selection = window.getSelection()!;
        selection.selectAllChildren(element);
        const text = selection.toString();
        selection.removeAllRanges();
        return text.trimEnd();
      }),
    );
    expect(selected).toEqual([plainLinesCode, plainLinesCode, plainLinesCode]);
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(1, 1);
  },
  region: (page) =>
    page
      .locator('[data-slot="message"]')
      .filter({ has: page.locator('[data-streamdown="code-block-body"]') })
      .locator('[data-slot="message-content"]')
      .last(),
};

const plainLinesCode = [
  'const job = await start("build");',
  "",
  "for await (const line of job.output) {",
  "  console.log(line);",
  "}",
].join("\n");

const assistantMarkdownTable: VisualCaptureScenario = {
  name: "assistant-markdown-table",
  description: "Markdown table actions stay visible across scroll-driven hover changes",
  states: ["default"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const file = join(
      workspaceSessionDirectory(paths.project, join(paths.cakeHome, "pi", "sessions")),
      "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl",
    );
    const transcript = await readFile(file, "utf8");
    const markdown = [
      ...Array.from({ length: 8 }, () => "Compare complete approaches on the same recordings.\n"),
      "## Compare complete approaches",
      "For the lip reader, you could compare:",
      "",
      "| Approach | Input |",
      "| --- | --- |",
      "| A | Mouth video |",
      "| B | Lip landmarks over time |",
      "| C | Estimated 3D mouth geometry |",
      "| D | Video plus geometry |",
      "",
      ...Array.from({ length: 12 }, () => "Run each against the same held-out recordings.\n"),
    ].join("\n");
    await writeFile(
      file,
      transcript.replace(JSON.stringify(assistantMarkdown), JSON.stringify(markdown)),
    );
  },
  async prepare(page) {
    await openSeededSession(
      page,
      "visual-capture-project",
      "How should agents capture Cake UI changes?",
    );
    const wrapper = page.locator('[data-streamdown="table-wrapper"]');
    const actions = wrapper.locator(":scope > div").first();
    const scroller = page.locator(".transcript");
    await expect(wrapper).toBeVisible();
    await page.waitForFunction(() => document.fonts.status === "loaded");
    // Hover retries a replaced cached-history row while bootstrap hydrates it;
    // scrollIntoViewIfNeeded retains a detached element handle instead.
    await wrapper.hover();
    await page.mouse.move(1, 1);
    await expect(actions).toHaveCSS("opacity", "1");
    const geometry = await wrapper.evaluate((element) => ({
      height: element.getBoundingClientRect().height,
      tableOffset:
        element.querySelector("table")!.getBoundingClientRect().top -
        element.getBoundingClientRect().top,
    }));

    await wrapper.hover();
    await expect.poll(() => wrapper.evaluate((element) => element.matches(":hover"))).toBe(true);
    const before = await scroller.evaluate((element) => element.scrollTop);
    // Sample painted frames during wheel scrolling and an explicit hover exit.
    const [opacities] = await Promise.all([
      actions.evaluate(async (element) => {
        const samples: string[] = [];
        for (let frame = 0; frame < 24; frame++) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
          samples.push(getComputedStyle(element).opacity);
        }
        return [...new Set(samples)];
      }),
      (async () => {
        await page.mouse.wheel(0, 360);
        await expect
          .poll(() => scroller.evaluate((element) => element.scrollTop))
          .toBeGreaterThan(before);
        await page.mouse.move(1, 1);
      })(),
    ]);
    await expect
      .poll(() => scroller.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(before);
    await expect.poll(() => wrapper.evaluate((element) => element.matches(":hover"))).toBe(false);
    expect(opacities).toEqual(["1"]);
    await expect(actions).toHaveCSS("opacity", "1");
    expect(
      await wrapper.evaluate((element) => ({
        height: element.getBoundingClientRect().height,
        tableOffset:
          element.querySelector("table")!.getBoundingClientRect().top -
          element.getBoundingClientRect().top,
      })),
    ).toEqual(geometry);

    await wrapper.scrollIntoViewIfNeeded();
    const fullscreen = wrapper.getByRole("button", { name: "View table fullscreen" });
    await fullscreen.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Table", exact: true });
    await expect(dialog.getByRole("cell", { name: "Mouth video", exact: true })).toBeVisible();
    await dialog.getByRole("button", { name: "Exit fullscreen Table" }).click();
    await expect(dialog).toHaveCount(0);
    await wrapper.getByRole("button", { name: "Copy table", exact: true }).click();
    for (const name of ["Markdown", "CSV", "TSV"])
      await expect(wrapper.getByRole("button", { name, exact: true })).toBeVisible();
    await wrapper.getByRole("button", { name: "Copy table", exact: true }).click();
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator('[data-streamdown="table-wrapper"]'),
};

const assistantDiagrams: VisualCaptureScenario = {
  name: "assistant-diagrams",
  description: "Pele diagrams in the real virtualized transcript, with zoom and fullscreen",
  states: ["default", "fullscreen"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const file = join(
      workspaceSessionDirectory(paths.project, join(paths.cakeHome, "pi", "sessions")),
      "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl",
    );
    const transcript = await readFile(file, "utf8");
    const diagrams = [
      "## A review pipeline",
      "",
      "```mermaid",
      "flowchart LR",
      "A[Navigation] --> B[Initialize runtime] --> C[Conversation visible] --> D[Custom dark node]",
      "classDef runtime fill:#fff2cc,stroke:#d6b656",
      "class B runtime",
      "style C fill:#d5e8d4,stroke:#82b366",
      "style D fill:#17365d,color:#ffffff",
      "```",
      "",
      "Custom fills keep their meaning; labels remain readable in Cake's live theme.",
      "",
      "```mermaid",
      "sequenceDiagram",
      "participant User",
      "participant Cake",
      "User->>Cake: Review diagram",
      "Cake-->>User: Ready",
      "```",
    ].join("\n");
    await writeFile(
      file,
      transcript.replace(JSON.stringify(assistantMarkdown), JSON.stringify(diagrams)),
    );
  },
  async prepare(page, state) {
    await openSeededSession(
      page,
      "visual-capture-project",
      "How should agents capture Cake UI changes?",
    );
    await expect(page.locator("svg.pele")).toHaveCount(2);
    await page.locator(".transcript").evaluate((element) => element.scrollTo(0, 0));
    await expect(page.getByRole("heading", { name: "A review pipeline" })).toBeVisible();
    if (state === "fullscreen") {
      await page.getByRole("button", { name: "View diagram fullscreen" }).first().click();
      await expect(page.getByRole("dialog", { name: "Diagram" }).locator("svg.pele")).toBeVisible();
    }
  },
  region: (page, state) =>
    state === "fullscreen"
      ? page.getByRole("dialog", { name: "Diagram" })
      : page.locator(".transcript"),
};

const assistantStandaloneDiagram: VisualCaptureScenario = {
  name: "assistant-standalone-diagram",
  description: "A long diagram-only response with one fullscreen action, beside Copy",
  states: ["default", "fullscreen"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const file = join(
      workspaceSessionDirectory(paths.project, join(paths.cakeHome, "pi", "sessions")),
      "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl",
    );
    const transcript = await readFile(file, "utf8");
    const diagram = [
      "```mermaid",
      "flowchart LR",
      `%% ${"Detailed pipeline description. ".repeat(20)}`,
      "A[Draft] --> B[Review] --> C[Build] --> D[Test] --> E[Publish]",
      "```",
    ].join("\n");
    await writeFile(
      file,
      transcript.replace(JSON.stringify(assistantMarkdown), JSON.stringify(diagram)),
    );
  },
  async prepare(page, state) {
    await openSeededSession(
      page,
      "visual-capture-project",
      "How should agents capture Cake UI changes?",
    );
    const message = page.locator('[data-slot="message"]').filter({ has: page.locator("svg.pele") });
    await expect(message.locator("svg.pele")).toBeVisible();
    await message.hover();
    await expect(message.getByRole("button", { name: /View .*fullscreen/ })).toHaveCount(1);
    if (state === "fullscreen") {
      await message.getByRole("button", { name: "View diagram fullscreen" }).click();
      await expect(page.getByRole("dialog", { name: "Diagram" }).locator("svg.pele")).toBeVisible();
    }
  },
  region: (page, state) =>
    state === "fullscreen"
      ? page.getByRole("dialog", { name: "Diagram" })
      : page.locator('[data-slot="message"]').filter({ has: page.locator("svg.pele") }),
};

const annotatedMessageBody = "Review the attached notes and the annotation together.";

const combinedAnnotatedMessage = (page: Page) =>
  page.locator('.transcript [data-slot="message"]').filter({
    has: page.getByText(annotatedMessageBody, { exact: true }),
  });

const userMessageContentOrderScenario: VisualCaptureScenario = {
  name: "user-message-content-order",
  description: "Inline sent annotations with an optional typed message and excerpt disclosure",
  states: ["default", "expanded"],
  async seed(paths, theme) {
    await assistantMarkdownCode.seed(paths, theme);
    const directory = workspaceSessionDirectory(
      paths.project,
      join(paths.cakeHome, "pi", "sessions"),
    );
    const file = join(directory, "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl");
    const entries = (await readFile(file, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const annotations = { kind: "annotation" as const, annotations: [orderingAnnotation] };
    entries[1].message.content = [{ type: "text", text: promptText("", [annotations]) }];
    entries[2].message.content = [
      { type: "text", text: "The annotation above is attributed without an empty body bubble." },
    ];
    entries.push({
      ...entries[1],
      id: "user-combined",
      parentId: "assistant-1",
      message: {
        role: "user",
        content: [
          {
            type: "text",
            text: promptText(annotatedMessageBody, [
              {
                kind: "annotation",
                annotations: [
                  orderingAnnotation,
                  {
                    ...orderingAnnotation,
                    id: "00000000-0000-4000-8000-000000000003",
                    selectedText: [
                      "The release starts with a dry run against the staging database. Compare the migration results with the baseline before moving on.",
                      "Record the expected downtime in the release notes and ask the on-call engineer to confirm the maintenance window before announcing it to customers.",
                      "If either check fails, stop the release and leave the previous version running. See docs/operations/releases/postgresql-migration-rollback-and-recovery-checklist.md.",
                    ].join("\n\n"),
                    comment:
                      "Could we include the rollback decision here? I want the person running the release to know when to pause instead of improvising.\n\nPlease add the on-call contact to the handoff as well.",
                  },
                ],
              },
              orderingFile,
            ]),
          },
        ],
        timestamp: 2,
      },
    });
    await writeFile(file, entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
  },
  async prepare(page, state) {
    // Startup opens Cake Chat; select the seeded session through the real picker.
    await page.getByRole("button", { name: "Search sessions", exact: true }).click();
    await page
      .getByRole("dialog", { name: "Search sessions", exact: true })
      .locator('[data-session-id="visual-assistant-markdown-code"]')
      .click();
    await expect(page.getByRole("combobox", { name: "Message", exact: true })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByRole("region", { name: "Annotations" })).toHaveCount(2);
    await page.waitForFunction(() => document.fonts.status === "loaded");
    const messages = page
      .locator('.transcript [data-slot="message"]')
      .filter({ has: page.locator('[data-slot="message-label"]') });
    await expect(messages).toHaveCount(2);
    const typedBody = page.getByText(annotatedMessageBody, { exact: true });
    const annotationOnly = messages.filter({ hasNot: typedBody });
    const combined = combinedAnnotatedMessage(page);
    for (const [message, expected] of [
      [annotationOnly, ["author", "annotations"]],
      [combined, ["author", "attachments", "annotations", "body"]],
    ] as const) {
      await expect(message.locator('[data-slot="message-label"]')).toHaveText("You");
      const order = await message.evaluate((message) =>
        Array.from(message.children).flatMap((element) => {
          switch (element.getAttribute("data-slot")) {
            case "message-label":
              return ["author"];
            case "message-content":
              return ["body"];
            case "sent-annotations":
              return ["annotations"];
            default:
              return element.hasAttribute("data-part-id") ? ["attachments"] : [];
          }
        }),
      );
      expect(order).toEqual(expected);
    }
    await expect(annotationOnly.locator('[data-slot="message-content"]')).toHaveCount(0);
    const annotations = combined.getByRole("region", { name: "Annotations" });
    await expect(annotations.locator("blockquote")).toHaveCount(2);
    const longExcerpt = annotations.locator("blockquote").last();
    const more = annotations.getByRole("button", { name: "Show more", expanded: false });
    await expect(longExcerpt).toHaveText(/…$/);
    await expect(annotations.getByText(/Please add the on-call contact/)).toBeVisible();
    if (state === "expanded") {
      await more.press("Enter");
      await expect(longExcerpt).toContainText("leave the previous version running.");
      await expect(
        annotations.getByRole("button", { name: "Show less", expanded: true }),
      ).toBeVisible();
    }
    expect(
      await annotations
        .locator("blockquote, p")
        .evaluateAll((elements) =>
          elements.every((element) => element.scrollWidth <= element.clientWidth),
        ),
    ).toBe(true);
    await combined.evaluate((message) => message.scrollIntoView({ block: "center" }));
    await page.mouse.move(1, 1);
  },
  region: combinedAnnotatedMessage,
};

const chatFirstNavigation = createChatFirstNavigationScenario(assistantMarkdownCode.seed);

async function openSeededProjectChat(page: Page) {
  await assistantMarkdownCode.prepare(page, "default");
  await page
    .getByRole("button", { name: /^Open Project Chat for / })
    .first()
    .click();
  await leaveRail(page);
}

export const visualCaptureScenarios: VisualCaptureScenario[] = [
  ...mainScreenScenarios,
  planUsageScenario,
  userMessageContentOrderScenario,
  projectSetupScenario,
  resolvedWorktreesScenario,
  addToMergeQueueScenario,
  chatFirstNavigation,
  scrollNavigator(),
  scrollNavigator(true),
  scrollNavigator(true, 540),
  scrollNavigatorShort,
  createSidebarSurfacesScenario(chatFirstNavigation),
  ...sidebarSessionGroupsScenarios,
  createProjectThumbnailsScenario(createChatFirstNavigationScenario(assistantMarkdownCode.seed)),
  sessionChangesScenario,
  sessionChangesCompareScenario,
  semanticReviewHeaderScenario,
  createSessionChangesToolbarScenario(10),
  createSessionChangesToolbarScenario(100),
  sideChatActions,
  sideChatTabsScenario,
  numberedIconButtonsScenario(35),
  numberedIconButtonsScenario(0),
  numberedIconButtonsScenario(7),
  numberedIconButtonsScenario(12),
  numberedIconButtonsScenario(1000),
  assistantStandaloneDiagram,
  rendererCrash,
  toastNotificationsScenario,
  autoMergeToastScenario,
  emptyAssistantScenario,
  nestedToolActivityScenario,
  toolCallRowsScenario,
  workLogTimelineScenario,
  readImageToolScenario,
  vscodeTerminalScenario,
  sourceSelectionScenario,
  widgetAttachmentsScenario,
  widgetTabsScenario,
  projectWidgetsScenario,
  widgetSpeechScenario,
  assistantMarkdownCode,
  userMessageMarkdown,
  messageOriginal,
  assistantDiagrams,
  assistantMarkdownPlainLines,
  assistantMarkdownTable,
  contextPillsScenario,
  sessionMessagesScenario,
  createSessionOutcomesScenario(),
  sessionMessageVariantsScenario,
  projectSessionStopScenario,
  incomingReportRecapScenario,
  sessionUpdateReportsScenario,
  messageActionBarScenario,
  sessionUpdateSpacingScenario,
  compactSessionReportsScenario,
  createIncomingMessageProposalsScenario({
    seedArtifact: seedArtifactScenario,
    retainBrowser: retainArtifactBrowser,
  }),
  createWidgetComposerAttachScenario({
    seedArtifact: seedArtifactScenario,
    retainBrowser: retainArtifactBrowser,
    openSession: openSeededSession,
  }),
  createWidgetTemplateUpdateScenario({
    seedArtifact: seedArtifactScenario,
    retainBrowser: retainArtifactBrowser,
    openSession: openSeededSession,
  }),
  createWidgetRepairScenario({
    seedArtifact: seedArtifactScenario,
    retainBrowser: retainArtifactBrowser,
    openSession: openSeededSession,
  }),
  createWidgetRecordingScenario({
    seedArtifact: seedArtifactScenario,
    retainBrowser: retainArtifactBrowser,
    openSession: openSeededSession,
  }),
  createWidgetVoiceModeScenario({
    seedArtifact: seedArtifactScenario,
    retainBrowser: retainArtifactBrowser,
    openSession: openSeededSession,
  }),
  createDeltaPrsGroupsScenario({
    seedArtifact: seedArtifactScenario,
    retainBrowser: retainArtifactBrowser,
    openSession: openSeededSession,
  }),
  cakeChatSessionUpdatesScenario,
  activityLongPromptScenario,
  activityWorktreeScenario,
  worktreePromptConfirmationScenario,
  pausedWorktreeScenario,
  pausedConflictWorktreeScenario,
  existingWorktreePickerScenario,
  conversationEntryScenario,
  modelPickerScenario,
  createModelPickerSettingsScenario(modelPickerScenario),
  conversationCountdownScenario,
  speechOutputSettingsScenario,
  speechVoicePickerScenario,
  speechCleanupSettingsScenario,
  speechInputSettingsScenario,
  modelSettingsScenario,
  screenCaptureSettingsScenario,
  agentNavigationSettingsScenario,
  compactionSettingsScenario,
  screenCaptureOverlayScenario,
  inlineLinks,
  assistantWebUrls,
  widgetSentMessageScenario,
  widgetMarkdownMessage,
  fileOpenFailureToast,
  sessionReferencePills,
  requestExplanationScenario,
  messageBoardScenario,
  inlineArtifactScenario,
  inlineArtifactRevisionsScenario,
  widgetThemeScenario("react"),
  widgetThemeScenario("html"),
  automationUiScenario,
  cakePromptsSettingsScenario,
  mcpSettingsScenario,
  localMcpSettingsScenario,
  mcpSettingsLayoutScenario,
  appearanceSettingsScenario,
  integrationsSettingsScenario,
  attachSessionScenario(assistantMarkdownCode),
  sessionLabelTooltipScenario,
  modelsSettingsScenario,
  workLogControlsScenario,
  importedColorThemeScenario,
  themeGalleryScenario,
  bundledColorThemeScenario,
  browserFavoritesScenario,
  browserSharingScenario,
  browserSharingQrScenario,
  projectCustomInstructionsScenario,
  newSessionScenario,
  sessionSearchScenario,
  sessionDestinationPickersScenario,
  sessionSearchHeightScenario,
  cakeChatScenario,
  titleBarAlignmentScenario,
  createSessionHeaderTitleScenario(assistantMarkdownCode),
  createRemoteWorkspaceSessionScenario(assistantMarkdownCode),
  createIntegrationIconsScenario(
    sidebarSessionGroupsScenarios.find(({ name }) => name === "sidebar-session-groups-user")!,
  ),
  createConversationIdentityScenario(assistantMarkdownCode),
  createConversationHistoryScenario(assistantMarkdownCode),
  createWorkspacePanelGeometryScenario(titleBarAlignmentScenario),
  chatHeaderSideChatsScenario,
  cakeChatConversationScenario,
  cakeChatOverlayScenario,
  subagentReportsScenario,
  reportHeadersScenario,
  resultTodoActionsScenario,
  compactReportSourcesScenario,
  historicalReportSources,
  projectChatSourceCards,
  relativeChatImagesScenario,
  incomingTaskSectionsScenario,
  sessionArtifactScenario,
  contextOutlineScenario,
  {
    name: "open-subject",
    description:
      "A topic or to-do open in Project Chat, a message sent from it in both views, and its continuation",
    states: ["default", "topic", "todo", "full-chat", "continue"],
    async seed(paths, theme) {
      await assistantMarkdownCode.seed(paths, theme);
      const at = Date.UTC(2026, 11, 16, 16);
      const todoId = "00000000-0000-4000-8000-000000000011";
      await seedPermanentChat(
        paths.cakeHome,
        [
          asked("Can we ship the new navigation on Friday?", at, { topic: "Release schedule" }),
          replied(
            "The desktop checks passed. The phone layout still needs a keyboard check.",
            at + 10_000,
          ),
          asked("Who can test it?", at + 60_000),
          replied("Maya can check the phone layout on Thursday morning.", at + 70_000),
          asked("What goes in the release notes?", at + 120_000, { todoId }),
          replied("The new navigation, the shortcuts and the two fixed bugs.", at + 130_000),
        ],
        { project: paths.project },
      );
      const close = await openRequestInspectorFixture(paths, {
        script: () => [
          { role: "assistant", content: "I added the keyboard shortcuts as the second item." },
        ],
      });
      const file = join(paths.cakeHome, "state", "application.json");
      const application = JSON.parse(await readFile(file, "utf8"));
      application.data.projects[0].todos = {
        ...emptyProjectTodos(),
        items: [
          {
            id: todoId,
            title: "Write the release notes",
            description: "",
            status: "",
            state: "open",
            revision: 0,
            associations: [],
          },
        ],
      };
      await writeFile(file, JSON.stringify(application));
      return close;
    },
    async prepare(page, state) {
      await openSeededProjectChat(page);
      if (state === "todo" || state === "full-chat") {
        const workspace = page.getByRole("complementary", { name: "Workspace", exact: true });
        if (!(await workspace.isVisible()))
          await page.locator('[data-slot="shell-workspace-toggle"]').click();
        await workspace.getByRole("button", { name: /^To-dos\b/ }).click();
        await workspace
          .getByRole("button", { name: "Write the release notes", exact: true })
          .click();
        const transcript = page.locator(".transcript:visible");
        await expect(transcript.getByText("What goes in the release notes?")).toBeVisible();
        await expect(transcript.getByText("Who can test it?")).toHaveCount(0);
        const input = page.getByRole("combobox", { name: "Message Project Chat", exact: true });
        await input.fill("Mention the keyboard shortcuts too.");
        await input.press("Enter");
        await expect(
          transcript.getByText("I added the keyboard shortcuts as the second item."),
        ).toBeVisible({ timeout: 15000 });
        await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
        if (state === "full-chat") {
          await page.getByRole("button", { name: "All messages", exact: true }).click();
          await expect(transcript.getByText("Who can test it?")).toBeVisible();
        }
        await expect(transcript.getByText("Mention the keyboard shortcuts too.")).toHaveCount(1);
        await page.mouse.move(1, 1);
        return;
      }
      await page.getByRole("button", { name: "Browse context", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Context", exact: true });
      await dialog.getByText("Topics", { exact: true }).click();
      await dialog.getByText("Release schedule", { exact: true }).click();
      await expect(dialog.getByText("Who can test it?")).toBeVisible();
      if (state === "topic") {
        await dialog.getByRole("button", { name: "Focus", exact: true }).click();
        await expect(dialog).toHaveCount(0);
        const transcript = page.locator(".transcript:visible");
        await expect(transcript.getByText("Who can test it?")).toBeVisible();
        await expect(transcript.getByText("What goes in the release notes?")).toHaveCount(0);
      } else if (state === "continue") {
        await dialog
          .getByRole("button", { name: "Continue in a new session", exact: true })
          .click();
        await expect(
          page.getByRole("region", { name: "Subject history" }).getByText("Who can test it?"),
        ).toBeVisible();
        await expect(
          page.getByRole("button", { name: /^My Sessions,/, pressed: true }),
        ).toBeVisible();
        await expect(
          page
            .getByRole("region", { name: "My Sessions" })
            .getByText("Release schedule", { exact: true }),
        ).toBeVisible();
      }
      await page.mouse.move(1, 1);
    },
    region: (page) => page.locator("body"),
  },
  createTopicHeadingsScenario(assistantMarkdownCode.seed, openSeededProjectChat),
  createAnswerButtonsScenario(assistantMarkdownCode, openSeededProjectChat),
  createMessageStopsScenario(assistantMarkdownCode, openSeededProjectChat),
  createChatHeaderImageScenario(assistantMarkdownCode),
  createScrollNavigatorStatesScenario(assistantMarkdownCode, openSeededProjectChat),
  queuedPromptsScenario,
  queuedAttentionScenario,
  queuedAgentPromptsScenario,
  createIncomingMessagesScenario(cakeChatScenario),
  createActivityPillScenario(cakeChatScenario),
  createMergeQueueViewScenario(cakeChatScenario),
  createSourceUpdateScenario(cakeChatScenario),
  createSessionWaitsScenario(cakeChatScenario),
  createBackgroundJobsScenario(cakeChatScenario),
  createChatItemErrorsScenario(cakeChatScenario),
  createEphemeralInstructionsScenario(cakeChatScenario),
  createStopOptionsScenario(cakeChatScenario),
  createVoiceModeControlsScenario(cakeChatScenario),
  createBackgroundWorkScenario(cakeChatScenario),
  backgroundTurnScenario,
  createOpenedTodosScenario(cakeChatScenario),
  settingsHelperScenario,
  createTodoRecommendationScenario(cakeChatScenario),
  interruptedDiscussionScenario(cakeChatScenario),
  scheduledPromptsScenario,
  taskInputAttachmentsScenario,
  projectChatTodos,
  projectChatDelegatedCompletion,
  globalChatTodos,
  createTodoResolvedSessionScenario(projectChatTodos),
  createTodoLandingHoldScenario(projectChatTodos),
  createInterfaceIconsScenario(projectChatTodos),
  createTodoLinksScenario(projectChatTodos),
  createLinkedMediaScenario(projectChatTodos),
  createPdfArtifactScenario(cakeChatScenario, seedArtifact),
  createFileNavigationScenario(cakeChatScenario, seedArtifact),
  projectChatAttention,
  projectChatAttentionResults,
  projectChatTaskRails,
  compactTodoResponses,
  stickyTaskHeadings,
  createTodoResponseFocusScenario(projectChatTaskRails.seed),
  createTodoFocusDescriptionScenario(projectChatTaskRails.seed),
  createTodoInlineLabelsScenario(projectChatTaskRails.seed),
  adjacentTaskHeadings,
  pdfTaskSwitch,
  dictationInputScenario,
  compactComposerScenario,
  dictationSettingsScenario,
  serverClientSettingsScenario,
  passkeySettingsScenario,
] as const;

export function findVisualCaptureScenario(name: string) {
  return visualCaptureScenarios.find((scenario) => scenario.name === name);
}

/** Mirrors Cake/Pi's per-working-directory session layout for an isolated fixture. */
function workspaceSessionDirectory(workingDirectory: string, root: string) {
  const normalized = resolve(workingDirectory);
  const safePath = `--${normalized.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
  return join(resolve(root), safePath);
}

export async function seedArtifact(
  paths: Pick<ScenarioFixturePaths, "cakeHome" | "project">,
  artifact: CakeArtifactV1,
  timestamp: string,
) {
  await Effect.runPromise(
    Effect.gen(function* () {
      const storage = yield* ArtifactStorage;
      const lineageId = yield* Schema.decodeUnknownEffect(ArtifactLineageId)(artifact.id);
      const input = {
        lineageId,
        expectedLatestRevision: artifact.revision - 1,
        snapshot: artifact,
        workingDirectory: paths.project,
      };
      const link = {
        lineageId,
        target: { type: "session" as const, sessionId: artifact.sessionId },
        selection: { mode: "follow-latest" as const },
        createdAt: timestamp,
      };
      if (artifact.revision === 1) yield* storage.publishWithLink(input, link);
      else {
        yield* storage.publish(input);
        yield* storage.putLink(link);
      }
    }).pipe(
      Effect.provide(
        makeArtifactStorageLive(join(paths.cakeHome, "state", "artifacts")).pipe(
          Layer.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
        ),
      ),
    ),
  );
}

/** The latest stored snapshot of one seeded artifact lineage. */
async function readSeededArtifact(
  paths: Pick<ScenarioFixturePaths, "cakeHome">,
  id: string,
): Promise<CakeArtifactV1> {
  return Effect.runPromise(
    Effect.gen(function* () {
      const storage = yield* ArtifactStorage;
      const record = yield* storage.read(yield* Schema.decodeUnknownEffect(ArtifactLineageId)(id));
      if (!record) return yield* Effect.die(new Error(`Missing seeded artifact ${id}`));
      return record.snapshot as CakeArtifactV1;
    }).pipe(
      Effect.provide(
        makeArtifactStorageLive(join(paths.cakeHome, "state", "artifacts")).pipe(
          Layer.provide(Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)),
        ),
      ),
    ),
  );
}

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}
