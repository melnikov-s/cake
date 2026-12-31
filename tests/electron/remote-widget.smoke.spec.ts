import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { clickInFrame, keepWidgetFramesPainting } from "./fixtures/widget-pointer";
import { expect, test } from "@playwright/test";
import { Effect, Exit, Scope } from "effect";
import { connectClient } from "../integration/fixtures/network-client";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { windowState } from "../fixtures/window-state";
import { openSession } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");

test("remote Electron loads backend widgets and companion actions, then Pi reviews native settled pixels", async () => {
  test.setTimeout(70_000);
  const directory = await mkdtemp(join(tmpdir(), "cake-remote-widget-"));
  const home = join(directory, "server");
  const userData = join(directory, "desktop");
  const project = join(directory, "server-project");
  const fixture = join(directory, "fixture-package");
  const sessionId = "00000000-0000-4000-8000-000000000001";
  const sessionDirectory = cakeWorkspaceSessionDirectory(project, join(home, "pi", "sessions"));
  const providerRequests: string[] = [];
  const reviewedSource = `import React, { useEffect, useState } from 'react'; export default function Reviewed() { const [ready, setReady] = useState(false); useEffect(() => { const timer = setTimeout(() => setReady(true), 300); return () => clearTimeout(timer); }, []); return <main style={{ background: ready ? 'rgb(0,220,220)' : 'rgb(255,165,0)', minHeight: 430 }}><h1>{ready ? 'REVIEWED SETTLED' : 'WAITING'}</h1></main>; }`;
  const provider = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      providerRequests.push(Buffer.concat(chunks).toString("utf8"));
      const index = providerRequests.length;
      const tool = {
        command: "widgets.present",
        input: {
          widget: {
            id: "remote-reviewed",
            title: "Remote reviewed widget",
            brief: "Show settled cyan pixels",
            fallback: { markdown: "Settled cyan widget" },
          },
        },
      };
      // Parent tool call, side-chat file write, side-chat finish, screenshot review, parent reply.
      const content =
        index === 3 ? "Done" : index === 4 ? "ACCEPT_CURRENT" : "Reviewed widget complete";
      const call =
        index === 1
          ? { id: "call-widget", name: "cake", arguments: JSON.stringify(tool) }
          : index === 2
            ? {
                id: "call-write",
                name: "write",
                arguments: JSON.stringify({ path: "widget/widget.tsx", content: reviewedSource }),
              }
            : undefined;
      const delta = call
        ? {
            tool_calls: [
              {
                index: 0,
                id: call.id,
                type: "function",
                function: { name: call.name, arguments: call.arguments },
              },
            ],
          }
        : { content };
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        `data: ${JSON.stringify({ id: `fixture-${index}`, object: "chat.completion.chunk", created: 0, model: "fixture-model", choices: [{ index: 0, delta, finish_reason: null }] })}\n\ndata: ${JSON.stringify({ id: `fixture-${index}`, object: "chat.completion.chunk", created: 0, model: "fixture-model", choices: [{ index: 0, delta: {}, finish_reason: call ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`,
      );
    });
  });
  await new Promise<void>((done) => provider.listen(0, "127.0.0.1", done));
  const providerAddress = provider.address();
  if (!providerAddress || typeof providerAddress === "string")
    throw new Error("Missing provider address");
  await Promise.all([
    mkdir(join(home, "state"), { recursive: true }),
    mkdir(join(fixture, "extensions"), { recursive: true }),
    mkdir(join(fixture, "cake"), { recursive: true }),
    mkdir(join(project, ".pi"), { recursive: true }),
    mkdir(sessionDirectory, { recursive: true }),
    mkdir(userData, { recursive: true }),
  ]);
  await writeFile(
    join(home, "pi", "models.json"),
    JSON.stringify({
      providers: {
        "fixture-provider": {
          name: "Widget fixture",
          baseUrl: `http://127.0.0.1:${providerAddress.port}/v1`,
          apiKey: "fixture",
          api: "openai-completions",
          models: [
            {
              id: "fixture-model",
              name: "Widget vision fixture",
              reasoning: false,
              input: ["text", "image"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 8192,
              maxTokens: 2048,
            },
          ],
        },
      },
    }),
  );
  await writeFile(
    join(home, "state", "application.json"),
    JSON.stringify({
      schemaVersion: 1,
      projects: [
        {
          path: project,
          name: "Remote widget project",
          addedAt: new Date(0).toISOString(),
          lastOpenedAt: new Date(0).toISOString(),
        },
      ],
    }),
  );
  await writeFile(
    join(project, ".pi", "settings.json"),
    JSON.stringify({ packages: ["../../fixture-package"] }),
  );
  await writeFile(
    join(fixture, "package.json"),
    JSON.stringify({
      name: "remote-widget-fixture",
      version: "1.0.0",
      pi: { extensions: ["extensions/fixture.ts"] },
      cake: {
        companions: [
          {
            id: "remote-fixture",
            extension: "extensions/fixture.ts",
            entry: "cake/fixture.tsx",
            slot: "composer.above",
            actions: ["increment"],
          },
        ],
      },
    }),
  );
  await writeFile(
    join(fixture, "cake", "fixture.tsx"),
    `export default function Fixture({ state, dispatch, ui }) { return <ui.Button onClick={() => dispatch("increment")}>Remote companion count: {state.count}</ui.Button>; }`,
  );
  await writeFile(
    join(fixture, "extensions", "fixture.ts"),
    `export default function(pi) { let count = 1; const publish = () => pi.events.emit("cake:companion:state", { id: "remote-fixture", state: { count } }); pi.on("session_start", publish); pi.events.on("cake:companion:action", (event) => { if (event?.id === "remote-fixture" && event.action === "increment") { count++; publish(); } }); pi.registerCommand("remote-fixture", { description: "Open remote companion", handler() {} }); }`,
  );
  await writeFile(
    join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
    [
      {
        type: "session",
        version: 3,
        id: sessionId,
        timestamp: new Date(0).toISOString(),
        cwd: project,
      },
      {
        type: "model_change",
        id: "model",
        parentId: null,
        timestamp: new Date(0).toISOString(),
        provider: "fixture-provider",
        modelId: "fixture-model",
      },
      {
        type: "message",
        id: "user-entry",
        parentId: "model",
        timestamp: new Date(0).toISOString(),
        message: {
          role: "user",
          content: [{ type: "text", text: "Remote fixture existing session" }],
          timestamp: 0,
        },
      },
    ]
      .map((item) => JSON.stringify(item))
      .join("\n") + "\n",
  );
  const server = spawn(process.execPath, [join(repositoryRoot, "out/server/main.mjs")], {
    cwd: directory,
    env: {
      PATH: process.env.PATH,
      HOME: directory,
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
  server.stderr.on("data", (chunk: Buffer) => {
    output += chunk.toString();
  });
  // test-time: watchdog — Terminate the remote widget server on timeout.
  const timeout = setTimeout(() => server.kill("SIGKILL"), 65_000);
  // Compiled document capabilities belong to this RPC connection, including during native capture.
  const widgetScope = await Effect.runPromise(Scope.make());
  try {
    const url = await new Promise<string>((done, reject) => {
      server.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString();
        const address = /ws:\/\/127\.0\.0\.1:\d+\/rpc/.exec(output)?.[0];
        if (address) done(address);
      });
      server.once("exit", () => reject(new Error(output)));
      server.once("error", reject);
    });
    await writeFile(join(userData, "desktop-host.json"), JSON.stringify({ kind: "remote", url }));
    const presentation = join(
      userData,
      "remote-hosts",
      createHash("sha256").update(url).digest("hex"),
    );
    await mkdir(presentation, { recursive: true });
    await writeFile(join(presentation, "window-state.json"), windowState({ project, sessionId }));
    const compiled = await Effect.runPromise(
      Effect.gen(function* () {
        const { client } = yield* connectClient(url);
        return yield* client["widgets.compile-inline-widget"]({
          language: "react",
          capability: "display",
          source: `import React, { useState, useEffect } from "react";
export default function RemoteWidget() {
  const [count, setCount] = useState(0);
  const [settled, setSettled] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setSettled(true), 300); return () => clearTimeout(timer); }, []);
  return <main style={{ background: settled ? 'rgb(0,220,220)' : 'rgb(255,165,0)', minHeight: 430 }}><h1>{settled ? 'REMOTE SETTLED' : 'WAITING'}</h1><button onClick={() => setCount(count + 1)}>Remote count {count}</button></main>;
}`,
        });
      }).pipe(Scope.provide(widgetScope)),
    );
    const application = await electron.launch({
      framePointer: true,
      args: [repositoryRoot],
      cwd: repositoryRoot,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: userData,
        CAKE_HOME: join(directory, "local-must-not-exist"),
        PI_CODING_AGENT_DIR: join(directory, "local-must-not-exist", "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    try {
      const page = await application.firstWindow();
      await keepWidgetFramesPainting(page);
      await expect(page.getByText(`Remote: ${url}`, { exact: true })).toBeVisible({
        timeout: 20_000,
      });
      // Launch starts in global Cake Chat (40566199); open the seeded remote Session.
      await openSession(page, "Remote fixture existing session");
      await expect(
        page.locator(".transcript").getByText("Remote fixture existing session"),
      ).toBeVisible({ timeout: 20_000 });
      await expect(page.getByRole("button", { name: "Remote companion count: 1" })).toBeVisible({
        timeout: 20_000,
      });
      await page.getByRole("button", { name: "Remote companion count: 1" }).click();
      await expect(page.getByRole("button", { name: "Remote companion count: 2" })).toBeVisible();
      await page.evaluate((widget) => {
        const frame = document.createElement("iframe");
        frame.title = "Remote widget smoke";
        // A frame appended below the full-height shell never paints on hidden X11.
        frame.style.cssText = "position:fixed;top:64px;left:80px;z-index:1";
        frame.sandbox.add("allow-scripts");
        frame.src = widget.url;
        document.body.append(frame);
      }, compiled.widget);
      const frame = page.frameLocator('iframe[title="Remote widget smoke"]');
      await expect(frame.getByText("REMOTE SETTLED")).toBeVisible({ timeout: 15_000 });
      await clickInFrame(frame.getByRole("button", { name: "Remote count 0" }));
      await expect(frame.getByRole("button", { name: "Remote count 1" })).toBeVisible();
      await page.evaluate(() => {
        const invalid = document.createElement("iframe");
        invalid.title = "Revoked remote widget";
        invalid.sandbox.add("allow-scripts");
        invalid.src = `cake-widget://document/${crypto.randomUUID()}`;
        document.body.append(invalid);
      });
      await expect(
        page
          .frameLocator('iframe[title="Revoked remote widget"]')
          .getByText("Widget resource not found"),
      ).toBeVisible();
      const pixels = await application.evaluate((_electron, widget) => {
        const capture = (
          globalThis as typeof globalThis & {
            cakeSmokeRemoteCaptureWidget?: (
              widget: typeof compiled.widget,
            ) => Promise<{ pngBase64: string; diagnostics: string[] }>;
          }
        ).cakeSmokeRemoteCaptureWidget;
        if (!capture) throw new Error("Missing remote native capture");
        return capture(widget);
      }, compiled.widget);
      expect(pixels.pngBase64.length).toBeGreaterThan(1000);
      const colors = await application.evaluate(({ nativeImage }, base64) => {
        const bitmap = nativeImage.createFromBuffer(Buffer.from(base64, "base64")).toBitmap();
        let cyan = 0;
        let orange = 0;
        for (let index = 0; index < bitmap.length; index += 4) {
          const blue = bitmap[index] ?? 0;
          const green = bitmap[index + 1] ?? 0;
          const red = bitmap[index + 2] ?? 0;
          if (red < 30 && green > 180 && blue > 180) cyan++;
          if (red > 180 && green > 100 && green < 190 && blue < 30) orange++;
        }
        return { cyan, orange };
      }, pixels.pngBase64);
      expect(colors.cyan).toBeGreaterThan(20_000);
      expect(colors.orange).toBe(0);
      expect(pixels.diagnostics).toContain("host=hidden-offscreen");
      expect(pixels.diagnostics.some((item) => item.includes("contentHeight="))).toBe(true);
      const input = page.getByRole("combobox", { name: "Message", exact: true });
      await input.fill("Present a visually reviewed remote widget");
      await page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(page.getByText("Reviewed widget complete")).toBeVisible({ timeout: 30_000 });
      expect(providerRequests).toHaveLength(5);
      expect(providerRequests[1]).toContain("Cake widget side chat");
      const reviewImage = JSON.stringify(JSON.parse(providerRequests[3]!)).match(
        /data:image\/png;base64,([A-Za-z0-9+/=]+)/,
      )?.[1];
      expect(reviewImage?.length).toBeGreaterThan(1000);
      const reviewedColors = await application.evaluate(({ nativeImage }, base64) => {
        const bitmap = nativeImage.createFromBuffer(Buffer.from(base64, "base64")).toBitmap();
        let cyan = 0,
          orange = 0;
        for (let index = 0; index < bitmap.length; index += 4) {
          const blue = bitmap[index] ?? 0,
            green = bitmap[index + 1] ?? 0,
            red = bitmap[index + 2] ?? 0;
          if (red < 30 && green > 180 && blue > 180) cyan++;
          if (red > 180 && green > 100 && green < 190 && blue < 30) orange++;
        }
        return { cyan, orange };
      }, reviewImage!);
      expect(reviewedColors.cyan).toBeGreaterThan(20_000);
      expect(reviewedColors.orange).toBe(0);
      await expect(page.locator('iframe[title="Remote reviewed widget"]')).toBeVisible();
    } finally {
      await application.close();
    }
  } finally {
    await Effect.runPromise(Scope.close(widgetScope, Exit.void));
    clearTimeout(timeout);
    server.kill("SIGTERM");
    await new Promise<void>((done) => server.once("exit", () => done()));
    provider.closeAllConnections();
    await new Promise<void>((done) => provider.close(() => done()));
    await rm(directory, { recursive: true, force: true });
  }
});
