import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, type Page } from "@playwright/test";
import type { VisualCaptureScenario } from "./scenarios";
import { recoveryRecordFileName } from "../../src/services/storage/internal/recoveryRecordFiles";

/** Offline agents. Only Aquifer declares an icon; Notes shows what happens without one. */
export const agent = (id: string, name: string, members: string) => ({
  id,
  source: `const snapshot = { messages: [
  { role: "user", id: "question", text: "Where did we leave off?" },
  { role: "assistant", id: "answer", text: "Everything from yesterday is done. Next is the rollout." },
], streaming: false };
export default {
  id: "${id}",
  name: "${name}",
  ${members}
  history: { async inspect() { return snapshot; } },
  async open() {
    return {
      async snapshot() { return snapshot; },
      async submit() { throw new Error("Offline visual fixture"); },
      async stop() {},
      async close() {},
    };
  },
};
`,
});
const agents = [
  agent("aquifer", "Aquifer", 'icon: "lake", capabilities: { remoteWorkspace: true },'),
  agent("notes", "Notes agent", ""),
];
const sessions = [
  { id: "visual-icons-aquifer-1", integration: "aquifer", name: "Triage the open pull requests" },
  { id: "visual-icons-aquifer-2", integration: "aquifer", name: "Backfill the usage table" },
  {
    id: "visual-icons-claude",
    integration: "cake.claude",
    name: "Speed up the test suite",
    worktree: true,
  },
  { id: "visual-icons-notes", integration: "notes", name: "Summarize the design review" },
];

const openIntegrations = async (page: Page) => {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("button", { name: /^Integrations\b/ }).click();
  await page.mouse.move(700, 600);
};
const iconButton = (page: Page) =>
  page.getByRole("button", { name: "Choose icon for Aquifer", exact: true });

