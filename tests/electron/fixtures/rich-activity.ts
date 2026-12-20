import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixtureTextReply } from "./fixture-model";

// Supply the same task to Pi through its native provider/tool path. Only the
// external boundaries are fixtures. Pi owns execution, persistence and projection.
export async function installReportTool(home: string) {
  const extensions = join(home, "pi", "extensions");
  await mkdir(extensions, { recursive: true });
  await writeFile(
    join(extensions, "report.ts"),
    `
import { Type } from "typebox";
import { existsSync, watch } from "node:fs";
import { dirname } from "node:path";
export default pi => pi.registerTool({
  name: "check_report", label: "Check report", description: "Verify the sample report",
  parameters: Type.Object({path: Type.String()}),
  async execute(_id, args, signal, update) {
    update({ content: [{ type: "text", text: "Reading sample data…" }], details: {} });
    const gate = process.env.CAKE_RICH_GATE;
    await new Promise(resolve => {
      const watcher = watch(dirname(gate), { signal }, () => {
        if (existsSync(gate)) { watcher.close(); resolve(); }
      });
      if (existsSync(gate)) { watcher.close(); resolve(); }
    });
    return { content: [{ type: "text", text: "12 checks passed" }], details: {} };
  }
});
`,
  );
}
export function reportReply(body: string) {
  const last = JSON.parse(body).messages.at(-1);
  if (last.role === "tool") return fixtureTextReply("Report ready.");
  const tool = {
    index: 0,
    id: "report-check",
    type: "function",
    function: {
      name: "check_report",
      arguments: JSON.stringify({ path: "report.txt" }),
    },
  };
  const chunk = (
    delta: { role?: string; tool_calls?: (typeof tool)[] },
    finish_reason: string | null,
  ) =>
    `data: ${JSON.stringify({
      id: "report",
      object: "chat.completion.chunk",
      created: 0,
      model: "fixture-model",
      choices: [{ index: 0, delta, finish_reason }],
    })}\n\n`;
  return (
    chunk({ role: "assistant", tool_calls: [tool] }, null) +
    chunk({}, "tool_calls") +
    "data: [DONE]\n\n"
  );
}

export async function capture(page: Page, name: string) {
  await page.screenshot({ path: test.info().outputPath(`${name}.png`), animations: "disabled" });
}
async function expand(button: Locator) {
  await expect(button).toBeVisible();
  if ((await button.getAttribute("aria-expanded")) === "false") await button.click();
  await expect(button).toHaveAttribute("aria-expanded", "true");
}
export async function reportActivity(
  page: Page,
  owner: "pi" | "rich",
  phase: "live" | "complete" | "reopened",
) {
  const live = phase === "live";
  const output = live ? "Reading sample data…" : "12 checks passed";
  const log = page.locator('[data-slot="activity-group"]');
  await expect(log).toHaveCount(1);
  if (!(await log.evaluate((element) => element.hasAttribute("open"))))
    await log.locator(":scope > summary").click();
  if (!live && owner === "rich") {
    const diff = log.locator('[data-slot="work-log-diff-scroll"]');
    await expect(diff).toContainText("Checks pending");
    await expect(diff).toContainText("12 checks passed");
    const collapse = page.getByRole("button", { name: "Collapse image: sample.png" });
    if (await collapse.isVisible()) await collapse.click();
    await log.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await capture(page, `rich-diff-${phase}`);
    const steps = log.getByRole("button", { name: /View steps/ });
    if (await steps.isVisible()) await steps.click();
  }
  const tool = log.locator('[data-part-id^="tool-report-"]');
  await expect(tool).toHaveCount(1);
  await expand(tool.getByRole("button", { name: /check_report/i }));
  const details = tool.locator('[data-slot="tool-details"]').first();
  await expect(details).toContainText("report.txt");
  await expect(details).toContainText(output);
  if (owner === "rich") {
    await expect(page.locator('[aria-description*="156 billed tokens"]')).toBeVisible();
    await expect(
      page.getByRole("status").filter({ hasText: live ? /report\s*running/ : /report\s*complete/ }),
    ).toBeVisible();
    await expect(tool.getByText("1 tool call", { exact: true })).toBeVisible();
    const nested = tool.getByRole("region", { name: "Nested tool activity" });
    await expand(nested.getByRole("button", { name: /verify_counts/i }));
    await expect(nested).toContainText("expected");
    await expect(nested).toContainText(output);
    if (!live)
      await expect(page.getByRole("button", { name: /image: sample.png/i })).toHaveCount(1);
    const reasoning = log.locator('[data-part-id^="reasoning-"]');
    await expect(reasoning).toHaveCount(1);
    await expand(reasoning.getByRole("button").first());
    await expect(reasoning).toContainText("Compare the sample counts");
    await log.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await tool
      .getByRole("button", { name: /check_report/i })
      .evaluate((element) => element.scrollIntoView({ block: "start" }));
  }
  await capture(page, `${owner}-${phase}`);
  const id = await tool.getAttribute("data-part-id");
  expect(id).toBeTruthy();
  return id;
}
