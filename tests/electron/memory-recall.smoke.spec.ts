import { createServer, type ServerResponse } from "node:http";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { emptyProjectTodos } from "../../src/contracts/projects/project-todos";
import { installLocalModelHttpGuard } from "./main-harness";
import { openProjectChat } from "./fixtures/workspace-navigation";

interface ModelRequest {
  readonly model: string;
  readonly messages: readonly { readonly role: string; readonly content?: unknown }[];
  readonly tools?: readonly { readonly function: { readonly name: string } }[];
}
type Reply = string | { readonly name: string; readonly arguments: object };

function send(response: ServerResponse, id: string, content: Reply) {
  const tool = typeof content !== "string";
  const delta = tool
    ? {
        tool_calls: [
          {
            index: 0,
            id,
            type: "function",
            function: { name: content.name, arguments: JSON.stringify(content.arguments) },
          },
        ],
      }
    : { role: "assistant", content };
  const frame = (delta: object, finish_reason: string | null = null) =>
    `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
  response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(frame(delta) + frame({}, tool ? "tool_calls" : "stop") + "data: [DONE]\n\n");
}

const projectName = "Memory Fixture";
const decision = "Quartz icons should be 16 px, because 24 px looked crowded.";
const question = "What did we decide about the icons, and why?";
const quote = "Quartz icons should be 16 px";
const finalAnswer = "You chose 16 px, because 24 px looked crowded.";

test("answers a question from memory without a session, and shows it in the work log", async ({}, info) => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), "cake-memory-recall-e2e-"));
  const cakeHome = join(root, "cake");
  const project = join(root, "project");
  const userData = join(root, "profile");
  const agentDir = join(cakeHome, "pi");
  const searcher: ModelRequest[] = [];
  let received = "";
  let requestNumber = 0;
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += String(chunk);
    const parsed: ModelRequest = JSON.parse(body);
    const reply = (content: Reply) => send(response, `fixture-${++requestNumber}`, content);
    const last = parsed.messages.at(-1);
    const result = JSON.stringify(last?.content ?? "");
    if (parsed.model === "searcher") {
      if (!parsed.tools?.length) return reply("Icon size");
      searcher.push(parsed);
      const id = /\b(m\d+) user/.exec(result)?.[1];
      return reply(
        id
          ? {
              name: "answer",
              arguments: {
                answer: "Icons are 16 px. 24 px looked crowded.",
                changed: "",
                unsure: "",
                quotes: [{ messageId: id, quote }],
              },
            }
          : { name: "memory_search", arguments: { query: "icons" } },
      );
    }
    const human = JSON.stringify(parsed.messages.findLast(({ role }) => role === "user")?.content);
    if (!human.includes(question)) return reply("Noted.");
    if (last?.role !== "tool")
      return reply({
        name: "cake",
        arguments: { command: "memory.recall", input: { question } },
      });
    received = result;
    return reply(finalAnswer);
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
    const model = {
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 200_000,
      maxTokens: 4096,
    };
    await writeFile(
      join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          fixture: {
            baseUrl: `${origin}/v1`,
            apiKey: "fixture",
            api: "openai-completions",
            models: [
              { ...model, id: "fixture", name: "Fixture" },
              { ...model, id: "searcher", name: "Searcher" },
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
          utilityModel: { provider: "fixture", modelId: "searcher", thinkingLevel: "off" },
        },
      }),
    );
    const repository = resolve(import.meta.dirname, "../..");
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
    await page.setViewportSize({ width: 1280, height: 900 });
    await openProjectChat(page, projectName);
    const input = page.getByRole("combobox", { name: "Message Project Chat", exact: true });
    const transcript = page.locator(".transcript:visible");
    const submit = async (text: string) => {
      await input.fill(text);
      await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
      await input.press("Enter");
    };
    const sessions = async () =>
      (await readdir(root, { recursive: true }))
        .filter((file) => file.endsWith(".jsonl"))
        .toSorted();
    await submit(decision);
    await expect(transcript).toContainText("Noted.");
    const before = await sessions();
    expect(before.length).toBeGreaterThan(0);

    await submit(question);
    await expect(transcript).toContainText(finalAnswer);
    expect(received).toContain("Icons are 16 px. 24 px looked crowded.");
    expect(received).toMatch(/m\d+ user, .*ref cake:\/\/session\/.*Quartz icons should be 16 px/);
    // The searcher searched, and then answered with what it found.
    expect(searcher).toHaveLength(2);
    for (const { tools } of searcher)
      expect(tools?.map((tool) => tool.function.name).toSorted()).toEqual([
        "answer",
        "memory_discussed",
        "memory_query",
        "memory_read",
        "memory_search",
      ]);
    expect(await sessions()).toEqual(before);

    await transcript.getByText("Work log", { exact: true }).last().click();
    const call = transcript.getByText(/memory\.recall/).first();
    await expect(call).toBeVisible();
    await call.click();
    await expect(transcript).toContainText("Icons are 16 px. 24 px looked crowded.");
    await mkdir(info.outputDir, { recursive: true });
    await page.mouse.move(5, 5);
    await page.screenshot({
      path: join(info.outputDir, "memory-recall.png"),
      animations: "disabled",
    });
  } finally {
    await app?.close();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
