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

test("Project Chat projects a model pick live, opens the real to-do and restores the pick on restart", async ({}, testInfo) => {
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
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const summary = /Compaction: (?:compress message|merge lines)/.test(body);
    if (!summary) requests.push(body);
    const call = !summary && requests.length === 1;
    const delta = call
      ? {
          tool_calls: [
            {
              index: 0,
              id: "recommend-todo",
              type: "function",
              function: {
                name: "cake",
                arguments: JSON.stringify({ command: "todos.recommend", input: pick }),
              },
            },
          ],
        }
      : {
          role: "assistant",
          content: summary ? "talk: release planning" : "I picked release verification.",
        };
    const chunk = (part: object, finish_reason: string | null = null) =>
      `data: ${JSON.stringify({ id: "pick", object: "chat.completion.chunk", model: "fixture", choices: [{ index: 0, delta: part, finish_reason }] })}\n\n`;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(chunk(delta) + chunk({}, call ? "tool_calls" : "stop") + "data: [DONE]\n\n");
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
    const recommended = page.getByRole("button", { name: pickLabel });
    await expect(recommended).toBeVisible();
    await expect(recommended).toContainText(pick.reason);
    await expect(page.getByText("I picked release verification.", { exact: true })).toBeVisible();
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
    await expect(workspace).toBeVisible();
    const row = workspace.locator(`[data-todo-id="${todo.id}"]`);
    await expect(row.getByRole("button", { name: todo.title, exact: true })).toBeVisible();
    await expect(row.locator('[data-associated="true"]')).toBeVisible();
    await expect(composer).toHaveValue("Keep this draft");
    await expect(page.getByRole("button", { name: /^Needs attention ·/ })).toHaveCount(0);
    expect(requests).toHaveLength(2); // one user turn and its tool continuation only
    expect((await saved()).todos).toEqual(todos);
    await app?.close();
    app = undefined;
    page = await openChat();
    await expect(page.getByRole("button", { name: pickLabel })).toContainText(pick.reason);
    await page.getByRole("button", { name: "Open Cake Chat", exact: true }).click();
    await expect(page.getByRole("combobox", { name: "Message Cake Chat" })).toBeVisible();
    await expect(page.getByText("Recommended next", { exact: true })).toHaveCount(0);
    expect(requests).toHaveLength(2);
  } finally {
    await app?.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
