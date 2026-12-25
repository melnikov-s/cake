import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { emptyProjectTodos } from "../../src/contracts/projects/project-todos";
import { windowState } from "../fixtures/window-state";
import { installFakeClaude } from "../helpers/fakeClaude";
import { leaveRail, openProjectChat, openSettings } from "./fixtures/workspace-navigation";

const repository = resolve(import.meta.dirname, "../..");
const presetId = "00000000-0000-4000-8000-000000000001";

test("a comment-only message leaves no sending row after a chat on Claude compacts", async ({}, info) => {
  test.setTimeout(90_000);
  const root = await mkdtemp(join(tmpdir(), "cake-sent-comment-"));
  const project = join(root, "project");
  const cakeHome = join(root, "cake");
  const userData = join(root, "user-data");
  const fake = installFakeClaude(root);
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  try {
    await Promise.all([
      mkdir(project),
      mkdir(join(cakeHome, "state"), { recursive: true }),
      mkdir(userData),
    ]);
    const timestamp = new Date(0).toISOString();
    await writeFile(
      join(cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          modelPresets: [
            {
              id: presetId,
              name: "Claude",
              integration: "cake.claude",
              provider: "claude",
              modelId: "default",
              thinkingLevel: "off",
              fastMode: false,
            },
          ],
          defaultModelPresetId: presetId,
          projects: [
            {
              path: project,
              name: "Release",
              addedAt: timestamp,
              lastOpenedAt: timestamp,
              todos: emptyProjectTodos(),
            },
          ],
        },
      }),
    );
    await writeFile(join(userData, "window-state.json"), windowState({ project, theme: "dark" }));
    app = await electron.launch({
      args: [repository],
      cwd: repository,
      env: {
        ...process.env,
        ...fake.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_HOME: cakeHome,
        CAKE_ELECTRON_USER_DATA: userData,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    const page = await app.firstWindow();
    await page.setViewportSize({ width: 1280, height: 900 });
    await openSettings(page);
    await leaveRail(page);
    await page.getByRole("button", { name: /^Integrations\b/ }).click();
    const claude = page.getByRole("switch", { name: "Claude", exact: true });
    await claude.click();
    await expect(claude).toHaveAttribute("aria-checked", "true");
    await page.getByRole("button", { name: "Back to chat", exact: true }).click();
    await openProjectChat(page, "Release");
    const composer = page.getByRole("combobox", { name: "Message Project Chat" });
    const transcript = page.getByRole("region", { name: "Conversation" }).first();
    const idle = () => expect(page.getByRole("button", { name: /^Stop/ })).toHaveCount(0);
    const sent = () => fake.log().filter(({ event }) => event === "user").length;
    const capture = (name: string) =>
      page.screenshot({ path: info.outputPath(`${name}.png`), animations: "disabled" });

    await composer.fill("How many skills are loaded?");
    await composer.press("Enter");
    const answer = transcript.getByText(/Echo:/).first();
    await expect(answer).toBeVisible();
    await idle();

    // Comment on the answer, and send that comment without any text of its own.
    await app.evaluate(({ Menu }) => {
      const build = Menu.buildFromTemplate.bind(Menu);
      Menu.buildFromTemplate = (template) => {
        const menu = build(template);
        menu.popup = (options) => {
          const item = menu.items.find((item) => item.label === "Add annotation");
          if (!item) throw new Error("Annotation action missing");
          item.click(item, options.window!, { triggeredByAccelerator: false });
          options.callback?.();
        };
        return menu;
      };
    });
    await answer.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
    await answer.dispatchEvent("contextmenu", { bubbles: true, cancelable: true });
    const comment = page.getByLabel("Annotation comment", { exact: true });
    await comment.fill("can we disable these?");
    await comment.press("Enter");
    await expect(page.getByRole("dialog", { name: "Add annotation" })).toHaveCount(0);
    const before = sent();
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(sent).toBe(before + 1);
    // The fake repeats what it was given, and that quotes the first answer.
    await expect(transcript.getByText(/Echo:/).nth(1)).toBeVisible();
    await idle();
    await expect(page.getByText(/You · sending/)).toHaveCount(0);
    await capture("1-comment-answered");

    // The next message starts a new session, because the model changed.
    const configuration = page.getByRole("button", { name: "Model configuration", exact: true });
    await configuration.click();
    const picker = page.getByRole("dialog", { name: "Model configuration", exact: true });
    await picker.getByRole("button", { name: "Change model" }).click();
    await picker.getByRole("button", { name: /^Haiku/ }).click();
    const apply = picker.getByRole("button", { name: "Apply", exact: true });
    if (await apply.isVisible()) await apply.click();
    else await page.keyboard.press("Escape");
    await expect(configuration).toContainText("Haiku");
    await composer.fill("Then carry on");
    await composer.press("Enter");
    await expect(transcript.getByText("Context compacted")).toBeVisible();
    await expect.poll(sent).toBe(before + 2);
    const compacted = transcript.getByText("Context compacted");
    await expect
      .poll(async () => {
        const [end, last] = await Promise.all([
          compacted.boundingBox(),
          transcript.getByText(/Echo:/).last().boundingBox(),
        ]);
        return end !== null && last !== null && last.y > end.y;
      })
      .toBe(true);
    await idle();
    await expect(page.getByText(/You · sending/)).toHaveCount(0);
    // The agent got each message once.
    expect(sent()).toBe(before + 2);
    await capture("2-compacted");
    expect(
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((window) => !window.isFocused()),
      ),
    ).toBe(true);
  } finally {
    await app?.close();
    await rm(root, { recursive: true, force: true });
  }
});
