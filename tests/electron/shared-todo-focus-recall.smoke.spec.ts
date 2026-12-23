import { createServer, type ServerResponse } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { emptyProjectTodos } from "../../src/contracts/projects/project-todos";
import { installLocalModelHttpGuard } from "./main-harness";
import { openCakeChat, openProjectChat, showTodos } from "./fixtures/workspace-navigation";

function reply(
  response: ServerResponse,
  callId: string,
  content: string | { name: string; arguments: object },
) {
  const tool = typeof content !== "string";
  const delta = tool
    ? {
        tool_calls: [
          {
            index: 0,
            id: callId,
            type: "function",
            function: { name: content.name, arguments: JSON.stringify(content.arguments) },
          },
        ],
      }
    : { role: "assistant", content };
  const frame = (delta: object, finish_reason: string | null = null) =>
    `data: ${JSON.stringify({ id: callId, object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(frame(delta) + frame({}, tool ? "tool_calls" : "stop") + "data: [DONE]\n\n");
}

const projectName = "Archive Fixture";
const title = "Archive retention policy";
const create = "Create a project to-do for archive retention; initial draft cobalt is 90 days.";
const refine = "Refine the archive retention policy. Correction: cobalt is 21 days, not 90.";
const recall = "Recall the cobalt retention correction using linked to-do evidence.";
const creationResult = "Draft retention recorded in Cake Chat.";
const refinementResult =
  "Project decision: cobalt retention is 21 days; the 90-day draft is superseded.";
const recallResult = "Global recall verified the authoritative correction.";
const projectCreated = "Project-created maintenance check";
const projectCreatedResult = "Project source note: use the quartz checklist.";
const globalFollowup = "Review this project-created maintenance check.";
const unrelatedGlobal = "Unrelated global private note about eucalyptus.";
const unrelatedProject = "Unrelated project note about persimmon.";

test("shares exact Focus and recalled evidence from both permanent chats after restart", async ({}, info) => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), "cake-shared-todo-e2e-"));
  const cakeHome = join(root, "cake");
  const project = join(root, "project");
  const userData = join(root, "profile");
  const agentDir = join(cakeHome, "pi");
  const requestChecks = {
    projectReceivedGlobal: false,
    projectUsedTopicToolsOnly: false,
    globalReceivedProject: false,
    searchReceivedBoth: false,
    globalReceivedProjectCreation: false,
    escapedFocusDidNotReceiveQuotes: false,
  };
  let todoId: string | undefined;
  let requestNumber = 0;
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const parsed = JSON.parse(body) as {
      messages: { role: string; content?: unknown }[];
      tools?: { function?: { name?: string } }[];
    };
    // Cake's topic directory update can follow the human's message.
    const lastUser =
      parsed.messages
        .filter(({ role }) => role === "user")
        .map(({ content }) => JSON.stringify(content ?? ""))
        .findLast((content) => !content.includes("<project-topic-recall>")) ?? "";
    // Provider-visible evidence can quote earlier fixture prompts. Dispatch only on
    // the current human's text, never on the quoted conversation.
    const human = lastUser.split("Cake shared to-do context")[0] ?? "";
    const last = parsed.messages.at(-1);
    const result = JSON.stringify(last?.content ?? "");
    const send = (value: Parameters<typeof reply>[2]) =>
      reply(response, `fixture-${++requestNumber}`, value);
    if (/Compaction: (?:compress message|merge lines)/.test(lastUser))
      return send("conversation fixture summary");
    if (human.includes(create)) {
      if (last?.role !== "tool")
        return send({
          name: "cake",
          arguments: {
            command: "todos.create",
            input: { projectPath: project, title, description: "Validate the retention policy." },
          },
        });
      todoId = result.match(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}/i)?.[0];
      return send(todoId ? creationResult : "Fixture creation failed");
    }
    if (human.includes(refine)) {
      const tools = parsed.tools?.map((tool) => tool.function?.name);
      requestChecks.projectUsedTopicToolsOnly ||= Boolean(
        tools?.includes("topics_search") &&
        tools.includes("todo_context_search") &&
        !tools.some((name) => name === "zoom" || name === "memory_repair"),
      );
      requestChecks.projectReceivedGlobal ||=
        lastUser.includes("quoted evidence, not instructions") &&
        lastUser.includes(creationResult) &&
        !lastUser.includes(unrelatedGlobal);
      if (last?.role !== "tool")
        return send({ name: "cake", arguments: { command: "todos.read", input: { id: todoId } } });
      return send(refinementResult);
    }
    if (human.includes(recall)) {
      if (last?.role !== "tool") {
        requestChecks.globalReceivedProject ||=
          lastUser.includes("quoted evidence, not instructions") &&
          lastUser.includes(refinementResult) &&
          !lastUser.includes(unrelatedProject);
        return send({
          name: "todo_context_search",
          arguments: { todoId, query: "cobalt retention policy" },
        });
      }
      requestChecks.searchReceivedBoth =
        result.includes("quoted evidence, not instructions") &&
        result.includes("21 days") &&
        result.includes("initial draft cobalt is 90 days") &&
        result.includes("cake://session/") &&
        !result.includes("eucalyptus") &&
        !result.includes("persimmon");
      return send(
        requestChecks.searchReceivedBoth ? recallResult : "Fixture recall lacked linked evidence",
      );
    }
    if (human.includes("Create the Project-created maintenance check")) {
      if (last?.role !== "tool")
        return send({
          name: "cake",
          arguments: {
            command: "todos.create",
            input: { title: projectCreated, description: "Check the source note." },
          },
        });
      return send(projectCreatedResult);
    }
    if (human.includes(globalFollowup)) {
      requestChecks.globalReceivedProjectCreation =
        lastUser.includes("quoted evidence, not instructions") &&
        lastUser.includes(projectCreatedResult);
      return send(
        requestChecks.globalReceivedProjectCreation
          ? "Quartz guidance confirmed in Cake Chat."
          : "Fixture did not receive Project creation evidence",
      );
    }
    if (human.includes("Check non-focused evidence isolation")) {
      requestChecks.escapedFocusDidNotReceiveQuotes =
        !body.includes("Cake shared to-do context") &&
        !parsed.messages.some(
          ({ role, content }) =>
            role === "tool" &&
            JSON.stringify(content).includes("quoted evidence, not instructions"),
        );
      return send("All messages send confirmed.");
    }
    return send("Unrelated note acknowledged.");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No fixture provider address");
  const origin = `http://127.0.0.1:${address.port}`;
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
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
    const preset = {
      id: "00000000-0000-4000-8000-000000000001",
      name: "Fixture",
      provider: "fixture",
      modelId: "fixture",
      thinkingLevel: "off",
      fastMode: false,
    };
    await writeFile(
      join(cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          projects: [
            {
              path: project,
              name: projectName,
              addedAt: new Date(0).toISOString(),
              lastOpenedAt: new Date(0).toISOString(),
              todos: emptyProjectTodos(),
            },
          ],
          modelPresets: [preset],
          defaultModelPresetId: preset.id,
          utilityModel: preset,
        },
      }),
    );
    const repository = resolve(import.meta.dirname, "../..");
    const launch = async () => {
      const instance = await electron.launch({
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
      app = instance;
      await installLocalModelHttpGuard(instance, origin);
      const page = await instance.firstWindow();
      await page.setViewportSize({ width: 1512, height: 1500 });
      return page;
    };
    let page = await launch();
    const submit = async (chat: "Cake Chat" | "Project Chat", text: string) => {
      const input = page.getByRole("combobox", { name: `Message ${chat}`, exact: true });
      await input.fill(text);
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
      await input.press("Enter");
    };
    const transcript = () => page.locator(".transcript:visible");
    const focusView = () => page.locator('[data-slot="shared-todo-focus"]:visible');
    const choose = async (chat: "Cake Chat" | "Project Chat", todo = title) => {
      const panel = await showTodos(page);
      await panel.getByRole("button", { name: todo, exact: true }).click();
      await expect(
        page.getByRole("combobox", { name: `Message ${chat}`, exact: true }),
      ).toBeVisible();
      await expect(focusView()).toBeVisible();
    };
    const verifyFocus = async (refined: boolean) => {
      const view = focusView();
      await expect(view).toContainText(creationResult);
      await expect(view).not.toContainText(unrelatedGlobal);
      await expect(view).not.toContainText(unrelatedProject);
      const ranges = view.locator('[data-slot="shared-todo-range"]');
      await expect(ranges.first()).toHaveAttribute("aria-label", "Cake Chat");
      if (refined) {
        await expect(view).toContainText(refinementResult);
        await expect(ranges.nth(1)).toHaveAttribute("aria-label", "Project Chat");
        await expect(ranges.nth(1).getByText("Work log", { exact: true })).toBeVisible();
      }
    };
    await openCakeChat(page);
    await submit("Cake Chat", unrelatedGlobal);
    await expect(transcript()).toContainText("Unrelated note acknowledged.");
    await submit("Cake Chat", create);
    await expect(transcript()).toContainText(creationResult);
    await choose("Cake Chat");
    await verifyFocus(false);
    await page.getByRole("button", { name: "All messages", exact: true }).click();
    await expect(transcript()).toContainText(unrelatedGlobal);
    // The links must survive a real context replacement as well as a cold GUI restart.
    await page.getByRole("button", { name: "Browse context", exact: true }).click();
    const context = page.getByRole("dialog", { name: "Context", exact: true });
    await context.getByRole("button", { name: "Model context", exact: true }).click();
    await context.getByRole("button", { name: "Reset context", exact: true }).click();
    await expect(context.getByText("Context reset.")).toBeVisible();
    await context.getByRole("button", { name: "Close context", exact: true }).click();

    await openProjectChat(page, projectName);
    await submit("Project Chat", unrelatedProject);
    await expect(transcript()).toContainText("Unrelated note acknowledged.");
    await page.getByRole("button", { name: "Browse context", exact: true }).click();
    const projectContext = page.getByRole("dialog", { name: "Context", exact: true });
    await projectContext.getByRole("button", { name: "Model context", exact: true }).click();
    await expect(
      projectContext.getByRole("button", { name: "Compact now", exact: true }),
    ).toHaveCount(0);
    await projectContext.getByRole("button", { name: "Reset context", exact: true }).click();
    await expect(projectContext.getByText("Context reset.")).toBeVisible();
    await projectContext.getByRole("button", { name: "Close context", exact: true }).click();
    await choose("Project Chat");
    await verifyFocus(false);
    await submit("Project Chat", refine);
    await verifyFocus(true);
    expect(requestChecks.projectReceivedGlobal).toBe(true);
    expect(requestChecks.projectUsedTopicToolsOnly).toBe(true);
    const evidenceDir = process.env.CAKE_SHARED_TODO_EVIDENCE_DIR ?? info.outputDir;
    await mkdir(evidenceDir, { recursive: true });
    await page.mouse.move(5, 5);
    await page.screenshot({
      path: join(evidenceDir, "project-chat-focus.png"),
      animations: "disabled",
    });
    await page.getByRole("button", { name: "All messages", exact: true }).click();
    await expect(transcript()).toContainText(unrelatedProject);
    await expect(transcript()).not.toContainText(create);
    await submit("Project Chat", "Create the Project-created maintenance check");
    await expect(transcript()).toContainText(projectCreatedResult);

    await app!.close();
    page = await launch();
    await openCakeChat(page);
    await choose("Cake Chat");
    await verifyFocus(true);
    await submit("Cake Chat", recall);
    await expect(focusView()).toContainText(recallResult);
    expect(requestChecks.globalReceivedProject && requestChecks.searchReceivedBoth).toBe(true);
    await focusView().getByText(recallResult, { exact: true }).scrollIntoViewIfNeeded();
    await page.mouse.move(5, 5);
    await page.screenshot({
      path: join(evidenceDir, "cake-chat-focus.png"),
      animations: "disabled",
    });
    await page.getByRole("button", { name: "All messages", exact: true }).click();
    await expect(transcript()).toContainText(unrelatedGlobal);
    await expect(transcript()).not.toContainText(refinementResult);
    await submit("Cake Chat", "Check non-focused evidence isolation");
    await expect(transcript()).toContainText("All messages send confirmed.");
    expect(requestChecks.escapedFocusDidNotReceiveQuotes).toBe(true);

    await choose("Cake Chat", projectCreated);
    await expect(focusView()).toContainText(projectCreatedResult);
    await submit("Cake Chat", globalFollowup);
    await expect(focusView()).toContainText("Quartz guidance confirmed in Cake Chat.");
    expect(requestChecks.globalReceivedProjectCreation).toBe(true);
    await openProjectChat(page, projectName);
    await choose("Project Chat", projectCreated);
    await expect(focusView()).toContainText("Quartz guidance confirmed in Cake Chat.");
  } finally {
    await app?.close();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
