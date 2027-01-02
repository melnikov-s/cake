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
import { browserRail, showWorkspaceTab } from "../../tests/integration/fixtures/browser-navigation";
import { seedPhoneScreens } from "./phone-screens";

/** What waits for a time or an event, in a Project Chat and in the Automations tab. */
export const messageTriggersScenario = {
  name: "browser-message-triggers",
  description:
    "Messages that wait for a time or an event in a chat, a check and a repeating one opened, one given up, the question before a switch that stops background work, the dialog of /schedule, and the Automations tab; one check fails",
  states: [
    "default",
    "check",
    "opened",
    "opened-timed",
    "given-up",
    "switch",
    "dialog",
    "automations",
    "automation",
  ],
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

/** Answers offline, and leaves an agent and a command running. */
const workingAgent = `
  models: {
    async catalog() {
      return {
        providers: [{ id: "claude", name: "Claude", authenticated: true }],
        models: [{ provider: "claude", id: "opus", name: "Opus" }],
      };
    },
  },
  async create({ sessionId }) { return sessionId; },
  async open({ emit }) {
    const messages = [];
    const snapshot = (activeTurnIds) => ({
      messages: [...messages],
      model: { provider: "claude", modelId: "opus", name: "Opus" },
      streaming: activeTurnIds.length > 0,
      activeTurnIds,
      backgroundWork: messages.length > 1,
      backgroundCommand: messages.length > 1,
    });
    return {
      async snapshot() { return snapshot([]); },
      async submit({ turnId, text, displayText }) {
        messages.push({ id: turnId + ":u", role: "user", turnId, text: displayText ?? text });
        emit({ type: "snapshot", snapshot: snapshot([turnId]) });
        setImmediate(() => {
          const answer = "Two agents compare the queries with last week's. The test suite runs beside them.";
          messages.push({ id: turnId + ":a", role: "assistant", turnId, text: answer });
          emit({ type: "snapshot", snapshot: snapshot([]) });
          emit({ type: "settled", turnId, outcome: "complete", result: answer });
        });
      },
      async stop() {},
      async close() {},
    };
  },`;

export async function seedMessageTriggers(
  paths: { cakeHome: string; project: string },
  visualState: string,
) {
  const switching = visualState === "switch";
  await seedPhoneScreens(paths);
  const now = Date.now();
  const minutes = (count: number) => new Date(now + count * 60_000).toISOString();
  const state = join(paths.cakeHome, "state");
  const application = JSON.parse(await readFile(join(state, "application.json"), "utf8"));
  application.data = {
    ...application.data,
    leftToolbar: { autoHide: false, layout: "full" },
    modelPresets: presets.map((preset, index) =>
      switching && index === 0 ? { ...preset, provider: "claude", integration: claude.id } : preset,
    ),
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
    message(1, { text: "Check the deploy", sendAt: minutes(12.5), repeatEverySeconds: 3_600 }),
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
  if (visualState === "given-up")
    messages.push(
      message(6, {
        text: "Continue the checkout work with GPT and report what is left",
        model: model(1),
        trigger: {
          condition: { _tag: "PlanLimitHit", plan: claude },
          state: { lastEventId: outageId },
          until: minutes(-1),
        },
      }),
    );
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
  ${switching ? workingAgent : 'async open() { throw new Error("Offline visual fixture"); },'}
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
  // Opening the first chat closes a phone's navigation.
  await expect(page.getByText(/^Done. It will merge when/)).toBeVisible();
  const rail = await browserRail(page);
  if (state === "automations" || state === "automation") {
    await rail.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    await showWorkspaceTab(page, /^Automations/);
    const waiting = page.getByRole("region", { name: "Waiting in chats" });
    await expect(
      waiting.getByRole("button", { name: "Speed up the checkout page", exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/^Failing: /)).toHaveCount(2);
    if (state === "automation") {
      await page.getByRole("button", { name: "Triage new error reports" }).click();
      await page.getByRole("button", { name: "Task", exact: true }).click();
      await page.getByRole("button", { name: "Edit", exact: true }).click();
      await expect(page.getByRole("textbox", { name: "Script" })).toBeVisible();
    }
  } else {
    await rail
      .getByRole("button", { name: "Open Project Chat for orchard-web", exact: true })
      .click();
    await page.mouse.move(700, 400);
    await page.getByRole("button", { name: /^\d+ scheduled$/ }).click();
    const list = page.getByRole("region", { name: "Scheduled messages" });
    await expect(list.getByText(/^Failing: /)).toBeVisible();
    // A small screen shows part of the list.
    if (state === "check") await list.getByText(/^Failing: /).scrollIntoViewIfNeeded();
    if (state === "opened")
      await list.getByRole("button", { name: /^View scheduled message: Read the review/ }).click();
    if (state === "opened-timed")
      await list.getByRole("button", { name: /^View scheduled message: Check the deploy/ }).click();
    if (state === "given-up") {
      const notice = page.getByText("Message not sent", { exact: true });
      await expect(notice).toBeVisible();
      await notice.scrollIntoViewIfNeeded();
    }
    if (state === "switch") {
      await page
        .locator('[data-slot="workspace"] textarea')
        .first()
        .fill("Find out why the search got slower");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(page.getByText(/^Two agents compare/)).toBeVisible();
      await page.getByRole("button", { name: "Model configuration" }).click();
      await page.getByRole("button", { name: "Change model" }).click();
      await page
        .getByRole("region", { name: "Model presets" })
        .getByRole("button", { name: /^GPT/ })
        .first()
        .click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
    }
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
