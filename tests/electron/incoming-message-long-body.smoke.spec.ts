import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { encodeCrossSessionMessage } from "../../src/contracts/conversations/cross-session-message";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";
import { openAgentActivity } from "./fixtures/agent-activity";

const repository = resolve(import.meta.dirname, "../..");
const longReport = [
  "## Approved PRs you can merge",
  "",
  ...Array.from({ length: 24 }, (_, index) =>
    [
      `${index + 1}. https://github.com/example/world/pull/${2305900 + index}: the PR maintainer lists open bot PRs once per run.`,
      `   - **Approvals:** two reviewers on the current commit \`d100e0${String(index).padStart(2, "0")}\``,
    ].join("\n"),
  ),
  "",
  "Final line of the long report.",
].join("\n");

const title = "Fix the flaky build";

/** A report in Cake Chat, where it is agent activity. */
async function seedReport(cakeHome: string) {
  const sessions = join(cakeHome, "pi", "sessions");
  const [workspace] = await readdir(sessions);
  const directory = join(sessions, workspace!);
  const file = (await readdir(directory)).find((name) =>
    name.endsWith("3d4e5f6a-7b8c-4d9e-8f01-2a3b4c5d6e71.jsonl"),
  )!;
  const entries = (await readFile(join(directory, file), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const result = entries.find((entry) => entry.id === "build-result");
  result.message.content = [{ type: "text", text: longReport }];
  await writeFile(
    join(directory, file),
    entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n",
  );
}

/** What a Project Session was asked to do, which is in its chat. */
async function seedAssignment(cakeHome: string) {
  const sessions = join(cakeHome, "pi", "sessions");
  const [workspace] = await readdir(sessions);
  const directory = join(sessions, workspace!);
  const file = (await readdir(directory)).find((name) =>
    name.endsWith("visual-assistant-markdown-code.jsonl"),
  )!;
  const entry = {
    type: "message",
    id: "long-assignment",
    parentId: "incoming-1",
    timestamp: new Date(0).toISOString(),
    message: {
      role: "user",
      timestamp: 12,
      content: encodeCrossSessionMessage(longReport, {
        version: 1,
        messageId: "43b09fbc-e8ab-4c05-b037-8dbd6f43e7b7",
        threadId: "8358c2b7-bd3c-42ee-9fec-fcb726b66c18",
        sequence: 1,
        expectsResponse: true,
        sender: { sessionId: "visual-report-source", title, kind: "project-session" },
      }),
    },
  };
  const path = join(directory, file);
  await writeFile(path, `${await readFile(path, "utf8")}${JSON.stringify(entry)}\n`);
}

for (const surface of ["chat", "activity"] as const) {
  const inActivity = surface === "activity";
  test(`an expanded long incoming message is fully reachable (${surface})`, async () => {
    const root = await mkdtemp(join(tmpdir(), "cake-incoming-long-"));
    const paths = {
      cakeHome: join(root, "cake"),
      project: join(root, "project"),
      userData: join(root, "user-data"),
    };
    const scenario = findVisualCaptureScenario(
      inActivity ? "incoming-task-sections" : "session-messages",
    )!;
    await scenario.seed(paths, "dark");
    await (inActivity ? seedReport : seedAssignment)(paths.cakeHome);
    const app = await electron.launch({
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
      const page = await app.firstWindow();
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.setContentSize(1200, 1100),
      );
      await scenario.prepare(page, inActivity ? "dropdowns" : "project");
      const scroller = inActivity
        ? await openAgentActivity(page)
        : page.locator(".transcript").last();
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]!.setContentSize(1200, 800),
      );
      const card = inActivity
        ? scroller
            .locator('[data-slot="session-message"]')
            .filter({ has: page.getByRole("button", { name: title, exact: true }) })
        : scroller.locator(
            '[data-transcript-anchor-id="entry-long-assignment-text"] [data-slot="session-message"]',
          );
      const toggle = card.locator('[data-slot="response-disclosure"]');
      const offsetInView = (locator: typeof toggle) =>
        locator.evaluate((node) => {
          const viewport = node
            .closest('.transcript, [role="region"][aria-label="Agent activity"]')!
            .getBoundingClientRect();
          const rect = node.getBoundingClientRect();
          return { top: rect.top - viewport.top, bottom: rect.bottom - viewport.bottom };
        });
      // Follow the bottom, then open the long message: its header stays in view.
      const toBottom = () =>
        scroller.evaluate((node) => {
          node.scrollTop = node.scrollHeight;
        });
      await toBottom();
      await toggle.waitFor();
      // An assignment starts open.
      if (!inActivity) await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      await expect(card.getByText("Final line of the long report.")).toHaveCount(0);
      await toBottom();
      // Opening and closing must not move the row the reader pressed.
      const place = async () => Math.round((await toggle.boundingBox())!.y);
      await toggle.scrollIntoViewIfNeeded();
      await expect.poll(async () => (await offsetInView(toggle)).bottom).toBeLessThan(0);
      const collapsedAt = await place();
      // The sheet sits on the message box, so it grows upwards with a report and takes the row along.
      const expectInPlace = () =>
        inActivity
          ? expect
              .poll(async () => {
                const { top, bottom } = await offsetInView(toggle);
                return top >= 0 && bottom <= 0;
              })
              .toBe(true)
          : expect.poll(place).toBe(collapsedAt);
      await toggle.click();
      const last = card.getByText("Final line of the long report.");
      await expect(last).toBeAttached();
      await expectInPlace();
      await toggle.click();
      await expect(last).toHaveCount(0);
      await expect.poll(place).toBe(collapsedAt);
      await toggle.click();
      await expect(last).toBeAttached();
      await expectInPlace();
      // The open body never becomes its own scroll trap inside the card.
      const body = card.locator(`[id="${await toggle.getAttribute("aria-controls")}"]`);
      expect(
        await body.evaluate((node) => node.scrollHeight - node.clientHeight),
      ).toBeLessThanOrEqual(1);
      // Wheeling over the card scrolls what holds it until the last line is readable.
      const box = (await toggle.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height + 40);
      await expect
        .poll(async () => {
          await page.mouse.wheel(0, 400);
          return (await offsetInView(last)).bottom;
        })
        .toBeLessThanOrEqual(0);
      // The card's link to its source is a shared action (dc869d46), shown on hover.
      // While the card still runs under the composer, its floating action bar has nowhere to
      // sit outside it (0303fc2b); reading on to the card's end brings the bar into view.
      const source = card.getByRole("link", {
        name: inActivity ? "Open source" : "Open session",
        exact: true,
      });
      await expect
        .poll(async () => {
          await page.mouse.move(box.x + box.width / 2, 300);
          if (await source.isVisible()) return true;
          await page.mouse.wheel(0, 400);
          return false;
        })
        .toBe(true);
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  });
}
