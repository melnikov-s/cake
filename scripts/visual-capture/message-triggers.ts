import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, type Page } from "@playwright/test";
import type { Automation } from "../../src/contracts/automations/automation-data";
import type { ScheduledMessage } from "../../src/contracts/scheduled-messages/scheduled-message-data";
import type { PlanOutage } from "../../src/contracts/triggers/plan-limits";
import { projectChatSessionId } from "../../src/domain/cake-chats/cakeChatLocations";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { browserRail } from "../../tests/integration/fixtures/browser-navigation";
import { seedPhoneScreens } from "./phone-screens";

/** What waits for a time or an event, in a Project Chat and on the Automations page. */
export const messageTriggersScenario = {
  name: "browser-message-triggers",
  description:
    "Messages that wait for a time or an event in a chat, one opened, the dialog of /schedule, and the Automations page; one check fails",
  states: ["default", "check", "opened", "dialog", "automations", "automation"],
} as const;

const claude = { id: "visual-claude", name: "Claude" };
const outageId = "claude-session-limit";
const uuid = (index: number) => `60000000-0000-4000-8000-00000000000${index}`;
const presets = [
  { id: uuid(1), name: "Claude", modelId: "opus" },
  { id: uuid(2), name: "GPT", modelId: "gpt-astra" },
].map((preset) => ({
  ...preset,
  provider: "orchard",
  thinkingLevel: "off" as const,
  fastMode: false,
}));
const model = (index: number) => {
  const { id, name: _, ...rest } = presets[index]!;
  return { ...rest, preset: { id } };
};

export async function seedMessageTriggers(paths: { cakeHome: string; project: string }) {
  await seedPhoneScreens(paths);
  const now = Date.now();
  const minutes = (count: number) => new Date(now + count * 60_000).toISOString();
  const state = join(paths.cakeHome, "state");
  const application = JSON.parse(await readFile(join(state, "application.json"), "utf8"));
  application.data = {
    ...application.data,
    modelPresets: presets,
    defaultModelPresetId: presets[0]!.id,
  };
  const directory = cakeWorkspaceSessionDirectory(
    paths.project,
    join(paths.cakeHome, "pi", "sessions"),
  );
  const sessions = (await readdir(directory)).map((file) => {
    const manager = SessionManager.open(join(directory, file));
    return { sessionId: manager.getSessionId(), title: manager.getSessionName() ?? "" };
  });
  const titled = (start: string) => sessions.find(({ title }) => title.startsWith(start))!;
  const projectChat = projectChatSessionId(paths.project);
  const message = (
    index: number,
    fields: Omit<ScheduledMessage, "id" | "createdAt" | "targetSessionId"> & {
      targetSessionId?: string;
    },
  ): ScheduledMessage => ({
    targetSessionId: projectChat,
    ...fields,
    id: uuid(index),
    createdAt: minutes(index - 60),
  });
  const checkout = titled("Speed up").sessionId;
  const messages: ScheduledMessage[] = [
    message(1, { text: "Check the deploy", sendAt: minutes(12.5) }),
    message(2, {
      text: "Continue this work.",
      model: model(1),
      trigger: {
        condition: { _tag: "PlanLimitHit", plan: claude },
        state: { lastEventId: outageId },
        repeat: true,
      },
    }),
    message(3, {
      model: model(0),
      trigger: {
        condition: { _tag: "PlanLimitReset", plan: claude },
        state: { expectedAt: minutes(125) },
      },
    }),
    message(4, {
      text: "Read the review of the checkout change and answer it",
      trigger: {
        condition: {
          _tag: "Check",
          script:
            "orchard-review latest --pull-request 128 --state submitted\n# Prints the review once there is one",
          directory: paths.project,
          everySeconds: 300,
        },
        state: { check: { nextRunAt: minutes(0) } },
        until: minutes(60 * 24 * 3),
      },
    }),
    message(5, {
      targetSessionId: checkout,
      text: "Rebase onto the new address provider, then run the tests again",
      sendAt: minutes(95),
      repeatEverySeconds: 7_200,
    }),
  ];
  const definition = (
    name: string,
    trigger: Automation["definition"]["trigger"],
  ): Automation["definition"] => ({
    name,
    context: { _tag: "Project", projectPath: paths.project },
    trigger,
    task: {
      prompt: "Look at it and report what changed.",
      configuration: model(1),
      attachments: [],
    },
    overlap: "skip",
    completion: "keep-for-review",
  });
  const automation = (
    index: number,
    name: string,
    trigger: Automation["definition"]["trigger"],
    rest: Partial<Automation> = {},
  ) => ({
    id: uuid(index),
    definition: definition(name, trigger),
    state: { _tag: "active" },
    createdAt: minutes(-600),
    updatedAt: minutes(-600),
    ...rest,
  });
  const condition = (
    value: Extract<Automation["definition"]["trigger"], { _tag: "Condition" }>["condition"],
  ) => ({ _tag: "Condition", condition: value }) as const;
  const at = minutes(60 * 9);
  const automations = [
    automation(
      1,
      "Dependency audit",
      { _tag: "Schedule", schedule: { _tag: "Interval", startsAt: at, everySeconds: 86_400 } },
      { nextScheduledAt: at } as Partial<Automation>,
    ),
    automation(
      2,
      "Summarize what is unfinished when Claude runs out",
      {
        ...condition({ _tag: "PlanLimitHit", plan: claude }),
      },
      { triggerState: { lastEventId: outageId } },
    ),
    automation(
      3,
      "Triage new error reports",
      {
        ...condition({
          _tag: "Check",
          script: "orchard-errors --since-last-run",
          directory: paths.project,
          everySeconds: 600,
        }),
      },
      { triggerState: { check: { nextRunAt: minutes(0) } } },
    ),
    automation(4, "Check replies of child sessions", {
      _tag: "Event",
      filter: {
        event: "assistant-response-completed",
        scope: { _tag: "Project", projectPath: paths.project },
        sessionKinds: ["family-child"],
      },
    }),
  ];
  const outage: PlanOutage = {
    planId: claude.id,
    id: outageId,
    hitAt: minutes(-30),
    refusedAt: minutes(-30),
    limits: [{ id: "five_hour", resetsAt: minutes(125), refusedAt: minutes(-30), refusals: 0 }],
  };
  // An offline agent on a plan with limits, so that the dialog has one to choose.
  const source = `export default {
  id: ${JSON.stringify(claude.id)},
  name: ${JSON.stringify(claude.name)},
  reportsPlanLimits: true,
  async open() { throw new Error("Offline visual fixture"); },
};
`;
  for (const name of ["integrations", "integration-approvals"])
    await mkdir(join(state, name), { recursive: true });
  await writeFile(join(state, "integrations", `${claude.id}.ts`), source);
  await writeFile(
    join(state, "integration-approvals", `${claude.id}.json`),
    JSON.stringify({
      version: 1,
      path: `/Users/you/agents/${claude.id}.ts`,
      fingerprint: createHash("sha256").update(source).digest("hex"),
    }),
  );
  const document = (data: unknown) => JSON.stringify({ version: 1, data });
  await Promise.all([
    writeFile(join(state, "application.json"), JSON.stringify(application)),
    writeFile(join(state, "scheduled-messages.json"), document(messages)),
    writeFile(join(state, "plan-limits.json"), document([outage])),
    writeFile(
      join(state, "automations.json"),
      document({ automations, runs: [], occurrences: [] }),
    ),
  ]);
}

