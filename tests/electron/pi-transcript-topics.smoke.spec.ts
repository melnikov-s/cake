import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test, type Locator } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { windowState } from "../fixtures/window-state";
import {
  fixtureCakeCall,
  fixtureDefaultPreset,
  startFixtureModelServer,
  writeFixtureModels,
} from "./fixtures/fixture-model";
import { createSessionInProject, openSession, showSessions } from "./fixtures/workspace-navigation";
import { readStateDocument } from "../helpers/state-document";

const repository = resolve(import.meta.dirname, "../..");
const git = promisify(execFile);

const prompts = [
  "What is a solar eclipse?",
  "Switching subjects: how does sourdough rise?",
  "How long should I let it rise?",
];
const cakeChatTopics = [
  { prompt: "Why are rainbows curved?", title: "Rainbows" },
  { prompt: "How do seed banks store seeds?", title: "Seed banks" },
  { prompt: "Switching subjects: how do caves form?", title: "Cave formation" },
];
const titles = ["Solar eclipses", "Sourdough fermentation"];
const replies = [
  "The Moon passes between Earth and the Sun.",
  "Yeast releases carbon dioxide as it feeds.",
  "Let it rise until it is visibly airy.",
];

test("an ordinary managed Project Session saves subject changes without creating tasks; its Side Chat does too", async ({}, info) => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), "cake-pi-topics-"));
  const project = join(root, "project");
  const cakeHome = join(root, "cake");
  const userData = join(root, "user-data");
  const appState = join(cakeHome, "state", "application.json");
  const models = await startFixtureModelServer({
    assistant(body) {
      const { messages }: { messages: Array<{ role: string; content: unknown }> } =
        JSON.parse(body);
      if (messages.at(-1)?.role === "tool") return undefined;
      const user = JSON.stringify(messages.findLast(({ role }) => role === "user")?.content);
      const topic = cakeChatTopics.find(({ prompt }) => user.includes(prompt));
      return topic
        ? fixtureCakeCall("file-message", {
            command: "memory.set-subject",
            input: { newTopic: topic.title },
          })
        : undefined;
    },
  });
  const launch = () =>
    electron.launch({
      args: [repository],
      cwd: repository,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_HOME: cakeHome,
        CAKE_ELECTRON_USER_DATA: userData,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  let request = 0;
  const answer = async (surface: Locator, prompt: string, reply: string, title?: string) => {
    const count = ++request;
    await expect.poll(() => models.assistantRequests.length).toBe(count);
    const body = models.assistantRequests[count - 1]!;
    expect(body).toContain("## Transcript topics");
    // Read only the current user turn, not the protocol examples in the system prompt.
    const payload: { messages: Array<{ role: string; content: unknown }> } = JSON.parse(body);
    const user = JSON.stringify(
      payload.messages.findLast((message) => message.role === "user")?.content,
    );
    expect(user).toContain(prompt);
    const turnId = /cake-turn id=\\"([^\\]+)\\"/.exec(user)?.[1];
    expect(turnId).toMatch(/^[0-9a-f-]{36}$/);
    const decision = JSON.stringify({
      turnId,
      todoId: null,
      ...(title ? { newTopic: true, topicTitle: title } : {}),
    });
    models.write("<cake-to");
    models.write(`do>${decision}</cake-todo>${reply}`);
    await expect(surface.getByText(reply, { exact: true })).toBeVisible();
    await expect(surface).not.toContainText(/cake-turn|cake-todo|topicTitle/);
    models.release();
    await expect(surface.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
  };
  /** A permanent chat's agent files the message with a tool call, then answers. */
  const answerInCakeChat = async (surface: Locator, prompt: string, reply: string) => {
    request += 2;
    await expect.poll(() => models.assistantRequests.length).toBe(request);
    expect(models.assistantRequests.at(-1)).toContain(prompt);
    models.write(reply);
    await expect(surface.getByText(reply, { exact: true })).toBeVisible();
    models.release();
    await expect(surface.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
  };
  const todos = async () => {
    const data = (await readStateDocument(appState)).data;
    return {
      project: data.projects[0].todos?.items ?? [],
      global: data.cakeChatTodos?.items ?? [],
    };
  };
  const checkTopics = async (surface: Locator, labels = titles) => {
    const rail = surface.getByRole("navigation", { name: "Scroll Navigator" });
    await expect(rail).toHaveCount(0);
    for (const title of labels)
      await expect(surface.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await expect(surface.getByRole("button", { name: /Show in To-do:/ })).toHaveCount(0);
  };
  try {
    await Promise.all([
      mkdir(project),
      mkdir(userData),
      mkdir(join(cakeHome, "state"), { recursive: true }),
      writeFixtureModels(cakeHome, { baseUrl: models.baseUrl }),
    ]);
    await git("git", ["init", "-b", "main"], { cwd: project });
    await git(
      "git",
      [
        "-c",
        "user.name=Cake Test",
        "-c",
        "user.email=cake@example.test",
        "commit",
        "--allow-empty",
        "-m",
        "Fixture",
      ],
      { cwd: project },
    );
    const timestamp = new Date(0).toISOString();
    await writeFile(
      appState,
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          projects: [
            { path: project, name: "Topic fixture", addedAt: timestamp, lastOpenedAt: timestamp },
          ],
          ...fixtureDefaultPreset(),
        },
      }),
    );
    await writeFile(join(userData, "window-state.json"), windowState({ project, theme: "dark" }));
    app = await launch();
    let page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 1050 });
    await showSessions(page);
    await createSessionInProject(page, /Topic fixture/);
    const chat = () => page.locator('[data-slot="chat"]').last();
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    await page.getByRole("button", { name: "New worktree", exact: true }).click();
    let afterLaunch: Awaited<ReturnType<typeof todos>> | undefined;
    for (const [index, prompt] of prompts.entries()) {
      await composer.fill(prompt);
      await composer.press("Enter");
      await answer(chat(), prompt, replies[index]!, titles[index]);
      await checkTopics(chat(), titles.slice(0, index === 0 ? 1 : 2));
      if (index === 0) {
        // The existing Session launch creates its own bookkeeping to-do. Topic
        // detection must neither link these headers to it nor create another item.
        await expect.poll(async () => (await todos()).project.length).toBe(1);
        afterLaunch = await todos();
        expect(afterLaunch.global).toEqual([]);
      } else expect(await todos()).toEqual(afterLaunch);
    }
    await expect(page.getByRole("button", { name: "Merge", exact: true })).toBeVisible();
    const worktrees = JSON.parse(await readFile(join(cakeHome, "state", "worktrees.json"), "utf8"));
    expect(worktrees.records).toHaveLength(1);
    expect(worktrees.records[0].worktreePath).not.toBe(project);
    const sessions = join(cakeHome, "pi", "sessions");
    const files = (await readdir(sessions, { recursive: true })).filter((file) =>
      file.endsWith(".jsonl"),
    );
    expect(files).toHaveLength(1);
    const raw = await readFile(join(sessions, files[0]!), "utf8");
    const entries = raw
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(entries[0].cwd).toBe(worktrees.records[0].worktreePath);
    expect(
      entries
        .filter((entry) => entry.type === "message" && entry.message.role === "user")
        .map((entry) => entry.message.content[0].text),
    ).toEqual(prompts);
    expect(
      entries
        .filter((entry) => entry.customType === "cake.transcript-topic/v1")
        .map((entry) => entry.data.title),
    ).toEqual([...titles, null]);
    expect(raw).not.toMatch(/cake-turn|cake-todo/);
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 1050 });
    await openSession(page, prompts[0]!);
    await checkTopics(chat());
    for (const [index, title] of titles.entries()) {
      const heading = chat().getByRole("heading", { name: title, exact: true });
      await heading.scrollIntoViewIfNeeded();
      await expect(heading).toBeInViewport();
      await chat().screenshot({
        path: info.outputPath(
          index === 0 ? "managed-project-first-topic.png" : "managed-project-topics.png",
        ),
        animations: "disabled",
      });
    }

    const sidePrompts = ["How do tides work?", "Switching subjects: why do leaves change color?"];
    const sideTitles = ["Ocean tides", "Autumn leaf colors"];
    await page
      .getByRole("combobox", { name: "Message", exact: true })
      .fill(`/sidechat ${sidePrompts[0]}`);
    await page.getByRole("combobox", { name: "Message", exact: true }).press("Enter");
    const side = page.getByRole("complementary", { name: "Side chat" });
    await answer(side, sidePrompts[0]!, "The Moon's gravity draws the oceans.", sideTitles[0]);
    const sideComposer = side.getByRole("combobox", { name: "Reply to side chat" });
    await sideComposer.fill(sidePrompts[1]!);
    await sideComposer.press("Enter");
    await answer(
      side,
      sidePrompts[1]!,
      "Chlorophyll breaks down and exposes other pigments.",
      sideTitles[1],
    );
    await checkTopics(side, sideTitles);
    await side.screenshot({
      path: info.outputPath("project-side-chat-topics.png"),
      animations: "disabled",
    });
    expect(await todos()).toEqual(afterLaunch);
    await side.getByRole("button", { name: "Close side chat", exact: true }).click();

    // Global Cake Chat and its side chats keep their topics in chat memory instead.
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    await page.mouse.move(360, 100);
    const globalComposer = page.getByRole("combobox", { name: "Message Cake Chat", exact: true });
    await globalComposer.fill("Why are rainbows curved?");
    await globalComposer.press("Enter");
    await answerInCakeChat(chat(), "Why are rainbows curved?", "A rainbow is part of a circle.");
    await checkTopics(chat(), ["Rainbows"]);
    await globalComposer.fill("/sidechat How do seed banks store seeds?");
    await globalComposer.press("Enter");
    await answerInCakeChat(
      side,
      "How do seed banks store seeds?",
      "Seeds are dried and kept cold.",
    );
    await side
      .getByRole("combobox", { name: "Reply to side chat" })
      .fill("Switching subjects: how do caves form?");
    await side.getByRole("combobox", { name: "Reply to side chat" }).press("Enter");
    await answerInCakeChat(
      side,
      "Switching subjects: how do caves form?",
      "Water dissolves soluble rock.",
    );
    // The fork owns its two new topics. The inherited opener is not quoted as a third one.
    await checkTopics(side, ["Seed banks", "Cave formation"]);
    await expect(side.getByRole("heading", { name: "Why are rainbows curved?" })).toHaveCount(0);
    await side.screenshot({
      path: info.outputPath("global-side-chat-topics.png"),
      animations: "disabled",
    });
    expect(await todos()).toEqual(afterLaunch);
    expect(models.assistantRequests).toHaveLength(11);
  } catch (error) {
    await info.attach("fixture-requests", {
      body: JSON.stringify({ calls: models.assistantRequests.length, events: models.events }),
      contentType: "application/json",
    });
    await info.attach("desktop-log", {
      body: (await readFile(join(cakeHome, "logs", "desktop.log"), "utf8").catch(() => "")).slice(
        -20_000,
      ),
      contentType: "text/plain",
    });
    throw error;
  } finally {
    await app?.close();
    await models.close();
    await rm(root, { recursive: true, force: true });
  }
});
