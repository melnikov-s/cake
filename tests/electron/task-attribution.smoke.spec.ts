import { createServer, type ServerResponse } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { emptyProjectTodos } from "../../src/contracts/projects/project-todos";
import { windowState } from "../fixtures/window-state";

const repository = resolve(import.meta.dirname, "../..");
const A = "00000000-0000-4000-8000-000000000011";
const B = "00000000-0000-4000-8000-000000000012";
const C = "00000000-0000-4000-8000-000000000013";
const chunk = (content: string, finish_reason: string | null = null) =>
  `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta: { content }, finish_reason }] })}\n\n`;

test("Project Chat preserves explicit attention context without overriding normal task transitions", async ({}, testInfo) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), "cake-task-attribution-"));
  const project = join(root, "project");
  const cakeHome = join(root, "cake");
  const agentDir = join(cakeHome, "pi");
  const userData = join(root, "user-data");
  const requests: Array<{ response: ServerResponse; turnId: string; text: string }> = [];
  const named: string[] = [];
  const server = createServer(async (request, response) => {
    // SAFETY: this isolated fixture accepts only OpenAI requests from Cake's test provider.
    const body = JSON.parse(Buffer.concat(await request.toArray()).toString()) as {
      messages: Array<{ role: string; content: string | Array<{ text?: string }> | null }>;
    };
    // Cake's topic directory update can follow the human's message.
    const text =
      body.messages
        .filter((message) => message.role === "user")
        .map(({ content }) =>
          typeof content === "string"
            ? content
            : (content?.map((part) => part.text).join("\n") ?? ""),
        )
        .findLast((content) => !content.startsWith("<project-topic-recall>")) ?? "";
    const turnId = [...text.matchAll(/cake-turn id="([^"]+)"/g)].at(-1)?.[1];
    if (JSON.stringify(body).includes("which subject this chat message belongs to")) {
      // The small naming call, made only for the two messages below without a usable label.
      const [, message] = /"message":"([^"]*)"/.exec(text) ?? [];
      named.push(message ?? "");
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        chunk(JSON.stringify({ subjectId: null, title: `Named topic ${named.length}` })) +
          chunk("", "stop") +
          "data: [DONE]\n\n",
      );
      return;
    }
    if (!turnId) {
      // The attention click is automatic and already identifies its existing task.
      expect(text).toContain("The user opened this to-do's attention");
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        chunk("Review the selected task's recommendation") +
          chunk("", "stop") +
          "data: [DONE]\\n\\n",
      );
      return;
    }
    expect(JSON.stringify(body)).toContain("## Label every human message");
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.flushHeaders();
    requests.push({ response, turnId, text });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture address");
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await Promise.all([
      mkdir(project),
      mkdir(agentDir, { recursive: true }),
      mkdir(join(cakeHome, "state"), { recursive: true }),
      mkdir(userData),
      mkdir(join(repository, ".visual-captures"), { recursive: true }),
    ]);
    await writeFile(
      join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          fixture: {
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            apiKey: "fixture",
            api: "openai-completions",
            models: [
              {
                id: "fixture",
                name: "Fixture",
                reasoning: false,
                input: ["text"],
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                contextWindow: 200_000,
                maxTokens: 1024,
              },
            ],
          },
        },
      }),
    );
    const presetId = "00000000-0000-4000-8000-000000000001";
    const timestamp = new Date(0).toISOString();
    await writeFile(
      join(cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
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
          modelPresets: [
            {
              id: presetId,
              name: "Fixture",
              provider: "fixture",
              modelId: "fixture",
              thinkingLevel: "off",
              fastMode: false,
            },
          ],
          defaultModelPresetId: presetId,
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
      const section = page.getByRole("button", { name: /^Needs attention · \d+ to-dos$/ });
      if ((await section.getAttribute("aria-expanded")) === "false") await section.click();
      await page.getByRole("button", { name: `Open attention: ${title}`, exact: true }).click();
    };
    const choices = [A, "missing", "invalid", B, null, A] as const;
    const topics = [
      "Investigate startup",
      "Different topic without metadata",
      "Another topic with invalid metadata",
      "Switch to navigation",
      "A question with no task",
      "Return to startup",
    ];
    for (const [index, choice] of choices.entries()) {
      const topic = topics[index]!;
      await composer.fill(topic);
      await composer.press("Enter");
      await expect.poll(() => requests.length).toBe(index + 1);
      const { response, turnId } = requests[index]!;
      // Pending human input cannot retain the preceding task, even before any provider text.
      await expect(row(topic)).not.toHaveAttribute("data-task-todo-id");
      const prefix =
        choice === "missing"
          ? ""
          : choice === "invalid"
            ? '<cake-todo>{"turnId":"invalid","todoId":null}</cake-todo>'
            : `<cake-todo>${JSON.stringify({ turnId, todoId: choice })}</cake-todo>`;
      const answer = `Answer ${index + 1}`;
      if (index === 0) {
        // Exercise withheld opening/body/closing fragments through the real SSE provider.
        for (const char of prefix) response.write(chunk(char));
        response.write(chunk(answer));
      } else response.write(chunk(prefix + answer));
      await expect(transcript.getByText(answer, { exact: true })).toBeVisible();
      const assigned = choice === A || choice === B;
      if (assigned) {
        await expectTask(topic, choice === A ? "Startup investigation" : "Navigation improvements");
      }
      for (const text of [topic, answer]) {
        if (assigned) await expect(row(text)).toHaveAttribute("data-task-todo-id", /.+/);
        else await expect(row(text)).not.toHaveAttribute("data-task-todo-id");
      }
      if (choice === "missing") {
        // A late valid trailer must not relabel the already-streaming rows.
        response.write(chunk(`<cake-todo>${JSON.stringify({ turnId, todoId: A })}</cake-todo>`));
      }
      response.end(chunk("", "stop") + "data: [DONE]\n\n");
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
      if (assigned) await expect(row(topic)).toHaveAttribute("data-task-todo-id", /.+/);
      else await expect(row(topic)).not.toHaveAttribute("data-task-todo-id");
      await expect(transcript).not.toContainText("cake-todo");
      await expect(transcript).not.toContainText('"turnId"');
      await expect(transcript).not.toContainText('"todoId"');
      if (index === 0 || index === 2 || index === choices.length - 1) {
        await page.waitForFunction(() => document.fonts.status === "loaded");
        await page.mouse.move(1, 1);
        await page.screenshot({
          animations: "disabled",
          path: join(
            repository,
            ".visual-captures",
            index === 0
              ? "task-attribution-fragmented.png"
              : index === 2
                ? "task-attribution-missing.png"
                : "task-attribution-return.png",
          ),
        });
      }
    }
    for (const title of ["Named topic 1", "Named topic 2"])
      await expect(
        page.getByRole("navigation", { name: "Scroll Navigator" }).getByLabel(`Topic: ${title}`),
      ).toHaveCount(1);
    expect(named).toEqual([topics[1], topics[2]]);
    // Reproduce A -> open B -> reply: even stale A metadata cannot undo explicit selection.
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
    const discussion = transcript.getByText("Review the selected task's recommendation", {
      exact: true,
    });
    await expect(discussion).toBeInViewport();
    await expect.poll(endGap).toBeLessThanOrEqual(2);
    await expectTask("Review the selected task's recommendation", "Navigation improvements");
    await expect(transcript.locator('[data-slot="task-discussion"]')).toHaveText(
      "Discussing · Navigation improvements",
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
    for (const [index, topic] of [
      "Use that navigation recommendation",
      "Check that detail too",
    ].entries()) {
      await composer.fill(topic);
      await composer.press("Enter");
      await expect.poll(() => requests.length).toBe(7 + index);
      const current = requests[6 + index]!;
      expect(current.text).toContain(
        `todoId="${B}" mode="${index === 0 ? "selected" : "continue"}"`,
      );
      const answer = `Navigation follow-up ${index + 1}`;
      current.response.end(
        chunk(
          `<cake-todo>${JSON.stringify({ turnId: current.turnId, todoId: A })}</cake-todo>${answer}`,
        ) +
          chunk("", "stop") +
          "data: [DONE]\\n\\n",
      );
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
      for (const text of [topic, answer]) await expectTask(text, "Navigation improvements");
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
    await expect.poll(() => requests.length).toBe(9);
    const selectedC = requests[8]!;
    expect(selectedC.text).toContain(`todoId="${C}" mode="selected"`);
    selectedC.response.end(chunk("Renderer follow-up") + chunk("", "stop") + "data: [DONE]\\n\\n");
    await expectTask("Renderer follow-up", "Renderer review");
    await page.screenshot({
      animations: "disabled",
      path: join(repository, ".visual-captures", "task-context-explicit-switch.png"),
    });
    await composer.fill("New topic: back to startup instead");
    await composer.press("Enter");
    await expect.poll(() => requests.length).toBe(10);
    const switched = requests[9]!;
    switched.response.end(
      chunk(
        `<cake-todo>${JSON.stringify({ turnId: switched.turnId, todoId: A, newTopic: true })}</cake-todo>Deliberate startup return`,
      ) +
        chunk("", "stop") +
        "data: [DONE]\\n\\n",
    );
    await expectTask("Deliberate startup return", "Startup investigation");
    expect(named).toHaveLength(2);
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((window) => !window.isVisible()),
      ),
    ).toBe(true);
  } finally {
    for (const { response } of requests) response.end();
    await app?.close();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
