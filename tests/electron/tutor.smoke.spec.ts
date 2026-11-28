import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { openTopicStorage } from "../../src/services/tutor/topic-storage";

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

test("Tutor auto-starts new topics, recovers unstarted and failed diagnostics, and resumes after restart", async () => {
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
  const counterpointQuestion = "Can two voices move in opposite directions?";
  const legacyTopic = "Euclidean Geometry";
  const legacyQuestion = "What makes two triangles congruent?";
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
    const chunk = (delta: FixtureDelta, finish_reason: "stop" | "tool_calls" | null = null) =>
      `data: ${JSON.stringify({ id: "tutor-fixture", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    if (isSummary) {
      response.writeHead(200, { "content-type": "text/event-stream" });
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
    const starting = latestText.includes("Start the diagnostic");
    const counterpoint = /Current Tutor topic.*"title":"Counterpoint"/.test(context);
    if (
      starting &&
      counterpoint &&
      requests.filter((entry) =>
        JSON.stringify(entry.messages.at(-1)?.content).includes("Start the diagnostic"),
      ).length === 2
    ) {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ error: { message: "Fixture refused the first Counterpoint attempt" } }),
      );
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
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
    else if (starting) {
      if (requests.length === 1) await gate;
      message = counterpoint
        ? counterpointQuestion
        : context.includes(`"title":"${legacyTopic}"`)
          ? legacyQuestion
          : `I'll ask three short questions, one at a time. ${questions[0]}`;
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
    // Seed an original pre-upgrade topic through the existing learning database format.
    // It has no session transcript, just like a topic created without clicking the old chip.
    const tutorDirectory = join(cakeHome, "pi", "tutor");
    await mkdir(tutorDirectory, { recursive: true });
    const learning = openTopicStorage(join(tutorDirectory, "learning.sqlite"));
    try {
      learning.select({ _tag: "CreateTopic", title: legacyTopic });
    } finally {
      learning.close();
    }
    app = await launch();
    let page = await app.firstWindow();
    const restart = async () => {
      await app?.close();
      app = await launch();
      page = await app.firstWindow();
      await page.setViewportSize({ width: 1300, height: 900 });
      await openTutor();
    };
    await page.setViewportSize({ width: 1300, height: 900 });
    const openTutor = async () => {
      await page.getByRole("button", { name: "Open Tutor" }).click();
      await page.mouse.move(380, 90);
      await expect(
        page.getByRole("navigation", { name: "Projects and global utilities" }),
      ).toHaveAttribute("data-expanded", "false");
    };
    await openTutor();
    const accessory = () => page.getByRole("complementary", { name: "Workspace" });
    const start = () => page.getByRole("button", { name: "Start diagnostic", exact: true });
    const retry = () => page.getByRole("button", { name: "Retry diagnostic", exact: true });
    await expect(page.getByRole("heading", { name: legacyTopic, exact: true })).toBeVisible();
    await expect(start()).toBeEnabled();
    expect(requests).toHaveLength(0);
    const add = async (title: string) => {
      await accessory().getByRole("button", { name: "New Socratic Topic" }).click();
      await accessory().getByRole("textbox", { name: "Topic name" }).fill(title);
      await accessory().getByRole("button", { name: "Create topic" }).click();
      await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    };
    await add("Linear Algebra");
    const input = () => page.getByRole("combobox", { name: "Message Tutor" });
    await expect(accessory().getByRole("button", { name: /To-dos|Sessions/ })).toHaveCount(0);
    await expect.poll(() => requests.length).toBe(1);
    const startingStatus = () =>
      page.getByRole("status", { name: "Starting diagnostic in progress" });
    await expect(startingStatus()).toBeVisible();
    await expect(accessory().getByRole("button", { name: "New Socratic Topic" })).toBeDisabled();
    await page.screenshot({
      path: info.outputPath("tutor-starting-diagnostic.png"),
      animations: "disabled",
    });
    await input().fill("Draft for the first question");
    await page.getByRole("button", { name: "Open Cake Chat" }).click();
    await openTutor();
    await expect(startingStatus()).toBeVisible();
    expect(requests).toHaveLength(1);
    releaseFirstQuestion!();
    await expect(page.getByText(questions[0]!, { exact: false })).toBeVisible();
    await expect(startingStatus()).toBeHidden();
    await expect(input()).toHaveValue("Draft for the first question");
    await page.screenshot({
      path: info.outputPath("tutor-first-question.png"),
      animations: "disabled",
    });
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
    expect(
      requests[0]?.messages
        .filter(({ role }) => role === "system" || role === "developer")
        .map(({ content }) => String(content))
        .join("\n"),
    ).toMatch(/Current Tutor topic.*"title":"Linear Algebra"/);
    await accessory().getByRole("button", { name: "Skill Map" }).click();
    const map = () => accessory().locator('[data-slot="tutor-accessory-skill-map"]');
    await expect(map()).toContainText("50% mastery");
    await page.screenshot({
      path: info.outputPath("tutor-topic-mode.png"),
      animations: "disabled",
    });
    await accessory().getByRole("button", { name: "Library", exact: true }).click();
    await add("Counterpoint");
    await expect(page.getByRole("separator", { name: "Topic: Counterpoint" })).toBeAttached();
    await expect(page.getByText(/Could not start the diagnostic/)).toBeVisible();
    await expect(retry()).toBeEnabled();
    const failedRequestCount = requests.length;
    await restart();
    await expect(page.getByRole("heading", { name: "Counterpoint", exact: true })).toBeVisible();
    await expect(
      page.getByText("Tutor did not send the first question.", { exact: true }),
    ).toBeVisible();
    await expect(retry()).toBeEnabled();
    await expect(start()).toBeHidden();
    expect(requests).toHaveLength(failedRequestCount);
    await page.screenshot({
      path: info.outputPath("tutor-retry-after-restart.png"),
      animations: "disabled",
    });
    await input().fill("Keep this draft");
    await expect(retry()).toBeDisabled();
    await expect(input()).toHaveValue("Keep this draft");
    await input().fill("");
    await retry().click();
    await expect(page.getByText(counterpointQuestion, { exact: true })).toBeVisible();
    await expect(retry()).toBeHidden();
    await expect(accessory().getByRole("button", { name: "New Socratic Topic" })).toBeEnabled();
    const second = requests.at(-1);
    expect(
      second?.messages
        .filter((message) => message.role === "system" || message.role === "developer")
        .map((message) => JSON.stringify(message.content))
        .join("\n"),
    ).toMatch(/Current Tutor topic.*Counterpoint/);
    const diagnosticStarts = () =>
      requests.filter((request) =>
        JSON.stringify(request.messages.at(-1)?.content).includes("Start the diagnostic"),
      ).length;
    expect(diagnosticStarts()).toBe(3); // Two new topics, one intentional retry.
    await restart();
    await expect(page.getByRole("heading", { name: "Counterpoint", exact: true })).toBeVisible();
    await expect(page.getByText(counterpointQuestion, { exact: true })).toBeVisible();
    await expect(startingStatus()).toBeHidden();
    await expect(start()).toBeHidden();
    await expect(retry()).toBeHidden();
    await accessory()
      .getByRole("button", { name: /Linear Algebra/ })
      .click();
    await accessory().getByRole("button", { name: "Skill Map" }).click();
    await expect(map()).toContainText("50% mastery");
    await page.getByRole("button", { name: "Show progress", exact: true }).click();
    await expect(inline()).toHaveCount(2);
    expect(diagnosticStarts()).toBe(3);
    await expect(inline().last()).toContainText("Span and independence");
    expect(JSON.stringify(requests.at(-1)?.messages)).toContain(
      "Distinguishes parallel vectors from a basis.",
    );
    await expect(
      page.getByRole("heading", { name: "Linear Algebra", exact: true }).first(),
    ).toBeVisible();
    await expect(start()).toBeHidden();
    await expect(retry()).toBeHidden();
    await accessory().getByRole("button", { name: "Library", exact: true }).click();
    await accessory()
      .getByRole("button", { name: new RegExp(legacyTopic) })
      .click();
    await expect(page.getByRole("heading", { name: legacyTopic, exact: true })).toBeVisible();
    await expect(start()).toBeEnabled();
    expect(diagnosticStarts()).toBe(3);
    await start().click();
    await expect(page.getByText(legacyQuestion, { exact: true })).toBeVisible();
    await expect(start()).toBeHidden();
    expect(diagnosticStarts()).toBe(4);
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
