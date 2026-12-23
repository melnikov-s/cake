import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import {
  fixtureCakeCall,
  fixtureDefaultPreset,
  fixtureTextReply,
  isUtilityRequest,
  writeFixtureModels,
} from "./fixtures/fixture-model";
import { openProjectChat } from "./fixtures/workspace-navigation";

const repository = resolve(import.meta.dirname, "../..");
const targetId = "00000000-0000-4000-8000-000025fa8baa";
const timestamp = "2026-01-01T00:00:00.000Z";

test("Project Chat resolves a finished session after its window closes mid-reply", async () => {
  test.skip(process.platform !== "darwin", "Closing the last window quits Cake elsewhere");
  test.setTimeout(60_000);
  const directory = await mkdtemp(join(tmpdir(), "cake-resolve-without-window-"));
  const project = join(directory, "project");
  const cakeHome = join(directory, "cake");
  const windowClosed = Promise.withResolvers<void>();
  const calls = [
    { command: "app.state", input: {} },
    {
      command: "sessions.resolve",
      input: { targets: [{ kind: "project", sessionId: targetId }], resolved: true },
    },
    { command: "sessions.info", input: { sessionId: targetId } },
  ];
  let turns = 0;
  const toolResults: string[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    response.writeHead(200, { "content-type": "text/event-stream" });
    if (isUtilityRequest(body) || !body.includes("RESOLVE_TARGET")) {
      response.end(fixtureTextReply("Fixture"));
      return;
    }
    const last = (
      JSON.parse(body) as { messages: { role: string; content: unknown }[] }
    ).messages.at(-1);
    if (last?.role === "tool") toolResults.push(JSON.stringify(last.content));
    const turn = turns++;
    await windowClosed.promise;
    const call = calls[turn];
    response.end(call ? fixtureCakeCall(`call-${turn}`, call) : fixtureTextReply("Done"));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fixture unavailable");
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    const sessions = cakeWorkspaceSessionDirectory(project, join(cakeHome, "pi", "sessions"));
    for (const path of [project, sessions, join(cakeHome, "state"), join(directory, "home")])
      await mkdir(path, { recursive: true });
    await writeFixtureModels(cakeHome, { baseUrl: `http://127.0.0.1:${address.port}/v1` });
    await writeFile(
      join(sessions, `2026-01-01T00-00-00-000Z_${targetId}.jsonl`),
      [
        { type: "session", version: 3, id: targetId, timestamp, cwd: project },
        { type: "session_info", id: "name", parentId: null, timestamp, name: "Finished work" },
        {
          type: "message",
          id: "question",
          parentId: "name",
          timestamp,
          message: { role: "user", content: [{ type: "text", text: "Implement" }], timestamp: 0 },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n") + "\n",
    );
    await writeFile(
      join(cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 9,
        data: {
          ...defaultApplicationState(),
          ...fixtureDefaultPreset(),
          projects: [
            { path: project, name: "Project", addedAt: timestamp, lastOpenedAt: timestamp },
          ],
        },
      }),
    );
    app = await electron.launch({
      args: [repository],
      cwd: repository,
      env: {
        ...process.env,
        HOME: join(directory, "home"),
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_HOME: cakeHome,
        CAKE_ELECTRON_USER_DATA: join(directory, "user-data"),
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    const page = await app.firstWindow();
    await openProjectChat(page, "Project");
    const input = page.getByRole("combobox", { name: "Message Project Chat" });
    await input.click();
    await input.pressSequentially("RESOLVE_TARGET");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await input.press("Enter");
    await expect.poll(() => turns).toBe(1);

    const closed = page.waitForEvent("close");
    await app.evaluate(({ BrowserWindow }) => {
      for (const window of BrowserWindow.getAllWindows()) window.destroy();
    });
    await closed;
    windowClosed.resolve();

    await expect.poll(() => toolResults.length, { timeout: 20_000 }).toBe(3);
    // A window-owned command confirms that no desktop controls this chat.
    expect(toolResults[0]).toContain("No eligible desktop controls CakeChatSession");
    expect(toolResults[1]).toContain(targetId);
    expect(toolResults[1]).not.toContain("No eligible desktop");
    expect(toolResults[2]).toMatch(/lifecycle[^a-z]+resolved/);
  } finally {
    windowClosed.resolve();
    await app?.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(directory, { recursive: true, force: true });
  }
});
