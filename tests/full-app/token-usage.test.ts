import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { screen, waitFor, within } from "@testing-library/react";
import { Effect, Layer } from "effect";
import { expect, it } from "vitest";
import { CAKE_CHAT_SESSION_ID } from "../../src/contracts/cake-chats/cake-chat-identity";
import {
  AutomationId,
  AutomationOccurrenceId,
  AutomationRunId,
} from "../../src/contracts/automations/automation-data";
import { SubagentHandleId } from "../../src/contracts/subagents/subagent-data";
import { projectChatSessionId } from "../../src/domain/cake-chats/cakeChatLocations";
import { sessionNotes } from "../../src/services/integrations/builtin/claude/store";
import {
  AutomationStorage,
  makeAutomationStorageLive,
} from "../../src/services/storage/AutomationStorage";
import {
  ChatMemoryStorage,
  makeChatMemoryStorageLive,
} from "../../src/services/storage/ChatMemoryStorage";
import {
  makeSessionBindingStorageLive,
  SessionBindingStorage,
} from "../../src/services/storage/SessionBindingStorage";
import {
  makeSessionFamilyStorageLive,
  SessionFamilyStorage,
} from "../../src/services/storage/SessionFamilyStorage";
import {
  makeSubagentStorageLive,
  SubagentStorage,
} from "../../src/services/storage/SubagentStorage";
import {
  claudeLine,
  claudeModelCall,
  hoursAgo,
  type PiReply,
  transcriptText,
  writeClaudeLines,
  writePiSession,
} from "../fixtures/token-usage";
import { type CakeData, type RunningCake, startCake } from "./harness/start-cake";

type Folders = Parameters<NonNullable<CakeData["files"]>>[0];

const uuid = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;

