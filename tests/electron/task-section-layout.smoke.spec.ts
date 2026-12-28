import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test } from "@playwright/test";
import { findVisualCaptureScenario } from "../../scripts/visual-capture/scenarios";

const repository = resolve(import.meta.dirname, "../..");
const longTitle =
  "Improve project navigation and preserve keyboard shortcuts for very-long-unbroken-workspace-identifiers-without-clipping-the-transcript";

for (const theme of ["dark", "light"] as const)
  test(`task headings wrap above the message border at every pane width (${theme})`, async () => {
    const root = await mkdtemp(join(tmpdir(), "cake-task-layout-"));
    const paths = {
      cakeHome: join(root, "cake"),
      project: join(root, "project"),
      userData: join(root, "user-data"),
    };
    const scenario = findVisualCaptureScenario("project-chat-task-rails")!;
    await scenario.seed(paths, theme);
    const file = join(paths.cakeHome, "state", "application.json");
    const application = JSON.parse(await readFile(file, "utf8"));
    const todo = application.data.projects[0].todos.items[1];
    todo.title = longTitle;
    await writeFile(file, JSON.stringify(application));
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
      await app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.setContentSize(1800, 1100),
      );
      const page = await app.firstWindow();
      // Includes real geometry checks for the border gap at A → B → A.
      await scenario.prepare(page, "return");
      const transcript = page.locator(".transcript").last();
      const title = transcript.getByRole("button", {
        name: `Focus to-do: ${longTitle}`,
        exact: true,
      });
      const label = title.locator('xpath=ancestor::*[@data-slot="task-section-label"]');
      const row = transcript
        .getByText("Separately, improve project navigation.", { exact: true })
        .locator('xpath=ancestor::*[@data-slot="transcript-item"]');
      // Resize in both directions without remounting; long headings
      // must stay above, never alongside, the message rule.
      for (const width of [1800, 900, 1500, 1560, 1800]) {
        await app.evaluate(
          ({ BrowserWindow }, width) =>
            BrowserWindow.getAllWindows()[0]?.setContentSize(width, 1100),
          width,
        );
        await expect(title).toBeVisible();
        await expect(async () => {
          // Resize measurement/anchoring can settle after setContentSize returns.
          // Re-align the section start using its current wrapped heading height;
          // a sticky title alone may be visible with its first message above it.
          const headingHeight = (await label.boundingBox())!.height;
          await row.evaluate((element, headingHeight) => {
            const scroller = element.closest(".transcript")!;
            scroller.scrollTop +=
              element.getBoundingClientRect().top -
              scroller.getBoundingClientRect().top -
              headingHeight -
              // Nearer the top than 49px, the heading docks in the header row.
              64;
          }, headingHeight);
          const paneBounds = (await transcript.boundingBox())!;
          const labelBounds = (await label.boundingBox())!;
          const rowBounds = (await row.boundingBox())!;
          const disclosure = label.locator('[data-slot="task-section-disclosure"]');
          const disclosureBounds = (await disclosure.boundingBox())!;
          const titleBounds = (await title.boundingBox())!;
          // The disclosure is the trailing heading action since f75d5e33a; completion precedes it.
          const completion = label.getByRole("button", { name: `Mark done: ${longTitle}` });
          const completionBounds = (await completion.boundingBox())!;
          expect(disclosureBounds.x + disclosureBounds.width).toBeCloseTo(
            labelBounds.x + labelBounds.width,
            0,
          );
          expect(completionBounds.x + completionBounds.width).toBeLessThanOrEqual(
            disclosureBounds.x,
          );
          expect(titleBounds.x + titleBounds.width).toBeLessThanOrEqual(completionBounds.x);
          const messageBounds = (await row.locator('[data-slot="message"]').boundingBox())!;
          expect(await row.getAttribute("data-task-todo-id")).toBeTruthy();
          expect(labelBounds.x).toBeGreaterThanOrEqual(paneBounds.x);
          expect(labelBounds.x + labelBounds.width).toBeLessThanOrEqual(
            paneBounds.x + paneBounds.width,
          );
          expect(labelBounds.y + labelBounds.height).toBeLessThanOrEqual(
            rowBounds.y + rowBounds.height,
          );
          expect(Math.abs(rowBounds.x - labelBounds.x)).toBeLessThanOrEqual(1);
          // The virtualizer rounds each standalone header's measured height
          // to a device pixel; preserve the 12px gap within that rounding.
          const headingGap = rowBounds.y - labelBounds.y - labelBounds.height;
          expect(headingGap).toBeGreaterThanOrEqual(12);
          expect(headingGap).toBeLessThan(13);
          expect(labelBounds.y + labelBounds.height + 12).toBeLessThanOrEqual(messageBounds.y + 1);
          expect(
            await transcript.evaluate((element) => element.scrollWidth <= element.clientWidth),
          ).toBe(true);
        }).toPass();
      }
      expect(
        await app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().every((window) => !window.isVisible()),
        ),
      ).toBe(true);
    } finally {
      await app.close();
      await rm(root, { recursive: true, force: true });
    }
  });
