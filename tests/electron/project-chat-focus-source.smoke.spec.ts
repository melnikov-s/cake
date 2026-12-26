import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { showTodos } from "./fixtures/workspace-navigation";

const repository = resolve(import.meta.dirname, "../..");
const taskTitle = "Review baseline revisions";
const sourceTitle = "Baseline revisions, test locations and logs";
const sourceSession = "6c69857e-67aa-4d03-919f-669c09e4e28a";
const sourceEntry = "2264b6b1";
const sourceRef = `cake://session/${sourceSession}?message=${sourceEntry}`;
const original = "The baseline revisions matched the saved test locations and logs.";
const anchorText = "I’ll send the baseline findings.";
const neighbor = "Unrelated turn from the linked Project Session.";

test("Project Chat Focus shows an exact original from a linked Project Session and opens its original location", async ({}, info) => {
  const root = await mkdtemp(join(tmpdir(), "cake-focus-source-"));
  const paths = {
    cakeHome: join(root, "cake"),
    project: join(root, "project"),
    userData: join(root, "user-data"),
  };
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await findVisualCaptureScenario("project-chat-task-rails")!.seed(paths, "light");
    const state = join(paths.cakeHome, "state", "application.json");
    const application = JSON.parse(await readFile(state, "utf8"));
    const items = application.data.projects[0].todos.items;
    items.push({
      id: "510ee0f7-8879-4ec9-84bb-e495d3f993f2",
      title: taskTitle,
      description: "",
      status: "",
      state: "open",
      revision: 0,
      associations: [{ kind: "source", title: sourceTitle, ref: sourceRef }],
    });
    await writeFile(state, JSON.stringify(application));
    const projectSessions = cakeWorkspaceSessionDirectory(
      paths.project,
      join(paths.cakeHome, "pi", "sessions"),
    );
    const fixture = "1970-01-01T00-00-00-000Z_visual-assistant-markdown-code.jsonl";
    const [header, user, assistant] = (await readFile(join(projectSessions, fixture), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    user.message.content = [{ type: "text", text: neighbor }];
    assistant.id = sourceEntry;
    assistant.message.content = [
      { type: "text", text: anchorText },
      { type: "thinking", thinking: "Never include reasoning in a linked source preview." },
      {
        type: "toolCall",
        id: "send-fixture",
        name: "cake",
        arguments: {
          command: "sessions.send",
          input: { text: original, delivery: "queue", resultDelivery: "reply" },
        },
      },
    ];
    assistant.message.stopReason = "toolUse";
    await writeFile(
      join(projectSessions, `1970-01-01T00-00-00-000Z_${sourceSession}.jsonl`),
      [{ ...header, id: sourceSession }, user, assistant]
        .map((entry) => JSON.stringify(entry))
        .join("\n") + "\n",
    );
    app = await electron.launch({
      args: [repository],
      cwd: repository,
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
    await page.setViewportSize({ width: 1440, height: 980 });
    await page
      .getByRole("button", { name: /^Open Project Chat for / })
      .first()
      .click();
    const workspace = await showTodos(page);
    const row = workspace.getByRole("button", { name: taskTitle, exact: true });
    await row.click();
    const pane = page.locator('[data-slot="session-pane"]');
    const focused = pane.getByRole("region", { name: "Linked sources" });
    const open = focused.getByRole("link", { name: `Open source: ${sourceTitle}` });
    await expect(open).toHaveAttribute("href", sourceRef);
    await expect(focused.getByText(original, { exact: true })).toBeVisible();
    await expect(focused.getByText("Session message", { exact: true })).toBeVisible();
    await expect(focused).not.toContainText(
      /sessions\.send|resultDelivery|Never include reasoning/,
    );
    await expect(
      focused.getByText("Original message from assistant", { exact: true }),
    ).toBeVisible();
    await expect(pane.getByText(neighbor, { exact: true })).toHaveCount(0);
    await expect(pane.getByText("No messages tagged to this to-do.")).toHaveCount(0);
    await expect(pane.getByText("The command menu.", { exact: true })).toHaveCount(0);
    await page.mouse.move(1, 1);
    await pane.screenshot({
      path: info.outputPath("focus-linked-original.png"),
      animations: "disabled",
    });
    await row.click();
    await expect(row).toHaveAttribute("aria-pressed", "false");
    await expect(focused).toHaveCount(0);
    await expect(pane.getByText("The command menu.", { exact: true })).toBeVisible();
    await row.click();
    await expect(open).toBeVisible();
    await open.focus();
    await open.press("Enter");
    const producer = pane.locator(".transcript:visible");
    await expect(
      producer.locator('[data-slot="message-content"]').getByText(neighbor, { exact: true }),
    ).toBeVisible();
    await expect(
      producer
        .getByText(anchorText, { exact: true })
        .locator('xpath=ancestor::*[@data-slot="transcript-item"]'),
    ).toHaveAttribute("aria-current", "true");
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((window) => !window.isVisible()),
      ),
    ).toBe(true);
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  }
});
