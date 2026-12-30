import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import type { ToolCall } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { nestedAssistant } from "../../tests/fixtures/nested-tool-activity";
import { store, windowStateDocument } from "../../tests/fixtures/window-state";
import { openSession, openSettings } from "../../tests/electron/fixtures/workspace-navigation";
import type { VisualCaptureScenario } from "./scenarios";

const prompt = "1. this should have been removed! Uh";
const reply = `That's the **“Ask the companion...”** input. The previous change removed the face icon but explicitly retained Companion shortcuts.`;
const followUp = "Can the shortcuts stay without it?";
const command = String.raw`cd /Users/user/dev/cake && git status -sb | head -3; git grep -in 'message companion\|ask the companion' -- src/renderer`;
const editPrompt = "Show the shortcuts without the input.";
const assistant = { ...nestedAssistant, model: "claude-sonnet-4-6" };

export const workLogTimelineScenario: VisualCaptureScenario = {
  name: "work-log-timeline",
  description:
    "Borderless work log in chat with a long command and Reasoning, a log with only reasoning, and a log with an edit on Full",
  states: ["default", "expanded", "titles", "full-edits"],
  async seed({ cakeHome, project, userData }, theme) {
    const timestamp = new Date(0).toISOString();
    const directory = cakeWorkspaceSessionDirectory(project, join(cakeHome, "pi", "sessions"));
    await Promise.all([
      mkdir(userData, { recursive: true }),
      mkdir(directory, { recursive: true }),
      mkdir(project, { recursive: true }),
      mkdir(join(cakeHome, "state"), { recursive: true }),
    ]);
    await writeFile(
      join(userData, "window-state.json"),
      windowStateDocument({
        settingsStore: store({}, { appearance: store({ theme, lightTheme: "bundled:celadon" }) }),
      }),
    );
    await writeFile(
      join(cakeHome, "state", "application.json"),
      JSON.stringify({
        schemaVersion: 1,
        projects: [{ path: project, name: "Cake", addedAt: timestamp, lastOpenedAt: timestamp }],
      }),
    );
    let entries: SessionEntry[] = [];
    const save = (sessionId: string) =>
      writeFile(
        join(directory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
        [{ type: "session", version: 3, id: sessionId, timestamp, cwd: project }, ...entries]
          .map((entry) => JSON.stringify(entry))
          .join("\n") + "\n",
      );
    const append = (id: string, message: Extract<SessionEntry, { type: "message" }>["message"]) => {
      entries.push({
        type: "message",
        id,
        parentId: entries.at(-1)?.id ?? null,
        timestamp,
        message,
      });
    };
    append("prompt", { role: "user", content: prompt, timestamp: 0 });
    const calls: ToolCall[] = [
      {
        type: "toolCall",
        id: "attachment",
        name: "cake",
        arguments: { command: "attachments.read", input: {} },
      },
      { type: "toolCall", id: "bash", name: "bash", arguments: { command } },
      {
        type: "toolCall",
        id: "todos",
        name: "cake",
        arguments: { command: "todos.list", input: {} },
      },
      {
        type: "toolCall",
        id: "archive",
        name: "archive_search",
        arguments: { query: "companion" },
      },
    ];
    append("calls", { ...assistant, content: calls });
    for (const call of calls) {
      append(`result-${call.id}`, {
        role: "toolResult",
        toolCallId: call.id,
        toolName: call.name,
        content: [{ type: "text", text: call.id === "bash" ? "## main" : "Completed" }],
        isError: false,
        timestamp: 2,
      });
    }
    append("reply", {
      ...assistant,
      stopReason: "stop",
      timestamp: 3,
      content: [
        { type: "thinking", thinking: "Check which part of the companion interface changed." },
        { type: "text", text: reply },
      ],
    });
    append("follow-up", { role: "user", content: followUp, timestamp: 4 });
    append("follow-up-reply", {
      ...assistant,
      stopReason: "stop",
      timestamp: 5,
      content: [
        { type: "thinking", thinking: "The shortcuts and the input are separate settings." },
        { type: "text", text: "Yes. The shortcuts do not depend on the input." },
      ],
    });
    await save("work-log-timeline");

    entries = [];
    append("edit-prompt", { role: "user", content: editPrompt, timestamp: 0 });
    append("edit-calls", {
      ...assistant,
      content: [
        { type: "toolCall", id: "read", name: "read", arguments: { path: "src/companion.ts" } },
        {
          type: "toolCall",
          id: "edit",
          name: "edit",
          arguments: {
            path: "src/companion.ts",
            edits: [
              {
                oldText: "export const shortcuts = input.visible;",
                newText: "export const shortcuts = true;",
              },
            ],
          },
        },
      ],
    });
    for (const [toolName, text] of [
      ["read", "export const shortcuts = input.visible;"],
      ["edit", "Successfully replaced text in src/companion.ts"],
    ] as const)
      append(`result-${toolName}`, {
        role: "toolResult",
        toolCallId: toolName,
        toolName,
        content: [{ type: "text", text }],
        isError: false,
        timestamp: 2,
      });
    append("edit-reply", {
      ...assistant,
      stopReason: "stop",
      timestamp: 3,
      content: [{ type: "text", text: "The shortcuts now show without the input." }],
    });
    await save("work-log-edits");
  },
  async prepare(page, state) {
    if (state === "full-edits") {
      await openSession(page, editPrompt);
      await openSettings(page);
      await page.getByRole("button", { name: "Appearance", exact: true }).click();
      await page.getByRole("combobox", { name: "Work log detail" }).selectOption("Full");
      await page.getByRole("button", { name: "Back to chat", exact: true }).click();
      const log = page.locator('[data-slot="activity-group"]');
      await expect(log.locator('[data-slot="tool-details"]')).toHaveCount(2);
      await expect(log.locator('[data-slot="work-log-diff-scroll"]')).toBeVisible();
      await page.waitForFunction(() => document.fonts.status === "loaded");
      await page.mouse.move(10, 10);
      return;
    }
    await openSession(page, prompt);
    const workspaceToggle = page.getByRole("button", { name: "Close Workspace", exact: true });
    if (await workspaceToggle.isVisible()) await workspaceToggle.click();
    // The list can still be mounting, and the second log is first in it for a moment.
    const log = page
      .locator('[data-slot="activity-group"]')
      .filter({ has: page.getByText("Reasoning, 4 tool calls", { exact: true }) });
    if (state === "titles") {
      await expect(log.locator(":scope > summary")).toHaveText("Work logReasoning, 4 tool calls");
      await expect(
        page.locator('[data-slot="activity-group"]').nth(1).locator(":scope > summary"),
      ).toHaveText("Reasoning");
      await page.waitForFunction(() => document.fonts.status === "loaded");
      await page.mouse.move(10, 10);
      return;
    }
    await log.locator(":scope > summary").click();
    await expect(log.getByRole("button", { name: "Reasoning", exact: true })).toBeVisible();
    if (state === "expanded") {
      await log.getByRole("button", { name: /^bash / }).click();
      await expect(log.locator('[data-slot="tool-details"]')).toContainText("## main");
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await page.mouse.move(10, 10);
    if (state === "default") {
      const transcript = page.locator(".transcript");
      await transcript.evaluate((element) => element.scrollTo({ top: 0 }));
      await expect(
        transcript.locator('[data-slot="message-content"]').filter({ hasText: prompt }),
      ).toBeInViewport();
      await expect(
        transcript.getByText(/explicitly retained Companion shortcuts/),
      ).toBeInViewport();
    }
  },
  region(page, state) {
    return state === "expanded" || state === "full-edits"
      ? page.locator('[data-slot="activity-group"]').first()
      : page.locator(".transcript");
  },
};
