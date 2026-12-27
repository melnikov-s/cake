import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";

const project = "Editor secret fixture";

// Electron attaches the server's secret below the page, also to sockets and service workers.
// Only real Chromium with a real code-server shows that the whole editor gets through.
test("the desktop editor edits, runs a terminal and shows a web view on a server that refuses everyone else", async () => {
  test.skip(
    !existsSync("/opt/homebrew/bin/code-server"),
    "Requires a local code-server installation",
  );
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), "cake-vscode-secret-"));
  const cakeHome = join(root, "cake-home");
  const projectPath = join(root, "project");
  const userData = join(root, "user-data");
  const timestamp = new Date(0).toISOString();
  await Promise.all(
    [projectPath, userData, join(cakeHome, "state")].map((path) =>
      mkdir(path, { recursive: true }),
    ),
  );
  await writeFile(join(projectPath, "notes.md"), "# Rendered heading\n");
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      schemaVersion: 1,
      vscodeServerPath: "/opt/homebrew/bin/code-server",
      projects: [{ path: projectPath, name: project, addedAt: timestamp, lastOpenedAt: timestamp }],
    }),
  );
  const repository = resolve(import.meta.dirname, "../..");
  const application = await electron.launch({
    args: [repository],
    cwd: repository,
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_ELECTRON_USER_DATA: userData,
      CAKE_HOME: cakeHome,
      PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
      // VS Code runs the shell's startup files before any extension. The developer's own can
      // take over ten seconds, which delays the preview below and sometimes loses its shortcut.
      SHELL: "/bin/zsh",
      ZDOTDIR: root,
    },
  });
  try {
    const page = await application.firstWindow();
    // Only the editor's own session may be authorized. Record what its server answers.
    await application.evaluate(({ session }) => {
      const responses: { url: string; status: number }[] = [];
      Reflect.set(globalThis, "editorResponses", responses);
      session
        .fromPartition("cake-editor")
        .webRequest.onCompleted((details) =>
          responses.push({ url: details.url, status: details.statusCode }),
        );
    });
    const responses = () =>
      application.evaluate((): { url: string; status: number }[] =>
        Reflect.get(globalThis, "editorResponses"),
      );
    await page
      .getByRole("button", { name: `Open Project Chat for ${project}`, exact: true })
      .click();
    await page.getByRole("button", { name: "VS Code", exact: true }).click();
    const findEditor = () =>
      application
        .context()
        .pages()
        .find((candidate) => /^http:\/\/127\.0\.0\.1:\d+\//.test(candidate.url()));
    await expect.poll(() => findEditor() !== undefined, { timeout: 30_000 }).toBe(true);
    const editor = findEditor();
    if (!editor) throw new Error("No desktop editor");
    await expect(editor.locator(".monaco-workbench")).toBeVisible({ timeout: 30_000 });
    expect(new URL(editor.url()).pathname).toBe("/");

    await editor.getByRole("treeitem", { name: "notes.md" }).dblclick({ timeout: 20_000 });
    await expect(editor.locator(".tab.active")).toContainText("notes.md");
    await editor.locator(".view-lines").first().click();
    await editor.keyboard.press("Meta+End");
    await editor.keyboard.type("Saved from the desktop.");
    await editor.keyboard.press("Meta+s");
    await expect
      .poll(() => readFile(join(projectPath, "notes.md"), "utf8"))
      .toContain("Saved from the desktop.");

    await editor.keyboard.press("Meta+Shift+v");
    await expect
      .poll(
        async () =>
          (
            await Promise.all(
              editor.frames().map((frame) =>
                frame
                  .locator("h1")
                  .allInnerTexts()
                  .catch(() => []),
              ),
            )
          ).flat(),
        { timeout: 20_000 },
      )
      .toContain("Rendered heading");

    await editor.keyboard.press("Control+Backquote");
    await expect(editor.locator(".terminal-wrapper .xterm")).toBeVisible({ timeout: 20_000 });
    await editor.locator(".terminal-wrapper .xterm").click();
    await editor.keyboard.type("echo ran-in-terminal > terminal.txt; env > env.txt\n");
    await expect
      .poll(() => readFile(join(projectPath, "terminal.txt"), "utf8").catch(() => ""), {
        timeout: 20_000,
      })
      .toContain("ran-in-terminal");
    await expect
      .poll(() => readFile(join(projectPath, "env.txt"), "utf8").catch(() => ""))
      .not.toBe("");
    expect(await readFile(join(projectPath, "env.txt"), "utf8")).not.toMatch(/HASHED_PASSWORD/);

    // Sign out exists because the server has a password. It must only reload the editor.
    await editor.evaluate(() => location.assign("./logout?base=.&href=" + location.href));
    await expect(editor.locator(".monaco-workbench")).toBeVisible({ timeout: 30_000 });
    expect(editor.url()).not.toContain("login");

    const seen = await responses();
    expect(seen.filter(({ url, status }) => url.startsWith("ws:") && status === 101)).not.toEqual(
      [],
    );
    expect(seen.filter(({ status }) => status === 401 || status === 403)).toEqual([]);
    expect(await editor.evaluate(() => document.cookie)).not.toContain("code-server-session");

    // Cake's own page and any other local program have no secret.
    const address = new URL("/", editor.url()).href;
    const fromCakePage = await application.evaluate(
      async ({ session }, url) => (await session.defaultSession.fetch(url)).text(),
      address,
    );
    expect(fromCakePage).toContain('class="login-form"');
    expect((await fetch(address)).url).toContain("/login");
  } finally {
    await application.close();
    await rm(root, { recursive: true, force: true });
  }
});
