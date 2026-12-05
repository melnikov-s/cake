import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createConnection, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { resolveCakePaths } from "../../src/config/CakePaths";
import { workingDirectorySessionPath } from "../../src/services/storage/session-files";
import { discoveryDirectory, socketPath } from "../../src/local-cli/endpoint";
import { version, type InstanceInfo } from "../../src/local-cli/protocol";
import { writeFixtureModels } from "./fixtures/fixture-model";

const root = resolve(import.meta.dirname, "../..");
const packaged = process.env.CAKE_PACKAGED_APP;
const prompt = "Transcript fixture only, never echoed in CLI Activity";
const label = "CLI write fixture payload";
const exec = promisify(execFile);

async function unusedPort() {
  const server = createServer();
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const address = server.address();
  await new Promise<void>((closed) => server.close(() => closed()));
  if (!address || typeof address === "string") throw new Error("No debug port");
  return address.port;
}

test("clean shell discovers Cake, dispatches through its registry, and cannot claim Session authority", async ({}, testInfo) => {
  test.setTimeout(90_000);
  const dir = await mkdtemp(join(tmpdir(), "cake-cli-smoke-"));
  const home = join(dir, "home");
  const project = join(dir, "project");
  const profile = join(dir, "desktop");
  const debugProfile = join(dir, "debug");
  const appContents = packaged ? join(resolve(packaged), "Contents") : undefined;
  const executable = appContents ? join(appContents, "Resources/bin/cake") : join(root, "bin/cake");
  const cli = async (...args: string[]) => {
    const options = {
      cwd: dir,
      env: { HOME: dir, PATH: "/usr/bin:/bin" },
      timeout: 18_000,
      maxBuffer: 5_000_000,
    };
    try {
      const { stdout } = await exec(
        "/bin/sh",
        ["-c", 'exec "$@"', "test-shell", executable, ...args],
        options,
      );
      return { code: 0, body: JSON.parse(stdout) };
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("stdout" in error) ||
        typeof error.stdout !== "string" ||
        !error.stdout
      )
        throw error;
      return { code: "code" in error ? error.code : undefined, body: JSON.parse(error.stdout) };
    }
  };
  const list = async (): Promise<InstanceInfo[]> => {
    const { body } = await cli("instances");
    expect(body.ok).toBe(true);
    return body.instances;
  };
  const launch = (userData: string, cakeHome: string, debugPort?: number) =>
    electron.launch({
      args: [
        ...(appContents ? [] : [root]),
        ...(debugPort ? [`--remote-debugging-port=${debugPort}`] : []),
      ],
      ...(appContents ? { executablePath: join(appContents, "MacOS/Cake") } : null),
      alongsideCurrentApplication: debugPort !== undefined,
      cwd: dir,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: userData,
        CAKE_HOME: cakeHome,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
        ELECTRON_RENDERER_URL: "",
      },
    });
  let application: Awaited<ReturnType<typeof launch>> | undefined;
  let debug: typeof application;
  try {
    const baseline = await list();
    if (baseline.length === 0)
      expect(await cli("tools")).toMatchObject({ code: 1, body: { code: "instance-unavailable" } });
    expect(await cli("--instance", "0".repeat(32), "tools")).toMatchObject({
      code: 1,
      body: { code: "instance-unavailable" },
    });
    await mkdir(project);
    await mkdir(join(home, "state"), { recursive: true });
    await writeFile(
      join(home, "state/application.json"),
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          {
            path: project,
            name: "CLI fixture",
            addedAt: new Date(0).toISOString(),
            lastOpenedAt: new Date(0).toISOString(),
          },
        ],
      }),
    );
    const paths = resolveCakePaths({
      env: { CAKE_HOME: home },
      piAgentDirectory: join(home, "pi"),
    });
    const session = SessionManager.create(
      project,
      workingDirectorySessionPath(project, paths.piSessions),
    );
    session.appendModelChange("fixture", "fixture-model");
    session.appendSessionInfo("Local CLI fixture session");
    session.appendMessage({ role: "user", content: prompt, timestamp: Date.now() });
    session.appendMessage({
      role: "assistant",
      content: [{ type: "text", text: "Recorded." }],
      api: "openai-completions",
      provider: "fixture",
      model: "fixture-model",
      stopReason: "stop",
      timestamp: Date.now(),
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
    });
    await writeFixtureModels(home, { baseUrl: "http://127.0.0.1:1/v1" });
    application = await launch(profile, home);
    const page = await application.firstWindow();
    const instance = (await list()).find((entry) => entry.profile === profile);
    expect(instance).toMatchObject({ launch: packaged ? "release" : "preview", host: "local" });
    if (!instance) throw new Error("Fixture instance not discovered");
    const selection = ["--instance", instance.id];
    // With no other apps this hits automatic discovery; never dispatch to an unrelated live app.
    const catalog = await cli(...(baseline.length ? selection : []), "tools");
    expect(catalog).toMatchObject({
      code: 0,
      body: {
        command: "tools.list",
        result: expect.arrayContaining([
          expect.objectContaining({
            command: "sessions.info",
            inputSchema: expect.objectContaining({ required: ["sessionId"] }),
          }),
          expect.objectContaining({ command: "worktrees.merge" }),
          expect.objectContaining({ command: "notifications.send" }),
        ]),
      },
    });
    expect(await cli(...selection, "call", "sessions.info.help")).toMatchObject({
      code: 0,
      body: { result: expect.stringContaining("Input schema:") },
    });
    const call = (command: string, input: object = {}) =>
      cli(...selection, "call", command, JSON.stringify(input));
    for (const command of ["settings.widgets.install", "automations.trigger"]) {
      expect(await call(`${command}.help`)).toMatchObject({
        code: 0,
        body: { result: expect.stringContaining("Input schema:") },
      });
    }
    expect(await call("settings.widgets.list")).toMatchObject({
      code: 0,
      body: { result: { ok: true, value: { items: [] } } },
    });
    expect(await call("automations.list")).toMatchObject({
      code: 0,
      body: { result: { ok: true, items: [] } },
    });
    expect(
      await call("sessions.list", { projectPath: project, query: "Local CLI fixture session" }),
    ).toMatchObject({
      code: 0,
      body: {
        result: {
          sessions: [
            expect.objectContaining({
              sessionId: session.getSessionId(),
              title: "Local CLI fixture session",
            }),
          ],
        },
      },
    });
    const read = await call("sessions.history", { sessionId: session.getSessionId() });
    expect(read).toMatchObject({ code: 0, body: { result: { ok: true } } });
    expect(JSON.stringify(read.body.result)).toContain(prompt);
    expect(await call("session-labels.add", { name: label, color: "blue" })).toMatchObject({
      code: 0,
      body: { result: { ok: true, label: { name: label } } },
    });
    expect(await call("session-labels.list", { query: label })).toMatchObject({
      code: 0,
      body: { result: { labels: [expect.objectContaining({ name: label })] } },
    });

    // Existing backend permission check, not a CLI-only string check. The request
    // cannot borrow a Project Session's Working Directory to access Project MCP.
    expect(await call("settings.mcp.get", { scope: "project" })).toMatchObject({
      code: 1,
      body: {
        error: expect.stringContaining("Project MCP scope requires the calling Project Session"),
      },
    });
    expect(
      await call("sessions.send", {
        sessionId: session.getSessionId(),
        text: "Must not be delivered",
      }),
    ).toMatchObject({
      code: 1,
      body: {
        result: { ok: false, error: expect.stringContaining("requires an actual calling Session") },
      },
    });
    expect(
      await call("sessions.cake", { sessionId: session.getSessionId(), command: "help" }),
    ).toMatchObject({
      code: 1,
      body: { error: expect.stringContaining("nested Cake calls run as that Session") },
    });
    expect(await call("projects.add", { path: dir })).toMatchObject({
      code: 1,
      body: { error: expect.stringContaining("requires user-selected project access") },
    });
    expect(await call("projects.info", { path: dir })).toMatchObject({ code: 1 });
    const endpoint = await socketPath(await discoveryDirectory(), instance.id);
    const forged = await new Promise<string>((done, reject) => {
      const socket = createConnection({ path: endpoint });
      let reply = "";
      socket.setEncoding("utf8");
      socket.once("connect", () =>
        socket.end(
          JSON.stringify({
            version,
            action: "call",
            envelope: { command: "sessions.send", input: { text: "spoofed" } },
            caller: { sessionId: "cake-chat" },
          }),
        ),
      );
      socket.on("data", (chunk) => {
        reply += chunk;
      });
      socket.on("error", reject);
      socket.once("end", () => done(reply));
    });
    expect(JSON.parse(forged)).toMatchObject({ response: { ok: false, code: "invalid-request" } });

    await page.getByRole("button", { name: "Activity history", exact: true }).click();
    const activity = page.getByRole("dialog", { name: "Activity history", exact: true });
    await activity.getByLabel("Event type").selectOption("cli-tool");
    await expect(
      activity.getByRole("listitem").filter({ hasText: "session-labels.add" }),
    ).toContainText("CLI tool call");
    await expect(
      activity.getByRole("listitem").filter({ hasText: "sessions.history" }),
    ).toContainText("CLI tool call");
    for (const secret of [prompt, label, project, "Must not be delivered", "spoofed"])
      await expect(activity).not.toContainText(secret);
    const screenshot = testInfo.outputPath("local-cli-activity.png");
    await page.screenshot({ path: screenshot, animations: "disabled" });
    await testInfo.attach("CLI Activity", { path: screenshot, contentType: "image/png" });

    debug = await launch(debugProfile, join(dir, "debug-home"), await unusedPort());
    await debug.firstWindow();
    const debugInstance = (await list()).find((entry) => entry.profile === debugProfile);
    expect(debugInstance).toMatchObject({ launch: "debug", host: "local" });
    if (!debugInstance) throw new Error("Debug instance not discovered");
    expect(await cli("tools")).toMatchObject({ code: 1, body: { code: "ambiguous-instance" } });
    expect(
      await cli(
        "--instance",
        debugInstance.id,
        "call",
        "session-labels.list",
        JSON.stringify({ query: label }),
      ),
    ).toMatchObject({ code: 0, body: { result: { labels: [] } } });
    expect(await call("session-labels.list", { query: label })).toMatchObject({
      code: 0,
      body: { result: { labels: [expect.objectContaining({ name: label })] } },
    });
    await debug.close();
    debug = undefined;
    expect(await cli("--instance", debugInstance.id, "tools")).toMatchObject({
      code: 1,
      body: { code: "instance-unavailable" },
    });
  } finally {
    await debug?.close();
    await application?.close();
    await rm(dir, { recursive: true, force: true });
  }
});
