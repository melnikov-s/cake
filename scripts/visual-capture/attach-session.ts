import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import type { VisualCaptureScenario } from "./scenarios.ts";

/** Two approved integrations restored through real startup; history.inspect knows no IDs,
 * so the `rejected` state shows the backend's real not-found error. */
export const attachSessionScenario = (base: VisualCaptureScenario): VisualCaptureScenario => ({
  name: "attach-session",
  description: "Project menu Attach session dialog: empty, validation and rejected-ID states",
  states: ["default", "validation", "rejected"],
  async seed(paths, theme) {
    await base.seed(paths, theme);
    const state = join(paths.cakeHome, "state");
    await mkdir(join(state, "integrations"), { recursive: true });
    await mkdir(join(state, "integration-approvals"), { recursive: true });
    for (const [id, name] of [
      ["codex", "Codex"],
      ["claude", "Claude Code"],
    ] as const) {
      const source = `export default { id: "${id}", name: "${name}", async open() { throw new Error("Not connected"); }, history: { async inspect() { return undefined; } } };\n`;
      await writeFile(join(state, "integrations", `${id}.ts`), source);
      await writeFile(
        join(state, "integration-approvals", `${id}.json`),
        JSON.stringify({
          version: 1,
          path: `/Users/you/agents/${id}.ts`,
          fingerprint: createHash("sha256").update(source).digest("hex"),
        }),
      );
    }
  },
  async prepare(page, state, application) {
    if (!application) throw new Error("Attach session requires isolated Electron");
    await base.prepare(page, "default", application);
    await application.evaluate(({ Menu }) => {
      const build = Menu.buildFromTemplate.bind(Menu);
      Menu.buildFromTemplate = (template) => {
        const menu = build(template);
        const attach = menu.items.find((item) => item.label === "Attach Session…");
        if (attach) {
          Menu.buildFromTemplate = build;
          menu.popup = (options) => {
            attach.click(attach, options!.window!, { triggeredByAccelerator: false });
            options?.callback?.();
          };
        }
        return menu;
      };
    });
    await page
      .getByRole("navigation", { name: "Projects and global utilities" })
      .getByRole("button", { name: /^Open Project Chat for visual-capture-project$/ })
      .click({ button: "right" });
    const dialog = page.getByRole("dialog", { name: "Attach session", exact: true });
    await expect(dialog).toBeVisible({ timeout: 20_000 });
    await expect(dialog.getByRole("combobox", { name: "Integration" })).toHaveValue(/codex|claude/);
    const id = dialog.getByRole("textbox", { name: "Session ID" });
    if (state === "validation") {
      await dialog.getByRole("button", { name: "Attach", exact: true }).click();
      await expect(dialog.getByText("Enter the external session ID.")).toBeVisible();
    }
    if (state === "rejected") {
      await dialog.getByRole("combobox", { name: "Integration" }).selectOption("claude");
      await id.fill("thread_7f3a9c");
      await dialog.getByRole("button", { name: "Attach", exact: true }).click();
      await expect(dialog.getByRole("alert")).toContainText("has no session thread_7f3a9c", {
        timeout: 20_000,
      });
    }
    await page.waitForFunction(() => document.fonts.status === "loaded");
    await dialog.evaluate(async (element) => {
      await Promise.all(
        element.getAnimations({ subtree: true }).map((animation) => animation.finished),
      );
    });
    await page.mouse.move(1, 1);
  },
  region: (page) => page.getByRole("dialog", { name: "Attach session", exact: true }),
});
