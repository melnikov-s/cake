import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test, type ElectronApplication } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { windowState } from "../fixtures/window-state";
import { leaveRail, openSession } from "./fixtures/workspace-navigation";

const root = resolve(import.meta.dirname, "../..");
const captures = join(root, ".visual-captures");
const titles = ["Alpha plan", "Beta build", "Gamma review", "Delta notes"];
const primary = process.platform === "darwin" ? "Meta" : "Control";

test("Shift+Up and Shift+Down step through Recents without reordering them until the user types", async () => {
  test.setTimeout(180_000);
  const temporary = await mkdtemp(join(tmpdir(), "cake-recent-navigation-"));
  const cakeHome = join(temporary, "cake-home");
  const userData = join(temporary, "user-data");
  const atlas = join(temporary, "atlas");
  const timestamp = new Date(0).toISOString();
  const sessions = join(
    cakeHome,
    "pi",
    "sessions",
    `--${atlas.replace(/^\//, "").replace(/[/:]/g, "-")}--`,
  );
  await Promise.all(
    [sessions, atlas, userData, captures, join(cakeHome, "state")].map((path) =>
      mkdir(path, { recursive: true }),
    ),
  );
  const ids = titles.map((title) => title.toLowerCase().replace(" ", "-"));
  await writeFile(
    join(userData, "window-state.json"),
    windowState({ project: atlas, sessionId: ids[0], theme: "light" }),
  );
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      version: 11,
      data: {
        ...defaultApplicationState(),
        leftToolbar: { autoHide: false, layout: "full" },
        projects: [{ path: atlas, name: "Atlas", addedAt: timestamp, lastOpenedAt: timestamp }],
      },
    }),
  );
  for (const [index, title] of titles.entries())
    await writeFile(
      join(sessions, `1970-01-01T00-00-00-000Z_${ids[index]}.jsonl`),
      [
        { type: "session", version: 3, id: ids[index], timestamp, cwd: atlas },
        { type: "session_info", id: "title", parentId: null, timestamp, name: title },
        {
          type: "message",
          id: "question",
          parentId: "title",
          timestamp,
          message: {
            role: "user",
            content: [{ type: "text", text: `This is ${title}.` }],
            timestamp: 0,
          },
        },
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n") + "\n",
    );

  let application: ElectronApplication | undefined;
  try {
    application = await electron.launch({
      args: [root],
      cwd: root,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: userData,
        CAKE_HOME: cakeHome,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    const page = await application.firstWindow();
    const recents = page
      .getByRole("navigation", { name: "Projects and global utilities" })
      .getByRole("region", { name: "Recents", exact: true });
    const label = (title: string) => `Open ${title} in Atlas`;
    const expectOrder = (expected: readonly string[]) =>
      expect
        .poll(() =>
          recents
            .getByRole("button")
            .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))),
        )
        .toEqual(expected.map(label));
    const highlighted = recents.locator('button[aria-current="page"]');
    const pane = page.locator('[data-slot="session-pane"]');
    const composer = page.getByRole("combobox", { name: "Message", exact: true });
    const message = (title: string) =>
      page.getByRole("article").getByText(`This is ${title}.`, { exact: true });
    let frame = 0;
    const capture = (name: string) =>
      page.screenshot({
        path: join(captures, `recent-navigation-${++frame}-${name}.png`),
        animations: "disabled",
      });
    const expectOpen = async (title: string) => {
      await expect(pane).toHaveAttribute("data-session-id", ids[titles.indexOf(title)]!);
      await expect(highlighted).toHaveAttribute("aria-label", label(title));
      await expect(message(title)).toBeVisible();
    };

    for (const title of titles.toReversed()) {
      await openSession(page, title);
      await expectOpen(title);
    }
    await leaveRail(page);
    await expect(composer).toBeFocused();
    await expectOrder(titles);
    await capture("start");

    // Separate presses, releasing Shift each time. Nothing is clicked in between.
    for (const title of titles.slice(1)) {
      await page.keyboard.press("Shift+ArrowDown");
      await expectOpen(title);
      await expect(composer).toBeFocused();
      await expectOrder(titles);
      await capture(`down-${title.split(" ")[0]!.toLowerCase()}`);
    }
    await page.keyboard.press("Shift+ArrowUp");
    await expectOpen("Gamma review");
    await expect(composer).toBeFocused();
    await expectOrder(titles);
    await capture("up-gamma");
    await page.keyboard.type("Looks good");
    await expect(composer).toHaveValue("Looks good");
    const typed = ["Gamma review", "Alpha plan", "Beta build", "Delta notes"];
    await expectOrder(typed);
    await capture("typed-in-gamma");

    // Editing text keeps native selection.
    await page.keyboard.press("Shift+ArrowUp");
    const selection = () =>
      composer.evaluate((input: HTMLTextAreaElement) => [input.selectionStart, input.selectionEnd]);
    await expect.poll(selection).toEqual([0, "Looks good".length]);
    await expectOpen("Gamma review");

    // From the transcript, a held key only moves the highlight until it is released.
    await message("Gamma review").click();
    await page.keyboard.down("Shift");
    for (let press = 0; press < 3; press++) await page.keyboard.down("ArrowDown");
    await expect(highlighted).toHaveAttribute("aria-label", label("Delta notes"));
    await page.waitForTimeout(400);
    await expect(pane).toHaveAttribute("data-session-id", ids[2]!);
    await page.keyboard.up("Shift");
    await page.keyboard.up("ArrowDown");
    await expectOpen("Delta notes");
    await expectOrder(typed);

    // A written draft does not trap the walk, and typing there continues it.
    await page.keyboard.press("Shift+ArrowUp");
    await page.keyboard.press("Shift+ArrowUp");
    await page.keyboard.press("Shift+ArrowUp");
    await expectOpen("Gamma review");
    await expect(composer).toHaveValue("Looks good");
    await expect(composer).not.toBeFocused();
    await page.keyboard.press("Shift+ArrowDown");
    await expectOpen("Alpha plan");
    await page.keyboard.press("Shift+ArrowUp");
    await expectOpen("Gamma review");
    await expect(composer).not.toBeFocused();
    await page.keyboard.type(" to me");
    await expect(composer).toHaveValue("Looks good to me");
    await expect(composer).toBeFocused();

    // Browser Mode hosts its own copy of the conversation; stepping passes through it too.
    await composer.fill("");
    await page.keyboard.press("Shift+ArrowDown");
    await expectOpen("Alpha plan");
    await page.keyboard.press(`${primary}+Shift+B`);
    await expect(page.getByRole("textbox", { name: "Browser address" })).toBeVisible();
    await composer.click();
    const clicked = ["Alpha plan", "Gamma review", "Beta build", "Delta notes"];
    await expectOrder(clicked);
    await page.keyboard.press("Shift+ArrowDown");
    await expectOpen("Gamma review");
    await page.keyboard.press("Shift+ArrowUp");
    await expect(page.getByRole("textbox", { name: "Browser address" })).toBeVisible();
    await expect(highlighted).toHaveAttribute("aria-label", label("Alpha plan"));
    await expect(composer).toBeFocused();
    await page.keyboard.press("Shift+ArrowDown");
    await expectOpen("Gamma review");
    await expectOrder(clicked);
  } finally {
    await application?.close();
    await rm(temporary, { recursive: true, force: true });
  }
});
