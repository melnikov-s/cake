import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { emptyProjectTodos, type ProjectTodo } from "../../src/contracts/projects/project-todos";
import { installLocalModelHttpGuard } from "./main-harness";

const repository = resolve(import.meta.dirname, "../..");

test("Recommended next queues one read-only discussion and keeps it reachable in Main and Browser", async ({}, testInfo) => {
  test.setTimeout(65_000);
  const root = await mkdtemp(join(tmpdir(), "cake-next-todo-"));
  const project = join(root, "project");
  const cakeHome = join(root, "cake");
  const agentDir = join(cakeHome, "pi");
  const userData = join(root, "user-data");
  const applicationFile = join(cakeHome, "state", "application.json");
  const todo: ProjectTodo = {
    id: "00000000-0000-4000-8000-000000000011",
    title: "Verify the release build",
    description: "Check the packaged application before shipping.",
    status: "",
    state: "open",
    revision: 0,
    associations: [],
  };
  const pick = { id: todo.id, reason: "A clean build unblocks the release." };
  const prompt = "What should we do next?";
  const requests: string[] = [];
  const finishPlanning = Promise.withResolvers<void>();
  const discussion =
    "The release build is not verified yet. I recommend a packaged-app smoke test. Would you like me to arrange it?";
  const refreshedPick = { ...pick, reason: "Verify the new release candidate." };
  const browserDiscussion =
    "The release build still needs verification. I recommend running the packaged-app smoke test. Shall I queue it?";
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const summary = /Compaction: (?:compress message|merge lines)/.test(body);
    if (!summary) requests.push(body);
    const index = requests.length;
    if (!summary && index === 2) await finishPlanning.promise;
    const operations =
      index === 1 || index === 5
        ? [{ command: "todos.recommend", input: index === 1 ? pick : refreshedPick }]
        : index === 3
          ? [
              { command: "todos.recommend", input: pick },
              {
                command: "todos.update",
                input: { id: todo.id, expectedRevision: 0, state: "done" },
              },
            ]
          : [];
    const toolCall = !summary && operations.length > 0;
    const delta = toolCall
      ? {
          tool_calls: operations.map((operation, toolIndex) => ({
            index: toolIndex,
            id: `tool-${index}-${toolIndex}`,
            type: "function",
            function: { name: "cake", arguments: JSON.stringify(operation) },
          })),
        }
      : {
          role: "assistant",
          content: summary
            ? "talk: release planning"
            : index === 2 || index === 6
              ? "I picked release verification."
              : index === 4
                ? discussion
                : index === 7
                  ? browserDiscussion
                  : "I’ll leave the task open.",
        };
    const chunk = (part: object, finish_reason: string | null = null) =>
      `data: ${JSON.stringify({ id: "pick", object: "chat.completion.chunk", model: "fixture", choices: [{ index: 0, delta: part, finish_reason }] })}\n\n`;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(chunk(delta) + chunk({}, toolCall ? "tool_calls" : "stop") + "data: [DONE]\n\n");
  });
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Fixture server unavailable");
    const origin = `http://127.0.0.1:${address.port}`;
    await Promise.all(
      [project, agentDir, join(cakeHome, "state"), userData].map((path) =>
        mkdir(path, { recursive: true }),
      ),
    );
    await writeFile(
      join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          fixture: {
            baseUrl: `${origin}/v1`,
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
                maxTokens: 4096,
              },
            ],
          },
        },
      }),
    );
    const presetId = "00000000-0000-4000-8000-000000000001";
    const timestamp = new Date(0).toISOString();
    const todos = { ...emptyProjectTodos(), items: [todo] };
    await writeFile(
      applicationFile,
      JSON.stringify({
        version: 11,
        data: {
          ...defaultApplicationState(),
          projects: [
            { path: project, name: "Release", addedAt: timestamp, lastOpenedAt: timestamp, todos },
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
          utilityModel: { provider: "fixture", modelId: "fixture", thinkingLevel: "off" },
        },
      }),
    );
    const openChat = async () => {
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
      await installLocalModelHttpGuard(app, origin);
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1200, height: 800 });
      await page
        .getByRole("button", { name: "Open Project Chat for Release", exact: true })
        .click();
      await page.mouse.move(720, 350);
      return page;
    };
    const pickLabel = `Recommended next: ${todo.title}`;
    let page = await openChat();
    const composer = page.getByRole("combobox", { name: "Message Project Chat" });
    await expect(composer).toBeVisible();
    await expect(page.getByText("Recommended next", { exact: true })).toHaveCount(0);
    await expect(page.locator('.workbench-composer [data-slot="inset-disclosures"]')).toHaveCount(
      0,
    );
    await page
      .locator(".workbench-composer")
      .screenshot({ path: testInfo.outputPath("recommended-next-empty.png") });
    await composer.fill(prompt);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const recommended = page.getByRole("button", { name: pickLabel, exact: true });
    await expect(recommended).toBeVisible();
    await expect(recommended).toContainText(pick.reason);
    await expect.poll(() => requests.length).toBe(2);
    expect(requests[0]).toContain("todos.recommend");
    expect(requests[0]).toContain("Current pick: none.");
    const saved = async () => JSON.parse(await readFile(applicationFile, "utf8")).data.projects[0];
    expect(await saved()).toMatchObject({ todoRecommendation: pick, todos });
    await page
      .locator(".workbench-composer")
      .screenshot({ path: testInfo.outputPath("recommended-next.png") });
    const workspace = page.getByRole("complementary", { name: "Workspace" });
    await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
    await expect(workspace).toBeHidden();
    await composer.fill("Keep this draft");
    await recommended.press("Enter");
    await expect(recommended).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: `View queued message: ${pickLabel}`, exact: true }),
    ).toHaveCount(1);
    await expect(workspace).toBeHidden();
    expect(requests).toHaveLength(2); // still behind the planning turn; not steering it
    finishPlanning.resolve();
    await expect(page.getByText(discussion, { exact: true })).toBeVisible();
    await expect(composer).toHaveValue("Keep this draft");
    await expect(page.getByRole("button", { name: /^Needs attention ·/ })).toHaveCount(0);
    expect(requests).toHaveLength(4); // one discussion and its blocked tool continuation
    expect(requests[2]).toContain(todo.description);
    expect(requests[2]).not.toContain("Keep this draft");
    expect(requests[3]?.match(/Recommended next opens a read-only discussion\./g)).toHaveLength(2);
    expect(await saved()).not.toHaveProperty("todoRecommendation");
    expect((await saved()).todos).toEqual(todos);
    const indicator = (scope: typeof page | ReturnType<typeof page.locator>) =>
      scope.locator('[data-slot="task-discussion"]').filter({ hasText: todo.title });
    await expect(indicator(page)).toBeVisible();
    await expect(
      page
        .getByText(discussion, { exact: true })
        .locator('xpath=ancestor::*[@data-slot="transcript-item"]')
        .locator('[data-slot="margin-rail"]'),
    ).toHaveCount(1);
    await page.screenshot({ path: testInfo.outputPath("recommended-next-discussion.png") });
    await app?.close();
    app = undefined;
    page = await openChat();
    await expect(page.getByRole("button", { name: pickLabel, exact: true })).toHaveCount(0);
    await expect(indicator(page)).toBeVisible();
    await page.getByRole("button", { name: "Browser", exact: true }).click();
    const companion = page.getByRole("complementary", { name: "Current conversation companion" });
    await expect(companion.getByRole("button", { name: "Chat", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // A later ordinary turn can make a genuinely new recommendation.
    await companion
      .getByRole("combobox", { name: "Message Project Chat" })
      .fill("What should we do for the new candidate?");
    await companion.getByRole("button", { name: "Send", exact: true }).click();
    const browserPick = companion.getByRole("button", { name: pickLabel, exact: true });
    await expect(browserPick).toContainText(refreshedPick.reason);
    await browserPick.click();
    await expect(browserPick).toHaveCount(0);
    const browserReply = companion.getByText(browserDiscussion, { exact: true });
    await expect(browserReply).toBeVisible();
    await expect(indicator(companion).last()).toBeVisible();
    const browserComposer = companion.locator(".workbench-composer");
    await expect
      .poll(async () => {
        const [reply, dock] = await Promise.all([
          browserReply.boundingBox(),
          browserComposer.boundingBox(),
        ]);
        return Boolean(reply && dock && reply.y + reply.height <= dock.y);
      })
      .toBe(true);
    await expect(companion.getByRole("button", { name: "Chat", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.getByRole("searchbox", { name: "Search to-dos" })).toHaveCount(0);
    expect(await saved()).not.toHaveProperty("todoRecommendation");
    // The ordinary planning turn can link response evidence. Opening the new pick
    // still does not change the task's fields.
    const taskFields = async () => {
      const { responses: _responseEvidence, ...fields } = (await saved()).todos.items[0];
      return fields;
    };
    expect(await taskFields()).toEqual(todo);
    await page.screenshot({ path: testInfo.outputPath("recommended-next-browser-discussion.png") });
    await page.getByRole("combobox", { name: "Message Project Chat" }).fill("Not yet, thanks.");
    await companion.getByRole("button", { name: "Send", exact: true }).click();
    await expect(companion.getByText("I’ll leave the task open.", { exact: true })).toBeVisible();
    expect(requests[7]).toContain(
      `<cake-task-context todoId=\\"${todo.id}\\" mode=\\"selected\\"/>`,
    );
    expect(await taskFields()).toEqual(todo);
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    await expect(page.getByRole("combobox", { name: "Message Cake Chat" })).toBeVisible();
    await expect(page.getByText("Recommended next", { exact: true })).toHaveCount(0);
    expect(requests).toHaveLength(8);
  } finally {
    finishPlanning.resolve();
    await app?.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