export async function prepareMessageTriggers(page: Page, state: string) {
  const rail = await browserRail(page);
  if (state === "automations" || state === "automation") {
    await rail.getByRole("button", { name: "Automations", exact: true }).click();
    const waiting = page.getByRole("region", { name: "Waiting in chats" });
    await expect(
      waiting.getByRole("button", { name: "Speed up the checkout page", exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/^Failing: /)).toHaveCount(2);
    if (state === "automation") {
      await page.getByRole("button", { name: "Triage new error reports" }).click();
      await expect(page.getByRole("textbox", { name: "Script" })).toBeVisible();
    }
  } else {
    await rail
      .getByRole("button", { name: "Open Project Chat for orchard-web", exact: true })
      .click();
    const list = page.getByRole("group", { name: "Scheduled", exact: true });
    await expect(list.getByText(/^Failing: /)).toBeVisible();
    // A small screen shows part of the list.
    if (state === "check") await list.getByText(/^Failing: /).scrollIntoViewIfNeeded();
    if (state === "opened")
      await list.getByRole("button", { name: /^View scheduled message: Read the review/ }).click();
    if (state === "dialog") {
      await page.locator('[data-slot="workspace"] textarea').first().fill("/schedule");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Schedule a message" });
      await dialog.getByRole("textbox", { name: "Message" }).fill("Continue this work.");
      await dialog.getByRole("combobox", { name: "When" }).selectOption("PlanLimitHit");
      const plan = dialog.getByRole("combobox", { name: "Plan" });
      await expect(plan.getByRole("option", { name: "Claude" })).toBeAttached();
      await plan.selectOption({ label: "Claude" });
      await dialog.getByRole("combobox", { name: "Model" }).selectOption({ label: "GPT" });
    }
  }
  await page.mouse.move(1, 1);
  await page.waitForFunction(() => document.fonts.status === "loaded");
}
