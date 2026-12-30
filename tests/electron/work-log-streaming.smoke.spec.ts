import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { windowState } from "../fixtures/window-state";
import { fixtureTextReply, isUtilityRequest } from "./fixtures/fixture-model";
import { createSessionInProject } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");

for (const theme of ["dark", "light"] as const) {
  test(`streaming work logs keep their DOM and follow their own bottom (${theme})`, () =>
    verifyStreamingWorkLog(theme));
}

async function verifyStreamingWorkLog(theme: "dark" | "light") {
  test.setTimeout(60_000);
  const temporaryRoot = await mkdtemp(join(tmpdir(), "cake-work-log-streaming-"));
  const userData = join(temporaryRoot, "user-data");
  const project = join(temporaryRoot, "project");
  const cakeHome = join(temporaryRoot, "cake-home");
  let response: ServerResponse | undefined;
  const server = createServer(async (request, nextResponse) => {
    let body = "";
    for await (const data of request) body += data;
    // Utility work (to-do description, title) is not the streamed turn under test.
    if (isUtilityRequest(body)) {
      nextResponse.writeHead(200, { "content-type": "text/event-stream" });
      nextResponse.end(fixtureTextReply("Stream a work log"));
      return;
    }
    if (response) {
      nextResponse.writeHead(200, { "content-type": "text/event-stream" });
      nextResponse.end(
        `data: ${JSON.stringify({ id: "complete", object: "chat.completion.chunk", created: 0, model: "fixture-model", choices: [{ index: 0, delta: { content: "Done." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
      );
      return;
    }
    response = nextResponse;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.flushHeaders();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const sendDelta = (delta: object) => {
    if (!response) throw new Error("No provider request");
    response.write(
      `data: ${JSON.stringify({
        id: "stream-fixture",
        object: "chat.completion.chunk",
        created: 0,
        model: "fixture-model",
        choices: [{ index: 0, delta, finish_reason: null }],
      })}\n\n`,
    );
  };
  const sendReasoning = (text: string) => sendDelta({ reasoning_content: text });
  await Promise.all([
    mkdir(userData, { recursive: true }),
    mkdir(project, { recursive: true }),
    mkdir(join(cakeHome, "pi"), { recursive: true }),
    mkdir(join(cakeHome, "state"), { recursive: true }),
  ]);
  await writeFile(join(project, "fixture.ts"), "old");
  await writeFile(
    join(cakeHome, "pi", "models.json"),
    JSON.stringify({
      providers: {
        "stream-provider": {
          name: "Stream provider",
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          apiKey: "fixture",
          api: "openai-completions",
          models: [
            {
              id: "fixture-model",
              name: "Stream fixture",
              reasoning: false,
              input: ["text"],
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
              contextWindow: 4096,
              maxTokens: 1024,
            },
          ],
        },
      },
    }),
  );
  await writeFile(join(userData, "window-state.json"), windowState({ project, theme }));
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      schemaVersion: 1,
      projects: [
        {
          path: project,
          name: "project",
          addedAt: new Date(0).toISOString(),
          lastOpenedAt: new Date(0).toISOString(),
        },
      ],
    }),
  );
  const application = await electron.launch({
    args: [repositoryRoot],
    cwd: repositoryRoot,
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
    const page = await application.firstWindow();
    if (theme === "light") await page.setViewportSize({ width: 900, height: 800 });
    // Launch starts in global Cake Chat (40566199); stage a Project Session explicitly.
    await createSessionInProject(page, /^project(?: |$)/i);
    await page.getByRole("button", { name: "Model configuration" }).click();
    await page.getByLabel("Search presets and models").fill("Stream fixture");
    await page
      .getByRole("button", { name: /Stream fixture/ })
      .first()
      .click();
    await page.getByRole("button", { name: "Apply", exact: true }).click();
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    await composer.click();
    await expect(composer).toBeFocused();
    await page.keyboard.type("Stream a work log");
    await expect(composer).toHaveValue("Stream a work log");
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeEnabled();
    await page.keyboard.press("Enter");
    await expect.poll(() => Boolean(response)).toBe(true);
    sendReasoning(
      Array.from({ length: 50 }, (_, index) => `Reasoning line ${index}.\n\n`).join(""),
    );
    const log = page.locator('[data-slot="activity-group"]');
    await expect(log).toContainText("Reasoning");
    const summary = log.locator(":scope > summary");
    const action = summary.locator("small > span");
    await expect(action).toHaveText("Thinking…");
    await page.clock.install();
    // Collapsed text isn't mounted. Wait for each real Pi delta on the renderer wire
    // before advancing the renderer's clock or checking the original summary node.
    const window = await application.browserWindow(page);
    const delivered = await window.evaluateHandle(({ webContents: contents }) => {
      const send = contents.send.bind(contents);
      const updates = new Set<string>();
      contents.send = (channel, ...args) => {
        send(channel, ...args);
        if (channel === "cake:rpc:response" && args[0]?._tag === "Chunk") {
          for (const match of JSON.stringify(args[0].values).matchAll(
            /Collapsed reasoning update \d+/g,
          ))
            updates.add(match[0]);
        }
      };
      return {
        updates,
        restore: () => {
          contents.send = send;
        },
      };
    });
    const reasoningAction = await action.elementHandle();
    for (let index = 0; index < 3; index += 1) {
      const update = `Collapsed reasoning update ${index}`;
      sendReasoning(`${update}.\n\n`);
      await expect
        .poll(() => delivered.evaluate(({ updates }) => Array.from(updates)))
        .toContain(update);
      await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
      await page.clock.runFor(100);
      expect(await reasoningAction?.evaluate((element) => element.isConnected)).toBe(true);
      await expect(action).toHaveText("Thinking…");
    }
    await delivered.evaluate(({ restore }) => restore());
    await summary.click();
    const content = log.locator('[data-slot="work-log-content"]');
    await expect(content).toBeVisible();
    await content.getByRole("button", { name: "Thinking…", exact: true }).click();
    await expect(content).toContainText("Collapsed reasoning update 2.");
    const reasoningTimer = content
      .locator('[data-part-id^="reasoning-"]')
      .getByLabel("elapsed time", { exact: true });
    await expect(reasoningTimer).toHaveText(/^\d+(?:ms|s|m \d+s)$/);
    await expect
      .poll(() => content.evaluate((element) => element.scrollHeight))
      .toBeGreaterThan(600);
    await expect
      .poll(() =>
        content.evaluate(
          (element) => element.scrollHeight - element.clientHeight - element.scrollTop,
        ),
      )
      .toBeLessThanOrEqual(1);

    // Retain a handle across real Pi streaming deltas: replacement of the
    // scrolling surface resets virtualization and is visible as a flash.
    const originalContent = await content.elementHandle();
    // The list footer is its own slot since the Legend List transcript (fc455223).
    const footer = page.locator('.transcript:visible [data-slot="transcript-footer"]');
    const originalFooter = await footer.elementHandle();
    if (!originalContent || !originalFooter) throw new Error("Missing work log content or footer");

    // Observe every rendered frame and relevant DOM mutation after settled
    // fences are highlighted. Eventual assertions alone miss a one-frame plain
    // fallback while a later block changes.
    sendReasoning(
      "```ts\nconst repeatedSyntax = true;\n```\n\n```ts\nconst secondSettled = 2;\n```",
    );
    const codeBodies = content.locator('[data-streamdown="code-block-body"]');
    await expect(codeBodies).toHaveCount(2);
    const firstSettledCode = codeBodies.nth(0);
    const secondSettledCode = codeBodies.nth(1);
    await expect
      .poll(() => firstSettledCode.locator('[style*="--sdm-c"]').count())
      .toBeGreaterThan(0);
    await expect
      .poll(() => secondSettledCode.locator('[style*="--sdm-c"]').count())
      .toBeGreaterThan(0);
    const continuity = await content.evaluateHandle((root) => {
      let stopped = false;
      let lostHighlight = false;
      const isContinuouslyHighlighted = () => {
        const bodies = Array.from(
          root.querySelectorAll<HTMLElement>('[data-streamdown="code-block-body"]'),
        );
        return (
          bodies.length >= 2 &&
          bodies.slice(0, 2).every((element) => element.querySelector('[style*="--sdm-c"]'))
        );
      };
      const sample = () => {
        if (!isContinuouslyHighlighted()) lostHighlight = true;
        if (!stopped) requestAnimationFrame(sample);
      };
      const observer = new MutationObserver(() => {
        if (!isContinuouslyHighlighted()) lostHighlight = true;
      });
      observer.observe(root, {
        attributes: true,
        attributeFilter: ["style"],
        childList: true,
        subtree: true,
      });
      requestAnimationFrame(sample);
      return {
        stop() {
          stopped = true;
          observer.disconnect();
          return { lostHighlight, highlightedAtEnd: isContinuouslyHighlighted() };
        },
      };
    });

    // The active fence deliberately repeats the first settled fence's source.
    // Content equality must not make the completed block plain.
    sendReasoning("\n\n```ts\nconst repeatedSyntax = true;");
    await expect(codeBodies).toHaveCount(3);
    const streamingCode = codeBodies.nth(2);
    await expect(streamingCode).toContainText("const repeatedSyntax = true;");
    await expect(streamingCode.locator('[style*="--sdm-c"]')).toHaveCount(0);
    await expect
      .poll(() => firstSettledCode.locator('[style*="--sdm-c"]').count())
      .toBeGreaterThan(0);

    for (const delta of ["\nconst growing =", " 1;", "\nconst more = 2;"]) {
      sendReasoning(delta);
      await expect(streamingCode).toContainText(delta.trim());
    }
    sendReasoning("\n```\n\nAfter streamed code.\n\n");
    await expect.poll(() => streamingCode.locator('[style*="--sdm-c"]').count()).toBeGreaterThan(0);

    // A following active fence stays plain without disturbing either completed
    // block, including the just-settled repeated block.
    sendReasoning("```ts\nconst nextStreaming =");
    await expect(codeBodies).toHaveCount(4);
    const nextStreamingCode = codeBodies.nth(3);
    await expect(nextStreamingCode.locator('[style*="--sdm-c"]')).toHaveCount(0);
    sendReasoning(" 3;\n```\n");
    await expect
      .poll(() => nextStreamingCode.locator('[style*="--sdm-c"]').count())
      .toBeGreaterThan(0);

    for (let index = 0; index < 8; index += 1) {
      sendReasoning(`Streaming marker ${index}.\n\n${"More streamed reasoning.\n\n".repeat(4)}`);
      await expect(content).toContainText(`Streaming marker ${index}`);
      expect(await originalContent.evaluate((element) => element.isConnected)).toBe(true);
      expect(await originalFooter.evaluate((element) => element.isConnected)).toBe(true);
      await expect
        .poll(() =>
          content.evaluate(
            (element) => element.scrollHeight - element.clientHeight - element.scrollTop,
          ),
        )
        .toBeLessThanOrEqual(1);
    }

    // Inner scrolling must not move the outer transcript away from its bottom.
    await content.hover();
    await page.mouse.wheel(0, -300);
    await expect
      .poll(() =>
        content.evaluate(
          (element) => element.scrollHeight - element.clientHeight - element.scrollTop,
        ),
      )
      .toBeGreaterThan(100);
    sendReasoning("Appended while reading earlier reasoning.\n\n");
    await expect(content).toContainText("Appended while reading earlier reasoning.");
    await expect
      .poll(() =>
        content.evaluate(
          (element) => element.scrollHeight - element.clientHeight - element.scrollTop,
        ),
      )
      .toBeGreaterThan(100);
    const transcript = page.locator(".transcript:visible");
    await expect
      .poll(() =>
        transcript.evaluate(
          (element) => element.scrollHeight - element.clientHeight - element.scrollTop,
        ),
      )
      .toBeLessThanOrEqual(1);
    await page.mouse.wheel(0, 10_000);
    await expect
      .poll(() =>
        content.evaluate(
          (element) => element.scrollHeight - element.clientHeight - element.scrollTop,
        ),
      )
      .toBeLessThanOrEqual(1);
    sendReasoning("Following resumed at the inner bottom.\n\n");
    await expect(content).toContainText("Following resumed");
    await expect
      .poll(() =>
        content.evaluate(
          (element) => element.scrollHeight - element.clientHeight - element.scrollTop,
        ),
      )
      .toBeLessThanOrEqual(1);
    const continuityResult = await continuity.evaluate((tracker) => tracker.stop());
    expect(continuityResult).toEqual({ lostHighlight: false, highlightedAtEnd: true });

    // Worker completion doesn't follow the renderer clock. Catch requests even if a
    // slow response would arrive after the next edit and be discarded by React.
    const highlights = await page.evaluateHandle(() => {
      const requests: string[] = [];
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (
        message,
        options?: Transferable[] | StructuredSerializeOptions,
      ) {
        const code = message?.code;
        if (typeof code === "string" && code.includes("streamed0_29")) requests.push(code);
        post.call(this, message, Array.isArray(options) ? { transfer: options } : options);
      };
      return {
        requests,
        restore: () => {
          Worker.prototype.postMessage = post;
        },
      };
    });
    // Stream an edit's partial JSON arguments through Pi, not DOM-only changes.
    sendDelta({
      tool_calls: [
        {
          index: 0,
          id: "stream-edit",
          type: "function",
          function: {
            name: "edit",
            arguments: '{"path":"fixture.ts","edits":[{"oldText":"old","newText":"',
          },
        },
      ],
    });
    const diff = content.getByLabel("Streaming file diff");
    const diffScroll = content.locator('[data-slot="work-log-diff-scroll"]');
    await expect(diff).toBeVisible();
    for (let index = 0; index < 4; index += 1) {
      const text = Array.from(
        { length: 30 },
        (_, line) => `export const streamed${index}_${line} = ${line};\n`,
      ).join("");
      sendDelta({
        tool_calls: [{ index: 0, function: { arguments: JSON.stringify(text).slice(1, -1) } }],
      });
      await expect(diff).toContainText(`streamed${index}_29`);
      const row = await diff
        .getByRole("row")
        .filter({ hasText: `streamed${index}_29` })
        .elementHandle();
      await expect
        .poll(() =>
          diffScroll.evaluate(
            (element) => element.scrollHeight - element.clientHeight - element.scrollTop,
          ),
        )
        .toBeLessThanOrEqual(1);
      // Streaming code stays plain until settled, rather than alternating
      // between unhighlighted and asynchronously highlighted text every chunk.
      await page.clock.runFor(200);
      expect(await highlights.evaluate(({ requests }) => requests.length)).toBe(0);
      expect(await row.evaluate((element) => element.isConnected)).toBe(true);
      await expect(diff.locator(".syntax-token")).toHaveCount(0);
      expect(await originalContent.evaluate((element) => element.isConnected)).toBe(true);
    }
    sendDelta({ tool_calls: [{ index: 0, function: { arguments: '"}]}' } }] });

    // Beginning a second file settles the first tool input. Only the file whose
    // arguments are currently growing stays plain.
    sendDelta({
      tool_calls: [
        {
          index: 1,
          id: "stream-write",
          type: "function",
          function: {
            name: "write",
            arguments: '{"path":"second.ts","content":"export const second =',
          },
        },
      ],
    });
    const settledFileDiff = diff.getByLabel("File changes to fixture.ts");
    const streamingFileDiff = diff.getByLabel("Streaming changes to second.ts");
    await expect(streamingFileDiff).toBeVisible();
    await expect.poll(() => settledFileDiff.locator(".syntax-token").count()).toBeGreaterThan(0);
    expect(
      await highlights.evaluate(({ requests, restore }) => {
        restore();
        return requests.some((code) => code.includes("streamed3_29"));
      }),
    ).toBe(true);
    await expect(streamingFileDiff.locator(".syntax-token")).toHaveCount(0);
    sendDelta({
      tool_calls: [{ index: 1, function: { arguments: ' 2;"}' } }],
    });
    await expect(streamingFileDiff).toContainText("export const second = 2;");
    await expect.poll(() => settledFileDiff.locator(".syntax-token").count()).toBeGreaterThan(0);
    await expect(streamingFileDiff.locator(".syntax-token")).toHaveCount(0);

    // A long command's displayed title is truncated, but its streamed arguments
    // keep changing. Those text updates must not remount/restart the entrance.
    await summary.click();
    sendDelta({
      tool_calls: [
        {
          index: 2,
          id: "stream-bash",
          type: "function",
          function: {
            name: "bash",
            arguments:
              "{\"command\":\"printf '%s' 'A long streamed command " + "argument ".repeat(30),
          },
        },
      ],
    });
    await expect(action).toContainText("bash");
    const commandAction = await action.elementHandle();
    if (!commandAction) throw new Error("Missing collapsed command action");
    expect(await action.evaluate((element) => getComputedStyle(element).animationName)).toBe(
      "fade-in",
    );
    await commandAction.evaluate(async (element) => {
      await Promise.all(element.getAnimations().map((animation) => animation.finished));
    });
    const actionContinuity = await summary.evaluateHandle((root) => {
      const original = root.querySelector("small > span");
      if (!original) throw new Error("Missing current action");
      let stopped = false;
      let samples = 0;
      let lostOpacity = false;
      let restarts = 0;
      const sample = () => {
        samples += 1;
        if (!original.isConnected || getComputedStyle(original).opacity !== "1") lostOpacity = true;
      };
      const frame = () => {
        sample();
        if (!stopped) requestAnimationFrame(frame);
      };
      const animationStarted = (event: AnimationEvent) => {
        if (event.target === root.querySelector("small > span")) restarts += 1;
      };
      root.addEventListener("animationstart", animationStarted);
      const observer = new MutationObserver(sample);
      observer.observe(root, { childList: true, characterData: true, subtree: true });
      requestAnimationFrame(frame);
      return {
        stop() {
          stopped = true;
          observer.disconnect();
          root.removeEventListener("animationstart", animationStarted);
          return { samples, lostOpacity, restarts };
        },
      };
    });
    for (let index = 0; index < 5; index += 1) {
      sendDelta({ tool_calls: [{ index: 2, function: { arguments: `chunk-${index} ` } }] });
      await expect(action).toContainText(`chunk-${index}`);
      expect(await commandAction.evaluate((element) => element.isConnected)).toBe(true);
      expect(await action.evaluate((element) => getComputedStyle(element).opacity)).toBe("1");
    }
    sendDelta({ tool_calls: [{ index: 2, function: { arguments: "'\"}" } }] });
    await expect(action).toContainText("chunk-4 '");
    expect(await commandAction.evaluate((element) => element.isConnected)).toBe(true);
    const actionContinuityResult = await actionContinuity.evaluate((tracker) => tracker.stop());
    expect(actionContinuityResult.samples).toBeGreaterThan(0);
    expect(actionContinuityResult.lostOpacity).toBe(false);
    expect(actionContinuityResult.restarts).toBe(0);

    // A genuinely new action retains its entrance, and reduced motion removes
    // that motion without hiding or freezing the current activity.
    await page.emulateMedia({ reducedMotion: "reduce" });
    sendDelta({
      tool_calls: [
        {
          index: 3,
          id: "stream-read",
          type: "function",
          function: { name: "read", arguments: '{"path":"fixture.ts"}' },
        },
      ],
    });
    await expect(action).toHaveText("read fixture.ts");
    expect(await commandAction.evaluate((element) => element.isConnected)).toBe(false);
    expect(await action.evaluate((element) => element.getAnimations().length)).toBe(0);
    await summary.click();
    await expect(diff).toBeVisible();

    response?.write(
      `data: ${JSON.stringify({ id: "stream-fixture", object: "chat.completion.chunk", created: 0, model: "fixture-model", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`,
    );
    response?.end();
    await expect(page.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    await expect.poll(() => diff.locator(".syntax-token").count()).toBeGreaterThan(0);
    await expect
      .poll(() =>
        diffScroll.evaluate(
          (element) => element.scrollHeight - element.clientHeight - element.scrollTop,
        ),
      )
      .toBeLessThanOrEqual(1);
    await content.getByRole("button", { name: /View steps/ }).click();
    await expect(reasoningTimer).toHaveText(/^\d+(?:ms|s|m \d+s)$/);
  } finally {
    response?.end();
    await application.close();
    server.closeAllConnections();
    server.close();
    await rm(temporaryRoot, { recursive: true, force: true });
  }
}
