import { appendFile, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { pi, piReply } from "../fixtures/integration-acceptance";
import { bob, carol } from "../fixtures/shared-integration";
import { startFixtureModelServer, writeFixtureModels } from "./fixtures/fixture-model";
import { capture } from "./fixtures/rich-activity";
import {
  createSessionInProject,
  leaveRail,
  openSessionById,
  openSettings,
} from "./fixtures/workspace-navigation";

const repository = resolve(import.meta.dirname, "../..");
const sessionPage = "https://agents.example.com/sessions/sess_1?team=a.example.com&q=a%20b";
const preset = {
  ...pi,
  id: "00000000-0000-4000-8000-0000000000f5",
  name: "Shared",
  integration: "shared-fixture",
};

async function install(page: Page, path: string) {
  await openSettings(page);
  await leaveRail(page);
  await page.getByRole("searchbox", { name: "Search settings" }).fill("integration");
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

test("a session several people use names them, and asks before stopping their work", async () => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), "cake-shared-session-"));
  const cakeHome = join(root, "cake");
  const project = join(root, "project");
  const room = join(root, "room");
  const plugin = join(root, "shared.ts");
  const server = await startFixtureModelServer({ assistant: (body) => piReply(body) });
  let app: ElectronApplication | undefined;
  const launch = async () => {
    await app?.close();
    app = await electron.launch({
      args: [repository],
      cwd: repository,
      env: {
        ...process.env,
        CAKE_HOME: cakeHome,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: join(root, "user-data"),
        CAKE_SHARED_ROOM: room,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    // Replace only the OS boundary. Cake's own check of the address still runs.
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      Object.assign(globalThis, { openedExternally: opened });
      Object.defineProperty(shell, "openExternal", {
        value: async (url: string) => void opened.push(url),
      });
    });
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1180, height: 820 });
    return page;
  };
  /** What a colleague does somewhere else, such as on the service's own web page. */
  const colleague = (event: object) =>
    appendFile(join(room, "colleagues.jsonl"), `${JSON.stringify(event)}\n`);
  try {
    await Promise.all([
      mkdir(project),
      mkdir(room),
      mkdir(join(root, "user-data")),
      mkdir(join(cakeHome, "state"), { recursive: true }),
      copyFile(join(repository, "tests/fixtures/shared-integration.ts"), plugin),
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
    const question = () => page.getByRole("alertdialog");
    const label = (text: string) =>
      page
        .locator('[data-slot="session-pane"] [data-slot="message"]')
        .filter({ hasText: text })
        .locator('[data-slot="message-label"]');
    const send = async (text: string) => {
      await composer().fill(text);
      await composer().press("Enter");
    };

    // The marker opens the session's page, once the service has given it one.
    const marker = () => page.getByTestId("cloud-workspace-badge");
    const link = () =>
      page.getByRole("link", { name: "Open Cloud workspace: Shared in browser", exact: true });
    const opensPage = async () => {
      await link().focus();
      await page.keyboard.press("Enter");
      await expect
        .poll(() => app!.evaluate(() => Reflect.get(globalThis, "openedExternally")))
        .toEqual([sessionPage]);
    };

    // The user's own run stops at once.
    await send("Why does the build fail?");
    await expect(stop()).toBeVisible();
    await expect(marker()).toHaveText("Cloud workspace: Shared");
    await expect(link()).toHaveCount(0);
    await colleague({ webUrl: sessionPage });
    await expect(link()).toHaveText("Cloud workspace: Shared");
    await opensPage();
    // Leave the clipboard of whoever runs this test alone.
    await page.evaluate(() => {
      navigator.clipboard.writeText = async (text) => {
        document.body.dataset.copied = text;
      };
    });
    await page.getByRole("button", { name: "Copy session link", exact: true }).click();
    await expect(page.getByRole("button", { name: "Copied session link" })).toBeVisible();
    await expect(page.locator("body")).toHaveAttribute("data-copied", sessionPage);
    await stop().click();
    await expect(stop()).toHaveCount(0);
    await expect(question()).toHaveCount(0);

    await send("Check the build again");
    await expect(stop()).toBeVisible();
    // Stop shows before the service has the message. If Bob wrote first, the run would be his.
    await expect
      .poll(() => readFile(join(room, "messages.json"), "utf8"))
      .toContain("Check the build again");
    await colleague({ from: bob, text: "Please look at the flaky login test too." });
    await expect(label("flaky login test")).toHaveText("Bob Lee");
    await colleague({ finish: "The build fails because a fixture is missing. I fixed it." });
    await expect(page.getByText("I fixed it.")).toBeVisible();
    await expect(label("Check the build again")).toHaveClass(/sr-only/);

    await colleague({ from: bob, text: "Now run the full suite before we merge." });
    await expect(label("full suite")).toHaveText("Bob Lee");
    await expect(stop()).toBeVisible();
    await capture(page, "shared-session-colleague");
    await page.emulateMedia({ colorScheme: "dark" });
    await capture(page, "shared-session-colleague-dark");
    await page.emulateMedia({ colorScheme: "light" });

    // Escape is the keyboard way to stop. Escape again keeps Bob's run.
    await composer().press("Escape");
    await expect(question()).toContainText("Bob Lee started this run.");
    await expect(page.getByRole("button", { name: "Keep running" })).toBeFocused();
    await capture(page, "shared-session-stop-prompt");
    await page.keyboard.press("Escape");
    await expect(question()).toHaveCount(0);
    await expect(composer()).toBeFocused();
    await expect(stop()).toBeVisible();

    // Someone joins while the question is open: the answer was not about her.
    await send("Then deploy it");
    await page.getByRole("button", { name: "Send now: Then deploy it" }).click();
    await expect(question()).toContainText("Stop this shared run and send?");
    await colleague({ from: carol, text: "Include the slow tests." });
    await expect(label("slow tests")).toHaveText("Carol Diaz");
    await question().getByRole("button", { name: "Stop and send" }).click();
    await expect(question()).toContainText("Someone joined while you were deciding.");
    await expect(question()).toContainText("messages from Carol Diaz");
    await capture(page, "shared-session-stop-prompt-joined");
    // Their run ends by itself and the queued message starts the user's own. The question goes, or
    // its answer comes too late. Either way the user's own new run keeps going.
    await colleague({ finish: "All tests passed." });
    await expect(page.getByText("All tests passed.")).toBeVisible();
    await expect(async () => {
      if (await question().count())
        await question().getByRole("button", { name: "Stop and send" }).click({ timeout: 500 });
      expect(await question().count()).toBe(0);
    }).toPass();
    await expect(stop()).toBeVisible();
    await colleague({ finish: "Deployed." });
    await expect(page.getByText("Deployed.")).toBeVisible();
    await expect(stop()).toHaveCount(0);

    const active = page.locator('[data-slot="session-pane"][data-focused="true"]');
    const sessionId = await active.getAttribute("data-session-id");
    if (!sessionId) throw new Error("The session has no ID");
    page = await launch();
    await openSessionById(page, sessionId);
    await expect(label("slow tests")).toHaveText("Carol Diaz");
    await expect(label("full suite")).toHaveText("Bob Lee");
    // Nobody has told this Cake about the page: it remembers.
    await opensPage();
    await capture(page, "shared-session-after-restart");
  } catch (error) {
    const page = app?.windows()[0];
    if (page) await capture(page, "failure").catch(() => undefined);
    throw error;
  } finally {
    await app?.close();
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
