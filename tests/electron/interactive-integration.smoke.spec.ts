import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { clickInFrame, keepWidgetFramesPainting } from "./fixtures/widget-pointer";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { pi, piReply } from "../fixtures/integration-acceptance";
import { startFixtureModelServer, writeFixtureModels } from "./fixtures/fixture-model";
import { capture } from "./fixtures/rich-activity";
import {
  createSessionInProject,
  leaveRail,
  openSessionById,
  openSettings,
} from "./fixtures/workspace-navigation";

const repository = resolve(import.meta.dirname, "../..");
const preset = {
  ...pi,
  id: "00000000-0000-4000-8000-0000000000f4",
  name: "Interactive",
  integration: "interactive-fixture",
};

async function install(page: Page, path: string) {
  await openSettings(page);
  await leaveRail(page);
  const search = page.getByRole("searchbox", { name: "Search settings" });
  await search.fill("integration");
  await page.getByRole("button", { name: "Installed integrations", exact: true }).click();
  await page.getByLabel("Integration path").fill(path);
  await page.getByRole("button", { name: "Install integration", exact: true }).click();
  await page
    .getByRole("alertdialog", { name: "Install integration?" })
    .getByRole("button", { name: "Confirm", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: `Remove ${preset.integration}`, exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Back to chat", exact: true }).click();
}

test("an integration session asks questions, shows HTML and builds a widget with its own agent", async () => {
  test.setTimeout(180_000);
  const root = await mkdtemp(join(tmpdir(), "cake-interactive-integration-"));
  const cakeHome = join(root, "cake");
  const project = join(root, "project");
  const plugin = join(root, "interactive.ts");
  // Any request here is a Pi model call. There must be none.
  const server = await startFixtureModelServer({ assistant: (body) => piReply(body) });
  let app: ElectronApplication | undefined;
  const launch = async (whileClosed?: () => Promise<void>) => {
    await app?.close();
    await whileClosed?.();
    app = await electron.launch({
      framePointer: true,
      args: [repository],
      cwd: repository,
      env: {
        ...process.env,
        CAKE_HOME: cakeHome,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: join(root, "user-data"),
        CAKE_INTERACTIVE_TIMEOUT_MS: "2000",
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    const page = await app.firstWindow();
    await keepWidgetFramesPainting(page);
    await page.setViewportSize({ width: 1280, height: 900 });
    return page;
  };
  try {
    await Promise.all([
      mkdir(project),
      mkdir(join(root, "user-data")),
      mkdir(join(cakeHome, "state"), { recursive: true }),
      copyFile(join(repository, "tests/fixtures/interactive-integration.ts"), plugin),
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
          modelPresets: [pi, preset],
          defaultModelPresetId: preset.id,
        },
      }),
    );
    let page = await launch();
    await install(page, plugin);
    await createSessionInProject(page, /^Project\b/i);
    const composer = () => page.getByRole("combobox", { name: "Message", exact: true });
    const stop = () => page.getByRole("button", { name: "Stop", exact: true });
    const send = async (text: string) => {
      await composer().fill(text);
      await composer().press("Enter");
    };
    const transcript = () => page.locator('[data-slot="session-pane"] .transcript');
    // The answered question's choices are disabled; only the stopped one can still be answered.
    const openQuestion = () =>
      transcript().getByRole("radio", { name: "US East", exact: true, disabled: false });
    const question = () => transcript().locator("[data-interview-id]");
    const visual = () => transcript().locator('[data-artifact-id="test-results"] iframe');
    const widget = () => transcript().locator('[data-artifact-id="tap-counter"] iframe');

    await send("Ask me where to deploy");
    await expect(question()).toContainText("Region");
    await question().getByRole("radio", { name: "EU West", exact: true }).check();
    await capture(page, "integration-question");
    await question().getByRole("button", { name: "Submit", exact: true }).click();
    await expect(page.getByText("Deploying to eu-west.", { exact: true })).toBeVisible();
    await expect(stop()).toHaveCount(0);
    const active = page.locator('[data-slot="session-pane"][data-focused="true"]');
    const sessionId = await active.getAttribute("data-session-id");
    if (!sessionId) throw new Error("The session has no ID");

    await send("Show the test results");
    await expect(visual().contentFrame().getByText("Failed")).toBeVisible();
    await expect(page.getByText("Two tests failed.", { exact: true })).toBeVisible();
    await capture(page, "integration-html-visual");

    await send("Build a counter");
    await expect(page.getByText("The counter is ready.", { exact: true })).toBeVisible({
      timeout: 60_000,
    });
    const count = () => widget().contentFrame().locator("#count");
    await expect(count()).toHaveText("Count 3");
    await clickInFrame(widget().contentFrame().getByRole("button", { name: "Add one" }));
    await expect(count()).toHaveText("Count 4");
    // The agent's own check of the unpublished widget stays inside its collapsed work.
    await expect(
      transcript().getByRole("img", { name: /not current interactive view/ }),
    ).toHaveCount(0);
    await capture(page, "integration-widget");

    // A question left open is closed by Stop, and stays readable afterwards.
    await send("Ask me where to deploy");
    await expect(transcript().getByRole("button", { name: "Submit", exact: true })).toBeVisible();
    await stop().click();
    await expect(stop()).toHaveCount(0);
    await expect(openQuestion()).toBeVisible();

    await composer().fill("/");
    await expect(page.getByRole("option", { name: /\/review \[path\]/ })).toBeVisible();
    await capture(page, "integration-slash-commands");
    await composer().fill("");

    await page.reload();
    await openSessionById(page, sessionId);
    await expect(count()).toHaveText("Count 4");
    await expect(visual()).toHaveCount(1);

    page = await launch();
    await openSessionById(page, sessionId);
    await expect(count()).toHaveText("Count 4");
    await expect(visual().contentFrame().getByText("Failed")).toBeVisible();
    await expect(openQuestion()).toBeVisible();
    await expect(question().filter({ hasText: "Submitted" })).toHaveCount(1);
    await capture(page, "integration-after-restart");

    await send(
      `Call ${JSON.stringify({
        command: "widgets.attach",
        input: {
          id: "counter-top",
          lineageId: "tap-counter",
          slot: "top",
          target: { kind: "session", sessionId },
        },
      })}`,
    );
    const attached = page.locator('[data-widget-attachment="counter-top"] iframe');
    await expect(attached.contentFrame().locator("#count")).toHaveText("Count 4");
    await expect(stop()).toHaveCount(0);

    // The agent gives up on its own question. Nothing is left that would swallow an answer.
    await send("Ask with execute, then time out");
    const waiting = page.getByRole("button", { name: "Skip", exact: true });
    await expect(waiting).toBeVisible();
    await expect(page.getByText("Error: The tool timed out", { exact: true })).toBeVisible();
    await expect(waiting).toHaveCount(0);

    page = await launch(async () => {
      const cards = join(cakeHome, "state/session-cards");
      const [record] = await readdir(cards);
      await writeFile(join(cards, record!), "damaged");
    });
    await openSessionById(page, sessionId);
    await expect(
      page.getByText("Questions, visuals, widgets and message sources are missing"),
    ).toBeVisible();
    await expect(page.getByText("The counter is ready.", { exact: true })).toBeVisible();
    await expect(widget()).toHaveCount(0);
    await capture(page, "integration-damaged-cards");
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
