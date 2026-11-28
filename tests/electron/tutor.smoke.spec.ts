import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { defaultApplicationState } from "../../src/contracts/application/application-data";

const fixtureRequest = Type.Object({
  messages: Type.Array(Type.Object({ role: Type.String(), content: Type.Unknown() })),
  tools: Type.Optional(Type.Array(Type.Object({ function: Type.Object({ name: Type.String() }) }))),
});

interface FixtureDelta {
  role?: "assistant";
  content?: string;
  tool_calls?: Array<{
    index: number;
    id: string;
    type: "function";
    function: { name: string; arguments: string };
  }>;
}

test("Tutor isolates its tools and restores one conversation and two topics after restart", async () => {
  test.setTimeout(120_000);
  const info = test.info();
  const root = await mkdtemp(join(tmpdir(), "cake-tutor-smoke-"));
  const cakeHome = join(root, "cake");
  const userData = join(root, "user-data");
  const repo = resolve(import.meta.dirname, "../..");
  const questions = [
    "If you scale a vector by zero, what remains?",
    "Can two parallel vectors span a plane?",
    "What changes if the vectors are not parallel?",
  ];
  const answers = [
    "The zero vector.",
    "No, they span one line.",
    "Then together they span the plane.",
  ];
  const requests: Array<typeof fixtureRequest.static> = [];
  let releaseFirstQuestion: () => void;
  const gate = new Promise<void>((resolveGate) => {
    releaseFirstQuestion = resolveGate;
  });
  const server = createServer(async (incoming, response) => {
    let body = "";
    for await (const part of incoming) body += part;
    const request = Value.Parse(fixtureRequest, JSON.parse(body));
    const isSummary = /Compaction: (?:compress message|merge lines)/.test(body);
    response.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta: FixtureDelta, finish_reason: "stop" | "tool_calls" | null = null) =>
      `data: ${JSON.stringify({ id: "tutor-fixture", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    if (isSummary) {
      response.end(
        chunk({ content: "practice: worked through vector span" }) +
          chunk({}, "stop") +
          "data: [DONE]\n\n",
      );
      return;
    }
    requests.push(request);
    // Find item ID in the fresh system context, not a title or a historical marker.
    const system = request.messages.filter(
      (message) => message.role === "system" || message.role === "developer",
    );
    const context = system.map((message) => String(message.content)).join("\n");
    const id = context.match(/"id":"([0-9a-f-]{36})","kind":"topic"/)?.[1];
    const latest = request.messages.at(-1);
    const latestText = JSON.stringify(latest?.content);
    let message = "";
    let tool: { name: string; args: object } | undefined;
    if (latest?.role === "tool") message = "Which pair of vectors would you test first?";
    else if (latestText.includes(answers[2]!)) {
      tool = {
        name: "tutor_record_diagnostic",
        args: {
          itemId: id,
          placements: [
            { title: "Vector scaling", level: 3, rationale: "Understands scaling by zero." },
            {
              title: "Span and independence",
              level: 2,
              rationale: "Distinguishes parallel vectors from a basis.",
            },
          ],
          focusIndex: 1,
        },
      };
    } else if (latestText.includes("Show progress")) {
      tool = { name: "tutor_update_skill_map", args: { itemId: id, renderInlineCard: true } };
    } else if (latestText.includes(answers[1]!)) message = questions[2]!;
    else if (latestText.includes(answers[0]!)) message = questions[1]!;
    else if (latestText.includes("Start the diagnostic")) {
      if (requests.length === 1) await gate;
      message = `I'll ask three short questions, one at a time. ${questions[0]}`;
    } else message = "Let's work on the active topic.";
    response.end(
      chunk(
        tool
          ? {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: `call-${requests.length}`,
                  type: "function",
                  function: { name: tool.name, arguments: JSON.stringify(tool.args) },
                },
              ],
            }
          : { role: "assistant", content: message },
      ) +
        chunk({}, tool ? "tool_calls" : "stop") +
        "data: [DONE]\n\n",
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  const launch = () =>
    electron.launch({
      args: [repo],
      cwd: repo,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: userData,
        CAKE_HOME: cakeHome,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No fixture address");
    await mkdir(join(cakeHome, "state"), { recursive: true });
    await mkdir(join(cakeHome, "pi"), { recursive: true });
    const presetId = "00000000-0000-4000-8000-000000000001";
    await writeFile(
      join(cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          defaultModelPresetId: presetId,
          utilityModel: { provider: "fixture", modelId: "fixture", thinkingLevel: "off" },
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
        },
      }),
    );
    await writeFile(
      join(cakeHome, "pi", "models.json"),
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
                contextWindow: 128_000,
                maxTokens: 8192,
              },
            ],
          },
        },
      }),
    );
    app = await launch();
    let page = await app.firstWindow();
    await page.setViewportSize({ width: 1300, height: 900 });
    const openTutor = () => page.getByRole("button", { name: "Open Tutor" }).click();
    await openTutor();
    const accessory = () => page.getByRole("complementary", { name: "Workspace" });
    const add = async (title: string) => {
      await accessory().getByRole("button", { name: "New Socratic Topic" }).click();
      await accessory().getByRole("textbox", { name: "Topic name" }).fill(title);
      await accessory().getByRole("button", { name: "Create topic" }).click();
      await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    };
    await add("Linear Algebra");
    const input = () => page.getByRole("combobox", { name: "Message Tutor" });
    await expect(accessory().getByRole("button", { name: /To-dos|Sessions/ })).toHaveCount(0);
    await page.getByRole("button", { name: "Start diagnostic" }).click();
    await expect.poll(() => requests.length).toBe(1);
    await expect(accessory().getByRole("button", { name: "New Socratic Topic" })).toBeDisabled();
    releaseFirstQuestion!();
    await expect(page.getByText(questions[0]!, { exact: false })).toBeVisible();
    for (let index = 0; index < answers.length; index++) {
      await input().fill(answers[index]!);
      await input().press("Enter");
      if (questions[index + 1])
        await expect(page.getByText(questions[index + 1]!, { exact: true })).toBeVisible();
    }
    const inline = () => page.locator('[data-slot="tutor-inline-skill-map"]');
    await expect(inline()).toContainText("Span and independence");
    await expect(page.getByRole("separator", { name: "Topic: Linear Algebra" })).toBeAttached();
    const tools = [
      "tutor_finalize_oral_exam",
      "tutor_get_active_context",
      "tutor_get_checkpoint_source",
      "tutor_get_checkpoint_turn",
      "tutor_record_diagnostic",
      "tutor_record_quiz_result",
      "tutor_set_mind_map",
      "tutor_start_oral_exam",
      "tutor_start_quiz",
      "tutor_update_oral_rubric",
      "tutor_update_skill_map",
    ];
    expect(requests[0]?.tools?.map(({ function: spec }) => spec.name).sort()).toEqual(tools);
    expect(JSON.stringify(requests[0]?.messages)).toContain("Current Tutor topic");
    await accessory().getByRole("button", { name: "Skill Map" }).click();
    const map = () => accessory().locator('[data-slot="tutor-accessory-skill-map"]');
    await expect(map()).toContainText("50% mastery");
    await page.screenshot({
      path: info.outputPath("tutor-topic-mode.png"),
      animations: "disabled",
    });
    await accessory().getByRole("button", { name: "Library", exact: true }).click();
    await add("Counterpoint");
    await page.getByRole("button", { name: "Start diagnostic" }).click();
    await expect(page.getByRole("separator", { name: "Topic: Counterpoint" })).toBeAttached();
    await expect(accessory().getByRole("button", { name: "New Socratic Topic" })).toBeEnabled();
    const second = requests.at(-1);
    expect(
      second?.messages
        .filter((message) => message.role === "system" || message.role === "developer")
        .map((message) => JSON.stringify(message.content))
        .join("\n"),
    ).toMatch(/Current Tutor topic.*Counterpoint/);
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await openTutor();
    await expect(page.getByRole("heading", { name: "Counterpoint", exact: true })).toBeVisible();
    await accessory()
      .getByRole("button", { name: /Linear Algebra/ })
      .click();
    await accessory().getByRole("button", { name: "Skill Map" }).click();
    await expect(map()).toContainText("50% mastery");
    await page.getByRole("button", { name: "Show progress", exact: true }).click();
    await expect(inline()).toHaveCount(2);
    await expect(inline().last()).toContainText("Span and independence");
    expect(JSON.stringify(requests.at(-1)?.messages)).toContain(
      "Distinguishes parallel vectors from a basis.",
    );
    await expect(
      page.getByRole("heading", { name: "Linear Algebra", exact: true }).first(),
    ).toBeVisible();
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((window) => !window.isVisible()),
      ),
    ).toBe(true);
  } finally {
    releaseFirstQuestion!();
    await app?.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