/** Integration and Pi sessions side by side, restored through the real startup path. */
export function createIntegrationIconsScenario(base: VisualCaptureScenario): VisualCaptureScenario {
  return {
    name: "integration-icons",
    description:
      "Integration icons in the session list, composer bar and Settings, beside Pi sessions",
    states: [
      "sessions",
      "my-sessions",
      "local-session",
      "worktree-session",
      "settings",
      "picker",
      "chosen",
    ],
    // A session on Claude or Antigravity must never start a CLI installed on this machine.
    environment: (paths) => ({
      CAKE_CLAUDE_EXECUTABLE: join(paths.cakeHome, "no-claude"),
      CAKE_ANTIGRAVITY_EXECUTABLE: join(paths.cakeHome, "no-agy"),
    }),
    async seed(paths, theme) {
      const cleanup = await base.seed(paths, theme);
      const state = join(paths.cakeHome, "state");
      await Promise.all(
        ["integrations", "integration-approvals", "session-bindings"].map((directory) =>
          mkdir(join(state, directory), { recursive: true }),
        ),
      );
      const project = resolve(paths.project);
      const worktreePath = resolve(project, "../worktree");
      const git = (...args: string[]) => promisify(execFile)("git", args, { cwd: project });
      await git("init", "-b", "main");
      await git("config", "user.email", "cake@example.test");
      await git("config", "user.name", "Cake Visual Fixture");
      await git("commit", "--allow-empty", "-m", "fixture");
      await git("worktree", "add", "-b", "agent/faster-tests", worktreePath);
      await Promise.all([
        writeFile(
          join(state, "worktrees.json"),
          JSON.stringify({
            schemaVersion: 1,
            records: [
              {
                projectPath: project,
                worktreePath,
                branch: "agent/faster-tests",
                baseBranch: "main",
                state: "active",
                createdAt: new Date(0).toISOString(),
              },
            ],
          }),
        ),
        writeFile(
          join(state, "builtin-integrations.json"),
          JSON.stringify({ version: 1, enabled: ["cake.claude"] }),
        ),
        ...agents.flatMap(({ id, source }) => [
          writeFile(join(state, "integrations", `${id}.ts`), source),
          writeFile(
            join(state, "integration-approvals", `${id}.json`),
            JSON.stringify({
              version: 1,
              path: `/Users/you/agents/${id}.ts`,
              fingerprint: createHash("sha256").update(source).digest("hex"),
            }),
          ),
        ]),
        ...sessions.map(({ id, integration, name, worktree }, index) =>
          writeFile(
            join(state, "session-bindings", recoveryRecordFileName(id)),
            JSON.stringify({
              version: 1,
              data: {
                sessionId: id,
                integration,
                nativeRef: `native:${id}`,
                workingDirectory: worktree ? worktreePath : project,
                sessionDirectory: resolve(paths.cakeHome, "pi", "sessions"),
                createdAt: 1,
                modifiedAt: Date.parse("2026-02-01T00:00:00.000Z") + index * 86_400_000,
                name,
                messageCount: 2,
              },
            }),
          ),
        ),
      ]);
      return cleanup;
    },
    async prepare(page, state) {
      if (state === "my-sessions") {
        await page
          .getByRole("group", { name: "Workspace content" })
          .getByRole("button", { name: /^My Sessions/ })
          .click();
        const row = page
          .getByLabel("Session conversations", { exact: true })
          .locator(".session-item", { hasText: "Speed up the test suite" });
        await row.click();
        const center = async (selector: string) => {
          const box = await row.locator(selector).boundingBox();
          expect(box).not.toBeNull();
          return box!.y + box!.height / 2;
        };
        const title = await center(".session-title > .truncate");
        const time = await center("time");
        expect(
          Math.abs((await center('[data-slot="session-source"] img')) - title),
        ).toBeLessThanOrEqual(1);
        const mark = await center('[data-slot="integration-icon"]');
        expect(Math.abs(mark - time)).toBeLessThanOrEqual(1);
        expect(mark).toBeGreaterThan(title);
        await page.mouse.move(600, 300);
        await page.waitForFunction(() => document.fonts.status === "loaded");
        return;
      }
      if (state.endsWith("session") || state === "sessions") {
        await page
          .getByRole("button", { name: "Open Project Chat for visual-capture-project" })
          .click();
        await page
          .getByRole("group", { name: "Workspace content" })
          .getByRole("button", { name: /^Project Sessions,/ })
          .click();
        const list = page.getByLabel("Session conversations", { exact: true });
        const recents = page.getByRole("region", { name: "Recents", exact: true });
        const visits = [
          "Plan the March release",
          "Speed up the test suite",
          "Summarize the design review",
          "Triage the open pull requests",
        ];
        if (state === "local-session") visits.push("Summarize the design review");
        if (state === "worktree-session") visits.push("Speed up the test suite");
        for (const title of visits) {
          await list.getByText(title, { exact: true }).click();
          await expect(
            recents.getByRole("button", { name: new RegExp(`^Open ${title} `) }),
          ).toHaveAttribute("aria-current", "page");
        }
        const pane = page.locator('[data-slot="session-pane"]');
        if (state !== "worktree-session")
          await expect(pane.getByText(/Next is the rollout/)).toBeVisible({ timeout: 20_000 });
        const bar = pane.getByTestId(
          state === "sessions"
            ? "cloud-workspace-badge"
            : state === "local-session"
              ? "integration-badge"
              : "worktree-pill-toolbar",
        );
        await expect(bar.locator('[data-slot="integration-icon"]')).toBeVisible();
        const icons = (title: string) =>
          list
            .locator(".session-item", { hasText: title })
            .locator('[data-slot="integration-icon"]');
        await expect(icons("Triage the open pull requests")).toHaveAttribute("data-icon", "lake");
        await expect(icons("Speed up the test suite")).toHaveAttribute("data-icon", "image");
        await expect(icons("Summarize the design review")).toHaveAttribute("data-icon", "fallback");
        await expect(icons("Plan the March release")).toHaveCount(0);
        await page.mouse.move(600, 300);
        await expect
          .poll(async () => (await page.locator('[data-slot="project-rail"]').boundingBox())?.width)
          .toBe(54);
      } else {
        await openIntegrations(page);
        await expect(iconButton(page)).toBeVisible();
        if (state !== "settings") {
          await iconButton(page).click();
          const picker = page.getByRole("dialog", { name: "Icon for Aquifer", exact: true });
          await expect(picker.getByRole("button", { name: "Lake", exact: true })).toHaveAttribute(
            "aria-pressed",
            "true",
          );
          if (state === "chosen") {
            await picker.getByRole("button", { name: "River", exact: true }).click();
            await expect(picker.getByRole("button", { name: "Reset", exact: true })).toBeVisible();
            await expect(
              iconButton(page).locator('[data-slot="integration-icon"]'),
            ).toHaveAttribute("data-icon", "river");
          }
          await page.mouse.move(700, 600);
        }
      }
      await page.waitForFunction(() => document.fonts.status === "loaded");
    },
    region: (page) => page.locator("body"),
  };
}
