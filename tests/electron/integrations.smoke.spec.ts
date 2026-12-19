import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import {
  fixtureCakeCall,
  fixtureDefaultPreset,
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "./fixtures/fixture-model";
import {
  createSessionInProject,
  leaveRail,
  openSessionById,
  openSettings,
} from "./fixtures/workspace-navigation";

const repository = resolve(import.meta.dirname, "../..");
const pi = fixtureDefaultPreset({ name: "Local Pi" }).modelPresets[0];
const scripted = {
  ...pi,
  id: "00000000-0000-4000-8000-0000000000f2",
  name: "Scripted fixture",
  integration: "scripted",
};

// Only the built-in integration talks to the local model server. Inspect the latest input,
// not the whole conversation, which contains prior requests and tool calls.
function piReply(body: string) {
  const { messages } = JSON.parse(body);
  const last = messages.at(-1);
  const text = JSON.stringify(last.content);
  if (last.role === "tool") return fixtureTextReply("Requested scripted worker");
  if (text.includes("SCRIPTED_RESULT")) return fixtureTextReply("Pi received scripted result");
  if (text.includes("Delegate to scripted"))
    return fixtureCakeCall("spawn-scripted", {
      command: "sessions.create-child",
      input: {
        title: "Scripted worker",
        model: scripted.name,
        resultDelivery: "reply",
        assignment: { description: "Scripted worker", body: "SCRIPTED_WORKER" },
      },
    });
  if (text.includes("PI_WORKER"))
    return fixtureTextReply("PI_RESULT: completed the assigned Pi check.");
  return fixtureTextReply("Unexpected Pi turn");
}

async function integrations(page: Page) {
  await openSettings(page);
  await leaveRail(page);
  await page.getByRole("button", { name: /^Integrations\b/ }).click();
}
async function install(page: Page, path: string) {
  await integrations(page);
  await page.getByLabel("Integration path").fill(path);
  await page.getByRole("button", { name: "Install integration", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "Install integration?" });
  await expect(dialog).toContainText(path);
  await dialog.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page.getByRole("button", { name: "Remove scripted", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Back to chat", exact: true }).click();
}
async function send(page: Page, text: string) {
  const input = page.getByRole("combobox", { name: "Message", exact: true });
  await input.fill(text);
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await input.press("Enter");
  await expect(input).toHaveValue("");
}
async function currentSession(page: Page) {
  const active = page.locator(".session-item.active");
  await expect(active).toHaveCount(1);
  const id = await active.getAttribute("data-session-id");
  if (!id) throw new Error("Session not promoted");
  return id;
}

interface Call {
  operation: string;
  nativeRef?: string;
  turnId?: string;
  status?: string;
}
async function isolated(
  defaultPreset: string,
  run: (fixture: {
    page: Page;
    restart: (whileClosed?: () => Promise<void>) => Promise<Page>;
    plugin: string;
    calls: () => Promise<Call[]>;
    assistantRequests: string[];
    cakeHome: string;
    project: string;
  }) => Promise<void>,
) {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), "cake-integrations-"));
  const cakeHome = join(root, "cake");
  const project = join(root, "project");
  const native = join(root, "native");
  const plugin = join(root, "scripted.ts");
  const trace = join(native, "calls.jsonl");
  const server = await startFixtureModelServer({ assistant: piReply });
  let app: ElectronApplication | undefined;
  async function restart(whileClosed?: () => Promise<void>) {
    await app?.close();
    app = undefined;
    await whileClosed?.();
    app = await electron.launch({
      args: [repository],
      cwd: repository,
      env: {
        ...process.env,
        CAKE_HOME: cakeHome,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: join(root, "user-data"),
        CAKE_SCRIPTED_DIRECTORY: native,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
        PI_PROVIDER: "",
        PI_MODEL: "",
        PI_SESSION_FILE: "",
        PI_SESSION_ID: "",
      },
    });
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(
      page
        .getByRole("navigation", { name: "Projects and global utilities" })
        .getByRole("button", { name: "Search sessions", exact: true }),
    ).toBeVisible({
      timeout: 20_000,
    });
    return page;
  }
  try {
    await Promise.all([
      mkdir(project),
      mkdir(native),
      mkdir(join(root, "user-data")),
      mkdir(join(cakeHome, "state"), { recursive: true }),
      copyFile(join(repository, "tests/fixtures/scripted-integration.ts"), plugin),
      writeFixtureModels(cakeHome, { baseUrl: server.baseUrl }),
    ]);
    const timestamp = new Date(0).toISOString();
    await writeFile(trace, "");
    await writeFile(
      join(cakeHome, "state/application.json"),
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          projects: [
            { path: project, name: "Project", addedAt: timestamp, lastOpenedAt: timestamp },
          ],
          modelPresets: [pi, scripted],
          defaultModelPresetId: defaultPreset,
        },
      }),
    );
    const calls = async () =>
      (await readFile(trace, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line): Call => JSON.parse(line));
    const page = await restart();
    await install(page, plugin);
    await createSessionInProject(page, /^Project\b/i);
    await run({
      page,
      restart,
      plugin,
      calls,
      assistantRequests: server.assistantRequests,
      cakeHome,
      project,
    });
  } catch (error) {
    await test.info().attach("scripted-calls", {
      body: await readFile(trace, "utf8").catch(() => ""),
      contentType: "text/plain",
    });
    throw error;
  } finally {
    await app?.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
}

