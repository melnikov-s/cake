import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { expect, type Page } from "@playwright/test";
import type { MessageUsage, PlanLimit, TokenUsageRow } from "../../src/integration-sdk";
import { browserRail } from "../../tests/integration/fixtures/browser-navigation";
import { codexAccount, codexUsage, installFakeCodex } from "../../tests/helpers/fakeCodex";
import { seedAutomationVisualFixture } from "../../tests/fixtures/automations";
import type { VisualCaptureScenario } from "./scenarios";

const states = [
  "default",
  "unavailable",
  "tokens",
  "project",
  "messages",
  "counts",
  "loading",
  "updating",
  "missing",
];
const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

const fakeCodex = resolve(import.meta.dirname, "../../tests/fixtures/fake-codex.ts");
const codexProgram = (cakeHome: string) => join(cakeHome, "bin", "codex");
/** Never the Codex installed on this computer, which would show the user's own account. */
export const planUsageEnvironment = ({ cakeHome }: { cakeHome: string }) => ({
  CAKE_CODEX_EXECUTABLE: codexProgram(cakeHome),
});

/** Offline agents that answer like the built-in ones. Claude's second answer is a failure. */
const agents = (): { id: string; name: string; limits: PlanLimit[]; failure?: string }[] => [
  {
    id: "visual-claude",
    name: "Claude",
    limits: [
      { name: "Session", usedPercent: 42, resetsAt: inHours(3) },
      { name: "Week", usedPercent: 68, resetsAt: inHours(80) },
      { name: "Week", scope: "Fable", usedPercent: 12, resetsAt: inHours(80) },
    ],
    failure: "Claude didn’t report plan usage. Run /usage in Claude Code to see why.",
  },
  {
    id: "visual-antigravity",
    name: "Antigravity",
    limits: [
      { name: "Week", scope: "Gemini Models", usedPercent: 25, resetsAt: inHours(120) },
      { name: "5 hours", scope: "Gemini Models", usedPercent: 91, resetsAt: inHours(1) },
      { name: "Week", scope: "Claude and GPT models", usedPercent: 0 },
      { name: "5 hours", scope: "Claude and GPT models", usedPercent: 0 },
    ],
  },
];

/** Offline fixture: distribute each session over a week of hourly activity. */
const tokenUsage = (): TokenUsageRow[] =>
  Object.entries({
    storefront: [212.4, 96.18, 41.07, 22.9],
    "design-system": [88.35, 31.6],
    "field-notes-for-the-spring-exhibition": [36.72],
    dotfiles: [1.94, undefined],
  }).flatMap(([folder, costs]) =>
    costs.flatMap((estimate, index) => {
      const weights = [5, 12, 7, 17, 9, 4, 8, 11, 13, 4, 6, 4];
      const total = weights.reduce((a, b) => a + b, 0);
      return weights.map((weight, i) => {
        const costUsd = estimate === undefined ? undefined : (estimate * weight) / total;
        const context = 30_000 + ((i * 7 + index * 5) % 12) * 32_000;
        const output = Math.round((costUsd ?? (weight / total) * 9) * 9_000);
        return {
          at: Date.now() - (1 + i * 13 + index * 3) * 3_600_000,
          ...(index % 2 ? { kind: "subagent" as const } : null),
          sessionId: `${folder}-${index}`,
          model: costUsd === undefined ? "house-model" : "claude-opus-5-6",
          workingDirectory: `/Users/you/dev/${folder}`,
          tokens: {
            input: output,
            cacheWrite: output * 5,
            cacheRead: output * 150,
            output,
          },
          ...(costUsd === undefined ? null : { costUsd }),
          messages:
            costUsd === undefined
              ? []
              : Array.from({ length: 6 + (weight % 5) }, (_, message): MessageUsage => {
                  const steps = 2 + ((message * 3 + i) % 6);
                  const costs = {
                    input: 0,
                    cacheRead: (steps * context * 0.2) / 1e6,
                    cacheWrite: ((9_000 + message * 2_500) * 8) / 1e6,
                    output: ((1_200 + message * 500) * 20) / 1e6,
                  };
                  const expired = message === 5 && i % 6 === 0;
                  const saved = expired ? (context * 8) / 1e6 : 0;
                  const cost = costs.cacheRead + costs.cacheWrite + costs.output + saved;
                  return {
                    context,
                    steps,
                    costUsd: cost,
                    costs: { ...costs, cacheWrite: costs.cacheWrite + saved },
                    ...(expired
                      ? { exception: "expired-cache" as const }
                      : message === 0 && i === 11
                        ? { exception: "first" as const }
                        : null),
                  };
                }),
        };
      });
    }),
  );

