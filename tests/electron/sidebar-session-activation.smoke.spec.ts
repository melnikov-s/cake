import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { cakeWorkspaceSessionDirectory } from "../../src/services/pi/runtime/session-discovery";
import { windowState } from "../fixtures/window-state";
import { openSession, showSessions } from "./fixtures/workspace-navigation";

const repositoryRoot = resolve(import.meta.dirname, "../..");

test("a Sessions row opens on click, drags into the message and keeps its actions independent", async () => {
  const directory = await mkdtemp(join(tmpdir(), "cake-sidebar-activation-"));
  const userData = join(directory, "user-data");
  const project = join(directory, "project");
  const cakeHome = join(directory, "cake-home");
  const sessionDirectory = cakeWorkspaceSessionDirectory(project, join(cakeHome, "pi", "sessions"));
  const timestamp = new Date(0).toISOString();
  const token = "[The target session](cake://session/target)";
  await Promise.all([
    mkdir(userData, { recursive: true }),
    mkdir(project, { recursive: true }),
    mkdir(join(cakeHome, "state"), { recursive: true }),
    mkdir(sessionDirectory, { recursive: true }),
  ]);
  await writeFile(
    join(userData, "window-state.json"),
    windowState({ project, sessionId: "selected" }),
  );
  await writeFile(
    join(cakeHome, "state", "application.json"),
    JSON.stringify({
      version: 7,
      data: {
        ...defaultApplicationState(),
        projects: [{ path: project, name: "project", addedAt: timestamp, lastOpenedAt: timestamp }],
      },
    }),
  );
  for (const sessionId of ["selected", "target", "resolve"]) {
    await writeFile(
      join(sessionDirectory, `1970-01-01T00-00-00-000Z_${sessionId}.jsonl`),
      [
        { type: "session", version: 3, id: sessionId, timestamp, cwd: project },
        {
          type: "message",
          id: `${sessionId}-user`,
          parentId: null,
          timestamp,
          message: {
            role: "user",
            content: [{ type: "text", text: `The ${sessionId} session` }],
            timestamp: 0,
          },
        },
        ...(sessionId === "selected"
          ? [
              {
                type: "message",
                id: "selected-reference",
                parentId: "selected-user",
                timestamp,
                message: {
                  role: "user",
                  content: [{ type: "text", text: `Compare ${token} with the plan` }],
                  timestamp: 0,
                },
              },
            ]
          : []),
      ]
        .map((entry) => JSON.stringify(entry))
        .join("\n") + "\n",
    );
  }
  const application = await electron.launch({
    args: [repositoryRoot],
    cwd: repositoryRoot,
    env: {
      ...process.env,
      CAKE_ELECTRON_SMOKE: "1",
      CAKE_ELECTRON_USER_DATA: userData,
      CAKE_HOME: cakeHome,
      PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
      PI_CODING_AGENT_SESSION_DIR: "",
    },
  });
  try {
    const page = await application.firstWindow();
    // Launch starts in global Cake Chat (40566199); open the seeded Session explicitly.
    await openSession(page, "The selected session");
    const sidebar = await showSessions(page);
    const pane = page.locator('[data-slot="session-pane"]');
    const row = (id: string) => sidebar.locator(`.session-item[data-session-id="${id}"]`);
    const action = (id: string) => row(id).locator(".session-row > button");
    await expect(pane).toHaveAttribute("data-session-id", "selected", { timeout: 20_000 });

    await page.evaluate(() => performance.mark("cake.session-switch.enabled"));
    const openEntries = () =>
      page.evaluate(
        () =>
          (performance.getEntriesByName("cake.session-switch", "mark") as PerformanceMark[]).filter(
            (mark) => mark.detail.phase === "start" && mark.detail.source === "navigation",
          ).length,
      );

    // A sent reference shows its title, and copies as the reference without extra lines.
    const sent = pane.getByRole("link", { name: "The target session" });
    await expect(sent).toHaveAttribute("href", "cake://session/target");
    expect(
      await sent.evaluate((link) => {
        getSelection()!.selectAllChildren(link.parentElement!.parentElement!);
        const clipboardData = new DataTransfer();
        link.dispatchEvent(new ClipboardEvent("copy", { clipboardData, bubbles: true }));
        getSelection()!.removeAllRanges();
        return clipboardData.getData("text/plain");
      }),
    ).toBe(`Compare ${token} with the plan`);

    // Only a browser starts a drag from a real pointer and finds the text position under it.
    const composer = pane.getByRole("combobox", { name: /^Message/ });
    const composerValue = () =>
      composer.evaluate((element) => String(Reflect.get(element, "value")));
    const dropTarget = async (point: { x: number; y: number }) => {
      await action("target").hover();
      await page.mouse.down();
      await page.mouse.move(point.x, point.y, { steps: 8 });
      await page.mouse.up();
    };
    await composer.fill("First line\nCompare with the plan");
    // The textarea has no ranges to measure, so a copy of its text gives the position.
    const gap = await composer.evaluate((element) => {
      const style = getComputedStyle(element);
      const context = document.createElement("canvas").getContext("2d")!;
      context.font = style.font;
      const bounds = element.getBoundingClientRect();
      return {
        x: bounds.x + parseFloat(style.paddingLeft) + context.measureText("Compare ").width,
        y: bounds.y + parseFloat(style.paddingTop) + parseFloat(style.lineHeight) * 1.5,
      };
    });
    await dropTarget(gap);
    await expect.poll(composerValue).toBe(`First line\nCompare ${token} with the plan`);
    const pills = composer.getByRole("button", {
      name: "Edit session reference: The target session",
    });
    await expect(pills).toHaveText("The target session");
    await expect(composer).toBeFocused();
    // The token editor replaced the textarea. Drop into it too, before "plan".
    const word = await composer.evaluate((element) => {
      const text = element.lastChild as Text;
      const range = document.createRange();
      range.setStart(text, text.data.indexOf("plan"));
      range.setEnd(text, text.data.length);
      const bounds = range.getBoundingClientRect();
      return { x: bounds.x + 1, y: bounds.y + bounds.height / 2 };
    });
    await dropTarget(word);
    const draft = `First line\nCompare ${token} with the ${token} plan`;
    await expect.poll(composerValue).toBe(draft);
    // A drop on a pill goes beside it.
    const pill = (await pills.first().boundingBox())!;
    await dropTarget({ x: pill.x + pill.width - 4, y: pill.y + pill.height / 2 });
    await expect.poll(composerValue).toBe(draft.replace(token, `${token} ${token}`));
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(composerValue).toBe(draft);
    await expect(pane).toHaveAttribute("data-session-id", "selected");
    expect(await openEntries()).toBe(0);
    await page.screenshot({ path: test.info().outputPath("session-pills.png") });

    // Holding the primary button does nothing until it is released.
    await action("target").hover();
    await page.mouse.down();
    await expect(row("target")).toHaveAttribute("data-navigation-active", "false");
    expect(await openEntries()).toBe(0);
    await page.mouse.up();
    await expect(row("target")).toHaveAttribute("data-navigation-active", "true");
    await expect(pane).toHaveAttribute("data-session-id", "target");
    expect(await openEntries()).toBe(1);

    // Real Chromium button keyboard activation (both Enter and Space).
    await action("selected").focus();
    await page.keyboard.press("Enter");
    await expect(pane).toHaveAttribute("data-session-id", "selected");
    await action("target").focus();
    await page.keyboard.press("Space");
    await expect(pane).toHaveAttribute("data-session-id", "target");
    expect(await openEntries()).toBe(3);

    await action("selected").click({ button: "middle" });
    await expect(pane).toHaveAttribute("data-session-id", "target");

    // The leading label picker opens its own popover without navigating.
    await row("selected")
      .getByRole("button", { name: /^Change session labels/ })
      .click();
    await expect(page.getByRole("group", { name: "Session labels", exact: true })).toBeVisible();
    await expect(pane).toHaveAttribute("data-session-id", "target");
    await page.keyboard.press("Escape");

    // Resolve is a sibling button: neither its press nor its click may select its row.
    const resolveAction = row("resolve").getByRole("button", { name: /^Resolve / });
    await resolveAction.hover();
    await page.mouse.down();
    await expect(pane).toHaveAttribute("data-session-id", "target");
    await expect(row("resolve")).toHaveAttribute("data-navigation-active", "false");
    await page.mouse.up();
    await expect(row("resolve")).toHaveCount(0);
    await expect(pane).toHaveAttribute("data-session-id", "target");
    expect(await openEntries()).toBe(3);
    expect(
      await application.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().every((window) => !window.isVisible() && !window.isFocused()),
      ),
    ).toBe(true);
  } finally {
    await application.close();
    await rm(directory, { recursive: true, force: true });
  }
});
