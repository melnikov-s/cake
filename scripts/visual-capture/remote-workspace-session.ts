import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect } from "@playwright/test";
import type { VisualCaptureScenario } from "./scenarios";
import { recoveryRecordFileName } from "../../src/services/storage/internal/recoveryRecordFiles";

const sessionId = "visual-cloud-workspace-session";
const title = "Triage the open pull requests in the cloud";
const messages = [
  { role: "user", id: "cloud-user-1", text: title },
  {
    role: "assistant",
    id: "cloud-assistant-1",
    text: "Three pull requests are open in the Aquifer workspace. Two pass CI; the third needs a rebase before review.",
  },
];
// A cloud agent: it declares a remote workspace and serves its transcript from its own history.
const source = `const snapshot = { messages: ${JSON.stringify(messages)}, streaming: false };
export default {
  id: "aquifer",
  name: "Aquifer",
  capabilities: { tools: true, remoteWorkspace: true },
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
`;

/** A session bound to an installed cloud integration, restored through the real startup path. */
export function createRemoteWorkspaceSessionScenario(
  base: VisualCaptureScenario,
): VisualCaptureScenario {
  return {
    name: "remote-workspace-session",
    description:
      "Cloud integration session: read-only cloud badge, no local worktree, changes, Terminal or VS Code",
    states: ["default"],
    async seed(paths, theme) {
      const cleanup = await base.seed(paths, theme);
      const state = join(paths.cakeHome, "state");
      await Promise.all(
        ["integrations", "integration-approvals", "session-bindings"].map((directory) =>
          mkdir(join(state, directory), { recursive: true }),
        ),
      );
      await writeFile(join(state, "integrations", "aquifer.ts"), source);
      await writeFile(
        join(state, "integration-approvals", "aquifer.json"),
        JSON.stringify({
          version: 1,
          path: "/Users/you/agents/aquifer.ts",
          fingerprint: createHash("sha256").update(source).digest("hex"),
        }),
      );
      const normalized = resolve(paths.project);
      await writeFile(
        join(state, "session-bindings", recoveryRecordFileName(sessionId)),
        JSON.stringify({
          version: 1,
          data: {
            sessionId,
            integration: "aquifer",
            nativeRef: "aquifer:workspace/42",
            workingDirectory: normalized,
            // Bindings record the Project's session root, not Pi's per-directory layout.
            sessionDirectory: resolve(paths.cakeHome, "pi", "sessions"),
            createdAt: 1,
            modifiedAt: 2,
            name: title,
            messageCount: messages.length,
          },
        }),
      );
      return cleanup;
    },
    async prepare(page) {
      await page
        .getByRole("button", { name: "Open Project Chat for visual-capture-project" })
        .click();
      await page.getByRole("button", { name: "Search sessions", exact: true }).first().click();
      await page.keyboard.type(title);
      await page
        .getByRole("option", { name: new RegExp(title) })
        .first()
        .click();
      const pane = page.locator('[data-slot="session-pane"]');
      await expect(pane.getByText(/Three pull requests are open/)).toBeVisible({ timeout: 20_000 });
      await expect(pane.getByTestId("cloud-workspace-badge")).toHaveText(
        "Cloud workspace · Aquifer",
      );
      await expect(pane.getByTestId("worktree-pill")).toHaveCount(0);
      for (const name of ["VS Code", "Terminal", "Review changes"])
        await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Browser", exact: true })).toBeVisible();
      await page.waitForFunction(() => document.fonts.status === "loaded");
      await page.mouse.move(1, 1);
    },
    region: (page) => page.locator('[data-slot="session-pane"]'),
  };
}
