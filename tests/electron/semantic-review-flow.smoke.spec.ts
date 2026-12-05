import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { seedSessionChanges } from "../fixtures/session-changes";
import {
  fixtureDefaultPreset,
  fixtureTextReply,
  startFixtureModelServer,
  writeFixtureModels,
} from "./fixtures/fixture-model";
import { openSession } from "./fixtures/workspace-navigation";

const navigator = "src/renderer/stores/ConversationNavigatorStore.ts#ConversationNavigatorStore.";
const runtime = "src/services/pi-durable/durable-chat-runtime.ts#createDurableCakeChatRuntime";
const history = "src/services/pi-durable/durable-chat-history.ts#readDurableOriginalPage";
const reducer = "src/renderer/reducers/ConversationReducer.ts#applyConversationEvent";
const changes = [
  {
    name: "my-sessions",
    revision: "9d7c3667fa1f3eed66af10e630185fd9e515b56c",
    response: `### Change flow
- [My Sessions checks for an active search](#review/${navigator}isExpanded)
  - **No search** → [Untouched families start collapsed](#review/${navigator}isExpanded)
    - **Manual choice** → [An explicit open or close is remembered](#review/${navigator}toggleExpanded)
  - **Searching** → [Open families by default to reveal matching descendants](#review/${navigator}isExpanded)
    - **Toggle in search** → [Change only search disclosure](#review/${navigator}toggleExpanded)
    - **Select a result** → [Reveal it without clearing saved disclosure](#review/${navigator}revealSelection)

Check that clearing the query restores the previously chosen disclosure.`,
    node: "Reveal it without clearing saved disclosure",
    symbol: "ConversationNavigatorStore.revealSelection",
    file: "ConversationNavigatorStore.ts",
    evidence:
      "Reveal selection in the project list without changing normal My Sessions disclosure.",
    removed: "delete this.mySessionsCollapsed[key]",
    count: 6,
  },
  {
    name: "durable-chat",
    revision: "60f605c83b6d40f5e574532c2a00a2eb840c8aa3",
    response: `### Change flow
- [Durable Chat separates transcript work from context updates](#review/${runtime})
  - **Load earlier messages** → [Use original entries for page boundaries, not raw storage chunks](#review/${history})
  - **Memory or usage changes** → [Publish usage and diagnostics without a transcript snapshot](#review/${runtime})
    - **Conversation event** → [Forward diagnostics with UsageUpdated](#review/src/domain/conversations/conversations.ts#projectEvent)
      - **Renderer** → [Update usage and diagnostics without replacing messages](#review/${reducer})

Check cursor progress and preservation of tool-result batches.`,
    node: "Update usage and diagnostics without replacing messages",
    symbol: "applyConversationEvent",
    file: "ConversationReducer.ts",
    evidence: "model.diagnostics.splice(0, model.diagnostics.length, ...event.diagnostics)",
    count: 5,
  },
  {
    name: "copy-only",
    response:
      "This patch only changes the README heading. There is no runtime behavior to inspect.",
    count: 0,
  },
] as const;

