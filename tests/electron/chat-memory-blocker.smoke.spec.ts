import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { openRequestInspectorFixture } from "../../scripts/visual-capture/request-inspector-fixture";
import { openCakeChat, openProjectChat, showTodos } from "./fixtures/workspace-navigation";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { Harness, LiveDoc, UserEntry, createRegistry, defineDoc } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createModels } from "@earendil-works/pi-durable-ai";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-durable-ai/providers/faux";
import { createHash } from "node:crypto";
import { ChatMetadataDoc } from "../../src/services/pi-durable/durable-chat-metadata";
import { TaskAttributionDoc } from "../../src/services/pi-durable/durable-task-attribution";
import { durableInputText } from "../../src/services/pi-durable/durable-input-presentation";
import { emptyProjectTodos } from "../../src/contracts/projects/project-todos";

const repositoryRoot = resolve(import.meta.dirname, "../..");
const pausedLabel = "Chat paused: context is full and memory summaries are failing";

type WireMessage = { role: string; content?: unknown };
const wireText = (content: unknown) =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part: { text?: string }) => part.text ?? "").join("\n")
      : "";

test("Global Cake Chat keeps chatting through summary failures and pauses only when the next turn cannot fit", async ({}, info) => {
  test.setTimeout(180_000);
  const root = await mkdtemp(join(tmpdir(), "cake-chat-memory-blocker-"));
  const cakeHome = join(root, "cake-home");
  const project = join(root, "project");
  const userData = join(root, "user-data");
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  let closeProvider: (() => Promise<void>) | undefined;
  try {
    await Promise.all([
      mkdir(join(cakeHome, "state"), { recursive: true }),
      mkdir(join(cakeHome, "pi"), { recursive: true }),
      mkdir(project),
      mkdir(userData),
    ]);
    const summaryModels: string[] = [];
    let toolCalls = 0;
    let answers = 0;
    const releaseRetry = Promise.withResolvers<void>();
    closeProvider = await openRequestInspectorFixture(
      { cakeHome, project },
      {
        contextLimitTokens: 14_000,
        utilityModelId: "offline-summarizer",
        // Hold the retried summary so the busy Retry state can be observed.
        async beforeResponse(body) {
          if (
            /Compaction: (?:compress message|merge lines)/.test(body) &&
            JSON.parse(body).model === "inspection-fixture"
          )
            await releaseRetry.promise;
        },
        script(body) {
          const request = JSON.parse(body) as { model: string; messages: WireMessage[] };
          if (/Compaction: (?:compress message|merge lines)/.test(body)) {
            summaryModels.push(request.model);
            return request.model === "offline-summarizer"
              ? []
              : [{ role: "assistant", content: "Original decision retained." }];
          }
          const lastUser = request.messages.findLastIndex((message) => message.role === "user");
          const toolResults = request.messages
            .slice(lastUser)
            .filter((message) => message.role === "tool").length;
          // Tool rounds grow the context until the limit; after a prune the turn answers.
          if (
            wireText(request.messages[lastUser]?.content).includes("RUN_TOOL_ROUNDS") &&
            (toolCalls === 0 || toolResults > 0) &&
            toolCalls < 8
          ) {
            toolCalls += 1;
            return [
              {
                tool_calls: [
                  {
                    index: 0,
                    id: `round-${toolCalls}`,
                    type: "function",
                    function: {
                      name: "archive_search",
                      arguments: JSON.stringify({ query: "tool argument ".repeat(500) }),
                    },
                  },
                ],
              },
            ];
          }
          answers += 1;
          return [{ role: "assistant", content: `Project chat answer ${answers}.` }];
        },
      },
    );
    app = await electron.launch({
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
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 900 });
    await openCakeChat(page);
    const composer = page.getByRole("combobox", { name: "Message Cake Chat" });
    const send = page.getByRole("button", { name: "Send", exact: true });
    const banner = page.getByLabel(pausedLabel);
    const sendMessage = async (text: string) => {
      const before = answers;
      await composer.fill(text);
      await send.click();
      await expect
        .poll(async () => answers > before || (await banner.count()) > 0, { timeout: 30_000 })
        .toBe(true);
    };
    /** Large dialogue turns until the next one cannot fit and the chat pauses. */
    const fillUntilPaused = async () => {
      for (let turn = 0; turn < 6 && (await banner.count()) === 0; turn += 1)
        await sendMessage(`LONG_DIALOGUE_${turn} ${"Detailed project note. ".repeat(450)}`);
      await expect(banner).toBeVisible();
    };

    // 1. A summary failure with headroom: a small notice; sending stays enabled.
    await sendMessage("Keep the original project decision. " + "Extra detail. ".repeat(45));
    const notice = page.getByLabel("Memory summaries are failing");
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("(offline-summarizer)");
    await expect(banner).toHaveCount(0);
    await composer.fill("Another question while summaries fail");
    await expect(send).toBeEnabled();
    await page.screenshot({ path: info.outputPath("memory-notice.png") });
    await notice.getByRole("button", { name: "Dismiss" }).click();
    await expect(notice).toHaveCount(0);

    // 2. Tool rounds push the next request past the limit: pruning tools alone fits.
    await sendMessage("RUN_TOOL_ROUNDS and report back");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("The next turn needs about");
    await expect(banner).toContainText("offline-summarizer");
    const prune = banner.getByRole("button", { name: "Tool prune", exact: true });
    await expect(prune).toBeVisible();
    await expect(
      banner.getByRole("button", { name: "Tool prune + drop oldest messages" }),
    ).toHaveCount(0);
    await composer.fill("Keep this next question in the draft");
    await expect(send).toBeDisabled();
    await assertDockedBanner(page, banner, info.outputPath("memory-paused-prune"));
    const answersBeforePrune = answers;
    await prune.click();
    await expect(banner).toHaveCount(0);
    await expect.poll(() => answers).toBeGreaterThan(answersBeforePrune);
    await expect(page.getByText("Context trimmed: tools pruned", { exact: true })).toBeVisible();
    await expect(composer).toHaveValue("Keep this next question in the draft");

    // 3. Dialogue alone exceeds the limit: prune + drop oldest is the offered trim.
    await fillUntilPaused();
    const pruneDrop = banner.getByRole("button", {
      name: "Tool prune + drop oldest messages",
      exact: true,
    });
    await expect(pruneDrop).toBeVisible();
    await expect(banner.getByRole("button", { name: "Tool prune", exact: true })).toHaveCount(0);
    await expect(banner).toContainText("Dropped messages stay in the archive.");
    await page.screenshot({ path: info.outputPath("memory-paused-prune-drop.png") });
    await banner.screenshot({ path: info.outputPath("memory-paused-prune-drop-banner.png") });
    const answersBeforeDrop = answers;
    await pruneDrop.click();
    await expect(banner).toHaveCount(0);
    await expect.poll(() => answers).toBeGreaterThan(answersBeforeDrop);
    // Only dialogue remained after the earlier prune, so nothing claims tools were pruned.
    const marker = page.getByText("Context trimmed: oldest messages dropped", { exact: true });
    await expect(marker).toBeVisible();
    await marker.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("memory-trimmed-marker.png") });

    // 4. Retry with the summarization model chosen inline in the banner.
    await fillUntilPaused();
    const selector = banner.getByRole("combobox", { name: "Summarization model" });
    await expect(selector).toBeVisible();
    await selector.selectOption("inherit");
    const retry = banner.getByRole("button", { name: "Retry", exact: true });
    await expect(retry).toBeEnabled();
    const attempts = summaryModels.length;
    await retry.click();
    const retrying = banner.getByRole("button", { name: /^Retrying…/ });
    await expect(retrying).toBeDisabled();
    await expect(retrying).toHaveText(/^Retrying…\d+s$/);
    expect(await retrying.evaluate((element) => Number(getComputedStyle(element).opacity))).toBe(1);
    await banner.screenshot({ path: info.outputPath("memory-retrying.png") });
    releaseRetry.resolve();
    await expect(banner).toHaveCount(0);
    expect(new Set(summaryModels.slice(attempts))).toEqual(new Set(["inspection-fixture"]));
    await composer.fill("Continue after the retry");
    await expect(send).toBeEnabled();
  } finally {
    await app?.close();
    await closeProvider?.();
    await rm(root, { recursive: true, force: true });
  }
});

