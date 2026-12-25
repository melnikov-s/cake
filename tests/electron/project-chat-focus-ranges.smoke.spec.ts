import { createServer, type ServerResponse } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, expect } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";
import { installLocalModelHttpGuard } from "./main-harness";
import { fixtureTextReply, isUtilityRequest } from "./fixtures/fixture-model";
import { showTodos } from "./fixtures/workspace-navigation";

const repository = resolve(import.meta.dirname, "../..");
const A = "Startup investigation";
const B = "Improve project navigation";
const chunk = (delta: object, finish_reason: string | null = null) =>
  `data: ${JSON.stringify({ id: "focus-fixture", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
const end = (res: ServerResponse, reason = "stop") =>
  res.end(chunk({}, reason) + "data: [DONE]\n\n");
const lookup = (id: string, command: string, input = {}) =>
  chunk({
    tool_calls: [
      {
        index: 0,
        id,
        type: "function",
        function: {
          name: "cake",
          arguments: JSON.stringify({ command, input }),
        },
      },
    ],
  });

test("Project Chat Focus keeps complete A ranges live, while switching and after relaunch", async ({}, info) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), "cake-focus-ranges-"));
  const paths = {
    cakeHome: join(root, "cake"),
    project: join(root, "project"),
    userData: join(root, "user-data"),
  };
  const requests = new Map<string, ServerResponse>();
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const data of request) body += data;
    const query = JSON.parse(body) as { messages: Array<{ role: string; content: unknown }> };
    const lastUser =
      JSON.stringify(query.messages.findLast((message) => message.role === "user")?.content) ?? "";
    const tag = /Range (alpha one|bravo|alpha two)/.exec(lastUser)?.[1];
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.flushHeaders();
    if (isUtilityRequest(body) || !tag) {
      response.end(fixtureTextReply("Fixture utility reply"));
    } else if (tag === "alpha one") {
      requests.set(query.messages.at(-1)?.role === "tool" ? "after tool" : tag, response);
    } else if (tag === "alpha two" && query.messages.at(-1)?.role !== "tool") {
      response.write(lookup("focus-projects", "projects.list"));
      end(response, "tool_calls");
    } else response.end(fixtureTextReply(`Answer for ${tag}.`));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No fixture provider");
  const origin = `http://127.0.0.1:${addr.port}`;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await findVisualCaptureScenario("project-chat-todos")!.seed(paths, "light");
    const stateFile = join(paths.cakeHome, "state", "application.json");
    const state = JSON.parse(await readFile(stateFile, "utf8"));
    for (const item of state.data.projects[0].todos.items) item.associations = [];
    const preset = {
      id: "00000000-0000-4000-8000-000000000001",
      name: "Fixture",
      provider: "fixture",
      modelId: "fixture",
      thinkingLevel: "off",
      fastMode: false,
    };
    Object.assign(state.data, {
      modelPresets: [preset],
      defaultModelPresetId: preset.id,
      utilityModel: preset,
    });
    await writeFile(stateFile, JSON.stringify(state));
    await writeFile(
      join(paths.cakeHome, "pi", "models.json"),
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
                contextWindow: 200_000,
                maxTokens: 1024,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              },
            ],
          },
        },
      }),
    );
    const launch = async () => {
      app = await electron.launch({
        args: [repository],
        cwd: repository,
        env: {
          ...process.env,
          CAKE_ELECTRON_SMOKE: "1",
          CAKE_HOME: paths.cakeHome,
          CAKE_ELECTRON_USER_DATA: paths.userData,
          PI_CODING_AGENT_DIR: join(paths.cakeHome, "pi"),
          PI_CODING_AGENT_SESSION_DIR: "",
        },
      });
      await installLocalModelHttpGuard(app, origin);
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1440, height: 1200 });
      await page
        .getByRole("button", { name: /^Open Project Chat for / })
        .first()
        .click();
      const workspace = await showTodos(page);
      const row = (name: string) => workspace.getByRole("button", { name, exact: true });
      const choose = async (name: string) => {
        if ((await row(name).getAttribute("aria-pressed")) !== "true") await row(name).click();
        await expect(row(name)).toHaveAttribute("aria-pressed", "true");
      };
      const pane = page.locator('[data-slot="session-pane"]');
      const transcript = pane.locator(".transcript:visible");
      const input = pane.getByRole("combobox", { name: "Message Project Chat" });
      const send = async (text: string) => {
        await input.fill(text);
        await input.press("Enter");
      };
      return { pane, transcript, choose, send };
    };
    const live = await launch();
    await live.choose(A);
    await live.send("Range alpha one");
    await expect.poll(() => requests.has("alpha one")).toBe(true);
    const first = requests.get("alpha one")!;
    await expect(
      live.transcript.getByRole("status", { name: "Churning in progress" }),
    ).toBeVisible();
    first.write(
      chunk({ role: "assistant", reasoning_content: "Visible work on the first A range." }),
    );
    const liveWorkLog = live.transcript.locator('[data-slot="activity-group"] > summary');
    await expect(liveWorkLog).toBeVisible();
    await expect(liveWorkLog).toContainText("Reasoning");
    await live.choose(B);
    await expect(live.transcript.getByText("Range alpha one", { exact: true })).toHaveCount(0);
    await expect(live.transcript.getByRole("status", { name: "Churning in progress" })).toHaveCount(
      0,
    );
    first.write(lookup("focus-read", "todos.read", { id: "00000000-0000-4000-8000-000000000011" }));
    end(first, "tool_calls");
    await expect.poll(() => requests.has("after tool")).toBe(true);
    await live.choose(A);
    const log = live.transcript.locator('[data-slot="activity-group"]').last();
    await expect(log).toContainText("1 tool call");
    await log.locator(":scope > summary").click();
    await expect(log.getByRole("button", { name: /todos\.read/ })).toBeVisible();
    const final = requests.get("after tool")!;
    final.write(chunk({ role: "assistant", content: "First A reply is streaming" }));
    await expect(
      live.transcript.getByText("First A reply is streaming", { exact: true }),
    ).toBeVisible();
    await live.transcript.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await live.pane.screenshot({
      path: info.outputPath("focus-live-tool-and-stream.png"),
      animations: "disabled",
    });
    final.write(chunk({ content: " and now complete." }));
    end(final);
    await expect(
      live.transcript.getByText("First A reply is streaming and now complete."),
    ).toBeVisible();
    await expect(live.pane.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    await live.choose(B);
    await live.send("Range bravo");
    await expect(live.transcript.getByText("Answer for bravo.")).toBeVisible();
    await expect(live.pane.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    await live.choose(A);
    await live.send("Range alpha two");
    await expect(live.transcript.getByText("Answer for alpha two.")).toBeVisible();
    await expect(live.pane.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    await app?.close();
    const reloaded = await launch();
    await reloaded.choose(A);
    await expect(reloaded.transcript.getByText("Answer for alpha two.")).toBeVisible();
    await expect(
      reloaded.transcript.getByText("First A reply is streaming and now complete."),
    ).toBeVisible();
    await expect(reloaded.transcript.getByText("Answer for bravo.")).toHaveCount(0);
    // Focus shows the saved dialogue. The work behind it is in the chat.
    const logs = reloaded.transcript.locator('[data-slot="activity-group"]');
    await expect(logs).toHaveCount(0);
    await reloaded.transcript.evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await reloaded.pane.screenshot({
      path: info.outputPath("focus-reloaded-ranges.png"),
      animations: "disabled",
    });
    await reloaded.pane.getByRole("button", { name: "All messages", exact: true }).click();
    await expect(reloaded.transcript.getByText("Answer for bravo.")).toBeVisible();
    await expect(logs).toHaveCount(2);
    for (const log of await logs.all()) {
      if ((await log.getAttribute("open")) === null) await log.locator("summary").click();
    }
    await expect(logs.getByRole("button", { name: /todos\.read/ })).toBeVisible();
    await expect(logs.getByRole("button", { name: /projects\.list/ })).toBeVisible();
  } finally {
    for (const response of requests.values()) if (!response.writableEnded) response.end();
    await app?.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