for (const change of changes)
  test(`semantic review overview: ${change.name}`, async ({}, info) => {
    test.skip(
      "revision" in change && process.env.CAKE_REVIEW_CAPTURE_REAL_COMMITS !== "1",
      "The exact review commits must be present locally; set CAKE_REVIEW_CAPTURE_REAL_COMMITS=1 to capture them.",
    );
    test.setTimeout(120_000);
    const cwd = resolve(import.meta.dirname, "../..");
    const dir = await mkdtemp(join(tmpdir(), "cake-review-flow-"));
    const paths = {
      project: join(dir, "project"),
      cakeHome: join(dir, "home"),
      userData: join(dir, "user"),
    };
    const server = await startFixtureModelServer({
      assistant: () => fixtureTextReply(change.response),
    });
    let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
    try {
      const { worktree } = await seedSessionChanges(paths, "light", { managed: false });
      const git = async (...args: string[]) =>
        (await promisify(execFile)("git", args, { cwd: worktree })).stdout.trim();
      // Replace the fixture comparison with the exact commit and its actual parent.
      await git("reset", "--hard", "main");
      if ("revision" in change) {
        await git("fetch", "--no-tags", "--depth=2", cwd, change.revision);
        await git("branch", "-f", "main", "FETCH_HEAD^");
        await git("reset", "--hard", "FETCH_HEAD");
        expect(await git("rev-parse", "HEAD")).toBe(change.revision);
      } else {
        await git("reset", "--hard", "main");
        const readme = join(worktree, "README.md");
        const body = await readFile(readme, "utf8");
        await writeFile(readme, body.replace(/^# .*$/m, "# Cake desktop workspace"));
        await git("commit", "-m", "Clarify the README heading", "--", "README.md");
      }
      const subject = await git("log", "-1", "--format=%s");
      await writeFixtureModels(paths.cakeHome, {
        baseUrl: server.baseUrl,
        provider: "anthropic",
        modelId: "fixture",
      });
      const state = join(paths.cakeHome, "state/application.json");
      const value = JSON.parse(await readFile(state, "utf8"));
      Object.assign(
        value.data,
        fixtureDefaultPreset({ provider: "anthropic", modelId: "fixture" }),
      );
      await writeFile(state, JSON.stringify(value));
      app = await electron.launch({
        args: [cwd],
        cwd,
        env: {
          ...process.env,
          CAKE_ELECTRON_SMOKE: "1",
          CAKE_HOME: paths.cakeHome,
          CAKE_ELECTRON_USER_DATA: paths.userData,
          PI_CODING_AGENT_DIR: join(paths.cakeHome, "pi"),
          PI_CODING_AGENT_SESSION_DIR: "",
        },
      });
      const page = await app.firstWindow();
      const window = await app.browserWindow(page);
      await window.evaluate((native) => native.setContentSize(1440, 860));
      await openSession(page, "Review changes");
      const entry = page.getByRole("button", { name: "Review changes · 1 commits", exact: true });
      const reviewBranch = page.getByRole("button", { name: "Review branch", exact: true });
      const open = async () => {
        if (!(await reviewBranch.isVisible())) await entry.click();
        await reviewBranch.click();
      };
      await open();
      const dialog = page.getByRole("dialog", { name: "Semantic review" });
      await expect(dialog.getByRole("heading", { name: subject, exact: true })).toBeVisible();
      const chat = dialog.getByRole("complementary", { name: "Review Chat" });
      await expect(
        chat.getByText(change.response.split("\n\n").at(-1)!, { exact: true }),
      ).toBeVisible();
      expect(server.assistantRequests).toHaveLength(1);
      const flow = dialog.getByRole("region", { name: "Change flow" });
      await expect(flow.getByRole("button")).toHaveCount(change.count);
      await expect(dialog.getByLabel("Architecture diagram")).toHaveCount(0);
      await page.screenshot({
        path: info.outputPath(`${change.name}-overview.png`),
        scale: "css",
        animations: "disabled",
      });
      if ("revision" in change) {
        const request = server.assistantRequests[0]!;
        const fragment = change.response
          .split("\n")
          .find((line) => line.includes(change.node))!
          .match(/#review\/[^)]+/)![0];
        expect(request).toContain("If a decision, handoff, or sequence");
        expect(request).toContain(fragment);
        await expect(chat.getByRole("link", { name: change.node, exact: true })).toHaveCount(0);
        expect(request).toContain(change.evidence);
        const activate = flow.getByRole("button", { name: new RegExp(change.node) });
        await activate.click();
        await expect(dialog.getByRole("heading", { name: change.file, exact: true })).toBeVisible();
        const detail = dialog.locator(`details[data-review-symbol="${change.symbol}"]`);
        await expect(detail).toHaveAttribute("open", "");
        await expect(detail.getByText(change.evidence, { exact: false }).last()).toBeVisible();
        await expect(chat.getByRole("link", { name: change.node, exact: true })).toBeAttached();
        if ("removed" in change) {
          await expect(detail.getByText(change.removed, { exact: false })).toBeVisible();
          await page.screenshot({
            path: info.outputPath("my-sessions-evidence.png"),
            scale: "css",
            animations: "disabled",
          });
        }
        const back = dialog.getByRole("button", { name: "Back to Project Session" });
        await back.click();
        await expect(dialog).toHaveCount(0);
        await open();
        await expect(flow.getByRole("button")).toHaveCount(change.count);
        expect(server.assistantRequests).toHaveLength(1);
        await window.evaluate((native) => native.setContentSize(820, 780));
        await expect.poll(() => page.evaluate(() => innerWidth)).toBe(820);
        expect(await flow.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
        if (change.name === "durable-chat")
          await page.screenshot({
            path: info.outputPath("durable-chat-narrow.png"),
            scale: "css",
            animations: "disabled",
          });
      } else {
        await expect(flow).toHaveCount(0);
        await dialog.getByRole("button", { name: /^README.md/ }).click();
        await dialog.getByRole("button", { name: "Diff", exact: true }).click();
        await expect(dialog.getByText("# Cake desktop workspace")).toBeVisible();
      }
    } finally {
      await app?.close();
      await server.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
