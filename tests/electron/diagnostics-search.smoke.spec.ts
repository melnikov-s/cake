import { execFileSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { McpClient, StreamableHttpTransport } from "@earendil-works/pi-mcp";
import { chromium, expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import type { DiagnosticsSearchInput } from "../../src/contracts/diagnostics/diagnostics-search";
import {
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "./fixtures/fixture-model";
import { projectName, seedChurnProfile } from "./fixtures/session-churn";
import {
  createSessionInProject,
  openSettings,
  showSessions,
} from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");

async function freePort() {
  const reservation = createServer();
  await new Promise<void>((done) => reservation.listen(0, "127.0.0.1", done));
  const address = reservation.address();
  await new Promise((done) => reservation.close(done));
  if (!address || typeof address === "string") throw new Error("Missing test port");
  return address.port;
}

/** A `git` that takes six seconds once after `hold/git` was created. */
async function slowGit(directory: string) {
  const bin = join(directory, "bin");
  const hold = join(directory, "hold");
  await mkdir(bin);
  await writeFile(
    join(bin, "git"),
    `#!/bin/sh\nif rmdir "${hold}" 2>/dev/null; then sleep 6; fi\nexec /usr/bin/git "$@"\n`,
    { mode: 0o755 },
  );
  // macOS checks a new executable when it first runs, which must not happen during the test.
  execFileSync(join(bin, "git"), ["--version"]);
  return { bin, holdNext: () => mkdir(hold) };
}

/**
 * Four planted problems, each found and explained with nothing but `diagnostics.search`: what
 * failed or was slow, where in the code, and what the user did to start it.
 */
test("traces planted failures to their cause and the action behind them", async ({}, testInfo) => {
  test.setTimeout(180_000);
  const directory = await mkdtemp(join(tmpdir(), "cake-diagnostics-"));
  const model = await startFixtureModelServer({ assistant: () => fixtureTextReply("Answered.") });
  const profile = await seedChurnProfile(directory, 2);
  const project = join(directory, "project");
  const author = ["-c", "user.name=Test", "-c", "user.email=test@localhost"];
  execFileSync("git", ["init", "-q", project]);
  execFileSync("git", ["-C", project, ...author, "commit", "-qm", "First", "--allow-empty"]);
  const git = await slowGit(directory);
  await writeFixtureModels(profile.cakeHome, { baseUrl: model.baseUrl });
  const port = await freePort();
  const token = "a1".repeat(32);
  const state = join(profile.cakeHome, "state");
  await writeFile(
    join(state, "mcp-server.json"),
    JSON.stringify({ version: 2, configuration: { enabled: true, port }, token }),
  );
  await writeFile(
    join(profile.userData, "desktop-sharing.json"),
    JSON.stringify({ version: 1, preferences: { bind: "127.0.0.1", port: 0 } }),
  );
  const application = await electron.launch({
    args: [repositoryRoot],
    cwd: repositoryRoot,
    env: {
      ...process.env,
      PATH: `${git.bin}:${process.env.PATH}`,
      HOME: profile.home,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_ELECTRON_USER_DATA: profile.userData,
      CAKE_HOME: profile.cakeHome,
      PI_CODING_AGENT_DIR: profile.piHome,
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  const client = new McpClient({ name: "diagnostics-test", version: "1" });
  const shown: string[] = [];
  const search = async (input: DiagnosticsSearchInput) => {
    const result = await client.callTool("cake", { command: "diagnostics.search", input });
    const text = result.content.map((part) => ("text" in part ? part.text : "")).join("\n");
    shown.push(`> diagnostics.search ${JSON.stringify(input)}\n${text}\n`);
    return text;
  };
  /** The full detail of the only entry that matches. */
  const explain = async (input: DiagnosticsSearchInput) => {
    let ids: string[] = [];
    await expect(async () => {
      const list = await search(input);
      ids = [...list.matchAll(/\t(\d{8}T\S+|log-\S+)$/gm)].map(([, id]) => id!);
      expect(ids).toHaveLength(1);
    })
      .toPass({ timeout: 30_000 })
      .catch(async (error: unknown) => {
        // What Cake did instead is in diagnostics.txt.
        await search({ kinds: ["operation"], operation: "RpcServer.", limit: 50 });
        await search({ kinds: ["operation"], operation: "Git.run" });
        await search({});
        throw error;
      });
    return search({ id: ids[0]! });
  };
  try {
    const page = await application.firstWindow();
    page.setDefaultTimeout(20_000);
    await page.setViewportSize({ width: 1280, height: 900 });
    await showSessions(page);
    await client.connect(
      new StreamableHttpTransport({
        url: `http://127.0.0.1:${port}/mcp`,
        headers: { Authorization: `Bearer ${token}` },
        openGetStream: false,
      }),
    );

    // A slow operation: git hangs for six seconds when choosing a project reads its changes.
    await git.holdNext();
    await createSessionInProject(page, new RegExp(projectName));
    const slow = await explain({ kinds: ["trace"], operation: "inspectChanges" });
    // At least the six seconds; a busy computer adds to them.
    const seconds = String.raw`(?:[6-9]\d{3}(?:\.\d)? ms|\d{2,}\.\d s)`;
    expect(slow).toMatch(
      new RegExp(` slow: CakeRpcServer.managedWorktrees.inspectChanges after ${seconds}`),
    );
    expect(slow).toContain('"cake.action":"click option"');
    expect(slow).toMatch(new RegExp(` ${seconds} Git.run git=rev-parse`));

    // A window error: Cake's own code does not handle a clipboard that refuses.
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    await composer.fill("Private words of a chat");
    await composer.press("Enter");
    await expect(page.getByText("Answered.", { exact: true }).last()).toBeVisible();
    await page.evaluate(() => {
      navigator.clipboard.writeText = () => Promise.reject(new TypeError("Private words"));
    });
    await page.getByRole("button", { name: "Copy response", exact: true }).last().click();
    const rejection = await explain({ operation: "Window error", error: "TypeError" });
    expect(rejection).toMatch(
      /Window error TypeError at onClick out\/renderer\/assets\/\S+:\d+:\d+/,
    );
    expect(rejection).toContain('"action":"click button"');

    // A backend failure: the folder that settings are saved in cannot be written.
    await openSettings(page);
    await page.getByRole("button", { name: "MCP servers", exact: true }).click();
    await chmod(state, 0o555);
    await page.getByRole("button", { name: "Apply port", exact: true }).click();
    const failure = await explain({ kinds: ["trace"], operation: "serverConfigure" });
    await chmod(state, 0o755);
    expect(failure).toContain("failed: CakeRpcServer.mcpSettings.serverConfigure");
    expect(failure).toMatch(/atomicWriteFile \[failed AtomicFileFailure .* PermissionDenied/);
    expect(failure).toContain('"cake.action":"click button"');
    expect(failure).toContain("Window request failed LocalMcpError");
    await page.getByRole("button", { name: "Back to chat", exact: true }).click();

    // The same in the browser version: the browser's own report leads to the backend's trace.
    await page
      .getByRole("button", { name: /^Browser sharing: Offline/ })
      .first()
      .click();
    const panel = page.getByRole("dialog", { name: "Browser sharing" });
    await panel.getByRole("button", { name: "Go online", exact: true }).click();
    await expect(panel.getByRole("status")).toHaveText("Online without sign-in");
    const url = /http:\/\/127\.0\.0\.1:\d+\//.exec(await panel.innerText())?.[0];
    if (!url) throw new Error("Missing browser address");
    const browser = await chromium.launch({ channel: "chromium-headless-shell" });
    try {
      const remote = await browser.newPage();
      remote.setDefaultTimeout(20_000);
      await remote.goto(url);
      await openSettings(remote);
      const duplicate = remote.getByRole("button", { name: /^Duplicate/ }).first();
      await expect(duplicate).toBeVisible();
      await chmod(state, 0o555);
      await duplicate.click();
      const report = await explain({ kinds: ["log"], operation: "modelPresets.create" });
      await chmod(state, 0o755);
      expect(report).toContain("Window request failed ApplicationWriteError source=browser");
      expect(report).toContain('"action":"click button"');
      const trace = /^trace ([0-9a-f]{32})$/m.exec(report)?.[1];
      const cause = await explain({ kinds: ["trace"], trace: trace! });
      expect(cause).toContain("failed: BackendRpcServer.modelPresets.create");
      expect(cause).toMatch(/atomicWriteFile \[failed AtomicFileFailure .* PermissionDenied/);
    } finally {
      await browser.close();
    }
    await search({});
    expect(shown.join("\n")).not.toMatch(/Private words|cake-diagnostics-/);
  } finally {
    await writeFile(testInfo.outputPath("diagnostics.txt"), shown.join("\n"));
    await client.close();
    await application.close();
    await model.close();
    await chmod(state, 0o755);
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
});
