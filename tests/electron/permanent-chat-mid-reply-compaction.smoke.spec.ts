import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test, type Page } from "@playwright/test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";

const repository = resolve(import.meta.dirname, "../..");
/** What the model holds, less the room that Cake keeps for one more step. */
const contextWindow = 42_667;
const limit = 32_000;
const rounds = 10;
/** One Cake Chat shell result keeps at most 16 KB. */
const resultChars = 16_000;

interface WireMessage {
  role: string;
  content?: unknown;
  tool_calls?: { id: string }[];
  tool_call_id?: string;
}

/** Print `chars` characters from the chat's own shell tool, in few enough lines to keep them all. */
const print = (text: string, chars: number) => ({
  name: "bash",
  arguments: JSON.stringify({ command: `yes '${`${text} `.repeat(12)}' | head -c ${chars}` }),
});

test("Cake Chat compacts partway through a reply, finishes it, and shortens results that cannot fit", async ({}, testInfo) => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), "cake-mid-reply-compaction-"));
  const paths = {
    cakeHome: join(root, "cake"),
    project: join(root, "project"),
    userData: join(root, "user-data"),
  };
  const requests: { tokens: number; messages: WireMessage[] }[] = [];
  let script: (ReturnType<typeof print>[] | string)[] = [];
  let calls = 0;
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const { messages, tools } = JSON.parse(body) as { messages: WireMessage[]; tools?: unknown[] };
    // Naming a topic is a separate small request without tools.
    const main = tools !== undefined && tools.length > 0;
    const tokens = Math.ceil(body.length / 3.5);
    if (main) requests.push({ tokens, messages });
    const step = main ? (script.shift() ?? "Done.") : "{}";
    const chunk = (delta: object, finish_reason: string | null, usage?: object) =>
      `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta, finish_reason }], ...(usage ? { usage } : null) })}\n\n`;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(
      (typeof step === "string"
        ? chunk({ role: "assistant", content: step }, null)
        : chunk(
            {
              role: "assistant",
              tool_calls: step.map((fn, index) => ({
                index,
                id: `call-${(calls += 1)}`,
                type: "function",
                function: fn,
              })),
            },
            null,
          )) +
        // As real providers do, report the size of the whole request.
        chunk({}, typeof step === "string" ? "stop" : "tool_calls", {
          prompt_tokens: tokens,
          completion_tokens: 0,
          total_tokens: tokens,
        }) +
        "data: [DONE]\n\n",
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await findVisualCaptureScenario("assistant-markdown-code")!.seed(paths, "light");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture address");
    await writeFile(
      join(paths.cakeHome, "pi", "models.json"),
      JSON.stringify({
        providers: {
          fixture: {
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            api: "openai-completions",
            apiKey: "fixture",
            models: [
              {
                id: "fixture",
                name: "Fixture",
                reasoning: false,
                input: ["text"],
                contextWindow,
                maxTokens: 4096,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              },
            ],
          },
        },
      }),
    );
    const applicationPath = join(paths.cakeHome, "state", "application.json");
    const state = JSON.parse(await readFile(applicationPath, "utf8"));
    const presetId = "00000000-0000-4000-8000-000000000001";
    state.data.modelPresets = [
      {
        id: presetId,
        name: "Fixture",
        provider: "fixture",
        modelId: "fixture",
        thinkingLevel: "off",
        fastMode: false,
      },
    ];
    state.data.defaultModelPresetId = presetId;
    await writeFile(applicationPath, JSON.stringify(state));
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
    const page = await app.firstWindow();
    await page.emulateMedia({ reducedMotion: "reduce" });
    const ask = async (text: string, steps: typeof script, answer: string) => {
      script = steps;
      await send(page, text);
      await expect(page.getByText(answer, { exact: false }).last()).toBeVisible({
        timeout: 30_000,
      });
    };

    await ask("Say hello", ["Hello."], "Hello.");
    // Fill the chat to a few tool rounds below its limit.
    const room = limit - requests.at(-1)!.tokens;
    const results = Math.floor(((room - 5_000) * 3.3) / resultChars);
    expect(results).toBeGreaterThan(0);
    await ask(
      "Collect the old logs",
      [Array.from({ length: results }, () => print("old log line", resultChars)), "Collected."],
      "Collected.",
    );

    const before = requests.length;
    await ask(
      "Check every service, then summarize",
      [
        ...Array.from({ length: rounds }, (_, index) => [print(`service ${index} ok`, 4_000)]),
        "All ten services are healthy.",
      ],
      "All ten services are healthy.",
    );
    const reply = requests.slice(before);
    expect(reply).toHaveLength(rounds + 1);
    const compactedAt = reply.findIndex(
      ({ messages }) => !JSON.stringify(messages).includes("old log line"),
    );
    expect(compactedAt).toBeGreaterThan(1);
    for (const { messages } of reply) {
      expect(JSON.stringify(messages)).toContain("Check every service, then summarize");
      expect(messages.flatMap(({ tool_call_id }) => (tool_call_id ? [tool_call_id] : []))).toEqual(
        messages.flatMap(({ tool_calls }) => (tool_calls ?? []).map(({ id }) => id)),
      );
    }
    await expect(page.getByText("Model request failed")).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("mid-reply-compacted.png") });

    // Results that together exceed the limit are cut short for the session that finishes the reply.
    const printing = requests.length;
    await ask(
      "Print all eight full logs",
      [
        Array.from({ length: 8 }, () => print("full log line", resultChars)),
        "All eight logs are clean.",
      ],
      "All eight logs are clean.",
    );
    await expect(page.getByText("Model request failed")).toHaveCount(0);
    expect(requests).toHaveLength(printing + 2);
    const finishing = requests.at(-1)!;
    expect(finishing.tokens).toBeLessThan(limit);
    const given = JSON.stringify(finishing.messages);
    expect(given).toContain("Print all eight full logs");
    expect(given).toContain("full log line");
    expect(given).toContain("earlier steps are left out");
    await page.screenshot({ path: testInfo.outputPath("tool-results-shortened.png") });
  } finally {
    await app?.close();
    server.closeAllConnections();
    server.close();
    await rm(root, { recursive: true, force: true });
  }
});

async function send(page: Page, text: string) {
  const input = page.getByRole("combobox", { name: "Message Cake Chat", exact: true });
  await expect(input).toBeVisible({ timeout: 20_000 });
  await input.fill(text);
  await input.press("Enter");
  await expect(input).toHaveValue("");
}
