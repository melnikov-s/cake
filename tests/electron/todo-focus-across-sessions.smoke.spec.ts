import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";
import { fixtureAnswer } from "../fixtures/pi-model";
import { asked, replied, seedPermanentChat } from "../helpers/permanentChat";

const repository = resolve(import.meta.dirname, "../..");
const todoId = "00000000-0000-4000-8000-000000000011";
const title = "Investigate slow project startup and repeated configuration reads";
const earlier = "Check repeated config reads too.";
const question = "Human question in the second session";
const commentary = "I am checking the original startup evidence.";
const final = "The final answer remains in Focus after restart.";

test("Project Chat Focus restores questions, commentary and answers of every session after a restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "cake-focus-sessions-"));
  const paths = {
    cakeHome: join(root, "cake"),
    project: join(root, "project"),
    userData: join(root, "user-data"),
  };
  // The scenario's turns ran in the chat's first session; these run in its next one.
  await findVisualCaptureScenario("project-chat-task-rails")!.seed(paths, "dark");
  await seedPermanentChat(
    paths.cakeHome,
    [
      asked(question, 100, { todoId }),
      {
        message: {
          ...fixtureAnswer("", [
            { type: "text", text: commentary },
            { type: "toolCall", id: "read-1", name: "read", arguments: { path: "trace.json" } },
          ]),
          stopReason: "toolUse",
          timestamp: 101,
        },
      },
      {
        message: {
          role: "toolResult",
          toolCallId: "read-1",
          toolName: "read",
          content: [{ type: "text", text: "Startup evidence" }],
          isError: false,
          timestamp: 102,
        },
      },
      replied(final, 103),
    ],
    { project: paths.project, rollover: true },
  );
  const launch = () =>
    electron.launch({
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
  try {
    for (const restart of [false, true]) {
      const app = await launch();
      try {
        const page = await app.firstWindow();
        await page.setViewportSize({ width: 1400, height: 1000 });
        await page
          .getByRole("button", { name: /^Open Project Chat for / })
          .first()
          .click();
        await expect(page.getByRole("combobox", { name: "Message Project Chat" })).toBeVisible();
        const transcript = page.locator(".transcript").last();
        await expect(transcript.getByText(final, { exact: true })).toBeVisible();
        const task = page
          .getByRole("complementary", { name: "Workspace" })
          .getByRole("button", { name: `${title}`, exact: true });
        if ((await task.getAttribute("aria-pressed")) !== "true") await task.click();
        await expect(task).toHaveAttribute("aria-pressed", "true");
        await expect(transcript.getByText(final, { exact: true })).toBeVisible();
        await expect(transcript.getByText(commentary, { exact: true })).toBeVisible();
        await expect(transcript.getByText(question, { exact: true })).toBeVisible();
        await expect(transcript.getByText(earlier, { exact: true })).toBeVisible();
        await expect(transcript.getByText("The command menu.", { exact: true })).toHaveCount(0);
        expect(
          await app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().every(
              (window) => !window.isVisible() && !window.isFocused(),
            ),
          ),
        ).toBe(true);
        if (restart) {
          const output = join(repository, ".visual-captures");
          await mkdir(output, { recursive: true });
          await page.mouse.move(60, 10);
          await page.screenshot({ path: join(output, "focus-across-sessions-restart.png") });
        }
      } finally {
        await app.close();
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