/** An installed integration, approved by the user. */
async function install({ state }: Folders, id: string, name: string, body: string) {
  const source = `import { appendFileSync, existsSync } from "node:fs";
export default {
  id: ${JSON.stringify(id)},
  name: ${JSON.stringify(name)},
  async open() { throw new Error("Not in this test"); },
  ${body}
};
`;
  await mkdir(join(state, "integrations"), { recursive: true });
  await mkdir(join(state, "integration-approvals"), { recursive: true });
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

const inStorage = <A, E>(
  { state, sessionFamilies }: Folders,
  program: Effect.Effect<
    A,
    E,
    | AutomationStorage
    | ChatMemoryStorage
    | SessionBindingStorage
    | SessionFamilyStorage
    | SubagentStorage
  >,
) =>
  Effect.runPromise(
    program.pipe(
      Effect.provide(
        Layer.mergeAll(
          makeAutomationStorageLive(state),
          makeChatMemoryStorageLive(state),
          makeSessionBindingStorageLive(state),
          makeSessionFamilyStorageLive(sessionFamilies),
          makeSubagentStorageLive(state),
        ).pipe(Layer.provide(NodeServices.layer)),
      ),
    ),
  );

const scans = ({ home }: Pick<Folders, "home">) => join(home, "scans.log");
const holds = ({ home }: Pick<Folders, "home">) => join(home, "hold-scan");
const scanCount = async (folders: Folders) =>
  (await readFile(scans(folders), "utf8")).trim().split("\n").length;
const stopped = ({ home }: Pick<Folders, "home">) => join(home, "scan-stopped");

/** Sessions of every kind in two projects. Their costs add up to $30.00. */
async function seed(folders: Folders) {
  const shop = folders.project("shop");
  const garden = folders.project("garden");
  const { piCakeSessions, piSessions } = folders;
  const reply = (id: string, costUsd: number, more?: Partial<PiReply>): PiReply => ({
    id,
    at: hoursAgo(3),
    costUsd,
    ...more,
  });
  const pi = (folder: string, id: string, cwd: string, replies: readonly PiReply[], hours = 4) =>
    writePiSession(folder, { id, cwd, startedAt: hoursAgo(hours) }, replies);

  // Mine in shop: $1, a fork with a copy of it and $2 of its own, and a fork whose original is gone.
  const original = reply("original", 1);
  await pi(join(piSessions, "shop"), "mine", shop, [original]);
  await pi(
    join(piSessions, "shop"),
    "fork",
    shop,
    [original, reply("own", 2, { at: hoursAgo(1) })],
    2,
  );
  await pi(join(piSessions, "shop"), "orphan", shop, [reply("gone", 50)], 2);
  // Only in the last 30 days, and too old for any period.
  await pi(
    join(piSessions, "shop"),
    "earlier",
    shop,
    [reply("earlier", 7, { at: hoursAgo(24 * 10) })],
    24 * 11,
  );
  await pi(
    join(piSessions, "shop"),
    "old",
    shop,
    [reply("old", 70, { at: hoursAgo(24 * 40) })],
    24 * 41,
  );
  // Pi knows no price for this one.
  await pi(join(piSessions, "garden"), "unpriced", garden, [
    reply("unpriced", 0, { model: "house-model", output: 4_900 }),
  ]);
  await pi(join(piSessions, "garden"), "automated", garden, [reply("automated", 5)]);
  await pi(join(piCakeSessions, "project-chats"), "shop-chat", shop, [reply("shop-chat", 4)]);
  await pi(join(piCakeSessions, "global-chat"), "cake-chat", folders.home, [reply("chat", 0.25)]);
  await pi(join(piCakeSessions, "review-sessions"), "aside", garden, [reply("aside", 0.5)]);
  await pi(join(piCakeSessions, "widget-sessions"), "widget", garden, [reply("widget", 0.25)]);
  await pi(join(piCakeSessions, "subagent-sessions"), "worker", garden, [reply("worker", 3)]);

  // Claude Code, at $4 input, $5 and $8 cache writes, $0.20 cache reads and $20 output.
  const claude = join(folders.home, "..", ".claude", "projects", "shop");
  const native = { id: "native-delegated", cwd: shop };
  const response = { id: "msg-1", at: hoursAgo(3) };
  const parts = {
    input: 250_000,
    shortWrite: 200_000,
    longWrite: 500_000,
    cacheRead: 5_000_000,
  };
  const whole = claudeLine(native, response, { ...parts, output: 50_000 });
  // $8 in one response, written as three lines while its output grew.
  await writeClaudeLines(join(claude, `${native.id}.jsonl`), [
    { type: "user", sessionId: native.id, message: { role: "user", content: transcriptText } },
    claudeLine(native, response, { ...parts, output: 1 }),
    whole,
    whole,
  ]);
  await writeClaudeLines(join(claude, native.id, "subagents", "agent-1.jsonl"), [
    claudeLine(native, { id: "msg-agent", at: hoursAgo(3) }, { output: 100_000 }),
  ]);
  // $1 for a compaction. The record repeats the response from the transcript.
  await writeClaudeLines(
    join(claude, native.id, "subagents", "model-calls", "calls.jsonl.record"),
    [
      claudeModelCall({ id: "msg-1", at: hoursAgo(3) }, { ...parts, output: 50_000 }),
      claudeModelCall({ id: "compaction", at: hoursAgo(2) }, { output: 50_000 }),
    ],
  );
  // Resumed: everything so far again, then $1. Pruned into another session, which used $2.
  const resumed = { id: "native-resumed", cwd: shop };
  const later = claudeLine(resumed, { id: "msg-2", at: hoursAgo(2) }, { output: 50_000 });
  await writeClaudeLines(join(claude, `${resumed.id}.jsonl`), [
    { ...whole, sessionId: resumed.id },
    later,
  ]);
  const pruned = { id: "native-pruned", cwd: shop };
  await writeClaudeLines(join(claude, `${pruned.id}.jsonl`), [
    { ...later, sessionId: pruned.id },
    claudeLine(pruned, { id: "msg-3", at: hoursAgo(1) }, { output: 100_000 }),
  ]);
  await sessionNotes(join(folders.integrationData, "cake.claude"), pruned.id).write({
    prunedFrom: { sessionId: resumed.id },
  });
  // From a terminal, without Cake.
  const outside = { id: "native-outside", cwd: shop };
  await writeClaudeLines(join(claude, `${outside.id}.jsonl`), [
    claudeLine(outside, { id: "msg-outside", at: hoursAgo(1) }, { output: 5_000_000 }),
  ]);

  await mkdir(folders.state, { recursive: true });
  await writeFile(
    join(folders.state, "builtin-integrations.json"),
    JSON.stringify({ version: 1, enabled: ["cake.claude"] }),
  );
  await install(
    folders,
    "counter",
    "Counter",
    `async tokenUsage({ signal }) {
    appendFileSync(${JSON.stringify(scans(folders))}, "scan\\n");
    if (existsSync(${JSON.stringify(holds(folders))}))
      await new Promise((_, reject) => signal.addEventListener("abort", () => {
        appendFileSync(${JSON.stringify(stopped(folders))}, "stopped");
        reject(signal.reason);
      }));
    return [];
  },`,
  );
  await install(folders, "silent", "Silent", "");
  await install(
    folders,
    "broken",
    "Broken",
    `async tokenUsage() { throw new Error("Its files are locked."); },`,
  );

  const timestamp = hoursAgo(4);
  const bind = (sessionId: string, integration: string, nativeRef: string) =>
    SessionBindingStorage.pipe(
      Effect.flatMap((bindings) =>
        bindings.bind({
          sessionId,
          integration,
          nativeRef,
          workingDirectory: shop,
          sessionDirectory: shop,
          createdAt: Date.parse(timestamp),
        }),
      ),
    );
  await inStorage(
    folders,
    Effect.gen(function* () {
      yield* bind("delegated", "cake.claude", native.id);
      yield* bind("taken-over", "cake.claude", pruned.id);
      yield* bind("quiet", "silent", "quiet");
      const families = yield* SessionFamilyStorage;
      yield* families.registerPurpose({
        sessionId: "delegated",
        projectPath: shop,
        purpose: "delegated",
        createdPurpose: "delegated",
      });
      yield* families.registerPurpose({
        sessionId: "taken-over",
        projectPath: shop,
        purpose: "user",
        createdPurpose: "delegated",
        movedToUserAt: hoursAgo(1),
      });
      const memory = yield* ChatMemoryStorage;
      for (const [sessionId, chatId] of [
        ["shop-chat", projectChatSessionId(shop)],
        ["cake-chat", CAKE_CHAT_SESSION_ID],
      ] as const)
        yield* memory.startSource({
          sessionId,
          chatId,
          integration: "pi",
          startedAt: Date.parse(timestamp),
          reason: "first",
        });
      yield* (yield* SubagentStorage).history.update({
        handleId: SubagentHandleId.make(uuid(1)),
        privateSessionId: "worker",
        parentSessionId: "unpriced",
        parentWorkingDirectory: garden,
        anchorPartId: "part",
        workingDirectory: garden,
        sessionDirectory: join(piCakeSessions, "subagent-sessions"),
        task: "Look it up",
        status: "complete",
        resolvedModel: {
          requested: "default",
          source: "default",
          provider: "fixture",
          modelId: "gpt-fixture",
          thinkingLevel: "off",
          fallbacks: [],
        },
        fastMode: false,
      });
      yield* (yield* AutomationStorage).save({
        automations: [],
        occurrences: [],
        runs: [
          {
            id: AutomationRunId.make(uuid(2)),
            automationId: AutomationId.make(uuid(3)),
            occurrenceId: AutomationOccurrenceId.make(uuid(4)),
            sessionId: "automated",
            context: { _tag: "Project", projectPath: garden },
            workingDirectory: garden,
            sessionDirectory: piSessions,
            startedAt: timestamp,
            status: { _tag: "completed", finishedAt: timestamp },
          },
        ],
        artifactSchedules: [],
        pausedArtifactIds: [],
      });
    }),
  );
}

const openPlanUsage = async ({ user }: RunningCake) => {
  await user.click(screen.getByRole("button", { name: "Plan usage" }));
  return within(await screen.findByRole("region", { name: "Plan usage" }));
};
type Dialog = Awaited<ReturnType<typeof openPlanUsage>>;
const rows = (dialog: Dialog) =>
  within(dialog.getByRole("list", { name: /^By / }))
    .getAllByRole("listitem")
    .map((row) =>
      Array.from(row.querySelectorAll("span"))
        .filter((span) => !span.childElementCount)
        .map((span) => span.textContent),
    );

it("shows where tokens went, counts each response once, and narrows without a second scan", async () => {
  const cake = await startCake({ projects: ["shop", "garden"], files: seed });
  const { user, folders } = cake;
  const dialog = await openPlanUsage(cake);
  // Nothing is scanned until the user asks for it.
  expect(existsSync(scans(folders))).toBe(false);
  await user.click(dialog.getByRole("button", { name: "Tokens" }));
  await dialog.findByText("$30.00", undefined, { timeout: 10_000 });
  expect(dialog.getByText("Estimate at API prices, not what you paid.")).toBeTruthy();
  expect(dialog.getByText("11")).toBeTruthy();
  expect(
    dialog.getByRole("slider", { name: "Daily usage" }).getAttribute("aria-valuetext"),
  ).toContain("$");
  const hours = dialog.getByRole("slider", { name: "Time of day" });
  expect(hours.getAttribute("aria-valuetext")).toContain("$");
  await user.click(dialog.getByRole("button", { name: "Total tokens" }));
  expect(
    dialog.getByRole("slider", { name: "Time of day" }).getAttribute("aria-valuetext"),
  ).toContain("tokens");
  await user.click(dialog.getByRole("button", { name: "API cost" }));
  expect(rows(dialog)).toEqual([
    ["shop", "$21.00", "5 sessions", "70.0%"],
    ["garden", "$8.75", "5 sessions", "29.2%", "Without 5K tokens that have no known price"],
    ["No project", "$0.25", "1 session", "0.8%"],
  ]);
  expect(dialog.getByText("Silent is not included. It doesn’t report token usage.")).toBeTruthy();
  expect(dialog.getByText("Broken is not included. Its files are locked.")).toBeTruthy();
  expect(document.body.textContent).not.toContain(transcriptText);

  await user.click(dialog.getByRole("button", { name: "Kind" }));
  expect(rows(dialog).map(([name, cost]) => [name, cost])).toEqual([
    ["Delegated sessions", "$12.00"],
    ["Subagents", "$5.00"],
    ["Automations", "$5.00"],
    ["Project Chat", "$4.00"],
    ["My Sessions", "$3.00"],
    ["Side chats", "$0.50"],
    ["Cake Chat", "$0.25"],
    ["Other", "$0.25"],
  ]);
  await user.click(dialog.getByRole("button", { name: "Model" }));
  expect(rows(dialog)).toEqual([
    ["gpt-fixture", "$16.00", "8 sessions", "53.3%"],
    ["claude-opus-5-6", "$14.00", "2 sessions", "46.7%"],
    ["house-model", "Cost unknown", "1 session", "No price for these 5K tokens"],
  ]);

  // The kinds of chat in one project.
  await user.click(dialog.getByRole("button", { name: "Project" }));
  await user.click(dialog.getByRole("button", { name: /^shop/ }));
  expect(rows(dialog)).toEqual([
    ["Delegated sessions", "$12.00", "2 sessions", "57.1%"],
    ["Project Chat", "$4.00", "1 session", "19.0%"],
    ["My Sessions", "$3.00", "2 sessions", "14.3%"],
    ["Subagents", "$2.00", "1 session", "9.5%"],
  ]);
  await user.click(dialog.getByRole("button", { name: /^Delegated sessions/ }));
  await user.click(dialog.getByRole("switch", { name: "Token counts" }));
  expect(rows(dialog)).toEqual([
    [
      "claude-opus-5-6",
      "$12.00",
      "2 sessions",
      "100.0%",
      "250K new input · 700K cache writes · 5M cache reads · 250K output",
    ],
  ]);
  await user.click(dialog.getByRole("button", { name: "Stop narrowing to Delegated sessions" }));
  await user.click(dialog.getByRole("button", { name: "Stop narrowing to shop" }));
  expect(dialog.getByText("$30.00")).toBeTruthy();
  expect(await scanCount(folders)).toBe(1);

  await user.selectOptions(dialog.getByRole("combobox", { name: "Period" }), "Last 30 days");
  await dialog.findByText("$37.00", undefined, { timeout: 10_000 });
  expect(await scanCount(folders)).toBe(2);
});

it("stops the scan when the view closes, and gives agents the same numbers", async () => {
  const cake = await startCake({ projects: ["shop", "garden"], files: seed });
  const { user, folders, model } = cake;
  await writeFile(holds(folders), "");
  const dialog = await openPlanUsage(cake);
  await user.click(dialog.getByRole("button", { name: "Tokens" }));
  expect(
    await dialog.findByRole("status", { name: "Reading saved sessions in progress" }),
  ).toBeTruthy();
  await waitFor(() => expect(existsSync(scans(folders))).toBe(true));
  await user.click(screen.getByRole("button", { name: "Back to chat" }));
  await waitFor(() => expect(existsSync(stopped(folders))).toBe(true));
  await rm(holds(folders));

  await user.type(screen.getByRole("combobox", { name: "Message Cake Chat" }), "Who used most?");
  await user.click(screen.getByRole("button", { name: "Send" }));
  (await model.nextTurn())
    .call("cake", {
      command: "models.token-usage",
      input: { period: "7-days", by: ["project", "kind"], project: "garden" },
    })
    .end();
  const turn = await model.nextTurn();
  const answer = JSON.stringify(turn.messages.at(-1));
  turn.say("Automations.").end();
  await screen.findByText("Automations.");
  expect(answer).toContain("automation");
  expect(answer).toContain("8.75");
  expect(answer).toContain("tokensWithoutPrice");
  expect(answer).toContain("Its files are locked.");
  expect(answer).not.toContain(transcriptText);
});
