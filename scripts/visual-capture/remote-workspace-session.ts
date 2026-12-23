import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect } from "@playwright/test";
import type { VisualCaptureScenario } from "./scenarios";
import { recoveryRecordFileName } from "../../src/services/storage/internal/recoveryRecordFiles";

const title = "Triage the open pull requests in the cloud";
const reply =
  "Three pull requests are open in the Aquifer workspace. Two pass CI; the third needs a rebase before review.";
const aquiferStatuses = [
  { key: "aquifer.env", text: "production" },
  { key: "aquifer.profile", text: "riverbed" },
  { key: "aquifer.status", text: "idle" },
];
const statuses = {
  default: aquiferStatuses,
  link: aquiferStatuses,
  long: [
    ...aquiferStatuses,
    {
      key: "aquifer.sse",
      text: "reconnecting (attempt 3: the workspace closed the event stream before the turn settled)",
    },
  ],
  local: [
    { key: "scripted.env", text: "staging" },
    { key: "scripted.index", text: "1,204 files" },
  ],
  worktree: [
    { key: "scripted.env", text: "staging" },
    { key: "scripted.index", text: "1,204 files" },
  ],
};
const branch = "agent/index-the-project";
const sessionPage = "https://agents.example.com/sessions/sess_1?team=a.example.com";
type Fixture = keyof typeof statuses;
const fixtures: Record<Fixture, { sessionId: string; integration: string; title: string }> = {
  default: { sessionId: "visual-cloud-session", integration: "aquifer", title },
  link: {
    sessionId: "visual-cloud-link",
    integration: "aquifer",
    title: "Review the rollout plan",
  },
  long: {
    sessionId: "visual-cloud-reconnecting",
    integration: "aquifer",
    title: "Reconnect to the workspace",
  },
  local: { sessionId: "visual-local-session", integration: "scripted", title: "Index the project" },
  worktree: {
    sessionId: "visual-worktree-session",
    integration: "scripted",
    title: "Index a branch",
  },
};
const messages = [
  { role: "user", id: "cloud-user-1", text: title },
  { role: "assistant", id: "cloud-assistant-1", text: reply },
];
// A cloud agent declares a remote workspace. Both serve transcripts from their own history.
const source = (id: string, name: string, remoteWorkspace: boolean) => `
const statuses = ${JSON.stringify(statuses)};
const snapshot = (nativeRef) => ({
  messages: ${JSON.stringify(messages)},
  streaming: false,
  extensionUi: { statuses: statuses[nativeRef] },
  ...(nativeRef === "link" ? { webUrl: ${JSON.stringify(sessionPage)} } : {}),
});
export default {
  id: ${JSON.stringify(id)},
  name: ${JSON.stringify(name)},
  capabilities: { tools: true, remoteWorkspace: ${remoteWorkspace} },
  history: { async inspect(binding) { return snapshot(binding.nativeRef); } },
  async open(request) {
    return {
      async snapshot() { return snapshot(request.nativeRef); },
      async submit() { throw new Error("Offline visual fixture"); },
      async stop() {},
      async close() {},
    };
  },
};
`;
const integrations = {
  aquifer: source("aquifer", "Aquifer", true),
  scripted: source("scripted", "Scripted", false),
};

