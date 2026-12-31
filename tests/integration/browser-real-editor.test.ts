import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, expect } from "@playwright/test";
import { it } from "vitest";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { openBrowserSession } from "./fixtures/browser-navigation";

// Homebrew's installed code-server is a host qualification, not a CI dependency.
// Linux/other hosts skip rather than substituting a fake upstream as parity proof.
it.skipIf(!existsSync("/opt/homebrew/bin/code-server"))(
  "qualifies installed code-server against production browser RPC and isolated editor",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "cake-real-browser-editor-"));
    const home = join(root, "home");
    const project = join(root, "project");
    const sessionId = "00000000-0000-4000-8000-000000000001";
    const sessions = cakeWorkspaceSessionDirectory(project, join(home, "pi", "sessions"));
    await Promise.all(
      [project, join(home, "state"), sessions].map((path) => mkdir(path, { recursive: true })),
    );
    await writeFile(
      join(project, "qualification.ts"),
      "export const original = 42;\n" +
        Array.from({ length: 180 }, (_, line) => `// qualification line ${line + 2}\n`).join(""),
    );
    // Keep TypeScript package discovery inside the isolated qualification project.
    await writeFile(
      join(project, "package.json"),
      JSON.stringify({ name: "browser-editor-fixture", private: true }),
    );
    const timestamp = new Date(0).toISOString();
    await writeFile(
      join(home, "state", "application.json"),
      JSON.stringify({
        schemaVersion: 1,
        projects: [
          {
            path: project,
            name: "Editor qualification",
            addedAt: timestamp,
            lastOpenedAt: timestamp,
          },
        ],
        vscodeServerPath: "/opt/homebrew/bin/code-server",
      }),
    );
    await writeFile(
      join(sessions, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
      [
        { type: "session", version: 3, id: sessionId, timestamp, cwd: project },
        {
          type: "message",
          id: "user",
          parentId: null,
          timestamp,
          message: {
            role: "user",
            content: [{ type: "text", text: "Qualify browser editor" }],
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
            content: [{ type: "text", text: "Open [qualification.ts](qualification.ts#L1)." }],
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
    const backend = spawn(process.execPath, [resolve("out/server/main.mjs")], {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        HOME: root,
        CAKE_HOME: home,
        PI_CODING_AGENT_DIR: join(home, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
        CAKE_SERVER_ENABLED: "true",
        CAKE_SERVER_BROWSER_ENABLED: "true",
        CAKE_SERVER_PORT: "0",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    backend.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    const exited = new Promise<void>((done) => backend.once("exit", () => done()));
    // test-time: watchdog — Kill the editor backend if the browser hangs.
    const watchdog = setTimeout(() => backend.kill("SIGKILL"), 170_000);
    try {
      const origin = await new Promise<string>((done, fail) => {
        backend.stdout.on("data", (chunk: Buffer) => {
          output += chunk.toString();
          const match = /Cake browser chat at (http:\/\/127\.0\.0\.1:\d+\/)/.exec(output);
          if (match?.[1]) done(match[1]);
        });
        backend.once("exit", () => fail(new Error(output)));
        backend.once("error", fail);
      });
      const browser = await chromium.launch({ channel: "chromium-headless-shell" });
      try {
        const page = await browser.newPage();
        page.setDefaultTimeout(15_000);
        const diagnostics: string[] = [];
        let editorSockets = 0;
        page.on("pageerror", (error) => diagnostics.push(`pageerror ${error.message}`));
        page.on("console", (message) => {
          if (message.type() !== "error") return;
          const text = message.text();
          if (
            /Content Security Policy|Refused to|ServiceWorker|Extension host/i.test(text) &&
            !text.includes("/vsda/rust/web/vsda")
          )
            diagnostics.push(`console ${text}`);
        });
        page.on("requestfailed", (request) => {
          if (
            request.url().includes("/editor/") &&
            request.failure()?.errorText !== "net::ERR_ABORTED"
          )
            diagnostics.push(`requestfailed ${request.url()} ${request.failure()?.errorText}`);
        });
        page.on("websocket", (socket) => {
          if (socket.url().includes("/editor/")) {
            editorSockets++;
            socket.on("socketerror", (error) => diagnostics.push(`ws error ${String(error)}`));
          }
        });
        page.on("response", (response) => {
          if (response.url().includes("/editor/") && response.status() >= 400)
            diagnostics.push(`HTTP ${response.status()} ${response.url()}`);
        });
        await page.goto(origin);
        await openBrowserSession(page, sessionId);
        await expect(
          page.getByRole("link", { name: "qualification.ts", exact: true }),
        ).toBeVisible();
        await page.getByRole("link", { name: "qualification.ts", exact: true }).click();
        const frame = page.locator('iframe[title="VS Code workspace"]');
        try {
          await expect(frame).toHaveAttribute("src", /\/editor\/\d+\/[a-f0-9]{64}\//, {
            timeout: 30_000,
          });
        } catch (error) {
          throw new Error(
            `${String(error)}\nUI: ${await page.locator("body").innerText()}\nDiagnostics: ${diagnostics.join(" | ")}\nBackend: ${output}`,
            { cause: error },
          );
        }
        const src = await frame.getAttribute("src");
        if (!src) throw new Error("Missing leased editor URL");
        expect(new URL(src).origin).not.toBe(origin.slice(0, -1));
        expect((await page.request.get(new URL(new URL(src).pathname, origin).href)).status()).toBe(
          404,
        );
        expect((await page.request.get(new URL("/rpc", src).href)).status()).toBe(403);
        const editor = frame.contentFrame();
        const textIn = (where: typeof frame) =>
          where.innerText({ timeout: 2_000 }).then(
            (text) => text.replaceAll("\n", " / "),
            () => "unavailable",
          );
        const described = async (error: unknown) =>
          new Error(
            [
              String(error),
              `UI: ${await textIn(page.locator("body"))}`,
              `Frame count: ${await frame.count()}`,
              `Frame body: ${await textIn(editor.locator("body"))}`,
              `Leased URL status: ${(await page.request.get(src)).status()}`,
              `Diagnostics: ${diagnostics.join(" | ")}`,
              `Backend: ${output}`,
            ].join("\n"),
            { cause: error },
          );
        await expect(editor.locator(".monaco-workbench")).toBeVisible({ timeout: 30_000 });
        try {
          // The first start of the editor's extensions on a new machine takes this long.
          await expect(editor.locator(".tab.active")).toContainText("qualification.ts", {
            timeout: 60_000,
          });
        } catch (error) {
          throw await described(error);
        }
        await expect(editor.locator(".view-lines").first()).toContainText("original");
        const trust = editor.locator(".monaco-dialog-modal-block");
        if (await trust.isVisible())
          await trust.getByRole("button", { name: /Yes, I trust the authors/ }).click();
        await editor.locator(".view-lines").first().click();
        await page.keyboard.press("ControlOrMeta+End");
        await page.keyboard.type("\nexport const savedInBrowser = true;\n");
        await page.keyboard.press("ControlOrMeta+s");
        await expect
          .poll(() => readFile(join(project, "qualification.ts"), "utf8"))
          .toContain("savedInBrowser");
        await page.keyboard.press("Control+Backquote");
        const terminal = editor.locator(".terminal-wrapper .xterm");
        await expect(terminal).toBeVisible({ timeout: 20_000 });
        await terminal.click();
        await page.keyboard.type("echo ran-in-terminal > terminal.txt\n");
        await expect
          .poll(() => readFile(join(project, "terminal.txt"), "utf8").catch(() => ""), {
            timeout: 20_000,
          })
          .toContain("ran-in-terminal");
        await page.keyboard.press("Control+Backquote");
        await expect(terminal).toBeHidden();
        await page.evaluate(() => {
          document.documentElement.dataset.theme = "dark";
        });
        await expect
          .poll(
            () =>
              editor
                .locator(".monaco-workbench")
                .evaluate((node) => node.classList.contains("vs-dark")),
            { timeout: 15_000 },
          )
          .toBe(true);
        await page.evaluate(() => {
          document.documentElement.dataset.theme = "light";
        });
        await expect
          .poll(
            () =>
              editor.locator(".monaco-workbench").evaluate((node) => node.classList.contains("vs")),
            { timeout: 15_000 },
          )
          .toBe(true);
        await page.evaluate(() => {
          document.documentElement.dataset.theme = "dark";
        });
        await expect
          .poll(
            () =>
              editor
                .locator(".monaco-workbench")
                .evaluate((node) => node.classList.contains("vs-dark")),
            { timeout: 15_000 },
          )
          .toBe(true);
        await editor.locator(".view-lines").first().click();
        await page.keyboard.press("ControlOrMeta+Home");
        await page.keyboard.press("Shift+ArrowRight");
        const reveal = page
          .locator('[aria-label="Editor selections"]')
          .getByRole("button", { name: /Reveal qualification\.ts:1:1/ });
        await expect(reveal).toBeVisible();
        const slider = editor.locator(".editor-instance .scrollbar.vertical .slider").first();
        const bounds = await slider.boundingBox();
        if (!bounds) throw new Error("VS Code scrollbar missing");
        await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
        await page.mouse.down();
        await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 450, { steps: 8 });
        await page.mouse.up();
        const visibleFirstLine = () =>
          editor.locator(".editor-instance .view-lines .view-line").first().innerText();
        await expect.poll(visibleFirstLine).toMatch(/qualification\s+line\s+1[0-9][0-9]/);
        await reveal.click();
        await expect.poll(visibleFirstLine).toContain("original");
        // Wait for this leased iframe's new document, not visibility in the old workbench.
        const workbenchFrame = await (await frame.elementHandle())?.contentFrame();
        if (!workbenchFrame) throw new Error("Missing leased workbench frame");
        await Promise.all([
          page.waitForEvent("framenavigated", {
            predicate: (navigated) => navigated === workbenchFrame,
          }),
          workbenchFrame.evaluate(() => location.reload()),
        ]);
        try {
          await expect(editor.locator(".monaco-workbench")).toBeVisible({ timeout: 30_000 });
          // Reopen through Cake's retained source selection after the iframe reload.
          // Restored tabs and code-server's Quick Open index are upstream preferences,
          // not the saved-file or companion-reconnection contract under test.
          await reveal.click();
          await expect(editor.locator(".tab.active")).toContainText("qualification.ts", {
            timeout: 20_000,
          });
          await editor.locator(".view-lines").first().click();
          await page.keyboard.press("ControlOrMeta+End");
          await expect(editor.locator(".view-lines").first()).toContainText("savedInBrowser", {
            timeout: 20_000,
          });
        } catch (error) {
          throw await described(error);
        }
        await expect(editor.locator(".monaco-workbench")).toHaveClass(/vs-dark/);
        expect(editorSockets).toBeGreaterThanOrEqual(2);
        // The Homebrew build lacks optional VSDA assets; update/check is deliberately
        // outside the leased workbench. No other failed editor route or CSP error is expected.
        const unexpected = diagnostics.filter(
          (error) => !error.includes("/vsda/rust/web/vsda") && !error.includes("/update/check"),
        );
        if (unexpected.length)
          throw new Error(`Unexpected code-server responses: ${unexpected.join("\n")}`);
        await page.getByRole("button", { name: "Main", exact: true }).first().click();
        await expect(frame).toHaveCount(0);
        await expect.poll(async () => (await page.request.get(src)).status()).toBe(403);
      } finally {
        await browser.close();
      }
    } finally {
      clearTimeout(watchdog);
      if (backend.exitCode === null && backend.signalCode === null) backend.kill("SIGTERM");
      await exited;
      await rm(root, { recursive: true, force: true });
    }
  },
  180_000,
);
