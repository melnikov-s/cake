import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { shortId } from "../../src/contracts/project-sessions/session-reference";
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
const A = "00000000-0000-4000-8000-000000000011";
const B = "00000000-0000-4000-8000-000000000012";
const C = "00000000-0000-4000-8000-000000000013";
const recommendation = "Review the selected task's recommendation";
/** What the user sends, and where the agent moves it. Without a move it stays where it is. */
const turns = [
  { text: "Investigate startup", move: { todoId: A }, todo: "Startup investigation" },
  { text: "Which part of it is slowest?", todo: "Startup investigation" },
  { text: "Different topic without a to-do", move: { newTopic: "Named topic 1" } },
  { text: "Switch to navigation", move: { todoId: B }, todo: "Navigation improvements" },
  { text: "A question with no task", move: { newTopic: "Named topic 2" } },
  { text: "Return to startup", move: { todoId: A }, todo: "Startup investigation" },
];
const deliberateReturn = "New topic: back to startup instead";

test("Project Chat preserves explicit attention context without overriding normal task transitions", async ({}, testInfo) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), "cake-task-attribution-"));
  const project = join(root, "project");
  const cakeHome = join(root, "cake");
  const agentDir = join(cakeHome, "pi");
  const userData = join(root, "user-data");
  /** The message each request answers, without the tool results that follow it. */
  const requests: string[] = [];
  const server = await startFixtureModelServer({
    assistant(body) {
      const { messages }: { messages: Array<{ role: string; content: unknown }> } =
        JSON.parse(body);
      const text = JSON.stringify(messages.findLast(({ role }) => role === "user")?.content);
      requests.push(text);
      if (messages.at(-1)?.role === "tool") return undefined; // Held, to look before the answer.
      const move = text.includes(deliberateReturn)
        ? { todoId: A }
        : turns.find((turn) => text.includes(turn.text))?.move;
      if (move)
        return fixtureCakeCall(`subject-${requests.length}`, {
          command: "memory.set-subject",
          input: move,
        });
      return text.includes("The user opened this to-do's attention")
        ? fixtureTextReply(recommendation)
        : undefined;
    },
  });
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await Promise.all([
      mkdir(project),
      mkdir(agentDir, { recursive: true }),
      mkdir(join(cakeHome, "state"), { recursive: true }),
      mkdir(userData),
      mkdir(join(repository, ".visual-captures"), { recursive: true }),
    ]);
    await writeFixtureModels(cakeHome, { baseUrl: server.baseUrl });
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
              name: "Attribution regression",
              addedAt: timestamp,
              lastOpenedAt: timestamp,
              todos: {
                ...emptyProjectTodos(),
                items: [A, B, C].map((id, index) => ({
                  id,
                  title: ["Startup investigation", "Navigation improvements", "Renderer review"][
                    index
                  ],
                  ...(index > 0
                    ? { needsAttention: true, attentionReason: "Review the recommendation" }
                    : null),
                  description: "Attribution regression",
                  status: "",
                  state: "open",
                  revision: 0,
                  associations: [],
                })),
              },
            },
          ],
        },
      }),
    );
    await writeFile(join(userData, "window-state.json"), windowState({ project, theme: "dark" }));
    app = await electron.launch({
      args: [repository],
      cwd: repository,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_HOME: cakeHome,
        CAKE_ELECTRON_USER_DATA: userData,
        PI_CODING_AGENT_DIR: agentDir,
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1600, height: 1100 });
    await page
      .getByRole("button", { name: "Open Project Chat for Attribution regression", exact: true })
      .click();
    const composer = page.getByRole("combobox", { name: "Message Project Chat", exact: true });
    const transcript = page.locator('[data-slot="content-transition-live"] .transcript').last();
    const row = (text: string) =>
      transcript
        .getByText(text, { exact: true })
        .locator('xpath=ancestor::*[@data-slot="transcript-item"]');
    const expectTask = async (text: string, title: string) => {
      try {
        await expect(row(text)).toHaveAttribute("data-task-todo-id", /.+/);
      } catch (error) {
        await page.screenshot({
          path: join(repository, ".visual-captures", "task-context-failure.png"),
        });
        await test.info().attach("transcript-at-failure", {
          body: await transcript.innerText(),
          contentType: "text/plain",
        });
        throw error;
      }
      const index = Number(await row(text).getAttribute("data-transcript-item-index"));
      // Headings are separate virtual rows; use the preceding section, not a
      // nonexistent heading button inside every message's rail.
      await expect
        .poll(() =>
          transcript.locator('[data-slot="task-section-header"]').evaluateAll((headers, index) => {
            const heading = headers
              .filter(
                (header) => Number(header.getAttribute("data-transcript-item-index")) <= index,
              )
              .at(-1);
            return heading
              ?.querySelector('[aria-label^="Focus to-do:"]')
              ?.getAttribute("aria-label");
          }, index),
        )
        .toBe(`Focus to-do: ${title}`);
    };
    const openAttention = async (title: string) => {
      const section = page.getByRole("button", { name: /^Needs attention, \d+ to-dos$/ });
      // A single item opens from the strip, without a list.
      if ((await section.count()) && (await section.getAttribute("aria-expanded")) === "false")
        await section.click();
      await page.getByRole("button", { name: `Open attention: ${title}`, exact: true }).click();
    };
    /** Streams the held answer, and checks its section before and after it is complete. */
    const answer = async (question: string, text: string, todo?: string) => {
      await expect.poll(() => requests.at(-1)).toContain(question);
      const verify = async () => {
        for (const message of [question, text])
          if (todo) await expectTask(message, todo);
          else await expect(row(message)).not.toHaveAttribute("data-task-todo-id");
      };
      await expect(async () => server.write(text)).toPass();
      await expect(transcript.getByText(text, { exact: true })).toBeVisible();
      await verify();
      server.release();
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
      await verify();
    };
    for (const [index, { text, todo }] of turns.entries()) {
      await composer.fill(text);
      await composer.press("Enter");
      await answer(text, `Answer ${index + 1}`, todo);
      await expect(transcript).not.toContainText("cake-subject");
      if (index === 0 || index === 2 || index === turns.length - 1) {
        await page.waitForFunction(() => document.fonts.status === "loaded");
        await page.mouse.move(1, 1);
        await page.screenshot({
          animations: "disabled",
          path: join(
            repository,
            ".visual-captures",
            index === 0
              ? "task-attribution-first.png"
              : index === 2
                ? "task-attribution-topic.png"
                : "task-attribution-return.png",
          ),
        });
      }
    }
    for (const title of ["Named topic 1", "Named topic 2"])
      await expect(
        page.getByRole("navigation", { name: "Scroll Navigator" }).getByLabel(`Topic: ${title}`),
      ).toHaveCount(1);
    // Opening B's attention moves the chat there, and its follow-ups stay without the agent.
    await composer.fill("Keep this draft while reviewing");
    const endGap = () =>
      transcript.evaluate(
        (element) => element.scrollHeight - element.clientHeight - element.scrollTop,
      );
    const bounds = await transcript.boundingBox();
    if (!bounds) throw new Error("Missing Project Chat transcript");
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 3);
    await page.mouse.wheel(0, -3000);
    await expect.poll(endGap).toBeGreaterThan(300);
    await openAttention("Navigation improvements");
    const discussion = transcript.getByText(recommendation, { exact: true });
    await expect(discussion).toBeInViewport();
    await expect.poll(endGap).toBeLessThanOrEqual(2);
    await expectTask(recommendation, "Navigation improvements");
    await expect(transcript.locator('[data-slot="task-discussion"]')).toHaveText(
      "You opened Needs attention: Navigation improvements",
    );
    await expect(composer).toHaveValue("Keep this draft while reviewing");
    await expect(
      page.getByRole("button", { name: "Open attention: Navigation improvements" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Open attention: Renderer review" }),
    ).toBeVisible();
    const saved = JSON.parse(await readFile(join(cakeHome, "state", "application.json"), "utf8"));
    expect(
      saved.data.projects[0].todos.items.find((todo: { id: string }) => todo.id === B),
    ).toMatchObject({ state: "open", needsAttention: false });
    await page.screenshot({ path: testInfo.outputPath("needs-attention-discussion.png") });
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
    for (const [index, question] of [
      "Use that navigation recommendation",
      "Check that detail too",
    ].entries()) {
      await composer.fill(question);
      await composer.press("Enter");
      await answer(question, `Navigation follow-up ${index + 1}`, "Navigation improvements");
      expect(requests.at(-1)).toContain(`Current subject: to-do ${shortId(B)}`);
    }
    await page.mouse.move(1, 1);
    await page.screenshot({
      animations: "disabled",
      path: join(repository, ".visual-captures", "task-context-attention-followups.png"),
    });
    await openAttention("Renderer review");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
    await composer.fill("Proceed with the renderer review");
    await composer.press("Enter");
    await answer("Proceed with the renderer review", "Renderer follow-up", "Renderer review");
    expect(requests.at(-1)).toContain(`Current subject: to-do ${shortId(C)}`);
    await page.screenshot({
      animations: "disabled",
      path: join(repository, ".visual-captures", "task-context-explicit-switch.png"),
    });
    await composer.fill(deliberateReturn);
    await composer.press("Enter");
    await answer(deliberateReturn, "Deliberate startup return", "Startup investigation");
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((window) => !window.isVisible()),
      ),
    ).toBe(true);
  } finally {
    await app?.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
