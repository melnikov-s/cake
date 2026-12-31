import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { pi, piReply } from "../fixtures/integration-acceptance";
import { installFakeClaude } from "../helpers/fakeClaude";
import { startFixtureModelServer, writeFixtureModels } from "./fixtures/fixture-model";
import { capture } from "./fixtures/rich-activity";
import {
  createSessionInProject,
  leaveRail,
  openSessionById,
  openSettings,
} from "./fixtures/workspace-navigation";

const repository = resolve(import.meta.dirname, "../..");

// The shipped Claude integration and the real Agent SDK, on a fake `claude` program.
test("Claude is off until turned on, explains itself, and runs a complete session", async () => {
  test.setTimeout(240_000);
  const root = await mkdtemp(join(tmpdir(), "cake-claude-"));
  const cakeHome = join(root, "cake");
  const project = join(root, "project");
  const fake = installFakeClaude(root);
  const absent = `${fake.executable}.absent`;
  await rename(fake.executable, absent);
  // Any request here is a Pi model call. There must be none.
  const server = await startFixtureModelServer({ assistant: (body) => piReply(body) });
  let app: ElectronApplication | undefined;
  const launch = async () => {
    await app?.close();
    app = await electron.launch({
      args: [repository],
      cwd: repository,
      env: {
        ...process.env,
        ...fake.env,
        ANTHROPIC_API_KEY: "sk-must-not-be-used",
        CAKE_HOME: cakeHome,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: join(root, "user-data"),
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 900 });
    return page;
  };
  const integrations = async (page: Page) => {
    await openSettings(page);
    await leaveRail(page);
    await page.getByRole("button", { name: /^Integrations\b/ }).click();
    return page.getByRole("switch", { name: "Claude", exact: true });
  };
  const back = (page: Page) =>
    page.getByRole("button", { name: "Back to chat", exact: true }).click();
  try {
    await Promise.all([
      mkdir(project),
      mkdir(join(root, "user-data")),
      mkdir(join(cakeHome, "state"), { recursive: true }),
      writeFixtureModels(cakeHome, { baseUrl: server.baseUrl }),
    ]);
    const timestamp = new Date().toISOString();
    await writeFile(
      join(cakeHome, "state/application.json"),
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          projects: [
            { path: project, name: "Project", addedAt: timestamp, lastOpenedAt: timestamp },
          ],
          modelPresets: [pi],
          defaultModelPresetId: pi.id,
        },
      }),
    );

    let page = await launch();
    let toggle = await integrations(page);
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await capture(page, "claude-off");
    expect(fake.log()).toEqual([]);

    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    const again = page.getByRole("button", { name: "Check again", exact: true });
    await expect(
      page.getByText(/^Claude Code isn’t installed, or Cake can’t find it/),
    ).toBeVisible();
    await capture(page, "claude-missing");

    await rename(absent, fake.executable);
    fake.set({ version: "2.1.100" });
    await again.click();
    await expect(page.getByText(/^Claude Code 2\.1\.100 is too old/)).toBeVisible();
    await capture(page, "claude-outdated");

    // An update replaces the program, so its version is read again.
    await promisify(execFile)("touch", ["-t", "203001010000", fake.executable]);
    fake.set({ signedIn: false });
    await again.click();
    await expect(
      page.getByText(/^Claude Code is signed out\. Run claude auth login/),
    ).toBeVisible();
    await capture(page, "claude-signed-out");

    fake.set({});
    await again.click();
    await expect(page.getByText("Account: Max plan · ada@example.com")).toBeVisible();
    await capture(page, "claude-on");
    await back(page);

    await createSessionInProject(page, /^Project\b/i);
    const configuration = page.getByRole("button", { name: /^Model configuration/ });
    const picker = page.getByRole("dialog", { name: "Model configuration", exact: true });
    // No integration icon means Pi, also when Claude is on. This is only the preset's name.
    await expect(configuration).toHaveText("Local Pi");
    await capture(page, "pi-button");
    await configuration.click();
    await picker.getByRole("combobox", { name: "Integration" }).click();
    await picker.getByRole("option", { name: "Claude", exact: true }).click();
    await picker.getByRole("button", { name: /^Default \(recommended\)/ }).click();
    await capture(page, "claude-model-picker");
    const apply = picker.getByRole("button", { name: "Apply", exact: true });
    if (await apply.isVisible()) await apply.click();
    else await page.keyboard.press("Escape");
    // The button alone tells what runs, which model and how hard it thinks.
    const button = () => page.getByRole("button", { name: /^Model configuration/ });
    await expect(button()).toHaveText("Default (recommended)Default effort");
    await expect(button()).toHaveAccessibleName("Model configuration, Claude Code");
    await expect(button().locator('[data-slot="integration-icon"]')).toHaveAttribute(
      "data-icon",
      "image",
    );
    /** The parts of the button that have no room for all of their text. */
    const shortened = () =>
      button()
        .locator("span.truncate")
        .evaluateAll((parts) =>
          parts.flatMap((part) =>
            part.scrollWidth > part.clientWidth ? [part.textContent ?? ""] : [],
          ),
        );
    expect(await shortened()).toEqual([]);
    await capture(page, "claude-button-draft");

    const composer = () => page.getByRole("combobox", { name: "Message", exact: true });
    const stop = () => page.getByRole("button", { name: "Stop", exact: true });
    const transcript = () => page.locator('[data-slot="session-pane"] .transcript');
    const send = async (text: string) => {
      await composer().fill(text);
      await composer().press("Enter");
    };
    await send("Fix the greeting");
    await expect(transcript().getByText("The greeting now says")).toBeVisible({ timeout: 20_000 });
    await expect(stop()).toHaveCount(0);
    // Once Claude runs, it tells what its default is.
    await expect(button()).toHaveText("Default (Opus)Medium");
    await capture(page, "claude-button-default");
    await button().click();
    await picker.getByRole("combobox", { name: "Effort" }).selectOption("high");
    await picker.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(button()).toHaveText("Default (Opus)High");
    const active = page.locator('[data-slot="session-pane"][data-focused="true"]');
    const sessionId = await active.getAttribute("data-session-id");
    if (!sessionId) throw new Error("The session has no ID");
    await transcript().locator('[data-slot="activity-group"] > summary').first().click();
    await expect(transcript().getByText("Hello", { exact: true }).first()).toBeVisible();
    await capture(page, "claude-tools-and-diff");
    await transcript().locator('[data-slot="activity-group"] > summary').first().click();

    await send("Show the test results");
    const visual = () => transcript().locator('[data-artifact-id="test-results"] iframe');
    await expect(visual().contentFrame().getByText("Failed")).toBeVisible();
    await expect(stop()).toHaveCount(0);
    await send("Ask me where to deploy");
    const question = () => transcript().locator("[data-interview-id]");
    await expect(question()).toContainText("Which region should this deploy to?");
    await question().getByRole("radio", { name: "EU West" }).check();
    await page.setViewportSize({ width: 1280, height: 1300 });
    await visual().scrollIntoViewIfNeeded();
    await capture(page, "claude-question-and-visual");
    await page.setViewportSize({ width: 1280, height: 900 });
    await question().getByRole("button", { name: "Next", exact: true }).click();
    await question().getByRole("checkbox", { name: "Smoke tests" }).check();
    await question().getByRole("checkbox", { name: "Load test" }).check();
    await capture(page, "claude-question-multiple");
    await question().getByRole("button", { name: "Review", exact: true }).click();
    await expect(question()).toContainText("Smoke tests, Load test");
    await question().getByRole("button", { name: "Submit", exact: true }).click();
    await expect(transcript().getByText(/^Answers:/)).toContainText("Smoke tests, Load test");
    await expect(stop()).toHaveCount(0);

    await send("Build a counter");
    const widget = () => transcript().locator('[data-artifact-id="tap-counter"] iframe');
    await expect(widget().contentFrame().locator("#count")).toHaveText("Count 3", {
      timeout: 60_000,
    });
    await expect(transcript().getByText("The counter is ready.")).toBeVisible();
    await widget().scrollIntoViewIfNeeded();
    await capture(page, "claude-widget");
    await composer().fill("/");
    await expect(page.getByRole("option", { name: /\/review \[path\]/ })).toBeVisible();
    await capture(page, "claude-slash-commands");
    await composer().fill("");

    // Queue behind a running turn, steer it, then stop the next one.
    await send("Keep working");
    await expect(transcript().getByText("Working on it.")).toBeVisible();
    await send("Then this");
    await capture(page, "claude-queue");
    await stop().click();
    await expect(stop()).toHaveCount(0);
    await capture(page, "claude-stopped");

    // Pruning takes the tool activity out of Claude's context. Every row and the queue stay.
    const pruned = () => transcript().getByText("Tool activity removed from Claude’s context");
    const gauge = () => page.locator('[data-slot="session-pane"] [data-context-state]');
    await expect(gauge()).toHaveAttribute("aria-label", /\/ 200k tokens/);
    await composer().fill("/toolp");
    await expect(page.getByRole("option", { name: /\/toolprune/ })).toBeVisible();
    await capture(page, "claude-toolprune-suggested");
    await composer().press("Enter");
    await expect(pruned()).toBeVisible();
    await expect(composer()).toHaveValue("");
    // What is left in the context is known without another reply.
    await expect(gauge()).toHaveAttribute("aria-label", /% context used; \d+ \/ 200k tokens/);
    await expect(page.getByText("Then this", { exact: true })).toBeVisible();
    await capture(page, "claude-pruned");

    page = await launch();
    // No Utility model named it, so its first message does.
    const workspace = await openSessionById(page, sessionId);
    await expect(workspace.getByText("Fix the greeting", { exact: true })).toBeVisible();
    await expect(visual().contentFrame().getByText("Failed")).toBeVisible();
    await expect(widget().contentFrame().locator("#count")).toHaveText("Count 3");
    await expect(question().filter({ hasText: "Submitted" })).toHaveCount(1);
    await expect(pruned()).toBeVisible();
    await expect(button()).toHaveText("Default (Opus)High");
    // With little room everything stays on screen, and the full facts are one hover away.
    await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
    for (const width of [1280, 900, 760, 480, 420, 360]) {
      await page.setViewportSize({ width, height: 900 });
      // The narrow overlay remembers its own visibility independently of
      // the wide Workspace. Close it before testing the controls underneath.
      if (width === 480) {
        await page.getByRole("button", { name: "Close Workspace", exact: true }).click();
        await expect(workspace).toBeHidden();
      }
      await expect(async () => {
        const toolbar = page.locator('[data-slot="session-pane"] [data-slot="composer-toolbar"]');
        const frame = (await toolbar.boundingBox())!;
        const controls = await toolbar.getByRole("button").filter({ visible: true }).all();
        expect(controls.length).toBeGreaterThan(2);
        const boxes = await Promise.all(controls.map((control) => control.boundingBox()));
        for (const [index, box] of boxes.entries()) {
          expect(box!.x).toBeGreaterThanOrEqual(frame.x - 1);
          expect(box!.x + box!.width).toBeLessThanOrEqual(frame.x + frame.width + 1);
          for (const other of boxes.slice(index + 1))
            expect(
              box!.x + box!.width <= other!.x + 1 ||
                other!.x + other!.width <= box!.x + 1 ||
                box!.y + box!.height <= other!.y + 1 ||
                other!.y + other!.height <= box!.y + 1,
            ).toBe(true);
        }
      }).toPass({ timeout: 10_000 });
      // The model's name gives way first.
      expect(await shortened()).toEqual(width > 360 ? [] : ["Default (Opus)"]);
      await button().hover();
      await expect(page.getByRole("tooltip")).toHaveText(
        "Integration: Claude Code\nModel: Default (Opus)\nEffort: High",
      );
      await capture(page, `claude-button-${width}`);
      await leaveRail(page);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole("button", { name: "Open Workspace", exact: true }).click();
    // A fork goes on with the same model and effort, and says so before anything is sent.
    await transcript().getByText("The counter is ready.").hover();
    await page
      .getByRole("button", { name: "Fork response with full context into new chat" })
      .last()
      .click();
    await page
      .getByRole("button", { name: "Use the current working directory", exact: true })
      .click();
    await page.getByRole("button", { name: "Fork conversation", exact: true }).click();
    await expect(page.locator(".session-item[data-session-id]")).toHaveCount(2);
    await expect(transcript().getByText("The counter is ready.")).toBeVisible();
    await expect(
      page.locator(`[data-slot="session-pane"][data-session-id="${sessionId}"]`),
    ).toHaveCount(0);
    await expect(button()).toHaveText("Default (Opus)High");
    await openSessionById(page, sessionId);
    await capture(page, "claude-after-restart");

    // Off, the conversation stays readable, and turns back on from there.
    toggle = await integrations(page);
    await toggle.click();
    await page
      .getByRole("alertdialog", { name: "Turn off Claude?" })
      .getByRole("button", { name: "Confirm", exact: true })
      .click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await back(page);
    const off = () => page.getByText("Claude is turned off. Turn it on to continue this session.");
    await expect(off()).toBeVisible();
    await expect(transcript().getByText("The counter is ready.")).toBeVisible();
    await expect(page.getByText(/cake\.claude/)).toHaveCount(0);
    await capture(page, "claude-session-off");
    page = await launch();
    await openSessionById(page, sessionId);
    await expect(off()).toBeVisible();
    await expect(transcript().getByText("The counter is ready.")).toBeVisible();
    await page.getByRole("button", { name: "Turn on Claude", exact: true }).click();
    await expect(off()).toHaveCount(0);
    await send("Are you back?");
    await expect(transcript().getByText("Echo: Are you back?")).toBeVisible({ timeout: 20_000 });

    // Cake's own commands work here too.
    await composer().fill("/");
    for (const name of [/\/name/, /\/sidechat/, /\/schedule/])
      await expect(page.getByRole("option", { name })).toHaveCount(1);
    await capture(page, "claude-cake-commands");
    await send("/name Greeting work");
    await expect(composer()).toHaveValue("");
    await expect(
      page.locator(`.session-item[data-session-id="${sessionId}"]`).getByText("Greeting work"),
    ).toBeVisible();
    await send("/schedule 10s Check the build");
    await expect(composer()).toHaveValue("");
    await expect(transcript().getByText(/^Echo: [^]*Check the build/)).toBeVisible({
      timeout: 40_000,
    });
    await composer().fill("/side");
    await composer().press("Enter");
    await expect(page.getByRole("complementary", { name: "Side chat" })).toBeVisible();
    await capture(page, "claude-side-chat");

    // A project's own settings can choose another account. The session says so before it is used.
    fake.set({
      projectAccount: { tokenSource: "ANTHROPIC_AUTH_TOKEN", email: "ada@example.com" },
    });
    page = await launch();
    await openSessionById(page, sessionId);
    await expect(transcript().getByText("This session isn’t using a Claude plan")).toBeVisible();
    await capture(page, "claude-other-account");
    fake.set({});

    // The program disappears while Claude is on. Reading still works, and sending says why not.
    await rename(fake.executable, absent);
    page = await launch();
    await openSessionById(page, sessionId);
    await expect(transcript().getByText("Echo: Are you back?")).toBeVisible();
    await send("Hello?");
    await expect(
      page.getByText(/^Claude Code isn’t installed, or Cake can’t find it/).first(),
    ).toBeVisible();
    await capture(page, "claude-session-missing");

    // It crashes before it saves a message, which then waits in the queue.
    await rename(absent, fake.executable);
    await send("Crash");
    await expect(transcript().getByText(/went back to the queue/)).toBeVisible();
    await expect(page.getByText("Crash", { exact: true })).toBeVisible();
    // Nothing is running, so the sidebar must not say so.
    await expect(page.getByText(/^Working \d/)).toHaveCount(0);
    await capture(page, "claude-crash");

    expect(JSON.stringify(fake.log())).not.toContain("sk-must-not-be-used");
    expect(server.assistantRequests).toEqual([]);
  } catch (error) {
    const page = app?.windows()[0];
    if (page) await capture(page, "failure").catch(() => undefined);
    throw error;
  } finally {
    await app?.close();
    await server.close();
    // Projected artifact files are read-only.
    await promisify(execFile)("chmod", ["-R", "u+w", root]);
    await rm(root, { recursive: true, force: true });
  }
});