/** Sessions bound to installed integrations, restored through the real startup path. */
export function createRemoteWorkspaceSessionScenario(
  base: VisualCaptureScenario,
): VisualCaptureScenario {
  return {
    name: "remote-workspace-session",
    description:
      "Integration sessions: cloud badge, plain and as a link to the session's page, with one-line statuses, their overflow and tooltip, and the same statuses without a cloud workspace",
    states: [
      "default",
      "tooltip",
      "link",
      "link-hover",
      "long",
      "long-tooltip",
      "local",
      "worktree",
    ],
    async seed(paths, theme) {
      const cleanup = await base.seed(paths, theme);
      const state = join(paths.cakeHome, "state");
      await Promise.all(
        ["integrations", "integration-approvals", "session-bindings"].map((directory) =>
          mkdir(join(state, directory), { recursive: true }),
        ),
      );
      for (const [id, code] of Object.entries(integrations)) {
        await writeFile(join(state, "integrations", `${id}.ts`), code);
        await writeFile(
          join(state, "integration-approvals", `${id}.json`),
          JSON.stringify({
            version: 1,
            path: `/Users/you/agents/${id}.ts`,
            fingerprint: createHash("sha256").update(code).digest("hex"),
          }),
        );
      }
      const project = resolve(paths.project);
      const worktreePath = resolve(project, "../status-worktree");
      const git = (...args: string[]) => promisify(execFile)("git", args, { cwd: project });
      await git("init", "-b", "main");
      await git("config", "user.email", "cake@example.test");
      await git("config", "user.name", "Cake Visual Fixture");
      await git("add", "-A");
      await git("commit", "--allow-empty", "-m", "fixture");
      await git("worktree", "add", "-b", branch, worktreePath);
      await writeFile(
        join(state, "worktrees.json"),
        JSON.stringify({
          schemaVersion: 1,
          records: [
            {
              projectPath: project,
              worktreePath,
              branch,
              baseBranch: "main",
              state: "active",
              createdAt: new Date(0).toISOString(),
            },
          ],
        }),
      );
      for (const [nativeRef, fixture] of Object.entries(fixtures))
        await writeFile(
          join(state, "session-bindings", recoveryRecordFileName(fixture.sessionId)),
          JSON.stringify({
            version: 1,
            data: {
              sessionId: fixture.sessionId,
              integration: fixture.integration,
              nativeRef,
              workingDirectory: nativeRef === "worktree" ? worktreePath : project,
              // Bindings record the Project's session root, not Pi's per-directory layout.
              sessionDirectory: resolve(paths.cakeHome, "pi", "sessions"),
              createdAt: 1,
              modifiedAt: 2,
              name: fixture.title,
              messageCount: messages.length,
            },
          }),
        );
      return cleanup;
    },
    async prepare(page, state) {
      const fixture: Fixture =
        state === "local" || state === "worktree"
          ? state
          : state.startsWith("long")
            ? "long"
            : state.startsWith("link")
              ? "link"
              : "default";
      await page
        .getByRole("button", { name: "Open Project Chat for visual-capture-project" })
        .click();
      await page.getByRole("button", { name: "Search sessions", exact: true }).first().click();
      await page.keyboard.type(fixtures[fixture].title);
      await page.getByRole("option", { name: fixtures[fixture].title }).first().click();
      const pane = page.locator('[data-slot="session-pane"]');
      await expect(pane.getByText(reply)).toBeVisible({ timeout: 20_000 });
      const strip = pane.getByRole("status", { name: "Session status" });
      for (const { key, text } of statuses[fixture])
        await expect(strip).toContainText(`${key}: ${text}`);
      // One status surface, on one line, above the composer.
      await expect(strip).toHaveCount(1);
      const stripBox = (await strip.boundingBox())!;
      const composerBox = (await pane.getByRole("combobox", { name: "Message" }).boundingBox())!;
      expect(stripBox.height).toBeLessThan(24);
      expect(stripBox.y + stripBox.height).toBeLessThan(composerBox.y);
      // Whatever the width, every status is either on the line or in the count.
      const shown = await strip.locator('[aria-hidden="true"] > span').count();
      const badge = strip.getByText(/^\+\d+$/);
      const hidden = (await badge.count()) ? Number(await badge.textContent()) : 0;
      expect(shown + hidden).toBe(statuses[fixture].length);
      if (fixture !== "local" && (await pane.boundingBox())!.width < 480)
        expect(hidden).toBeGreaterThan(0);

      if (fixture === "local" || fixture === "worktree") {
        await expect(pane.getByTestId("cloud-workspace-badge")).toHaveCount(0);
        const worktree = pane.getByTestId("worktree-pill");
        await expect(worktree).toHaveCount(fixture === "worktree" ? 1 : 0);
        if (fixture === "worktree") {
          await expect(worktree.getByRole("button", { name: "Merge", exact: true })).toBeVisible();
          await expect(worktree.getByRole("status", { name: "Session status" })).toHaveCount(1);
        }
      } else {
        const bar = pane.getByTestId("cloud-workspace");
        await expect(pane.getByTestId("cloud-workspace-badge")).toHaveText(
          "Cloud workspace · Aquifer",
        );
        // The saved session predates links; opening it is enough to get one.
        const link = bar.getByRole("link", { name: "Open Cloud workspace · Aquifer in browser" });
        const copy = bar.getByRole("button", { name: "Copy session link" });
        if (fixture === "link") {
          await expect(link).toHaveAttribute("href", sessionPage);
          await expect(copy).toBeVisible();
        } else {
          await expect(link).toHaveCount(0);
          await expect(copy).toHaveCount(0);
        }
        // Even the narrowest pane shows the integration's whole name.
        const name = pane.getByTestId("cloud-workspace-badge").locator(".truncate");
        expect(await name.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
          true,
        );
        await expect(bar.getByRole("status")).toHaveCount(1);
        // The badge row (30px) plus the cap's own padding and border: never a second row.
        expect((await bar.boundingBox())!.height).toBeLessThanOrEqual(44);
        expect(await bar.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
          true,
        );
        await expect(pane.getByTestId("worktree-pill")).toHaveCount(0);
        for (const name of ["VS Code", "Terminal", "Review changes"])
          await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Browser", exact: true })).toBeVisible();
      }
      await page.waitForFunction(() => document.fonts.status === "loaded");
      await page.mouse.move(1, 1);
      if (state === "link-hover") {
        await pane.getByTestId("cloud-workspace-badge").hover();
        await expect(page.getByRole("tooltip")).toHaveText(sessionPage);
        return;
      }
      if (!state.endsWith("tooltip")) return;
      // Keyboard only: the strip is the stop before the composer.
      await pane.getByRole("combobox", { name: "Message" }).focus();
      await page.keyboard.press("Shift+Tab");
      await expect(strip).toBeFocused();
      const tooltip = page.getByRole("tooltip");
      await expect(tooltip).toBeVisible();
      for (const { key, text } of statuses[fixture]) {
        await expect(tooltip.getByText(key, { exact: true })).toBeVisible();
        await expect(tooltip.getByText(text, { exact: true })).toBeVisible();
      }
    },
    region: (page) => page.locator('[data-slot="session-pane"]'),
  };
}
