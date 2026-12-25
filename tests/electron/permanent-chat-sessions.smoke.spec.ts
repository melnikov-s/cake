import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { emptyProjectTodos } from "../../src/contracts/projects/project-todos";
import { windowState } from "../fixtures/window-state";
import { installFakeClaude } from "../helpers/fakeClaude";
import {
  fixtureCakeCall,
  fixtureDefaultPreset,
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "./fixtures/fixture-model";
import { leaveRail, openProjectChat, openSettings } from "./fixtures/workspace-navigation";

const repository = resolve(import.meta.dirname, "../..");
const todoId = "00000000-0000-4000-8000-000000000011";
const todoTitle = "Write the release notes";
const attentionTitle = "Choose the release date";

/** What the local model does with each user message, by the text the message ends with. */
const script: Record<string, { file?: object; reply: string }> = {
  "When do we cut the release?": {
    file: { newTopic: "Release schedule" },
    reply: "On Friday, once the checks pass.",
  },
  "Draft the notes, please.": { file: { todoId }, reply: "I drafted three short paragraphs." },
  "Should we mention the beta?": { reply: "One sentence about it is enough." },
};
const visible = (content: unknown): string =>
  Array.isArray(content)
    ? content.map((item: { text?: string }) => item.text ?? "").join("")
    : String(content);

test("a permanent chat on ordinary sessions shows headings, Focus, its context, models and side chats", async ({}, info) => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), "cake-permanent-chat-"));
  const project = join(root, "project");
  const cakeHome = join(root, "cake");
  const userData = join(root, "user-data");
  const fake = installFakeClaude(root);
  const server = await startFixtureModelServer({
    assistant(body) {
      const { messages } = JSON.parse(body) as { messages: { role: string; content: unknown }[] };
      const text = visible(messages.findLast(({ role }) => role === "user")?.content);
      const [, step] = Object.entries(script).find(([message]) => text.endsWith(message)) ?? [];
      if (!step) return fixtureTextReply("Nothing was scripted for this.");
      return step.file && messages.at(-1)?.role === "user"
        ? fixtureCakeCall("file", { command: "memory.set-subject", input: step.file })
        : fixtureTextReply(step.reply);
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
      join(cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          ...fixtureDefaultPreset(),
          projects: [
            {
              path: project,
              name: "Release",
              addedAt: timestamp,
              lastOpenedAt: timestamp,
              todos: {
                ...emptyProjectTodos(),
                items: [
                  {
                    id: todoId,
                    title: todoTitle,
                    description: "",
                    status: "",
                    state: "open",
                    revision: 0,
                    associations: [],
                  },
                  {
                    id: "00000000-0000-4000-8000-000000000012",
                    title: attentionTitle,
                    description: "",
                    status: "",
                    state: "open",
                    revision: 0,
                    associations: [],
                    needsAttention: true,
                    attentionReason: "Friday or the Monday after",
                  },
                ],
              },
            },
          ],
        },
      }),
    );
    await writeFile(join(userData, "window-state.json"), windowState({ project, theme: "dark" }));
    const launch = () =>
      electron.launch({
        args: [repository],
        cwd: repository,
        env: {
          ...process.env,
          ...fake.env,
          CAKE_ELECTRON_SMOKE: "1",
          CAKE_HOME: cakeHome,
          CAKE_ELECTRON_USER_DATA: userData,
          PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
          PI_CODING_AGENT_SESSION_DIR: "",
        },
      });
    app = await launch();
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 900 });
    const capture = (name: string, target: Pick<Locator, "screenshot"> = page) =>
      target.screenshot({ path: info.outputPath(`${name}.png`), animations: "disabled" });

    await openSettings(page);
    await leaveRail(page);
    await page.getByRole("button", { name: /^Integrations\b/ }).click();
    const claude = page.getByRole("switch", { name: "Claude", exact: true });
    await claude.click();
    await expect(claude).toHaveAttribute("aria-checked", "true");
    await page.getByRole("button", { name: "Back to chat", exact: true }).click();

    await openProjectChat(page, "Release");
    const composer = page.getByRole("combobox", { name: "Message Project Chat" });
    const transcript = page.getByRole("region", { name: "Conversation" }).first();
    const send = async (text: string) => {
      await composer.fill(text);
      await composer.press("Enter");
    };

    const idle = () => expect(page.getByRole("button", { name: /^Stop/ })).toHaveCount(0);

    // Headings come from chat memory as the agent files each message.
    await send("When do we cut the release?");
    await expect(transcript.getByText("On Friday, once the checks pass.")).toBeVisible();
    await expect(transcript.getByRole("heading", { name: "Release schedule" })).toBeVisible();
    await send("Draft the notes, please.");
    await expect(transcript.getByText("I drafted three short paragraphs.")).toBeVisible();
    const focus = transcript.getByRole("button", { name: `Focus to-do: ${todoTitle}` });
    await expect(focus).toBeVisible();
    await expect(transcript.getByRole("button", { name: /close topic|reopen topic/i })).toHaveCount(
      0,
    );
    await idle();
    await capture("1-headings");

    await focus.click();
    await expect(page.getByText("I drafted three short paragraphs.").first()).toBeVisible();
    await expect(page.getByText("On Friday, once the checks pass.")).toHaveCount(0);
    await capture("2-focus");
    await page.getByRole("button", { name: "All messages", exact: true }).click();
    await expect(transcript.getByText("On Friday, once the checks pass.")).toBeVisible();

    // The meter and its inspector are a view.
    const meter = page.getByRole("button", { name: "Browse context", exact: true }).first();
    await expect(meter).toHaveAccessibleDescription(/Next message: Continues this context/);
    await meter.click();
    const context = page.getByRole("dialog", { name: "Context", exact: true });
    await expect(context.getByRole("row", { name: /^Next message Continues/ })).toBeVisible();
    await expect(context.getByRole("button", { name: /reset|compact/i })).toHaveCount(0);
    const source = (name: string) => context.getByRole("button", { name, exact: true });
    const sized = (name: string) =>
      expect(source(name)).toHaveAccessibleDescription(/^≈.* tokens?, \d+% of the context$/);
    const sizes = context.locator('[data-slot="context-size-notice"]');
    // Everything the model is given, with sizes, and the text behind each.
    await sized("System prompt");
    await sized("Tools");
    await sized("Messages");
    await expect(sizes).toContainText("4 characters per token");
    await capture("3-context");
    await source("Tools").click();
    await expect(source("cake")).toBeVisible();
    await source("Tools").click();
    await source("System prompt").click();
    await expect(context.getByText("You are the permanent Project Chat").first()).toBeVisible();
    await capture("3-context-text");
    await context.getByRole("button", { name: "Topics", exact: true }).click();
    await expect(context.getByRole("button", { name: /Release schedule/ })).toBeVisible();
    await capture("3-context-topics");
    await context.getByRole("button", { name: /Release schedule/ }).click();
    await expect(context.getByText("When do we cut the release?")).toBeVisible();
    await capture("4-context-topic");
    await context.getByRole("button", { name: "Close context", exact: true }).click();

    // A side chat continues this context, and its merge shows in the main chat at once.
    await send("/sidechat Should we mention the beta?");
    const side = page.getByRole("complementary", { name: "Side chat", exact: true });
    await expect(side.getByText("One sentence about it is enough.")).toBeVisible();
    await capture("5-side-chat");
    await side.getByRole("button", { name: "Merge into main chat" }).click();
    await expect(side).toHaveCount(0);
    await expect(transcript.getByText(/^Merged side chat/)).toBeVisible();
    await capture("6-side-chat-merged");

    // Another integration can be chosen here, and starts with the next message.
    const configuration = page.getByRole("button", { name: "Model configuration", exact: true });
    await configuration.click();
    const picker = page.getByRole("dialog", { name: "Model configuration", exact: true });
    await picker.getByRole("combobox", { name: "Integration" }).click();
    await picker.getByRole("option", { name: "Claude", exact: true }).click();
    await picker.getByRole("button", { name: /^Default \(recommended\)/ }).click();
    await capture("7-model-picker");
    const apply = picker.getByRole("button", { name: "Apply", exact: true });
    if (await apply.isVisible()) await apply.click();
    else await page.keyboard.press("Escape");
    await expect(configuration).toContainText("Claude Code");
    await expect(meter).toHaveAccessibleDescription(/Starts fresh: the model changed/);
    const asked = server.assistantRequests.length;
    await send("Is anything left to do?");
    await expect(transcript.getByText("Context compacted")).toBeVisible();
    await expect(transcript.getByText(/Echo:/).last()).toBeVisible();
    await expect(meter).not.toHaveAccessibleDescription(/the model changed/);
    expect(server.assistantRequests).toHaveLength(asked);
    await idle();
    await capture("8-on-claude");

    // The same view on Claude Code, without another message.
    const claudeTurns = () => fake.log().filter(({ event }) => event === "user").length;
    const turns = claudeTurns();
    await meter.click();
    await sized("Cake’s instructions");
    await sized("Skills");
    await sized("Messages");
    await expect(sizes).toBeVisible();
    await capture("9-claude-context");
    await source("Skills").click();
    await source("Cake’s instructions").click();
    await expect(context.getByText("You are the permanent Project Chat").first()).toBeVisible();
    await capture("9-claude-context-text");
    expect(claudeTurns()).toBe(turns);
    await context.getByRole("button", { name: "Close context", exact: true }).click();

    // Opening a to-do's attention shows what the user did, not the prompt that Claude gets.
    await page.getByRole("button", { name: /^Needs attention · 1 to-dos$/ }).click();
    await page
      .getByRole("button", { name: `Open attention: ${attentionTitle}`, exact: true })
      .click();
    const expectBadge = async (view: Locator) => {
      await expect(view.getByText("Both dates work. Which one do you want?")).toBeVisible();
      const badge = view.locator('[data-slot="task-discussion"]');
      await expect(badge).toHaveText(`You opened Needs attention · ${attentionTitle}`);
      await expect(badge).toBeInViewport();
      await expect(view.getByText("The user opened")).toHaveCount(0);
    };
    await expectBadge(transcript);
    await idle();
    await capture("10-opened-attention-dark");
    expect(JSON.stringify(fake.log())).toContain("The user opened this to-do's attention");
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((window) => !window.isFocused()),
      ),
    ).toBe(true);

    await app.close();
    await writeFile(join(userData, "window-state.json"), windowState({ project, theme: "light" }));
    app = await launch();
    const reopened = await app.firstWindow();
    await reopened.setViewportSize({ width: 1280, height: 900 });
    await openProjectChat(reopened, "Release");
    await expectBadge(reopened.getByRole("region", { name: "Conversation" }).first());
    await reopened.screenshot({
      path: info.outputPath("11-opened-attention-light.png"),
      animations: "disabled",
    });
  } finally {
    await app?.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