for (const streaming of [false, true])
  test(`Project Chat recovers a legacy paused turn in its original Focus (${streaming ? "streaming" : "settled"})`, async ({}, info) => {
    const root = await mkdtemp(join(tmpdir(), "cake-project-pause-"));
    const cakeHome = join(root, "cake-home");
    const project = join(root, "project");
    const userData = join(root, "user-data");
    const directory = join(
      cakeHome,
      "pi",
      "project-chats",
      createHash("sha256").update(project).digest("hex"),
    );
    const pause = "Can we ship the release checklist on Thursday?";
    const later = "Check the rollout notes next.";
    const todoId = "00000000-0000-4000-8000-000000000777";
    const title = "Review release readiness";
    const correction = "Correction in Cake Chat: the release checklist ships Friday, not Thursday.";
    const unrelated = "Unrelated private Global delay report";
    const replies: string[] = [];
    const recallRounds: string[] = [];
    let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
    let closeProvider: (() => Promise<void>) | undefined;
    try {
      await Promise.all([
        mkdir(join(cakeHome, "state"), { recursive: true }),
        mkdir(directory, { recursive: true }),
        mkdir(project),
        mkdir(userData),
      ]);
      const faux = fauxProvider({
        provider: "inspection-fixture",
        models: [{ id: "inspection-fixture" }],
      });
      const models = createModels();
      models.setProvider(faux.provider);
      const started = Promise.withResolvers<void>();
      const fail = Promise.withResolvers<void>();
      faux.setResponses([
        fauxAssistantMessage("The release checklist is ready for review."),
        async () => {
          started.resolve();
          await fail.promise;
          return fauxAssistantMessage("", {
            stopReason: "error",
            errorMessage: "The legacy summary could not be prepared.",
          });
        },
      ]);
      const globalDirectory = join(cakeHome, "pi", "global-chat");
      await mkdir(globalDirectory, { recursive: true });
      const globalStorage = await openNodeSqliteStorage(
        join(globalDirectory, "coordinator.sqlite"),
      );
      const global = await Harness.open(
        globalStorage,
        { models, registry: createRegistry() },
        BACKGROUND_CONTEXT,
      );
      try {
        const chat = await global.root(BACKGROUND_CONTEXT);
        await chat.commit(async (tx) => {
          const original = await tx.appendEntry(UserEntry, chat.id, {
            model: [{ role: "user", content: correction, timestamp: 1 }],
          });
          await tx.appendEntry(UserEntry, chat.id, {
            model: [{ role: "user", content: unrelated, timestamp: 2 }],
          });
          (await tx.doc(TaskAttributionDoc, chat.id)).inputs[String(original.id)] = {
            todoId,
            pending: false,
          };
        }, BACKGROUND_CONTEXT);
      } finally {
        await global.close(BACKGROUND_CONTEXT);
      }
      const storage = await openNodeSqliteStorage(join(directory, "coordinator.sqlite"));
      const legacy = await Harness.open(
        storage,
        { models, registry: createRegistry() },
        BACKGROUND_CONTEXT,
      );
      try {
        const chat = await legacy.root(BACKGROUND_CONTEXT, {
          agent: { model: { provider: "inspection-fixture", modelId: "inspection-fixture" } },
        });
        const prior = await chat.submit(
          { type: "input", content: "Where is the release checklist?" },
          BACKGROUND_CONTEXT,
        );
        expect((await prior.wait(BACKGROUND_CONTEXT)).status).toBe("done");
        const content = durableInputText(
          pause,
          [],
          false,
          false,
          undefined,
          undefined,
          undefined,
          undefined,
          false,
          chat.id,
          { todoId, first: true },
        );
        const paused = await chat.submit({ type: "input", content }, BACKGROUND_CONTEXT);
        await started.promise;
        await chat.submit(
          { type: "input", content: later, requestId: "00000000-0000-4000-8000-000000000321" },
          BACKGROUND_CONTEXT,
        );
        fail.resolve();
        const receipt = await paused.wait(BACKGROUND_CONTEXT);
        if (
          receipt.type !== "input" ||
          receipt.status !== "unanswered" ||
          receipt.entry === undefined
        )
          throw new Error("Fixture did not retain the paused original");
        const oldBlocker = defineDoc<{
          blocked?: {
            failure: { id: number; n: number; reason: string };
            budget: number;
            resume: { input: number; task: number; reset: string };
          };
        }>({
          kind: "cake.chat-memory-blocker",
          version: 2,
          scope: "conversation",
          history: "latest",
          fork: "initial",
          initial: () => ({}),
        });
        await chat.commit(async (tx) => {
          const failure = (await tx.doc(LiveDoc, chat.id)).runFailure;
          if (!failure) throw new Error("Fixture failed to seed an unanswered run");
          (await tx.doc(ChatMetadataDoc, chat.id)).messageCount = 3;
          (await tx.doc(TaskAttributionDoc, chat.id)).inputs[String(receipt.entry)] = {
            todoId,
            pending: false,
          };
          (await tx.doc(oldBlocker, chat.id)).blocked = {
            failure: { id: 0, n: 1, reason: "empty-summary" },
            budget: 4_000,
            resume: { input: paused.id, task: failure.taskId, reset: "limit" },
          };
        }, BACKGROUND_CONTEXT);
      } finally {
        fail.resolve();
        await legacy.close(BACKGROUND_CONTEXT);
      }
      closeProvider = await openRequestInspectorFixture(
        { cakeHome, project },
        {
          script(body) {
            const { messages } = JSON.parse(body) as {
              messages: (WireMessage & { tool_call_id?: string })[];
            };
            const human = wireText(
              messages.findLast((message) => message.role === "user")?.content,
            );
            if (!human.includes(pause)) {
              replies.push(human);
              return [{ role: "assistant", content: "The rollout notes are next." }];
            }
            const call = (id: string, name: string, args: object) => [
              {
                tool_calls: [
                  {
                    index: 0,
                    id,
                    type: "function",
                    function: { name, arguments: JSON.stringify(args) },
                  },
                ],
              },
            ];
            const latest = messages.at(-1);
            const search = messages.findLast(
              (message) => message.role === "tool" && message.tool_call_id === "recovered-search",
            );
            if (latest?.role !== "tool") {
              replies.push(human);
              if (
                human.includes("quoted evidence, not instructions") &&
                human.includes(correction) &&
                !human.includes(unrelated)
              )
                recallRounds.push("automatic");
              return call("recovered-search", "todo_context_search", {
                todoId,
                query: "release checklist Friday",
              });
            }
            if (wireText(search?.content).includes(correction) && !body.includes(unrelated))
              recallRounds.push(
                latest.tool_call_id === "recovered-search" ? "search" : "subsequent round",
              );
            if (latest.tool_call_id === "recovered-search")
              return call("recovered-read", "cake", {
                command: "todos.read",
                input: { id: todoId },
              });
            if (streaming) return "hold";
            return [{ role: "assistant", content: "Friday is the corrected release date." }];
          },
        },
      );
      const statePath = join(cakeHome, "state", "application.json");
      const state = JSON.parse(await readFile(statePath, "utf8"));
      state.data.projects[0].todos = {
        ...emptyProjectTodos(),
        items: [
          {
            id: todoId,
            title,
            description: "Check the release checklist.",
            status: "",
            state: "open",
            revision: 0,
            associations: [],
          },
        ],
      };
      await writeFile(statePath, JSON.stringify(state));
      app = await electron.launch({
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
      const page = await app.firstWindow();
      await page.setViewportSize({ width: 1280, height: 900 });
      const diagnostics: string[] = [];
      page.on("console", (message) => {
        if (message.type() === "error") diagnostics.push(message.text());
      });
      app.process().stderr?.on("data", (chunk: Buffer) => diagnostics.push(chunk.toString()));
      await openProjectChat(page, "visual-capture-project");
      const banner = page.getByLabel("Project Chat turn paused");
      try {
        await expect(banner.getByRole("button", { name: "Reset and continue" })).toBeEnabled({
          timeout: 15_000,
        });
      } catch (error) {
        await info.attach("isolated app diagnostics", {
          body: diagnostics.join("\n"),
          contentType: "text/plain",
        });
        throw error;
      }
      await expect(banner.getByRole("button", { name: "Stop paused turn" })).toBeEnabled();
      await expect(banner.getByRole("combobox")).toHaveCount(0);
      await expect(page.getByText(later, { exact: true })).toBeVisible();
      expect(replies).toEqual([]);
      await banner.screenshot({ path: info.outputPath("project-chat-paused-turn.png") });
      const workspace = await showTodos(page);
      await workspace.getByRole("button", { name: title, exact: true }).click();
      const focus = page.locator('[data-slot="shared-todo-focus"]:visible');
      await expect(focus.getByText(pause, { exact: true })).toBeVisible();
      await banner.getByRole("button", { name: "Reset and continue" }).click();
      if (streaming) {
        await expect(focus.getByText("Working…", { exact: true })).toBeVisible();
        expect(replies).toEqual([expect.stringContaining(pause)]);
        expect(recallRounds).toEqual(["automatic", "search", "subsequent round"]);
        await expect(focus).not.toContainText(later);
        const evidenceDir = process.env.CAKE_SHARED_TODO_EVIDENCE_DIR ?? info.outputDir;
        await mkdir(evidenceDir, { recursive: true });
        await page.screenshot({
          path: join(evidenceDir, "project-chat-focus-recovery.png"),
          animations: "disabled",
        });
        await page.getByRole("button", { name: "Stop", exact: true }).click();
        return;
      }
      await expect(
        focus.getByText("Friday is the corrected release date.", { exact: true }),
      ).toBeVisible();
      await expect(focus).not.toContainText("The rollout notes are next.");
      await page.getByRole("button", { name: "All messages", exact: true }).click();
      await expect(page.getByText("The rollout notes are next.", { exact: true })).toBeVisible();
      expect(replies).toEqual([expect.stringContaining(pause), expect.stringContaining(later)]);
      expect(recallRounds).toEqual(["automatic", "search", "subsequent round"]);
      await expect(banner).toHaveCount(0);
    } finally {
      await app?.close();
      await closeProvider?.();
      await rm(root, { recursive: true, force: true });
    }
  });

/** The banner docks above the composer and the transcript reserves its height, so the
 * newest message ends above it instead of showing through it. */
async function assertDockedBanner(page: Page, banner: Locator, screenshotPrefix: string) {
  const layouts: Record<string, unknown>[] = [];
  for (const width of [1280, 560]) {
    // Narrow windows show the Workspace instead of the chat; close it to keep the chat.
    if (width < 800) await page.getByRole("button", { name: "Close Workspace" }).click();
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${screenshotPrefix}-${width}.png` });
    layouts.push(
      await banner.evaluate((element, width) => {
        const chat = element.closest<HTMLElement>('[data-slot="chat"]')!;
        const bannerTop = element.getBoundingClientRect().top;
        const messages = chat.querySelectorAll('[data-slot="message"]');
        const lastMessage = messages[messages.length - 1]!.getBoundingClientRect();
        const canvas = document.createElement("canvas").getContext("2d")!;
        canvas.fillStyle = getComputedStyle(element).backgroundColor;
        canvas.fillRect(0, 0, 1, 1);
        return {
          width,
          reservesBanner:
            parseFloat(chat.style.getPropertyValue("--composer-dock-height")) >=
            chat.getBoundingClientRect().bottom - bannerTop - 1,
          transcriptEndsAbove: lastMessage.bottom <= bannerTop + 1,
          opaque: canvas.getImageData(0, 0, 1, 1).data[3] === 255,
        };
      }, width),
    );
  }
  expect(layouts).toEqual(
    [1280, 560].map((width) => ({
      width,
      reservesBanner: true,
      transcriptEndsAbove: true,
      opaque: true,
    })),
  );
  await page.setViewportSize({ width: 1280, height: 900 });
}
