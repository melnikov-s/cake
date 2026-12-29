import { Effect } from "effect";
import { CAKE_CHAT_SESSION_ID } from "../../src/contracts/cake-chats/cake-chat-identity";
import {
  fleet,
  pi,
  scripted,
  piReply,
  seedColdMetadata,
  restoreObligation,
  type Call,
} from "../fixtures/integration-acceptance";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import {
  fixtureCakeCall,
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "./fixtures/fixture-model";
import {
  createSessionInProject,
  leaveRail,
  openCakeChat,
  openProjectChat,
  openSessionById,
  openSettings,
} from "./fixtures/workspace-navigation";

import { capture, installReportTool, reportActivity, reportReply } from "./fixtures/rich-activity";
import {
  choosePreset,
  modelChoice,
  plainSettings,
  rich,
  settingsEligibility,
} from "./fixtures/integration-eligibility";
import { projectChatId, withChatMemory } from "../helpers/permanentChat";
import { readStateDocument } from "../helpers/state-document";

const repository = resolve(import.meta.dirname, "../..");
async function integrations(page: Page) {
  await openSettings(page);
  await leaveRail(page);
  const search = page.getByRole("searchbox", { name: "Search settings" });
  await search.fill("integration");
  await page.getByRole("button", { name: "Installed integrations", exact: true }).click();
  await search.clear();
}
async function install(page: Page, path: string, id = "scripted") {
  await integrations(page);
  await page.getByLabel("Integration path").fill(path);
  await page.getByRole("button", { name: "Install integration", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "Install integration?" });
  await expect(dialog).toContainText(path);
  await dialog.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page.getByRole("button", { name: `Remove ${id}`, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /^Integrations\b/ })).toBeVisible();
  if (id === rich.integration) await capture(page, "rich-installed");
  await page.getByRole("button", { name: "Back to chat", exact: true }).click();
}
async function send(page: Page, text: string, name = "Message") {
  const input = page.getByRole("combobox", { name, exact: true });
  await input.fill(text);
  await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
  await input.press("Enter");
  await expect(input).toHaveValue("");
}
async function currentSession(page: Page) {
  // The Sessions accessory can be closed; read the focused conversation itself.
  const active = page.locator('[data-slot="session-pane"][data-focused="true"]');
  await expect(active).toHaveCount(1);
  const id = await active.getAttribute("data-session-id");
  if (!id) throw new Error("Session not promoted");
  return id;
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
  assistant: (body: string, project: string) => string = piReply,
  owner: "scripted" | "pi" | "rich" | "catalog" = "scripted",
) {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), "cake-integrations-"));
  const cakeHome = join(root, "cake");
  const project = join(root, "project");
  const native = join(root, "native");
  const plugin = join(root, `${owner}.ts`);
  const trace = join(native, "calls.jsonl");
  const preset = { pi, rich, scripted, catalog: fleet }[owner];
  const server = await startFixtureModelServer({ assistant: (body) => assistant(body, project) });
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
        // Installed integrations only. With no built-in one, Settings has nothing to manage at first.
        CAKE_SMOKE_BUILTIN_INTEGRATIONS: "[]",
        CAKE_ELECTRON_USER_DATA: join(root, "user-data"),
        CAKE_SCRIPTED_DIRECTORY: native,
        CAKE_RICH_GATE: join(project, "release-report"),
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
      owner === "pi"
        ? installReportTool(cakeHome)
        : copyFile(join(repository, `tests/fixtures/${owner}-integration.ts`), plugin),
      writeFixtureModels(cakeHome, { baseUrl: server.baseUrl }),
    ]);
    const timestamp = new Date().toISOString();
    const projects = [
      { path: project, name: "Project", addedAt: timestamp, lastOpenedAt: timestamp },
    ];
    if (owner === "pi") {
      // A first-install test needs a project without any restored draft selection.
      const fresh = join(root, "fresh");
      await mkdir(fresh);
      projects.push({ path: fresh, name: "Fresh", addedAt: timestamp, lastOpenedAt: timestamp });
    }
    await writeFile(trace, "");
    await writeFile(
      join(cakeHome, "state/application.json"),
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          projects,
          modelPresets: owner === "pi" ? [pi] : [pi, preset],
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
    if ("integration" in preset) await install(page, plugin, preset.integration);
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
    const current = app?.windows()[0];
    if (current) await capture(current, "failure").catch(() => undefined);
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

test("scripted session streams, reconnects and stops; cold catalog and reinstall retain the exact binding", async () => {
  await isolated(
    scripted.id,
    async ({ page, restart, plugin, calls, assistantRequests, cakeHome, project }) => {
      await createSessionInProject(page, /^Project\b/i);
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
      await expect(stop).toHaveCount(0);
      // Cake resumes the chat that was selected last. This session must stay unopened.
      await openCakeChat(page);
      let start = 0;
      page = await restart(async () => {
        await seedColdMetadata(cakeHome, project);
        start = (await calls()).length;
      });
      await expect(
        page.getByRole("combobox", { name: "Message Cake Chat", exact: true }),
      ).toBeVisible();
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
      // Cake Chat is on screen and runs on the default too, so it reads the models. Memory recovery
      // reads the saved history of every session ("inspect"). Nothing is opened or run.
      const sinceRestart = async () =>
        (await calls())
          .slice(start)
          .filter((call) => !["close", "catalog", "inspect"].includes(call.operation));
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
      // A missing default is not permission to submit the next draft to Pi.
      await createSessionInProject(page, /^Project\b/i);
      await modelChoice(page, "missing-default");
      const draft = page.getByRole("combobox", { name: "Message", exact: true });
      await draft.fill("Requires an explicit model");
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeDisabled();
      await draft.clear();
      await openSessionById(page, id);
      await expect(page.getByText("Integration unavailable", { exact: true })).toBeVisible();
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
      const used = log.filter((call) => call.operation !== "inspect");
      expect(new Set(used.map((call) => call.nativeRef).filter(Boolean))).toEqual(new Set([ref]));
      expect(assistantRequests).toHaveLength(0);
    },
  );
});

test("a default chosen in Settings starts new sessions on its integration, across restart, and never falls back", async () => {
  await isolated(pi.id, async ({ page, restart, calls, assistantRequests, cakeHome }) => {
    const created = async () => (await calls()).filter((call) => call.operation === "create");
    await openSettings(page);
    await leaveRail(page);
    await page.getByRole("button", { name: /^Models\b/ }).click();
    const presets = page.getByRole("region", { name: "Model Presets" });
    const row = presets.locator(`[data-preset-id="${scripted.id}"]`);
    await row.getByRole("button", { name: "Set default", exact: true }).click();
    await expect(row.getByRole("button", { name: "Default", exact: true })).toBeVisible();
    await expect(presets.getByRole("status")).toContainText(
      `“${scripted.name}” runs Global Chat, Project Chats, new sessions and their subagents on Scripted.`,
    );
    await expect(presets.getByRole("status")).toContainText(`they start on “${pi.name}”`);
    await capture(page, "default-chosen");
    await page.getByRole("button", { name: "Back to chat", exact: true }).click();

    await createSessionInProject(page, /^Project\b/i);
    const model = page.getByRole("button", { name: /^Model configuration/ });
    await expect(model).toHaveAccessibleName(/Scripted/);
    await capture(page, "default-draft");
    await send(page, "First");
    await expect(page.getByText("Scripted answer: First", { exact: true })).toBeVisible();
    page = await restart();
    await createSessionInProject(page, /^Project\b/i);
    await send(page, "Second");
    await expect(page.getByText("Scripted answer: Second", { exact: true })).toBeVisible();
    expect(await created()).toHaveLength(2);

    // The integration stops offering the default's model while Cake is closed.
    const file = join(cakeHome, "state/application.json");
    page = await restart(async () => {
      const state = await readStateDocument(file);
      for (const preset of state.data.modelPresets)
        if (preset.id === scripted.id) preset.modelId = "withdrawn-model";
      await writeFile(file, JSON.stringify(state));
    });
    await createSessionInProject(page, /^Project\b/i);
    const dock = page.locator('[data-slot="composer-dock"]:visible');
    await expect(dock.getByRole("status")).toContainText(
      `Scripted can’t use fixture/withdrawn-model from the default preset “${scripted.name}”: Unknown scripted model.`,
    );
    const draft = page.getByRole("combobox", { name: "Message", exact: true });
    await draft.fill("Third");
    const sendButton = page.getByRole("button", { name: "Send", exact: true });
    await expect(sendButton).toBeDisabled();
    await expect(page.getByRole("button", { name: "Model configuration" })).toHaveText(
      "Choose model",
    );
    await capture(page, "default-withdrawn");
    expect(assistantRequests).toHaveLength(0);

    // Only the user's own choice moves this session to Pi. The default stays as configured.
    await page.getByRole("button", { name: "Model configuration" }).click();
    await page
      .getByRole("dialog", { name: "Model configuration" })
      .getByText(pi.name, { exact: true })
      .click();
    await expect(dock.getByRole("status")).toHaveCount(0);
    await sendButton.click();
    await expect.poll(() => assistantRequests.length).toBe(1);
    expect(await created()).toHaveLength(2);
    const saved = await readStateDocument(file);
    expect(saved.data.defaultModelPresetId).toBe(scripted.id);
  });
});

test("the first install and last removal change the model picker of ordinary sessions and permanent chats", async () => {
  await isolated(
    pi.id,
    async ({ page, plugin, restart }) => {
      await copyFile(join(repository, "tests/fixtures/rich-integration.ts"), plugin);
      await plainSettings(page, "before");
      await createSessionInProject(page, /^Project\b/i);
      await modelChoice(page, "pi-only");
      await install(page, plugin, rich.integration);
      await openCakeChat(page);
      await modelChoice(page, "permanent");
      await openProjectChat(page, "Project");
      await modelChoice(page, "project-chat");
      await createSessionInProject(page, /^Project\b/i);
      await modelChoice(page, "mixed-draft");
      const namedDraft = await currentSession(page);
      await integrations(page);
      await page.getByRole("button", { name: "Remove rich-fixture", exact: true }).click();
      await page
        .getByRole("alertdialog", { name: "Remove integration?" })
        .getByRole("button", { name: "Confirm", exact: true })
        .click();
      await expect(page.getByRole("button", { name: /^Integrations\b/ })).toHaveCount(0);
      await page.getByRole("button", { name: "Back to chat", exact: true }).click();
      // An explicitly chosen draft must offer recovery, not silently switch owners.
      const selection = page.getByRole("button", { name: /^Model configuration/ });
      await expect(selection).toContainText("Unavailable");
      await selection.click();
      const draftPicker = page.getByRole("dialog", { name: "Model configuration" });
      await expect(draftPicker.getByRole("alert")).toContainText("rich-fixture is unavailable");
      await expect(draftPicker.getByRole("button", { name: /Fixture model/ })).toBeVisible();
      await page.keyboard.press("Escape");
      await plainSettings(page, "removed");
      await createSessionInProject(page, /^Project\b/i);
      // New session refocuses the existing staged draft in the same project.
      expect(await currentSession(page)).toBe(namedDraft);
      await expect(selection).toContainText("Unavailable");
      page = await restart();
      await createSessionInProject(page, /^Project\b/i);
      expect(await currentSession(page)).toBe(namedDraft);
      await expect(page.getByRole("button", { name: "Model configuration" })).toContainText(
        "Unavailable",
      );
      await createSessionInProject(page, /^Fresh\b/i);
      await expect(page.getByPlaceholder("Ask Cake to work in Fresh…")).toBeVisible();
      expect(await currentSession(page)).not.toBe(namedDraft);
      await modelChoice(page, "removed");
    },
    piReply,
    "pi",
  );
});

for (const owner of ["pi", "rich"] as const) {
  test(`${owner} activity renders live and after restart with one stable tool identity`, async () => {
    await isolated(
      pi.id,
      async ({ page, restart, project, assistantRequests }) => {
        if (owner === "rich") {
          await settingsEligibility(page);
          await openCakeChat(page);
          await modelChoice(page, "permanent");
        }
        await createSessionInProject(page, /^Project\b/i);
        await modelChoice(page, owner === "rich" ? "mixed-draft" : "pi-only");
        await send(page, "Show activity");
        await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
        const id = await currentSession(page);
        const toolId = await reportActivity(page, owner, "live");
        await writeFile(join(project, "release-report"), "done");
        await expect(page.getByText("Report ready.", { exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
        expect(await reportActivity(page, owner, "complete")).toBe(toolId);
        page = await restart();
        await openSessionById(page, id);
        await expect(page.getByText("Report ready.", { exact: true })).toHaveCount(1);
        await expect(
          page
            .locator('[data-slot="session-pane"] .transcript [data-part-id]')
            .getByText("Show activity", { exact: true }),
        ).toHaveCount(1);
        if (owner === "rich") {
          const pane = page.locator('[data-slot="session-pane"]');
          await expect(
            pane.locator("form").getByRole("img", { name: /^rich[ -]fixture$/i }),
          ).toBeVisible();
          await expect(pane.getByTestId("integration-badge")).toHaveText(/^rich[ -]fixture$/i);
          await expect(pane.getByRole("button", { name: "Model configuration" })).toHaveCount(0);
          await capture(page, "rich-bound");
        }
        expect(await reportActivity(page, owner, "reopened")).toBe(toolId);
        if (owner === "rich") {
          await rm(join(project, "release-report"));
          await send(page, "Show error");
          await expect(page.locator('[aria-description*="312 billed tokens"]')).toBeVisible();
          await writeFile(join(project, "release-report"), "done");
          await expect(page.getByText("Report failed", { exact: true })).toBeVisible();
          const transcript = page.locator('[data-slot="session-pane"] .transcript');
          await expect(transcript.getByText("Show error", { exact: true })).toHaveCount(1);
          await expect(transcript).not.toContainText("<system-reminder>");
          await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
          await capture(page, "rich-error");
        }
        expect(assistantRequests).toHaveLength(owner === "rich" ? 0 : 2);
      },
      reportReply,
      owner,
    );
  });
}

const savedDialogue = (cakeHome: string, chatId: string) =>
  withChatMemory(cakeHome, (memory) =>
    memory.sources({ chatId }).pipe(
      Effect.flatMap((sources) =>
        Effect.forEach(sources, ({ sessionId }) => memory.sourceMessages(sessionId)),
      ),
      Effect.map((sources) => sources.flat().map(({ text }) => text)),
    ),
  );

function coordinatorReply(body: string, project: string) {
  const last = JSON.parse(body).messages.at(-1);
  const text = JSON.stringify(last.content);
  if (last.role === "tool") return fixtureTextReply("Coordinator processed the delegation");
  if (text.includes("Launch a scripted worker"))
    return fixtureCakeCall("launch-scripted", {
      command: "sessions.create",
      input: {
        workspacePath: project,
        name: "Delegated scripted worker",
        model: scripted.name,
        initialPrompt: "SCRIPTED_WORKER",
        resultDelivery: "ignore",
      },
    });
  if (text.includes("Global coordinator probe")) return fixtureTextReply("Global Pi response");
  if (text.includes("Project coordinator probe")) return fixtureTextReply("Project Pi response");
  return fixtureTextReply("Unexpected coordinator request");
}

test("permanent chats keep separate histories and can delegate to the scripted default", async () => {
  await isolated(
    scripted.id,
    async ({ page, calls, cakeHome, project, restart }) => {
      const start = (await calls()).length;
      // The model picker lists models, which is not work.
      const work = ({ operation }: { operation: string }) => operation !== "catalog";
      await openCakeChat(page);
      await choosePreset(page, scripted, pi);
      await send(page, "Global coordinator probe", "Message Cake Chat");
      await expect(page.getByText("Global Pi response", { exact: true })).toBeVisible();
      await openProjectChat(page, "Project");
      await choosePreset(page, scripted, pi);
      await send(page, "Project coordinator probe", "Message Project Chat");
      await expect(page.getByText("Project Pi response", { exact: true })).toBeVisible();
      expect((await calls()).slice(start).filter(work)).toEqual([]);
      page = await restart(async () => {
        expect(await savedDialogue(cakeHome, CAKE_CHAT_SESSION_ID)).toContain(
          "Global coordinator probe",
        );
        expect(await savedDialogue(cakeHome, projectChatId(project))).toContain(
          "Project coordinator probe",
        );
      });
      // Cake resumes the chat that was selected last.
      await expect(page.getByText("Project Pi response", { exact: true })).toBeVisible();
      await openCakeChat(page);
      await expect(page.getByText("Global Pi response", { exact: true })).toBeVisible();
      await openProjectChat(page, "Project");
      await expect(page.getByText("Project Pi response", { exact: true })).toBeVisible();
      expect((await calls()).slice(start).filter(work)).toEqual([]);
      await send(page, "Launch a scripted worker", "Message Project Chat");
      await expect(
        page.getByText("Coordinator processed the delegation", { exact: true }),
      ).toBeVisible();
      const log = (await calls()).slice(start);
      const created = log.filter((call) => call.operation === "create");
      expect(created).toHaveLength(1);
      expect(log.filter((call) => call.operation === "submit")).toEqual([
        expect.objectContaining({ nativeRef: created[0]!.nativeRef }),
      ]);
    },
    coordinatorReply,
  );
});

for (const parent of [pi, scripted]) {
  test(`${parent.name} delegates across integrations with colliding model IDs and receives one result`, async () => {
    await isolated(parent.id, async ({ page, restart, calls, assistantRequests, cakeHome }) => {
      await createSessionInProject(page, /^Project\b/i);
      const piParent = parent === pi;
      const result = piParent ? "Pi received scripted result" : "Scripted received Pi result";
      await send(page, piParent ? "Delegate to scripted" : "Delegate to Pi");
      await expect(page.getByText(result, { exact: true })).toBeVisible({ timeout: 30_000 });
      const id = await currentSession(page);
      if (piParent) await modelChoice(page, "bound-pi");
      const journal = join(cakeHome, "state/session-families.json");
      const pending = async () => (await readStateDocument(journal)).data.turns;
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

/** Plays a permanent chat: it launches a referenced model only when the message asks for it. */
function referenceReply(body: string, project: string) {
  const last = JSON.parse(body).messages.at(-1);
  if (last.role === "tool") return fixtureTextReply("Started the session");
  const text: string =
    typeof last.content === "string"
      ? last.content
      : last.content.map((part: { text?: string }) => part.text ?? "").join("\n");
  const reference = /<cake-model>(.*?)<\/cake-model>/.exec(text)?.[1];
  if (!reference || !text.includes("Start a session")) return fixtureTextReply("Noted");
  return fixtureCakeCall("launch-reference", {
    command: "sessions.create",
    input: {
      workspacePath: project,
      name: "Harbor work",
      initialPrompt: "Chart the course",
      resultDelivery: "ignore",
      model: JSON.parse(reference),
    },
  });
}

for (const chat of ["Cake Chat", "Project Chat"]) {
  test(`${chat} offers integration models after #, and launches exactly the one it is given`, async () => {
    await isolated(
      pi.id,
      async ({ page, calls, restart }) => {
        const open = async (page: Page) => {
          await (chat === "Cake Chat" ? openCakeChat(page) : openProjectChat(page, "Project"));
          const composer = page.getByRole("combobox", { name: `Message ${chat}`, exact: true });
          const chip = composer.getByRole("button", {
            name: "Edit model reference: Harbor · harbor-deep · high",
            exact: true,
          });
          return { composer, chip };
        };
        // Listing models is not work.
        const work = async () =>
          (await calls()).filter(({ operation }) => ["create", "submit"].includes(operation));
        // Harbor declares waves, but the user prefers a river. Scripted has no icon of its own.
        await integrations(page);
        await page.getByRole("button", { name: "Choose icon for Harbor", exact: true }).click();
        await page.getByRole("button", { name: "River", exact: true }).click();
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "Back to chat", exact: true }).click();
        await install(page, join(repository, "tests/fixtures/scripted-integration.ts"));
        let { composer, chip } = await open(page);
        await composer.click();
        await page.keyboard.type("Compare ");
        await page.keyboard.press("Shift+Digit3");
        const preview = page.locator('[data-chat-picker-preview][aria-label="Model reference"]');
        // The passive preview has no accessible roles until Tab or a press activates it.
        await expect(preview.getByText("All", { exact: true })).toBeVisible();
        await expect(preview.getByText("Fleet review", { exact: true })).toBeVisible();
        await capture(page, "reference-preview");
        await page.keyboard.press("Tab");
        const picker = page.getByRole("dialog", { name: "Model reference" });
        const search = picker.getByLabel("Search presets and models");
        await expect(search).toBeFocused();
        await page.keyboard.type("harbor");
        await expect(picker.getByRole("button", { name: /Fixture model/ })).toHaveCount(0);
        await expect(picker.getByRole("button", { name: /^Harbor Swift/ })).toBeVisible();
        await capture(page, "reference-search");
        await search.clear();
        const owner = picker.getByRole("combobox", { name: "Integration" });
        const before = await owner.boundingBox();
        await owner.click();
        // The button stays under the pointer, so pressing it again closes the list.
        expect(await owner.boundingBox()).toEqual(before);
        await expect(picker.getByRole("option")).toHaveText(["All", "Pi", "Harbor", "Scripted"]);
        const icon = (within: Locator) => within.locator('[data-slot="integration-icon"]');
        const option = (name: string) => picker.getByRole("option", { name, exact: true });
        await expect(icon(option("Harbor"))).toHaveAttribute("data-icon", "river");
        await expect(icon(option("Scripted"))).toHaveAttribute("data-icon", "fallback");
        await expect(icon(option("Pi"))).toHaveCount(0);
        await capture(page, "reference-selector");
        // Escape leaves the list, not the picker.
        await page.keyboard.press("Escape");
        await expect(picker.getByRole("listbox")).toHaveCount(0);
        await owner.click();
        await option("Harbor").click();
        await expect(owner).toHaveText("Harbor");
        await expect(icon(owner)).toHaveAttribute("data-icon", "river");
        const section = picker.getByRole("region", { name: "Harbor" });
        await expect(icon(section)).toHaveAttribute("data-icon", "river");
        await expect(picker.getByRole("button", { name: /Local Pi/ })).toHaveCount(0);
        await capture(page, "reference-integration");
        await picker.getByRole("button", { name: /Harbor Deep/ }).click();
        await expect(picker.getByLabel("Gateway phrase")).toHaveCount(0);
        await picker.getByLabel("Region").selectOption("south");
        await picker.getByLabel("Effort").selectOption("high");
        await capture(page, "reference-options");
        await picker.getByRole("button", { name: "Apply", exact: true }).click();
        await expect(chip).toBeVisible();
        await expect(composer).toBeFocused();
        await page.keyboard.type(" with the usual one");
        await capture(page, "reference-inserted");
        // Editing opens a much shorter view, which still has room for the whole list.
        await chip.click();
        await expect(picker.getByLabel("Effort")).toHaveValue("high");
        await owner.click();
        await expect(option("Scripted")).toBeInViewport({ ratio: 1 });
        await capture(page, "reference-edit");
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await expect(picker).toHaveCount(0);

        // The draft survives a restart, and sending a reference by itself starts nothing.
        page = await restart();
        ({ composer, chip } = await open(page));
        await expect(chip).toBeVisible();
        await composer.press("Enter");
        await expect(page.getByText("Noted", { exact: true })).toBeVisible();
        const sent = page.locator('[data-slot="message-content"] [data-slot="model-reference"]');
        await expect(sent).toHaveText("Harbor · harbor-deep · high");
        expect(await work()).toEqual([]);

        // Copying the sent message keeps the whole reference; the agent launches it on request.
        // A synthetic event reads what would be copied without touching the system clipboard.
        const copied = await sent.evaluate((element) => {
          const message = element.closest('[data-slot="message-content"]')!;
          getSelection()!.selectAllChildren(message);
          const clipboardData = new DataTransfer();
          message.dispatchEvent(
            new ClipboardEvent("copy", { clipboardData, bubbles: true, cancelable: true }),
          );
          return clipboardData.getData("text/plain");
        });
        expect(copied).toMatch(/^Compare <cake-model>.*<\/cake-model> with the usual one\s*$/);
        await expect(sent).toHaveText("Harbor · harbor-deep · high");
        await composer.click();
        await page.keyboard.type("Start a session. ");
        await composer.evaluate((element, text) => {
          const clipboardData = new DataTransfer();
          clipboardData.setData("text/plain", text);
          element.dispatchEvent(
            new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
          );
        }, copied.trim());
        await expect(chip).toBeVisible();
        await composer.press("Enter");
        await expect(page.getByText("Started the session", { exact: true })).toBeVisible();
        await expect.poll(async () => (await work()).length).toBe(2);
        const [created, submitted] = await work();
        expect(created).toMatchObject({
          operation: "create",
          model: {
            provider: "fixture",
            modelId: "harbor-deep",
            options: { region: "south", effort: "high" },
          },
        });
        expect(submitted).toMatchObject({ operation: "submit", nativeRef: created!.nativeRef });
        await capture(page, "reference-sent");
        // The global list keeps delegated sessions folded under their project.
        await openProjectChat(page, "Project");
        await openSessionById(page, created!.nativeRef!.replace("harbor://", ""));
        await expect(page.getByText(/Harbor answer:[\s\S]*Chart the course/)).toBeVisible();
        await expect(
          page.locator('[data-slot="session-pane"]').getByTestId("integration-badge"),
        ).toHaveText("Harbor");
        await capture(page, "reference-session");
      },
      referenceReply,
      "catalog",
    );
  });
}
