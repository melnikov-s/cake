import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { emptyProjectTodos } from "../../src/contracts/projects/project-todos";
import { windowState } from "../fixtures/window-state";
import {
  fixtureCakeCall,
  fixtureDefaultPreset,
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "./fixtures/fixture-model";

const repository = resolve(import.meta.dirname, "../..");
const existingId = "00000000-0000-4000-8000-000000000011";
const existingTitle = "Track navigation shortcuts";
const newTitle = "Restore Workspace focus";

test("a live Project Chat agent can create and link to-dos from Topics", async ({}, info) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), "cake-topic-promotion-"));
  const project = join(root, "project");
  const cakeHome = join(root, "cake");
  const userData = join(root, "user-data");
  const applicationFile = join(cakeHome, "state", "application.json");
  const requests: string[] = [];
  const server = await startFixtureModelServer({
    assistant(body) {
      if (body.includes("You summarize part of a Cake chat's history"))
        return fixtureTextReply("talk: Release notes, focus restoration and shortcut discovery.");
      const index = requests.push(body) - 1;
      const id = [...body.matchAll(/cake-turn id=\\"([^\\]+)\\"/g)].at(-1)?.[1];
      if (!id) return fixtureTextReply("No human turn ID in request");
      const prefix = (topicTitle?: string) =>
        `<cake-todo>${JSON.stringify({
          turnId: id,
          todoId: null,
          ...(topicTitle ? { newTopic: true, topicTitle } : null),
        })}</cake-todo>`;
      switch (index) {
        case 0:
          return fixtureTextReply(prefix("Release notes") + "Publish on Friday.");
        case 1:
          return fixtureTextReply(
            prefix("Workspace focus") + "Escape should return focus to the toggle.",
          );
        case 2:
          return fixtureCakeCall("create-promotion", {
            command: "todos.promote-topic",
            input: { turnId: id, target: { title: newTitle } },
          });
        case 3:
          return undefined; // Hold the next round to prove publication before the answer.
        case 4:
          return fixtureTextReply(prefix("Shortcut discussion") + "Mention Escape in the tooltip.");
        case 5:
          return fixtureCakeCall("link-promotion", {
            command: "todos.promote-topic",
            input: { turnId: id, target: { todoId: existingId } },
          });
        case 6:
          return undefined;
        default:
          return fixtureTextReply(prefix() + "Unexpected extra round.");
      }
    },
  });
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await Promise.all([
      mkdir(project),
      mkdir(join(cakeHome, "state"), { recursive: true }),
      mkdir(userData),
      writeFixtureModels(cakeHome, { baseUrl: server.baseUrl }),
    ]);
    const timestamp = new Date(0).toISOString();
    await writeFile(
      applicationFile,
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          ...fixtureDefaultPreset(),
          cakeChatPreferences: {
            instructions: "",
            memoryViewBytes: 40_000,
            summarizationModel: { source: "inherit" },
          },
          projects: [
            {
              path: project,
              name: "Topic promotion",
              addedAt: timestamp,
              lastOpenedAt: timestamp,
              todos: {
                ...emptyProjectTodos(),
                items: [
                  {
                    id: existingId,
                    title: existingTitle,
                    description: "Track existing shortcut work",
                    status: "",
                    state: "open",
                    revision: 0,
                    associations: [],
                  },
                ],
              },
            },
          ],
        },
      }),
    );
    await writeFile(join(userData, "window-state.json"), windowState({ project, theme: "dark" }));
    const open = async () => {
      app = await electron.launch({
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
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1280, height: 900 });
      await page
        .getByRole("button", { name: "Open Project Chat for Topic promotion" })
        .evaluate((button: HTMLButtonElement) => button.click());
      const chat = page.locator('[data-slot="chat"]').last();
      const composer = chat.getByRole("combobox", { name: "Message Project Chat" });
      await expect(composer).toBeVisible();
      const send = async (text: string) => {
        await composer.fill(text);
        await composer.press("Enter");
      };
      return {
        chat,
        send,
        transcript: chat.getByRole("region", { name: "Conversation" }),
        navigator: chat.getByRole("navigation", {
          name: /^(?:Transcript timeline|Scroll Navigator)$/i,
        }),
      };
    };
    const chat = await open();
    await chat.send("When should the release notes go out?");
    await expect(chat.transcript.getByText("Publish on Friday.")).toBeVisible();
    await chat.send("Where should Escape return focus?");
    await expect(
      chat.transcript.getByText("Escape should return focus to the toggle."),
    ).toBeVisible();
    await expect(
      chat.navigator.getByRole("button", { name: "Topic: Workspace focus" }),
    ).toHaveCount(1);
    await chat.send("Let's implement the focus change.");
    await expect.poll(() => requests.length).toBe(4);
    expect(requests[2]).toContain("todos.promote-topic");
    expect(requests[3]).toContain('\\"turns\\": 2');
    await expect(chat.navigator.getByRole("button", { name: `To-do: ${newTitle}` })).toHaveCount(1);
    await expect(
      chat.transcript.getByRole("button", { name: `Show in To-do: ${newTitle}` }),
    ).toBeVisible();
    await expect(chat.navigator.getByRole("button", { name: "Topic: Release notes" })).toHaveCount(
      1,
    );
    await expect(
      chat.navigator.getByRole("button", { name: "Topic: Workspace focus" }),
    ).toHaveCount(0);
    await chat.chat.screenshot({
      path: info.outputPath("promotion-before-agent-reply.png"),
      animations: "disabled",
    });
    server.write("Focus work tracked.");
    server.release();
    await expect(chat.transcript.getByText("Focus work tracked.")).toBeVisible();
    await chat.send("How do people discover Escape?");
    await expect(chat.transcript.getByText("Mention Escape in the tooltip.")).toBeVisible();
    await expect(
      chat.navigator.getByRole("button", { name: "Topic: Shortcut discussion" }),
    ).toHaveCount(1);
    await chat.send("Add the tooltip to our existing shortcut work.");
    await expect.poll(() => requests.length).toBe(7);
    expect(requests[6]).toContain('\\"turns\\": 2');
    await expect(
      chat.navigator.getByRole("button", { name: `To-do: ${existingTitle}` }),
    ).toHaveCount(1);
    await expect(
      chat.transcript.getByRole("button", { name: `Show in To-do: ${existingTitle}` }),
    ).toBeVisible();
    server.write("Tooltip work linked.");
    server.release();
    await expect(chat.transcript.getByText("Tooltip work linked.")).toBeVisible();
    await expect(chat.transcript).not.toContainText("cake-todo");
    await app!.close();
    app = undefined;
    const reopened = await open();
    for (const [title, original, reply] of [
      [newTitle, "Where should Escape return focus?", "Escape should return focus to the toggle."],
      [existingTitle, "How do people discover Escape?", "Mention Escape in the tooltip."],
    ]) {
      await reopened.navigator.getByRole("button", { name: `To-do: ${title}` }).click();
      await expect(
        reopened.transcript.getByRole("button", { name: `Show in To-do: ${title}` }),
      ).toBeVisible();
      await expect(reopened.transcript.getByText(original!, { exact: true })).toBeVisible();
      await expect(reopened.transcript.getByText(reply!, { exact: true })).toBeVisible();
    }
    await reopened.chat.screenshot({
      path: info.outputPath("promoted-topics-after-restart.png"),
      animations: "disabled",
    });
    const saved = await readFile(applicationFile, "utf8");
    const state = JSON.parse(saved);
    expect(state.data.projects[0].todos.items.map((item: { title: string }) => item.title)).toEqual(
      [existingTitle, newTitle],
    );
    expect(requests).toHaveLength(7);
  } finally {
    await app?.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