/** Reading tokens never ends in `loading`, nor the second time in `updating`. It fails in `missing`. */
export async function seedPlanUsage({ cakeHome }: { cakeHome: string }, shown = "tokens") {
  const state = join(cakeHome, "state");
  for (const directory of [
    join(state, "integrations"),
    join(state, "integration-approvals"),
    join(cakeHome, "pi"),
  ])
    await mkdir(directory, { recursive: true });
  const waits = `await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));`;
  const before =
    shown === "loading"
      ? waits
      : shown === "updating"
        ? `if (scanned++) ${waits}`
        : shown === "missing"
          ? `throw new Error("Its saved sessions could not be read.");`
          : "";
  for (const { id, name, limits, failure } of agents()) {
    const source = `let asked = 0, scanned = 0;
export default {
  id: ${JSON.stringify(id)},
  name: ${JSON.stringify(name)},
  async open() { throw new Error("Offline visual fixture"); },
  async planUsage() {
    asked += 1;
    ${failure ? `if (asked > 1) throw new Error(${JSON.stringify(failure)});` : ""}
    return ${JSON.stringify(limits)};
  },
  ${id === "visual-claude" ? `async tokenUsage({since,until,signal}) { ${before} return ${JSON.stringify(tokenUsage())}.filter(row=>row.at>=since&&row.at<until); },` : ""}
};
`;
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
  const seconds = (hours: number) => Math.round(Date.now() / 1000 + hours * 3600);
  installFakeCodex(
    codexProgram(cakeHome),
    {
      account: codexAccount,
      usage: {
        rateLimits: {
          ...codexUsage.rateLimits,
          primary: { usedPercent: 37, windowDurationMins: 300, resetsAt: seconds(2) },
          secondary: { usedPercent: 64, windowDurationMins: 10_080, resetsAt: seconds(100) },
        },
      },
      signsOut: true,
    },
    fakeCodex,
  );
  // Signed in to Codex, as far as the model list can tell. Nothing uses this.
  await writeFile(
    join(cakeHome, "pi", "auth.json"),
    JSON.stringify({
      "openai-codex": { type: "oauth", access: "fixture", refresh: "fixture", expires: 4e12 },
    }),
  );
}

export async function preparePlanUsage(page: Page, state: string) {
  const rail = await browserRail(page);
  await rail.getByRole("button", { name: "Plan usage", exact: true }).click();
  const dialog = page.getByRole("region", { name: "Plan usage", exact: true });
  await expect(dialog.getByText("42% used")).toBeVisible();
  await expect(dialog.getByText("91% used")).toBeVisible();
  await expect(dialog.getByText("64% used")).toBeVisible();
  await expect(dialog.getByText("ada@example.com · Plus")).toBeVisible();
  if (state === "unavailable") {
    await dialog.getByRole("button", { name: "Refresh", exact: true }).click();
    await expect(dialog.getByText("Usage unavailable")).toHaveCount(2);
    await expect(dialog.getByText("Codex is signed out.")).toBeVisible();
    await expect(dialog.getByRole("link", { name: "Manage usage" })).toBeVisible();
    await expect(dialog.getByText(/^Updated/)).toBeVisible();
  }
  if (state !== "default" && state !== "unavailable") {
    const menu = dialog.getByRole("combobox", { name: "Usage section" });
    if (await menu.isVisible()) await menu.selectOption("tokens");
    else await dialog.getByRole("button", { name: "Tokens", exact: true }).click();
    if (state === "loading") {
      await expect(dialog.getByRole("status")).toBeVisible();
      await page.waitForTimeout(1_000);
      return;
    }
    if (state === "missing") {
      await expect(dialog.getByText(/^Claude is not included/)).toBeVisible();
      return;
    }
    await expect(dialog.getByRole("list", { name: "By project" })).toBeVisible();
    await expect(dialog.getByText("$531.16")).toBeVisible();
    if (state === "updating") {
      await dialog.getByRole("combobox", { name: "Period" }).selectOption("30-days");
      await expect(dialog.getByRole("status", { name: "Updating" })).toBeVisible();
      await page.waitForTimeout(1_000);
    }
    if (state === "messages")
      await dialog
        .getByRole("heading", { name: "Cost per message" })
        .evaluate((heading) => heading.scrollIntoView({ block: "start" }));
    if (state === "counts") {
      await dialog.getByRole("switch", { name: "Token counts" }).click();
      await dialog.getByRole("switch", { name: "Token counts" }).scrollIntoViewIfNeeded();
      await dialog
        .getByRole("list", { name: "By project" })
        .evaluate((list) => list.scrollIntoView({ block: "end" }));
    }
    if (state === "project") {
      await dialog.getByRole("button", { name: /^storefront/ }).click();
      await dialog.getByRole("button", { name: "Total tokens" }).click();
      await expect(dialog.getByRole("list", { name: "By kind" })).toBeVisible();
      await dialog.getByRole("slider", { name: "By day" }).press("ArrowLeft");
    }
  }
  await page.mouse.move(1, 1);
  await page.waitForFunction(() => document.fonts.status === "loaded");
}

export const planUsageScenario: VisualCaptureScenario = {
  name: "plan-usage",
  description: "Plan usage of two offline integrations and an offline Codex",
  states,
  environment: planUsageEnvironment,
  async seed(paths, theme) {
    const close = await seedAutomationVisualFixture(paths, theme);
    await seedPlanUsage(paths);
    return close;
  },
  prepare: preparePlanUsage,
  region: (page) => page.locator("body"),
};

export const browserPlanUsageScenario = {
  name: "browser-plan-usage",
  description: "The same view in the browser app, on desktop and phone",
  states,
};
