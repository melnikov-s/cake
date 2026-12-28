import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import { transform } from "esbuild";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { pi, scripted, type Call } from "../fixtures/integration-acceptance";
import { capture } from "./fixtures/rich-activity";
import {
  createSessionInProject,
  leaveRail,
  openSessionById,
  openSettings,
} from "./fixtures/workspace-navigation";

const repository = resolve(import.meta.dirname, "../..");
const builtin = { id: "cake.fixture", name: "Fixture agent", description: "Runs a test agent" };
const preset = { ...scripted, name: "Fixture preset", integration: builtin.id };

test("a built-in integration starts off, loads only while on, and keeps its choice and sessions across restarts", async () => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), "cake-builtin-integrations-"));
  const cakeHome = join(root, "cake");
  const project = join(root, "project");
  const native = join(root, "native");
  const trace = join(native, "calls.jsonl");
  const module = join(root, "adapter.mjs");
  let app: ElectronApplication | undefined;
  const calls = async () =>
    (await readFile(trace, "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((line): Call => JSON.parse(line));
  async function restart() {
    await app?.close();
    app = undefined;
    await writeFile(trace, "");
    app = await electron.launch({
      args: [repository],
      cwd: repository,
      env: {
        ...process.env,
        CAKE_HOME: cakeHome,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_SMOKE_BUILTIN_INTEGRATIONS: JSON.stringify([{ ...builtin, module }]),
        CAKE_ELECTRON_USER_DATA: join(root, "user-data"),
        CAKE_SCRIPTED_DIRECTORY: native,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(
      page
        .getByRole("navigation", { name: "Projects and global utilities" })
        .getByRole("button", { name: "Search sessions", exact: true }),
    ).toBeVisible({ timeout: 20_000 });
    return page;
  }
  const integrations = async (page: Page) => {
    await openSettings(page);
    await leaveRail(page);
    await page.getByRole("button", { name: /^Integrations\b/ }).click();
    return page.getByRole("switch", { name: builtin.name, exact: true });
  };
  const icon = (within: Locator) => within.locator('[data-slot="integration-icon"]');
  const chooseIcon = (page: Page) =>
    page.getByRole("button", { name: `Choose icon for ${builtin.name}`, exact: true });
  const back = (page: Page) =>
    page.getByRole("button", { name: "Back to chat", exact: true }).click();
  try {
    const source = await readFile(
      join(repository, "tests/fixtures/scripted-integration.ts"),
      "utf8",
    );
    const { code } = await transform(source, { loader: "ts", format: "esm" });
    await Promise.all([
      mkdir(project),
      mkdir(native),
      mkdir(join(root, "user-data")),
      mkdir(join(cakeHome, "state"), { recursive: true }),
      writeFile(join(root, "scripted.mjs"), code),
      writeFile(
        module,
        `import { appendFileSync } from "node:fs";
         import { join } from "node:path";
         import scripted from "./scripted.mjs";
         appendFileSync(join(process.env.CAKE_SCRIPTED_DIRECTORY, "calls.jsonl"), '{"operation":"import"}\\n');
         export default () => ({ ...scripted, id: "${builtin.id}" });`,
      ),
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
          defaultModelPresetId: pi.id,
        },
      }),
    );

    let page = await restart();
    let toggle = await integrations(page);
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await capture(page, "builtin-off");
    await back(page);
    await createSessionInProject(page, /^Project\b/i);
    const configuration = page.getByRole("button", { name: /^Model configuration/ });
    const picker = page.getByRole("dialog", { name: "Model configuration", exact: true });
    await configuration.click();
    await expect(picker).toBeVisible();
    await expect(picker.getByRole("combobox", { name: "Integration" })).toHaveCount(0);
    await expect(picker.getByText("Scripted model")).toHaveCount(0);
    await page.keyboard.press("Escape");
    expect(await calls()).toEqual([]);

    toggle = await integrations(page);
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await capture(page, "builtin-on");
    expect((await calls())[0]).toEqual({ operation: "import" });
    await chooseIcon(page).click();
    await page.getByRole("button", { name: "Lake", exact: true }).click();
    await expect(icon(chooseIcon(page))).toHaveAttribute("data-icon", "lake");
    await page.keyboard.press("Escape");
    await back(page);
    await configuration.click();
    const owner = picker.getByRole("combobox", { name: "Integration" });
    await expect(owner).toHaveText("All");
    await owner.click();
    await picker.getByRole("option", { name: builtin.name, exact: true }).click();
    await picker.getByRole("button", { name: /^Scripted model/ }).click();
    const apply = picker.getByRole("button", { name: "Apply", exact: true });
    if (await apply.isVisible()) await apply.click();
    else await page.keyboard.press("Escape");
    await expect(configuration).toHaveAccessibleName(`Model configuration, ${builtin.name}`);
    await expect(icon(configuration)).toHaveAttribute("data-icon", "lake");
    const input = page.getByRole("combobox", { name: "Message", exact: true });
    await input.fill("Hello");
    await input.press("Enter");
    const answer = page.getByText("Scripted answer: Hello", { exact: true });
    await expect(answer).toBeVisible();
    const pane = page.locator('[data-slot="session-pane"][data-focused="true"]');
    const sessionId = await pane.getAttribute("data-session-id");
    if (!sessionId) throw new Error("Session not promoted");

    page = await restart();
    // The restored rail names the integration before the project's list has been read.
    await expect(
      page.getByRole("region", { name: "Recents", exact: true }).getByRole("button").first(),
    ).toHaveAttribute("aria-description", `Runs on ${builtin.name}`);
    toggle = await integrations(page);
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(icon(chooseIcon(page))).toHaveAttribute("data-icon", "lake");
    await back(page);
    await openSessionById(page, sessionId);
    await expect(
      icon(page.locator('[data-slot="session-pane"][data-focused="true"]')).first(),
    ).toHaveAttribute("data-icon", "lake");
    await expect(page.getByText("Scripted answer: Hello", { exact: true })).toBeVisible();

    toggle = await integrations(page);
    await toggle.click();
    const warning = page.getByRole("alertdialog", { name: `Turn off ${builtin.name}?` });
    await expect(warning).toContainText("keeps the sessions and their history");
    await capture(page, "builtin-turn-off");
    await warning.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await back(page);
    await expect(page.getByText(`${builtin.name} is turned off`, { exact: true })).toBeVisible();
    await capture(page, "builtin-session-off");

    page = await restart();
    await openSessionById(page, sessionId);
    await expect(page.getByText(`${builtin.name} is turned off`, { exact: true })).toBeVisible();
    expect(await calls()).toEqual([]);
    await page.getByRole("button", { name: "Open Integrations", exact: true }).click();
    toggle = page.getByRole("switch", { name: builtin.name, exact: true });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await back(page);
    await expect(page.getByText("Scripted answer: Hello", { exact: true })).toBeVisible();
  } catch (error) {
    const page = app?.windows()[0];
    if (page) await capture(page, "failure").catch(() => undefined);
    throw error;
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  }
});
