import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test, type ElectronApplication } from "@playwright/test";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { windowState } from "../fixtures/window-state";
import { openSession, openSettings } from "./fixtures/workspace-navigation";

const repository = resolve(import.meta.dirname, "../..");
const sessionId = "00000000-0000-4000-8000-000000000001";

async function editorState(application: ElectronApplication) {
  const editor = application
    .context()
    .pages()
    .find((page) => /\/editor\/\d+\/[a-f0-9]+\//.test(page.url()));
  if (!editor) return undefined;
  return {
    url: editor.url(),
    state: await editor.evaluate(() => ({
      tabs: [...document.querySelectorAll(".tab.active")].map((tab) => tab.textContent?.trim()),
      text: [...document.querySelectorAll(".view-lines")]
        .map((lines) => lines.textContent)
        .join(" "),
      workbench: !!document.querySelector(".monaco-workbench"),
    })),
  };
}

test("separate Node backend serves a real leased code-server workbench to remote Electron", async () => {
  test.setTimeout(120_000);
  const directory = await mkdtemp(join(tmpdir(), "cake-remote-editor-"));
  const home = join(directory, "server");
  const project = join(directory, "server-project");
  const userData = join(directory, "desktop");
  const localHome = join(directory, "must-not-acquire-local-backend");
  const sessionDirectory = cakeWorkspaceSessionDirectory(project, join(home, "pi", "sessions"));
  await Promise.all(
    [project, userData, join(home, "state"), sessionDirectory].map((path) =>
      mkdir(path, { recursive: true }),
    ),
  );
  await writeFile(
    join(project, "hello.ts"),
    "export const remoteValue = 42;\nexport const second = 7;\n",
  );
  // Bound TypeScript’s ancestor package discovery to this fixture.
  await writeFile(
    join(project, "package.json"),
    JSON.stringify({ name: "remote-editor-fixture", private: true }),
  );
  const timestamp = new Date(0).toISOString();
  await writeFile(
    join(home, "state", "application.json"),
    JSON.stringify({
      schemaVersion: 1,
      projects: [
        { path: project, name: "Remote editor", addedAt: timestamp, lastOpenedAt: timestamp },
      ],
      vscodeServerPath: "/opt/homebrew/bin/code-server",
    }),
  );
  await writeFile(
    join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
    [
      { type: "session", version: 3, id: sessionId, timestamp, cwd: project },
      {
        type: "message",
        id: "user",
        parentId: null,
        timestamp,
        message: {
          role: "user",
          content: [{ type: "text", text: "Remote editor fixture" }],
          timestamp: 0,
        },
      },
      {
        type: "message",
        id: "answer",
        parentId: "user",
        timestamp,
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Open [hello.ts](hello.ts#L1-L2)." }],
          api: "openai-completions",
          provider: "test",
          model: "test",
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "stop",
          timestamp: 0,
        },
      },
    ]
      .map((entry) => JSON.stringify(entry))
      .join("\n") + "\n",
  );
  const backend = spawn(process.execPath, [join(repository, "out/server/main.mjs")], {
    cwd: directory,
    env: {
      PATH: process.env.PATH,
      HOME: directory,
      // Keep VS Code’s temporary IPC files inside the fixture.
      TMPDIR: directory,
      CAKE_HOME: home,
      PI_CODING_AGENT_DIR: join(home, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
      CAKE_SERVER_ENABLED: "true",
      CAKE_SERVER_ALLOW_MISSING_ORIGIN: "true",
      CAKE_SERVER_PORT: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  backend.stderr.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  const exited = new Promise<void>((resolve) => backend.once("exit", () => resolve()));
  // test-time: watchdog — Terminate the remote VS Code backend on timeout.
  const watchdog = setTimeout(() => backend.kill("SIGKILL"), 115_000);
  let application: ElectronApplication | undefined;
  let observer: ElectronApplication | undefined;
  try {
    const url = await new Promise<string>((resolve, reject) => {
      backend.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        const address = /ws:\/\/127\.0\.0\.1:\d+\/rpc/.exec(output)?.[0];
        if (address) resolve(address);
      });
      backend.once("exit", () => reject(new Error(output)));
      backend.once("error", reject);
    });
    await writeFile(join(userData, "desktop-host.json"), JSON.stringify({ kind: "remote", url }));
    const presentation = join(
      userData,
      "remote-hosts",
      createHash("sha256").update(url).digest("hex"),
    );
    await mkdir(presentation, { recursive: true });
    await writeFile(
      join(presentation, "window-state.json"),
      windowState({ project, sessionId, theme: "dark" }),
    );
    application = await electron.launch({
      args: [repository],
      cwd: repository,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: userData,
        CAKE_HOME: localHome,
        PI_CODING_AGENT_DIR: join(localHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
        CAKE_VSCODE_SERVER_PATH: "/must-not-launch-local-code-server",
      },
    });
    const app = application;
    const page = await app.firstWindow();
    await app.evaluate(({ session }) => {
      const requests: { url: string; status: number }[] = [];
      Reflect.set(globalThis, "editorRequests", requests);
      session.defaultSession.webRequest.onCompleted(
        { urls: ["http://127.0.0.1/*", "ws://127.0.0.1/*"] },
        (details) => requests.push({ url: details.url, status: details.statusCode }),
      );
    });
    // Launch starts in global Cake Chat (40566199); open the seeded remote Session.
    await openSession(page, "Remote editor fixture");
    await expect(page.getByLabel("Message", { exact: true })).toBeVisible({ timeout: 25_000 });
    await app.evaluate(() => {
      const fs = process.getBuiltinModule("node:fs/promises");
      const childProcess = process.getBuiltinModule("node:child_process");
      const violations: string[] = [];
      Reflect.set(globalThis, "nativeEditorViolations", violations);
      for (const name of [
        "readFile",
        "writeFile",
        "realpath",
        "readdir",
        "stat",
        "lstat",
        "access",
        "mkdir",
      ]) {
        const original = Reflect.get(fs, name);
        if (typeof original !== "function") throw new Error("Missing filesystem function");
        Reflect.set(fs, name, (...args: unknown[]) => {
          const path = String(args[0]);
          if (path.includes("/server-project") || path.includes("/server/cache/vscode-editor")) {
            violations.push(path);
            throw new Error("Remote native host accessed a server path");
          }
          return Reflect.apply(original, fs, args);
        });
      }
      const spawn = childProcess.spawn;
      childProcess.spawn = new Proxy(spawn, {
        apply(target, self, args) {
          if (/code-server|openvscode/.test(String(args[0]))) {
            violations.push(String(args[0]));
            throw new Error("Remote native host spawned an editor");
          }
          return Reflect.apply(target, self, args);
        },
      });
      process.getBuiltinModule("node:module").syncBuiltinESMExports();
    });
    const observerData = join(directory, "observer");
    const observerPresentation = join(
      observerData,
      "remote-hosts",
      createHash("sha256").update(url).digest("hex"),
    );
    await mkdir(observerPresentation, { recursive: true });
    await writeFile(
      join(observerData, "desktop-host.json"),
      JSON.stringify({ kind: "remote", url }),
    );
    await writeFile(
      join(observerPresentation, "window-state.json"),
      await readFile(join(presentation, "window-state.json")),
    );
    // A second remote desktop stays open beside the first to observe the exclusive editor lease.
    observer = await electron.launch({
      alongsideCurrentApplication: true,
      args: [repository],
      cwd: repository,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: observerData,
        CAKE_HOME: join(directory, "observer-backend-must-not-exist"),
        PI_CODING_AGENT_DIR: join(directory, "observer-backend-must-not-exist", "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    const observerPage = await observer.firstWindow();
    // Each desktop launches into global Cake Chat (40566199); open the same remote Session.
    await openSession(observerPage, "Remote editor fixture");
    await expect(observerPage.getByRole("link", { name: "hello.ts", exact: true })).toBeVisible({
      timeout: 25_000,
    });
    await page.getByRole("link", { name: "hello.ts", exact: true }).click();
    await expect(page.getByRole("region", { name: "VS Code workspace" })).toBeVisible({
      timeout: 25_000,
    });
    await expect
      .poll(() => editorState(app), { timeout: 45_000 })
      .toMatchObject({ state: { workbench: true } });
    await expect
      .poll(() => editorState(app), { timeout: 20_000 })
      .toMatchObject({
        state: { tabs: ["hello.ts"], text: expect.stringContaining("remoteValue") },
      });
    const state = await editorState(app);
    expect(state?.url).toContain(url.replace("ws:", "http:").replace("/rpc", "/editor/"));
    await expect(
      page
        .locator('[aria-label="Editor selections"]')
        .getByRole("button", { name: /Reveal .*hello\.ts/ }),
    ).toBeVisible();
    const editor = app
      .context()
      .pages()
      .find((page) => page.url().includes("/editor/"));
    if (!editor) throw new Error("No native editor target");
    await editor.locator(".view-lines").first().click();
    await editor.keyboard.press("Meta+a");
    await editor.keyboard.press("Meta+Shift+P");
    await editor.locator(".quick-input-widget input").fill(">Cake: Add annotation");
    await expect(editor.getByRole("option", { name: /Cake: Add annotation/ })).toBeVisible();
    await editor.keyboard.press("Enter");
    await editor.locator(".quick-input-widget input").fill("Selected on the remote desktop");
    await editor.keyboard.press("Enter");
    const sourceAttachment = page
      .locator("form")
      .getByRole("button", { name: /^hello\.ts/ })
      .last();
    await expect(sourceAttachment).toBeVisible();
    await sourceAttachment.click();
    await expect(page.getByText("Selected on the remote desktop", { exact: true })).toBeVisible();
    await expect(
      observerPage.getByText("Selected on the remote desktop", { exact: true }),
    ).toHaveCount(0);
    // The preview popover covers the composer; its attachment tile toggles it closed.
    await sourceAttachment.click();
    await expect(page.getByText("Selected on the remote desktop", { exact: true })).toHaveCount(0);
    await page.getByRole("combobox", { name: "Message", exact: true }).click();
    await editor.locator(".view-lines").first().click();
    await editor.keyboard.press("Meta+End");
    await editor.keyboard.type("\nexport const editedRemotely = true;\n");
    await editor.keyboard.press("Meta+s");
    await expect
      .poll(() => readFile(join(project, "hello.ts"), "utf8"))
      .toContain("editedRemotely");
    await openSettings(page);
    await page.getByRole("button", { name: /^Appearance/ }).click();
    await page.getByRole("button", { name: "Light", exact: true }).click();
    await page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await expect
      .poll(() =>
        editor.locator(".monaco-workbench").evaluate((element) => element.classList.contains("vs")),
      )
      .toBe(true);
    // The shell's mode switcher returns to Chat; VS Code has no Back to Agent action (d34db73a).
    await page.getByRole("button", { name: "Main", exact: true }).click();
    await expect(page.getByRole("region", { name: "VS Code workspace" })).toBeHidden();
    // Hiding presentation does not surrender its exclusive backend lease.
    await observerPage.getByRole("link", { name: "hello.ts", exact: true }).click();
    await expect(observerPage.getByText(/already open in another desktop/).first()).toBeVisible();
    await page.keyboard.press(process.platform === "darwin" ? "Meta+Shift+G" : "Control+Shift+G");
    await expect.poll(() => editor.locator("body").innerText()).toContain("SOURCE CONTROL");
    const requests = await app.evaluate((): { url: string; status: number }[] =>
      Reflect.get(globalThis, "editorRequests"),
    );
    expect(
      requests.some(
        (request) =>
          request.url.includes("/editor/") &&
          request.url.endsWith("/workbench.js") &&
          request.status === 200,
      ),
    ).toBe(true);
    expect(
      requests.filter(
        (request) =>
          request.url.startsWith("ws:") &&
          request.url.includes("/editor/") &&
          request.status === 101,
      ).length,
    ).toBeGreaterThanOrEqual(2);
    expect(await app.evaluate(() => Reflect.get(globalThis, "nativeEditorViolations"))).toEqual([]);
    // Remote desktop diagnostics are local; backend agent/editor state is not.
    expect(await readdir(localHome)).toEqual(["logs"]);
    expect(await readFile(join(project, "hello.ts"), "utf8")).toContain("remoteValue");
    if (!state) throw new Error("Missing leased editor address");
    await application.close();
    application = undefined;
    await expect.poll(async () => (await fetch(state.url)).status).toBe(403);
    // The editor error's own recovery control (embedded-editor.tsx), not the mode switcher.
    await observerPage
      .getByRole("alert")
      .getByRole("button", { name: "Back to agent", exact: true })
      .click();
    await observerPage.getByRole("link", { name: "hello.ts", exact: true }).click();
    const second = observer;
    // A new desktop loads a fresh workbench even when the backend process is retained.
    // Use the same readiness boundary as the first viewer before checking its restored file.
    await expect
      .poll(() => editorState(second), { timeout: 45_000 })
      .toMatchObject({ state: { workbench: true } });
    await expect
      .poll(() => editorState(second), { timeout: 20_000 })
      .toMatchObject({
        state: { tabs: ["hello.ts"], text: expect.stringContaining("editedRemotely") },
      });
    const reopened = await editorState(second);
    if (!reopened) throw new Error("Missing reopened editor");
    expect(reopened.url).not.toBe(state.url);
    expect((await fetch(reopened.url)).status).toBe(200);
    expect(await readFile(join(project, "hello.ts"), "utf8")).toContain("editedRemotely");
    expect(await readdir(join(directory, "observer-backend-must-not-exist"))).toEqual(["logs"]);
  } finally {
    await observer?.close();
    await application?.close();
    clearTimeout(watchdog);
    if (backend.exitCode === null && backend.signalCode === null) backend.kill("SIGTERM");
    await exited;
    await rm(directory, { recursive: true, force: true });
  }
});
