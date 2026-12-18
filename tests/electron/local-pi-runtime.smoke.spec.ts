import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";

import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { expect, test, type ElectronApplication } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";

import { windowState } from "../fixtures/window-state";
import {
  fixtureCakeCall,
  fixtureDefaultPreset,
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "./fixtures/fixture-model";
import { createSessionInProject, openSessionById } from "./fixtures/workspace-navigation";
import { installLocalModelHttpGuard } from "./main-harness";

const repository = resolve(import.meta.dirname, "../..");
const toolPrompt = "Read this project's settings, then confirm the result.";
const answer = "Local Pi confirmed the original project settings.";
const toolCallId = "project-settings-read";

type TextContent = string | { type: string; text?: string }[];
const plainText = (content: TextContent | undefined) =>
  typeof content === "string" ? content : content?.map((part) => part.text ?? "").join("");

type ProviderRequest = {
  messages: { role: string; tool_call_id?: string; content: TextContent }[];
  tools: { function: { name: string } }[];
};
type NativeEntry = {
  type: string;
  id: string;
  parentId?: string;
  customType?: string;
  data?: { turnId?: string; outcome?: string };
  message?: {
    role: string;
    content: TextContent;
    stopReason?: string;
    errorMessage?: string;
  };
};
const textOf = (entry: NativeEntry) => plainText(entry.message?.content);
const receipts = (entries: NativeEntry[], type: string) =>
  entries.filter((entry) => entry.type === "custom" && entry.customType === type);
const messages = (entries: NativeEntry[], role: string) =>
  entries.filter((entry) => entry.message?.role === role);

test("Local Pi streams a scoped Cake tool turn and reopens the same native entries without replay", async () => {
  test.setTimeout(90_000);
  const root = await realpath(await mkdtemp(join(tmpdir(), "cake-local-pi-runtime-")));
  const model = await startFixtureModelServer({
    assistant: (_body, step) =>
      step === 0
        ? fixtureCakeCall(toolCallId, { command: "project.settings.get", input: {} })
        : step === 2
          ? fixtureTextReply("Recovered after authentication.")
          : undefined,
  });
  let app: ElectronApplication | undefined;
  const close = async () => {
    await app?.close();
    app = undefined;
  };
  try {
    const userData = join(root, "electron");
    const cakeHome = join(root, "cake");
    const project = join(root, "project");
    // Don't inherit the harness agent directory, provider credentials, Git
    // overrides, or other Cake launch flags.
    const env = {
      PATH: process.env.PATH ?? "",
      HOME: root,
      USERPROFILE: root,
      TMPDIR: root,
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_CACHE_HOME: join(root, "cache"),
      GIT_CONFIG_NOSYSTEM: "1",
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_ELECTRON_USER_DATA: userData,
      CAKE_HOME: cakeHome,
      PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
    };
    const sessions = join(cakeHome, "pi", "sessions");
    await Promise.all([
      mkdir(userData),
      mkdir(project),
      mkdir(join(cakeHome, "state"), { recursive: true }),
      mkdir(sessions, { recursive: true }),
      mkdir(join(cakeHome, "pi", "resolved-sessions"), { recursive: true }),
    ]);
    execFileSync("git", ["init", "--quiet"], { cwd: project, env });
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Cake Pilot",
        "-c",
        "user.email=pilot@localhost",
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        "Isolated pilot checkout",
      ],
      { cwd: project, env },
    );
    await writeFile(join(userData, "window-state.json"), windowState({ project, theme: "system" }));
    await writeFile(
      join(cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          projects: [
            {
              path: project,
              name: "Pilot Project",
              addedAt: new Date(0).toISOString(),
              lastOpenedAt: new Date(0).toISOString(),
            },
          ],
          ...fixtureDefaultPreset(),
        },
      }),
    );
    await writeFixtureModels(cakeHome, { baseUrl: model.baseUrl });

    const launch = async () => {
      const next = await electron.launch({ args: [repository], cwd: project, env });
      app = next;
      await installLocalModelHttpGuard(app, model.origin);
      return next.firstWindow();
    };
    let page = await launch();
    await createSessionInProject(page, /^Pilot Project/);
    const pane = () => page.locator('[data-slot="session-pane"]');
    const sessionId = async () => {
      await expect(pane()).toHaveAttribute("data-session-id", /^[a-f0-9-]{36}$/);
      return (await pane().getAttribute("data-session-id"))!;
    };
    const journalFiles = async () =>
      (await readdir(sessions, { recursive: true })).filter((name) => name.endsWith(".jsonl"));
    const readJournal = async () => {
      const id = await sessionId();
      const files = await journalFiles();
      expect(files).toHaveLength(1);
      const journal = files.find((name) => name.endsWith(`_${id}.jsonl`));
      if (!journal) throw new Error(`Missing native journal for ${id}`);
      const file = join(sessions, journal);
      const bytes = await readFile(file, "utf8");
      const entries: NativeEntry[] = bytes
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(entries[0]).toMatchObject({ type: "session", id: await sessionId(), cwd: project });
      return { file, bytes, entries };
    };

    const request = (index: number): ProviderRequest => JSON.parse(model.assistantRequests[index]!);
    const recovery = async (id: string) => {
      const dir = join(cakeHome, "state", "recovery-intents");
      for (const name of await readdir(dir)) {
        if (!name.endsWith(".json")) continue;
        const path = join(dir, name);
        const bytes = await readFile(path, "utf8");
        const { data } = JSON.parse(bytes);
        if (data.sessionId === id)
          return { path, bytes, state: data.state, inputs: data.inputs, issue: data.issue };
      }
    };
    await page.getByRole("combobox", { name: "Message", exact: true }).fill(toolPrompt);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => model.assistantRequests.length).toBe(2);
    const prefix = "Local Pi confirmed";
    model.write(prefix);
    await expect(pane().getByText(prefix, { exact: true })).toBeVisible();
    const id = await sessionId();
    const active = await recovery(id);
    if (!active) throw new Error("Missing active recovery intent");
    expect(active).toMatchObject({ state: "active", inputs: [{ text: toolPrompt }] });
    model.write(answer.slice(prefix.length));
    model.release();
    await expect.poll(async () => (await recovery(id))?.state).toBe("complete");
    const original = await readJournal();
    const { entries } = original;
    expect(messages(entries, "user")).toHaveLength(1);
    expect(messages(entries, "toolResult")).toMatchObject([
      { message: { toolCallId, toolName: "cake", isError: false } },
    ]);
    const finals = messages(entries, "assistant").filter((entry) => textOf(entry) === answer);
    expect(finals).toHaveLength(1);
    expect(finals[0]?.message?.stopReason).toBe("stop");
    expect(receipts(entries, "cake.recovery-input")).toMatchObject([
      { data: { turnId: active.inputs[0].turnId } },
    ]);
    const exactResponse = () => pane().locator(`[data-part-id^="entry-${finals[0]!.id}-text-"]`);
    await expect(exactResponse()).toHaveText(answer);
    expect(model.assistantRequests).toHaveLength(2);
    const first = request(0);
    expect(first.tools.map((tool) => tool.function.name)).toContain("cake");
    expect(first.tools.map((tool) => tool.function.name)).not.toContain("cake_session");
    expect(first.messages.filter((message) => message.role === "user")).toHaveLength(1);
    const received = request(1).messages.filter((message) => message.role === "tool");
    expect(received).toHaveLength(1);
    expect(received[0]?.tool_call_id).toBe(toolCallId);
    expect(JSON.parse(plainText(received[0]?.content) ?? "")).toMatchObject({
      ok: true,
      command: "project.settings.get",
      scope: "project",
      projectPath: project,
    });
    await close();
    // Simulate a crash after Pi persisted the final answer but before
    // Cake cleared its already-admitted intent. Never edit the journal.
    await writeFile(active.path, active.bytes);
    page = await launch();
    await expect.poll(async () => (await recovery(id))?.state).toBe("complete");
    await openSessionById(page, id);
    await expect(exactResponse()).toHaveText(answer);
    await expect(pane().getByText(answer, { exact: true })).toHaveCount(1);
    const reopened = await readJournal();
    expect(reopened.file).toBe(original.file);
    expect(reopened.bytes).toBe(original.bytes);

    await close();
    expect(model.assistantRequests).toHaveLength(2);

    // The only copy of the next input is its durable intent. Start without
    // credentials, then reopen with the isolated fixture credential restored.
    const pending = JSON.parse(active.bytes);
    const input = {
      ...pending.data.inputs[0],
      turnId: crypto.randomUUID(),
      text: "Recover my saved request once.",
    };
    pending.data.inputs = [input];
    await writeFile(active.path, JSON.stringify(pending));
    const modelsFile = join(cakeHome, "pi", "models.json");
    const models = JSON.parse(await readFile(modelsFile, "utf8"));
    delete models.providers.fixture.apiKey;
    await writeFile(modelsFile, JSON.stringify(models));
    page = await launch();
    await expect
      .poll(async () => (await recovery(id))?.issue)
      .toMatch(/No API key found for fixture/);
    expect(await recovery(id)).toMatchObject({ state: "blocked", inputs: [input] });
    await openSessionById(page, id);
    await expect(exactResponse()).toHaveText(answer);
    await close();
    expect(model.assistantRequests).toHaveLength(2);
    expect(await readFile(original.file, "utf8")).toBe(original.bytes);
    await writeFixtureModels(cakeHome, { baseUrl: model.baseUrl });
    page = await launch();
    await expect.poll(async () => (await recovery(id))?.state).toBe("complete");
    await openSessionById(page, id);
    await expect(
      pane().getByText("Recovered after authentication.", { exact: true }),
    ).toBeVisible();
    expect((await recovery(id))?.inputs).toEqual([]);
    const restored = await readJournal();
    expect(
      messages(restored.entries, "user").filter((entry) => textOf(entry)?.includes(input.text)),
    ).toHaveLength(1);
    expect(
      receipts(restored.entries, "cake.recovery-input").filter(
        (entry) => entry.data?.turnId === input.turnId,
      ),
    ).toHaveLength(1);
    expect(
      request(2).messages.filter(
        (message) => message.role === "user" && plainText(message.content)?.includes(input.text),
      ),
    ).toHaveLength(1);
    await close();
    expect(model.assistantRequests).toHaveLength(3);
  } finally {
    try {
      await close();
    } finally {
      await model.close();
      await rm(root, { recursive: true, force: true });
    }
  }
});
