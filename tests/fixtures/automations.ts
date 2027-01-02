import { DatabaseSync } from "node:sqlite";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import { homedir } from "node:os";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { Effect, ManagedRuntime } from "effect";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import {
  AutomationId,
  AutomationRunId,
  AutomationOccurrenceId,
  type AutomationDefinition,
  type AutomationRun,
  type AutomationOccurrence,
  type Automation,
} from "../../src/contracts/automations/automation-data";
import { store, windowStateDocument } from "./window-state";

const visualAutomationId = AutomationId.make("10000000-0000-4000-8000-000000000001");
const visualProjectAutomationId = AutomationId.make("10000000-0000-4000-8000-000000000002");
const visualLegacyNotesOwner = "40000000-0000-4000-8000-000000000001";
const visualSessionId = "20000000-0000-4000-8000-000000000001";

/** The tab's name also says what runs or needs someone. */
export const automationTab = (page: Page) =>
  page.locator('[data-slot="workspace-tab-strip"]').getByRole("button", { name: /^Automations/ });

/** Opens the tab's list. Launch starts in Cake Chat, which lists those of every project. */
export async function openAutomations(page: Page) {
  await expect(automationTab(page)).toBeVisible({ timeout: 20_000 });
  // Until the automations are there, it has no more than its name.
  await expect(automationTab(page)).toHaveAccessibleName(/^Automations: /);
  await automationTab(page).click();
  // Coming from another tab, it shows the automation that was open.
  const back = page
    .getByRole("complementary", { name: "Workspace", exact: true })
    .getByRole("button", { name: "Automations", exact: true });
  await expect(automationList(page).or(back)).toBeVisible();
  if (!(await automationList(page).isVisible())) await back.click();
  await expect(automationList(page)).toBeVisible();
}

export const automationList = (page: Page) =>
  page.getByRole("region", { name: "Automations", exact: true });

