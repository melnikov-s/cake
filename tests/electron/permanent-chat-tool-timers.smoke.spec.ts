import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";
import { openProjectChat } from "./fixtures/workspace-navigation";
import { fixtureAnswer } from "../fixtures/pi-model";
import { asked, seedPermanentChat } from "../helpers/permanentChat";

test("Project and global Cake Chat restore Pi-recorded ordinary tool timers after reload", async () => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), "cake-tool-timers-"));
  const repository = resolve(import.meta.dirname, "../..");
  const paths = {
    cakeHome: join(root, "cake"),
    project: join(root, "project"),
    userData: join(root, "user-data"),
  };
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await findVisualCaptureScenario("assistant-markdown-code")!.seed(paths, "dark");
    const calls = [
      {
        id: "parity",
        name: "cake",
        arguments: { command: "sessions.list", input: { query: "parity" } },
        durationMs: 32_021,
      },
      {
        id: "audit",
        name: "cake",
        arguments: { command: "sessions.list", input: { query: "audit" } },
        durationMs: 38_224,
      },
      { id: "archive", name: "archive_search", arguments: { query: "tool timers" }, durationMs: 5 },
    ];
    const entries = [
      asked("Check the tools", 999_999),
      {
        message: {
          ...fixtureAnswer(
            "",
            calls.map(({ id, name, arguments: input }) => ({
              type: "toolCall" as const,
              id,
              name,
              arguments: input,
            })),
          ),
          stopReason: "toolUse" as const,
          timestamp: 1_000_000,
        },
      },
      ...calls.map(({ id, name, durationMs }) => ({
        message: {
          role: "toolResult" as const,
          toolCallId: id,
          toolName: name,
          content: [{ type: "text" as const, text: "Done" }],
          isError: false,
          timestamp: 1_080_000,
          durationMs,
        },
      })),
    ];
    await seedPermanentChat(paths.cakeHome, entries);
    await seedPermanentChat(paths.cakeHome, entries, { project: paths.project });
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
    await page.getByRole("button", { name: "Cake Chat", exact: true }).click();
    const verify = async () => {
      const summary = page.getByText("Work log", { exact: true });
      await summary.click();
      for (const [index, elapsed] of ["32s", "38s", undefined].entries()) {
        const timer = page
          .locator(`[data-part-id="tool-${calls[index]!.id}"]`)
          .getByLabel("elapsed time");
        // A sub-second tool shows no time.
        if (elapsed) await expect(timer).toHaveText(elapsed);
        else await expect(timer).toHaveCount(0);
      }
    };
    await verify();
    await page.reload();
    await verify();
    await openProjectChat(page, "visual-capture-project");
    await verify();
    await page.reload();
    await verify();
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