async function seedColdMetadata(cakeHome: string, project: string) {
  // No native sessions exist for these rows. Even an attempted fetch is recorded by the plugin.
  await Promise.all(
    Array.from({ length: 128 }, async (_, index) => {
      const sessionId = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
      const hash = createHash("sha256").update(sessionId).digest("hex");
      await writeFile(
        join(cakeHome, "state/session-bindings", `${hash}.json`),
        JSON.stringify({
          version: 1,
          data: {
            sessionId,
            integration: scripted.integration,
            nativeRef: `unopened:${index}`,
            workingDirectory: project,
            sessionDirectory: join(cakeHome, "pi/sessions"),
            name: `Unopened row ${index}`,
            createdAt: index + 1,
            messageCount: 2,
          },
        }),
      );
    }),
  );
}

test("scripted session streams, reconnects and stops; cold catalog and reinstall retain the exact binding", async () => {
  await isolated(
    scripted.id,
    async ({ page, restart, plugin, calls, assistantRequests, cakeHome, project }) => {
      await send(page, "Hold this turn");
      await expect(page.getByText("Partial scripted response", { exact: true })).toBeVisible();
      const id = await currentSession(page);
      const ref = `remote://fixture/${id}:1`;
      const stop = page.getByRole("button", { name: "Stop", exact: true });
      await expect(stop).toBeEnabled();
      await page.reload();
      await openSessionById(page, id);
      await expect(page.getByText("Partial scripted response", { exact: true })).toBeVisible();
      await stop.click();
      await expect(stop).toHaveCount(0);
      await send(page, "Second turn");
      await expect(page.getByText("Scripted answer: Second turn", { exact: true })).toBeVisible();
      let start = 0;
      page = await restart(async () => {
        await seedColdMetadata(cakeHome, project);
        start = (await calls()).length;
      });
      await page
        .getByRole("navigation", { name: "Projects and global utilities" })
        .getByRole("button", { name: "Search sessions", exact: true })
        .click();
      await leaveRail(page);
      const search = page.getByRole("dialog", { name: "Search sessions" });
      await search
        .getByRole("combobox", { name: "Search session titles" })
        .fill("Unopened row 127");
      await expect(search.getByRole("option", { name: /Unopened row 127/ })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(search).toHaveCount(0);
      const sinceRestart = async () =>
        (await calls()).slice(start).filter((call) => call.operation !== "close");
      expect(await sinceRestart()).toEqual([]);
      await openSessionById(page, id);
      await expect(page.getByText("Scripted answer: Second turn", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
      expect(new Set((await sinceRestart()).map((call) => call.nativeRef).filter(Boolean))).toEqual(
        new Set([ref]),
      );

      await integrations(page);
      await page.screenshot({ path: test.info().outputPath("integration-settings.png") });
      await page.getByRole("button", { name: "Remove scripted", exact: true }).click();
      const warning = page.getByRole("alertdialog", { name: "Remove integration?" });
      await expect(warning).toContainText(/unavailable/i);
      await warning.getByRole("button", { name: "Confirm", exact: true }).click();
      await expect(page.getByRole("button", { name: "Remove scripted", exact: true })).toHaveCount(
        0,
      );
      await page.getByRole("button", { name: "Back to chat" }).click();
      await expect(page.getByText("Integration unavailable", { exact: true })).toBeVisible();
      await page.screenshot({ path: test.info().outputPath("integration-unavailable.png") });
      await install(page, plugin);
      await expect(page.getByText("Scripted answer: Second turn", { exact: true })).toBeVisible();
      expect(await currentSession(page)).toBe(id);
      await send(page, "Restored");
      await expect(page.getByText("Scripted answer: Restored", { exact: true })).toBeVisible();
      const log = await calls();
      expect(log.filter((call) => call.operation === "create")).toEqual([
        { operation: "create", nativeRef: ref },
      ]);
      const inputs = log.filter((call) => call.operation === "submit");
      expect(inputs).toHaveLength(3);
      expect(log.filter((call) => call.operation === "stop")).toContainEqual({
        operation: "stop",
        nativeRef: ref,
        turnId: inputs[0]!.turnId,
      });
      expect(new Set(log.map((call) => call.nativeRef).filter(Boolean))).toEqual(new Set([ref]));
      expect(assistantRequests).toHaveLength(0);
    },
  );
});

// Recreate the crash window after the requester durably accepted its result but
// before Cake retired the outbox entry. Keep the actual family and child turn IDs.
async function restoreObligation(journal: string, parentId: string, text: string) {
  const document = JSON.parse(await readFile(journal, "utf8"));
  const [family] = document.data.families;
  expect(family.children).toHaveLength(1);
  const [{ sessionId }] = family.children;
  document.data.turns.push({
    sessionId,
    senderSessionId: parentId,
    turnId: sessionId,
    requestMessageId: sessionId,
    threadId: family.familyId,
    resultDelivery: "reply",
    reported: false,
    outcome: "complete",
    report: { outcome: "result", text },
  });
  await writeFile(journal, JSON.stringify(document));
}

for (const parent of [pi, scripted]) {
  test(`${parent.name} delegates across integrations with colliding model IDs and receives one result`, async () => {
    await isolated(parent.id, async ({ page, restart, calls, assistantRequests, cakeHome }) => {
      const piParent = parent === pi;
      const result = piParent ? "Pi received scripted result" : "Scripted received Pi result";
      await send(page, piParent ? "Delegate to scripted" : "Delegate to Pi");
      await expect(page.getByText(result, { exact: true })).toBeVisible({ timeout: 30_000 });
      const id = await currentSession(page);
      const journal = join(cakeHome, "state/session-families.json");
      const pending = async () => JSON.parse(await readFile(journal, "utf8")).data.turns;
      await expect.poll(pending, { timeout: 15_000 }).toEqual([]);
      const before = (await calls()).length;
      page = await restart(() =>
        restoreObligation(
          journal,
          id,
          piParent
            ? "SCRIPTED_RESULT: completed the assigned scripted check."
            : "PI_RESULT: completed the assigned Pi check.",
        ),
      );
      await openSessionById(page, id);
      await expect.poll(pending, { timeout: 15_000 }).toEqual([]);
      await expect(page.getByText(result, { exact: true })).toHaveCount(1);
      const log = await calls();
      const inputs = log.filter((call) => call.operation === "submit");
      expect(inputs).toHaveLength(piParent ? 1 : 2);
      expect(assistantRequests).toHaveLength(piParent ? 3 : 1);
      if (!piParent)
        expect(log.slice(before)).toContainEqual({
          ...inputs[1],
          operation: "receipt",
          status: "consumed",
        });
    });
  });
}