const uuid = (prefix: string, index: number) =>
  `${prefix}0000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

/** Every lifecycle state, long names, and enough mixed outcomes for a second history page. */
function variedAutomations(
  base: AutomationDefinition,
  paths: { cakeHome: string; project: string },
  home: string,
) {
  const now = Date.now();
  const minutes = (count: number) => new Date(now + count * 60_000).toISOString();
  const project = { _tag: "Project", projectPath: paths.project } as const;
  const schedule = (startsAt: string, everySeconds: number) =>
    ({ _tag: "Schedule", schedule: { _tag: "Interval", startsAt, everySeconds } }) as const;
  const automations: Automation[] = (
    [
      {
        name: "Triage new issues and label anything that blocks the next release",
        context: project,
        trigger: schedule(minutes(95), 86_400),
        state: { _tag: "active" },
      },
      {
        name: "Dependency audit",
        context: project,
        trigger: schedule(minutes(60 * 24 * 4), 604_800),
        state: { _tag: "active" },
      },
      {
        name: "Nightly smoke test",
        context: project,
        trigger: schedule(minutes(60 * 9), 86_400),
        state: {
          _tag: "suspended",
          reason:
            "The model automation-fixture/retired-model is no longer available. Choose another model and retry.",
        },
      },
      {
        name: "Weekly standup notes",
        context: { _tag: "Global" },
        trigger: schedule(minutes(60 * 24 * 6), 604_800),
        state: { _tag: "archived" },
      },
      {
        name: "Update the dependencies",
        context: project,
        trigger: schedule(minutes(60 * 24 * 7), 604_800),
        state: { _tag: "active" },
        completion: "keep-for-review",
      },
      {
        name: "Test speed check",
        context: project,
        trigger: schedule(minutes(60 * 20), 86_400),
        state: { _tag: "active" },
      },
    ] as const
  ).map(({ state, name, context, trigger, ...rest }, index) => ({
    id: AutomationId.make(uuid("1", index + 3)),
    definition: { ...base, completion: "auto-resolve", ...rest, name, context, trigger },
    state,
    createdAt: minutes(-60 * 24 * 30),
    updatedAt: minutes(-60),
    ...(state._tag === "active" && trigger._tag === "Schedule"
      ? { nextScheduledAt: trigger.schedule.startsAt }
      : null),
  }));
  const runs: AutomationRun[] = [];
  const occurrences: AutomationOccurrence[] = [];
  const triage = automations[0]!;
  const dependency = automations[1]!;
  const [update, speed] = [automations[4]!, automations[5]!];
  for (let index = 0; index < 44; index += 1) {
    const automation =
      index === 1 ? speed : index === 2 ? update : index % 5 === 1 ? dependency : triage;
    const at = -(index + 1) * 60 * 7;
    const occurrenceId = AutomationOccurrenceId.make(uuid("3", index + 3));
    const runId = AutomationRunId.make(uuid("2", index + 3));
    const skipped = index % 9 === 3;
    if (!skipped)
      runs.push({
        id: runId,
        automationId: automation.id,
        occurrenceId,
        sessionId: runId,
        context: automation.definition.context,
        workingDirectory: automation.definition.context._tag === "Project" ? paths.project : home,
        sessionDirectory: join(paths.cakeHome, "pi", "sessions", "automations", automation.id),
        startedAt: minutes(at),
        status:
          index % 9 === 1
            ? {
                _tag: "failed",
                finishedAt: minutes(at + 2),
                reason: "The provider refused the request: the monthly usage limit is reached.",
              }
            : index % 9 === 6
              ? { _tag: "canceled", finishedAt: minutes(at + 1), reason: "Stopped by the user." }
              : { _tag: "completed", finishedAt: minutes(at + 4) },
      });
    occurrences.push({
      id: occurrenceId,
      automationId: automation.id,
      source: index % 4 === 2 ? { _tag: "Manual" } : { _tag: "Schedule", scheduledAt: minutes(at) },
      occurredAt: minutes(at),
      definition: automation.definition,
      disposition: skipped
        ? { _tag: "skipped", reason: "The previous run was still in progress." }
        : { _tag: "started", runId },
    });
  }
  return { automations, runs, occurrences };
}

/** Real backend records/Pi originals; only the external model is a local deterministic provider. */
export async function seedAutomationVisualFixture(
  paths: { cakeHome: string; project: string; userData: string },
  theme: "light" | "dark",
  output?: { readonly report: string; readonly reasoning: string },
  options: { readonly varied?: boolean } = {},
) {
  const docs = `${paths.project}-docs`;
  const responses = new Set<ServerResponse>();
  let modelRequests = 0;
  const server = createServer((request, response) => {
    modelRequests += 1;
    request.resume();
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta: { reasoning_content: string } | { content: string }) =>
      response.write(
        `data: ${JSON.stringify({ id: "automation-fixture", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta: { role: "assistant", ...delta }, finish_reason: null }] })}\n\n`,
      );
    if (output) send({ reasoning_content: output.reasoning });
    send({
      content: output?.report ?? "Reviewing the latest project changes.",
    });
    responses.add(response);
    response.on("close", () => responses.delete(response));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Expected a local TCP fixture provider");
  const close = async () => {
    for (const response of responses) response.destroy();
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  };
  try {
    await Promise.all([
      mkdir(paths.project, { recursive: true }),
      ...(options.varied ? [mkdir(docs, { recursive: true })] : []),
      mkdir(paths.userData, { recursive: true }),
      mkdir(join(paths.cakeHome, "state"), { recursive: true }),
      mkdir(join(paths.cakeHome, "pi"), { recursive: true }),
    ]);
    const timestamp = "2030-01-01T09:00:00.000Z";
    const configuration = {
      provider: "automation-fixture",
      modelId: "fixture",
      thinkingLevel: "off" as const,
      fastMode: false,
    };
    const definition: AutomationDefinition = {
      name: "Morning brief",
      context: { _tag: "Global" },
      trigger: {
        _tag: "Schedule",
        schedule: { _tag: "Interval", startsAt: "2099-01-01T09:00:00.000Z", everySeconds: 86400 },
      },
      task: {
        prompt: "Review open work and record the result in this run.",
        configuration,
        attachments: [],
      },
      overlap: "queue",
      completion: "keep-for-review",
    };
    const automations: Automation[] = [
      {
        id: visualAutomationId,
        memoryId: visualLegacyNotesOwner,
        definition,
        state: { _tag: "paused" },
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      {
        id: visualProjectAutomationId,
        definition: {
          ...definition,
          name: "Review child replies",
          context: { _tag: "Project", projectPath: paths.project },
          trigger: {
            _tag: "Event",
            filter: {
              event: "assistant-response-completed",
              scope: { _tag: "Project", projectPath: paths.project },
              sessionKinds: ["family-child"],
            },
          },
          overlap: "parallel",
        },
        state: { _tag: "paused" },
        createdAt: timestamp,
        updatedAt: timestamp,
      },
    ];
    const runs: AutomationRun[] = automations.map((automation, index) => ({
      id: AutomationRunId.make(`20000000-0000-4000-8000-00000000000${index + 1}`),
      automationId: automation.id,
      occurrenceId: AutomationOccurrenceId.make(`30000000-0000-4000-8000-00000000000${index + 1}`),
      sessionId: `20000000-0000-4000-8000-00000000000${index + 1}`,
      context: automation.definition.context,
      workingDirectory: index ? paths.project : homedir(),
      sessionDirectory: join(paths.cakeHome, "pi", "sessions", "automations", automation.id),
      startedAt: timestamp,
      status: { _tag: "completed", finishedAt: "2030-01-01T09:01:00.000Z" },
    }));
    const occurrences: AutomationOccurrence[] = runs.map((run, index) => ({
      id: run.occurrenceId,
      automationId: run.automationId,
      source: { _tag: "Manual" },
      occurredAt: timestamp,
      definition: automations[index]!.definition,
      disposition: { _tag: "started", runId: run.id },
    }));
    const varied = options.varied
      ? variedAutomations(definition, paths, homedir())
      : { automations: [], runs: [], occurrences: [] };
    await writeFile(
      join(paths.cakeHome, "state", "automations.json"),
      JSON.stringify({
        version: 1,
        data: {
          automations: [...automations, ...varied.automations],
          runs: [...runs, ...varied.runs],
          occurrences: [...occurrences, ...varied.occurrences],
        },
      }),
    );
    await writeFile(
      join(paths.cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          projects: [
            { path: paths.project, name: "Cake", addedAt: timestamp, lastOpenedAt: timestamp },
            // Without automations.
            ...(options.varied
              ? [{ path: docs, name: "Docs", addedAt: timestamp, lastOpenedAt: timestamp }]
              : []),
          ],
          unreadSessionIds: runs.map((run) => run.sessionId),
          modelPresets: [
            { id: "50000000-0000-4000-8000-000000000001", name: "Fixture", ...configuration },
          ],
          defaultModelPresetId: "50000000-0000-4000-8000-000000000001",
        },
      }),
    );
    await writeFile(
      join(paths.cakeHome, "pi", "models.json"),
      JSON.stringify({
        providers: {
          "automation-fixture": {
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            api: "openai-completions",
            apiKey: "fixture",
            models: [
              {
                id: "fixture",
                name: "Fixture model",
                reasoning: false,
                input: ["text"],
                contextWindow: 64000,
                maxTokens: 8192,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              },
            ],
          },
        },
      }),
    );
    await writeFile(
      join(paths.userData, "window-state.json"),
      windowStateDocument({
        settingsStore: store({}, { appearance: store({ theme }) }),
      }),
    );
    for (const [index, run] of runs.entries()) {
      await mkdir(run.sessionDirectory, { recursive: true });
      const entries = [
        { type: "session", version: 3, id: run.sessionId, timestamp, cwd: run.workingDirectory },
        {
          type: "model_change",
          id: "model",
          parentId: null,
          timestamp,
          provider: configuration.provider,
          modelId: configuration.modelId,
        },
        {
          type: "message",
          id: "user",
          parentId: "model",
          timestamp,
          message: {
            role: "user",
            content: [{ type: "text", text: automations[index]!.definition.task.prompt }],
            timestamp: 0,
          },
        },
        {
          type: "message",
          id: "assistant",
          parentId: "user",
          timestamp,
          message: {
            role: "assistant",
            content: [
              {
                type: "text",
                text: "The review is complete. Recurring decisions and unresolved work are in this run.",
              },
            ],
            api: "openai-completions",
            provider: configuration.provider,
            model: configuration.modelId,
            usage: {
              input: 100,
              output: 20,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 120,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: "stop",
            timestamp: 1,
          },
        },
        {
          type: "session_info",
          id: "title",
          parentId: "assistant",
          timestamp,
          name: automations[index]!.definition.name,
        },
      ];
      await writeFile(
        join(run.sessionDirectory, `2030-01-01T09-00-00-000Z_${run.sessionId}.jsonl`),
        entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n",
      );
    }
    {
      using db = new DatabaseSync(join(paths.cakeHome, "state", "automation-memory.sqlite"));
      db.exec(`PRAGMA user_version = 1;
        CREATE TABLE memory_notes (id INTEGER PRIMARY KEY, memory_id TEXT NOT NULL, data TEXT NOT NULL);`);
      db.prepare("INSERT INTO memory_notes(memory_id, data) VALUES (?, ?)").run(
        visualLegacyNotesOwner,
        JSON.stringify({
          sourceId: "50000000-0000-4000-8000-000000000001",
          sourceSessionId: visualSessionId,
          text: `Keep the decision exact. ${"Original note detail. ".repeat(210)}Final line of the retained note.`,
        }),
      );
    }
    return Object.assign(close, { requestCount: () => modelRequests });
  } catch (error) {
    await close();
    throw error;
  }
}
