import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { windowState } from "../fixtures/window-state";
import { leaveRail } from "./fixtures/workspace-navigation";

const root = resolve(import.meta.dirname, "../..");
const captures = join(root, ".visual-captures");

const rail = (page: Page) =>
  page.getByRole("navigation", { name: "Projects and global utilities" });
const dot = (page: Page, project: string) =>
  rail(page).getByRole("img", { name: `Work running in ${project}`, exact: true });

async function capture(page: Page, name: string) {
  await leaveRail(page);
  await expect.poll(async () => (await rail(page).boundingBox())!.width).toBe(54);
  await page.screenshot({
    path: join(captures, `${name}.png`),
    clip: { x: 0, y: 0, width: 720, height: 420 },
  });
}

function reply(response: ServerResponse, content: string | { name: string; arguments: object }) {
  const tool = typeof content !== "string";
  const delta = tool
    ? {
        tool_calls: [
          {
            index: 0,
            id: randomUUID(),
            type: "function",
            function: { name: content.name, arguments: JSON.stringify(content.arguments) },
          },
        ],
      }
    : { role: "assistant", content };
  const chunk = (value: object, finish_reason: string | null = null) =>
    `data: ${JSON.stringify({ id: "fixture", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta: value, finish_reason }] })}\n\n`;
  if (!response.headersSent) response.writeHead(200, { "content-type": "text/event-stream" });
  response.end(chunk(delta) + chunk({}, tool ? "tool_calls" : "stop") + "data: [DONE]\n\n");
}

test("a project's dot follows a subagent that outlives its Project Chat's turn, through a restart", async () => {
  test.setTimeout(180_000);
  const temporary = await mkdtemp(join(tmpdir(), "cake-working-dot-"));
  const cakeHome = join(temporary, "cake-home");
  const agentDir = join(cakeHome, "pi");
  const userData = join(temporary, "user-data");
  const [atlas, harbor] = [join(temporary, "atlas"), join(temporary, "harbor")];
  await Promise.all(
    [atlas, harbor, agentDir, userData, captures, join(cakeHome, "state")].map((path) =>
      mkdir(path, { recursive: true }),
    ),
  );
  let researching = 0;
  let answer: string | undefined;
  const waiting = new Set<ServerResponse>();
  const finishResearch = () => {
    answer = "The ferry leaves at nine.";
    for (const response of waiting) reply(response, answer);
  };
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    const tools = JSON.stringify((JSON.parse(body) as { tools?: unknown[] }).tools ?? []);
    if (tools === "[]") reply(response, "Ferry times");
    else if (tools.includes('"message_parent"')) {
      researching += 1;
      if (answer) return reply(response, answer);
      waiting.add(response);
      response.on("close", () => waiting.delete(response));
    } else if (researching === 0 && !body.includes('"role":"tool"'))
      reply(response, {
        name: "cake",
        arguments: { command: "subagents.start", input: { task: "Look up the ferry times" } },
      });
    else reply(response, "A researcher is looking that up.");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        fixture: {
          baseUrl: `http://127.0.0.1:${port}/v1`,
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
              maxTokens: 4_096,
            },
          ],
        },
      },
    }),
  );
  await writeFile(
    join(userData, "window-state.json"),
    windowState({ project: atlas, projects: [atlas, harbor], theme: "light" }),
  );
  const timestamp = new Date(0).toISOString();
  const presetId = "00000000-0000-4000-8000-000000000001";
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      version: 11,
      data: {
        ...defaultApplicationState(),
        projects: [
          { path: atlas, name: "Atlas", addedAt: timestamp, lastOpenedAt: timestamp },
          { path: harbor, name: "Harbor", addedAt: timestamp, lastOpenedAt: timestamp },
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
  const launch = () =>
    electron.launch({
      args: [root],
      cwd: root,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: userData,
        CAKE_HOME: cakeHome,
        PI_CODING_AGENT_DIR: agentDir,
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
  let app = await launch();
  try {
    let page = await app.firstWindow();
    await rail(page).getByRole("button", { name: "Open Project Chat for Harbor" }).click();
    const composer = page.getByRole("combobox", { name: /^Message/ });
    await composer.fill("When does the ferry leave?");
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("A researcher is looking that up.", { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect.poll(() => researching).toBe(1);
    // The chat's own turn is over: only its subagent runs, and it runs outside every project.
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    await expect(dot(page, "Harbor")).toBeVisible();
    await expect(dot(page, "Atlas")).toHaveCount(0);
    await capture(page, "project-working-dot-subagent-only");

    await rail(page).getByRole("button", { name: "Open Cake Chat" }).click();
    await page.reload();
    await expect(dot(page, "Harbor")).toBeVisible({ timeout: 30_000 });
    await expect(dot(page, "Atlas")).toHaveCount(0);

    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await expect(dot(page, "Harbor")).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => waiting.size).toBeGreaterThan(0);
    finishResearch();
    await expect(dot(page, "Harbor")).toHaveCount(0, { timeout: 30_000 });
    await expect(dot(page, "Atlas")).toHaveCount(0);
    await capture(page, "project-working-dot-cleared");
  } finally {
    finishResearch();
    await app.close();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(temporary, { recursive: true, force: true });
  }
});
