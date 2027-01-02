import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { Effect } from "effect";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import {
  makeActivityHistoryLive,
  recordActivity,
} from "../../src/services/storage/ActivityHistory";
import {
  automationList,
  automationTab,
  openAutomations,
  seedAutomationVisualFixture,
} from "../../tests/fixtures/automations";
import {
  MESSAGE_BOARD_FIXTURE_ID,
  seedMessageBoardFixture,
} from "../../tests/fixtures/message-board";
import { browserRail, showWorkspaceTab } from "../../tests/integration/fixtures/browser-navigation";
import { createSessionInProject } from "../../tests/electron/fixtures/workspace-navigation";
import { retainArtifactBrowser, seedArtifact, type VisualCaptureScenario } from "./scenarios";

const automationStates = [
  "closed",
  "default",
  "cake-chat",
  "empty",
  "no-match",
  "detail",
  "suspended",
  "history",
  "run",
  "edit",
] as const;

/** The same in the browser app, which alone has the layouts of phones and tablets. */
export const browserAutomationListScenario = {
  name: "browser-automation-list",
  description: "The Automations tab, an automation, a run and the form on a phone or tablet",
  states: automationStates,
} as const;

/** Every lifecycle state with long names, and enough runs for a second history page. */
const automationListScenario: VisualCaptureScenario = {
  name: "automation-list",
  description:
    "The Automations tab with every state, long names, an automation, a run and the form",
  states: automationStates,
  seed: (paths, theme) => seedAutomationVisualFixture(paths, theme, undefined, { varied: true }),
  async prepare(page, state) {
    const openProject = async (name: string) =>
      (await browserRail(page))
        .getByRole("button", { name: `Open Project Chat for ${name}`, exact: true })
        .click({ timeout: 20_000 });
    const open = (name: RegExp) =>
      automationList(page).getByRole("button", { name }).first().click();
    await openProject(state === "empty" ? "Docs" : "Cake");
    if (state !== "empty") {
      await openAutomations(page);
      await open(/^Dependency audit/);
      await page.getByRole("button", { name: "Run now", exact: true }).click();
      await expect(page.locator('[data-slot="automation-session"]')).toBeVisible();
      await expect(automationTab(page)).toHaveAccessibleName(/1 running/);
      if (state !== "run") await openProject("Cake");
    }
    if (state === "cake-chat")
      await (
        await browserRail(page)
      )
        .getByRole("button", { name: "Open Cake Chat", exact: true })
        .click();
    if (state !== "closed" && state !== "run") await openAutomations(page);
    if (state === "closed") await showWorkspaceTab(page, /^To-dos/);
    else if (state === "run")
      await expect(page.getByText("Reviewing the latest project changes.")).toBeVisible();
    else if (state === "empty") await expect(page.getByText("No automations yet.")).toBeVisible();
    else if (state === "no-match") {
      await page.getByRole("searchbox", { name: "Search automations" }).fill("nothing like this");
      await expect(page.getByText("No matching automations.")).toBeVisible();
    } else if (state === "suspended") await open(/^Nightly smoke test/);
    else if (state === "history")
      await page.getByRole("button", { name: "Run history", exact: true }).click();
    else if (state === "detail" || state === "edit") await open(/^Triage new issues/);
    if (state === "detail" || state === "history")
      await expect(page.getByText(/monthly usage limit/).first()).toBeVisible();
    if (state === "edit") {
      await page.getByRole("button", { name: "Task", exact: true }).click();
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await expect(
        page.getByRole("textbox", { name: "Automation task", exact: true }),
      ).toBeVisible();
    }
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator("body"),
};

/** A Workboard after a long collaboration: several authors, topics and direct messages. */
const workboardListScenario: VisualCaptureScenario = {
  name: "workboard-list",
  description: "A long Workboard with topics, direct messages and a second page",
  states: ["default", "expanded"],
  seed: (paths, theme) => seedMessageBoardFixture(paths, theme, { entries: 24 }),
  async prepare(page, state) {
    await page
      .getByRole("button", { name: "Open Project Chat for Workboard", exact: true })
      .click();
    await page.getByRole("button", { name: "Search sessions", exact: true }).first().click();
    await page.keyboard.type("Editor isolation");
    await page
      .getByRole("option", { name: /Editor isolation/ })
      .first()
      .click();
    await page.getByRole("button", { name: "1 artifacts" }).click();
    await page
      .getByRole("dialog", { name: "Artifacts", exact: true })
      .getByRole("button", { name: /Editor isolation/ })
      .click();
    const board = page.locator(`[data-artifact-id="${MESSAGE_BOARD_FIXTURE_ID}"]`);
    const first = board.getByRole("button", { name: /^Editor isolation/ });
    await first.waitFor();
    if (state === "expanded") {
      await first.click();
      await board.getByText("Finding:", { exact: true }).waitFor();
      await board.getByRole("button", { name: "Agent receipts for #1", exact: true }).click();
      await board.getByText(/Read: Not recorded|Not read/).waitFor();
    }
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator(`[data-artifact-id="${MESSAGE_BOARD_FIXTURE_ID}"]`),
};

/** More artifacts than one page holds, with long titles and some without a description. */
const artifactLibraryScenario: VisualCaptureScenario = {
  name: "artifact-library",
  description:
    "The Artifacts library with long titles and a second page; running opens a widget whose scheduled handler never returns",
  states: ["default", "end", "running"],
  async seed(paths, theme) {
    await seedMessageBoardFixture(paths, theme, { entries: 4 });
    const samples = [
      [
        "Release checklist for the desktop app",
        "Every check that has to pass before a build ships",
      ],
      ["How a permanent chat keeps its dialogue when its session starts again", undefined],
      ["Queue wait times by worktree", "Measured over one week of validation runs"],
      ["Editor isolation: origins, cookies and the shared tunnel", undefined],
    ] as const;
    for (let index = 0; index < 64; index += 1) {
      const [title, description] = samples[index % samples.length]!;
      const markdown = `# ${title}\n\nThis page records what was measured and what is left to decide.`;
      await seedArtifact(
        paths,
        {
          protocol: "cake.artifact/v1",
          id: `library-sample-${index}`,
          sessionId: "visual-workboard-member-1",
          revision: 1,
          kind: "markdown",
          title: index < samples.length ? title : `${title} (${index + 1})`,
          ...(description && { description }),
          payload: { markdown },
          fallback: { markdown },
        },
        new Date(Date.UTC(2026, 0, 2) - index * 3_600_000).toISOString(),
      );
    }
    const html = "<p>Open pull requests</p>";
    await seedArtifact(
      paths,
      {
        protocol: "cake.artifact/v1",
        id: "library-stuck-widget",
        sessionId: "visual-workboard-member-1",
        revision: 1,
        kind: "widget",
        title: "Pull request dashboard",
        payload: {
          language: "html",
          brief: "Pull request dashboard",
          source: html,
          browser: await retainArtifactBrowser(paths, "html", html),
          runtime: {
            source: "return { tools: { refresh: () => { for (;;); } } };",
            tools: [
              { name: "refresh", description: "Refresh", inputSchema: true, outputSchema: true },
            ],
          },
        },
        fallback: { markdown: "Pull request dashboard" },
      },
      new Date(Date.UTC(2026, 0, 3)).toISOString(),
    );
    const applicationPath = join(paths.cakeHome, "state", "application.json");
    const { projects } = JSON.parse(await readFile(applicationPath, "utf8"));
    await writeFile(
      applicationPath,
      JSON.stringify({
        version: 11,
        data: {
          ...defaultApplicationState(),
          projects,
          widgetAttachments: [
            {
              id: "library-stuck-widget",
              lineageId: "library-stuck-widget",
              target: { kind: "project-sessions" },
              slot: "tab",
              order: 0,
              hidden: false,
            },
          ],
        },
      }),
    );
    await writeFile(
      join(paths.cakeHome, "state", "automations.json"),
      JSON.stringify({
        version: 2,
        data: {
          automations: [],
          occurrences: [],
          runs: [],
          pausedArtifactIds: [],
          artifactSchedules: [
            {
              lineageId: "library-stuck-widget",
              name: "refresh",
              handler: "refresh",
              input: null,
              schedule: {
                _tag: "Interval",
                startsAt: "2026-01-01T00:00:00.000Z",
                everySeconds: 300,
              },
              paused: false,
              nextScheduledAt: "2026-01-01T00:00:00.000Z",
            },
          ],
        },
      }),
    );
  },
  async prepare(page, state) {
    await page
      .getByRole("navigation", { name: "Projects and global utilities" })
      .getByRole("button", { name: "Artifacts", exact: true })
      .click();
    const list = page.getByRole("navigation", { name: "Artifacts", exact: true });
    if (state === "running") {
      await list.getByRole("button", { name: /Pull request dashboard/ }).click();
      await expect(page.getByText(/Schedule “refresh” running since/)).toBeVisible();
      await page.mouse.move(640, 450);
      return;
    }
    await list
      .getByRole("button", { name: /Queue wait times/ })
      .first()
      .click();
    await expect(page.getByText(/what is left to decide/).first()).toBeVisible();
    if (state === "end")
      for (let step = 0; step < 4; step += 1) {
        await list.evaluate((element) => element.parentElement?.scrollTo({ top: 100_000 }));
        await page.waitForTimeout(300);
      }
    await page.mouse.move(640, 450);
  },
  region: (page) => page.locator("body"),
};

const activityHistoryScenario: VisualCaptureScenario = {
  name: "activity-history",
  description: "Activity history with every event type, long details and a second page",
  states: ["default", "end", "empty"],
  async seed(paths, theme) {
    const close = await seedAutomationVisualFixture(paths, theme);
    const samples = [
      {
        kind: "merge",
        title: "Redesign the MCP server rows with a switch and compact actions",
        detail: "Landed on main as 38c7164",
      },
      {
        kind: "notification",
        title: "Review is ready",
        detail: "The focused checks passed. Review the work before the release.",
        tone: "info",
      },
      {
        kind: "resolution",
        title: "Fix the sidebar width after a window resize",
        detail: "A child session is still active. Stop it before resolving.",
        tone: "error",
        outcome: "Failed",
      },
      { kind: "session-created", title: "Investigate the slow first launch" },
      { kind: "agent-action", title: "Changed the auto-merge setting", outcome: "On" },
      { kind: "cli-tool", title: "sessions.list" },
    ] as const;
    await Effect.runPromise(
      Effect.gen(function* () {
        for (let index = 0; index < 130; index += 1) {
          const sample = samples[index % samples.length]!;
          yield* recordActivity({
            id: `sample-${index}`,
            at: new Date(Date.now() - (index + 1) * 47 * 60_000).toISOString(),
            ...(index % 6 === 5 ? null : { projectPath: paths.project }),
            ...sample,
          });
        }
      }).pipe(Effect.provide(makeActivityHistoryLive(join(paths.cakeHome, "state")))),
    );
    return close;
  },
  async prepare(page, state) {
    const activity = page
      .getByRole("navigation", { name: "Projects and global utilities" })
      .getByRole("button", { name: "Activity history", exact: true });
    await expect(activity).toBeVisible({ timeout: 20_000 });
    await activity.click();
    const dialog = page.getByRole("dialog", { name: "Activity history", exact: true });
    await expect(dialog.getByText("Investigate the slow first launch").first()).toBeVisible();
    if (state === "empty") {
      await dialog.getByLabel("Project", { exact: true }).selectOption("global");
      await dialog.getByLabel("Event type").selectOption("merge");
      await expect(dialog.getByText("No matching activity.")).toBeVisible();
    }
    if (state === "end")
      await dialog
        .getByRole("list", { name: "Activity events" })
        .evaluate((list) => list.parentElement?.scrollTo({ top: 100_000 }));
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator("body"),
};

/** Servers that need sign-in, run locally, are off, or are overridden, beside an idle session. */
const mcpProjectServersScenario: VisualCaptureScenario = {
  name: "mcp-project-servers",
  description: "Project MCP servers beside an idle Project Session, with native actions available",
  // `idle` first runs /mcp, which starts the session that signs in and reconnects.
  states: ["default", "idle"],
  async seed(paths, theme) {
    const close = await seedAutomationVisualFixture(paths, theme);
    // Nothing listens on this port, so no server outside the fixture is contacted.
    await writeFile(
      join(paths.cakeHome, "pi", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          "issue-tracker": {
            url: "http://127.0.0.1:9/issues",
            enabled: false,
            description: "Search and update issues",
          },
          documentation: {
            url: "http://127.0.0.1:9/docs",
            enabled: false,
            exposure: "deferred",
            description: "Search the product documentation",
          },
        },
      }),
    );
    await mkdir(join(paths.project, ".pi"), { recursive: true });
    await writeFile(
      join(paths.project, ".pi", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          documentation: {
            url: "http://127.0.0.1:9/docs/project",
            description: "Search this project's documentation",
          },
          "design-tokens": {
            command: "never-launch-this-fixture",
            description: "Read this project's design tokens",
          },
          screenshots: {
            command: "never-launch-this-fixture",
            enabled: false,
            description: "Compare screenshots with the last release",
          },
        },
      }),
    );
    return close;
  },
  async prepare(page, state) {
    await createSessionInProject(page, /^Cake (?!Chat)/);
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    await expect(composer).toBeVisible();
    if (state === "idle") {
      await composer.fill("/mcp");
      await composer.press("Escape");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(page.getByText(/design-tokens/).first()).toBeVisible({ timeout: 30_000 });
    }
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await page.getByRole("button", { name: /^MCP servers/ }).click();
    await page
      .getByRole("combobox", { name: "MCP configuration scope", exact: true })
      .selectOption("project");
    await page
      .getByRole("button", { name: "Edit design-tokens", exact: true })
      .waitFor({ state: "visible", timeout: 20_000 });
    // The failed connections report themselves in notices over the page's corner.
    await expect(page.getByText("Extension", { exact: true })).toHaveCount(0, { timeout: 30_000 });
    await page.mouse.move(1, 1);
  },
  region: (page) => page.locator("body"),
};

export const mainScreenScenarios = [
  automationListScenario,
  workboardListScenario,
  artifactLibraryScenario,
  activityHistoryScenario,
  mcpProjectServersScenario,
];
