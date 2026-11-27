import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { fixtureDefaultPreset, writeFixtureModels } from "./fixtures/fixture-model";
import {
  activeChapter,
  activeSection,
  bookTitle,
  continuation,
  continuationReply,
  defenses,
  drillQuestion,
  examTitle,
  jumpPageText,
  mapConcept,
  quizAnswer,
  quizSummary,
  quizTitle,
  startTutorProvider,
  targetChapter,
  tutorFixturePdf,
  weakestArea,
} from "./fixtures/tutor-book-acceptance";

// Playwright requires a destructured fixture argument, even when Electron is launched in the test.
// oxlint-disable-next-line no-empty-pattern
test("Tutor grades another chapter, drills the active chapter's map, and restores the lesson and both grades", async ({}, info) => {
  test.setTimeout(120_000);
  const root = await mkdtemp(join(tmpdir(), "cake-tutor-book-smoke-"));
  const cakeHome = join(root, "cake");
  const repo = resolve(import.meta.dirname, "../..");
  const pdf = join(root, "fractions.pdf");
  const provider = await startTutorProvider();
  let app: ElectronApplication | undefined;
  let page: Page;
  const launch = async () => {
    app = await electron.launch({
      ...(process.env.CAKE_BOOK_PACKAGED_EXECUTABLE
        ? { executablePath: process.env.CAKE_BOOK_PACKAGED_EXECUTABLE, args: [] }
        : { args: [repo] }),
      cwd: repo,
      env: {
        ...process.env,
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: join(root, "user-data"),
        CAKE_HOME: cakeHome,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("button", { name: "Open Tutor" }).click();
  };
  const workspace = () => page.getByRole("complementary", { name: "Workspace" });
  const tab = (name: string) => workspace().getByRole("button", { name, exact: true });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const panel = () => page.locator('[data-slot="tutor-checkpoint-panel"]');
  const view = () => workspace().getByRole("region", { name: `PDF: ${bookTitle}` });
  const map = () => workspace().getByRole("region", { name: "Mind Map", exact: true });
  const assertFocus = async () => {
    await expect(button(`${activeChapter} · ${activeSection}`)).toBeVisible();
  };
  const openCheckpoint = async () => {
    await tab("Chapters").click();
    const checkpoint = tab(`Chapter checkpoint: ${targetChapter}`);
    await expect(checkpoint).toBeVisible();
    await checkpoint.click();
    await expect(panel()).toContainText(targetChapter);
  };
  const assertQuizGrade = async () => {
    await expect(panel().getByRole("heading", { name: quizTitle })).toBeVisible();
    await expect(panel().getByText("75% · C", { exact: true })).toBeVisible();
    await expect(panel().getByText("Passed", { exact: true })).toBeVisible();
    await expect(panel().getByText(quizSummary, { exact: true })).toBeVisible();
  };
  const assertOralGrade = async () => {
    await expect(panel().getByRole("heading", { name: examTitle })).toBeVisible();
    await expect(panel().getByText("67% · D+", { exact: true })).toBeVisible();
    await expect(panel().getByText("Not passed", { exact: true })).toBeVisible();
    await expect(panel().getByText(weakestArea, { exact: true })).toBeVisible();
  };

  try {
    const model = await writeFixtureModels(cakeHome, { baseUrl: `${provider.origin}/v1` });
    await mkdir(join(cakeHome, "state"), { recursive: true });
    await writeFile(
      join(cakeHome, "state", "application.json"),
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          ...fixtureDefaultPreset(model),
          utilityModel: { ...model, thinkingLevel: "off" },
        },
      }),
    );
    await writeFile(pdf, tutorFixturePdf());

    await test.step("Import a bookmarked PDF and enter the first numbered chapter", async () => {
      await launch();
      // Only replace the OS file dialog. The import, extraction, storage and renderer are real.
      await app!.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      }, pdf);
      await tab("Library").click();
      await tab("Upload PDF Book").click();
      await expect(
        workspace().getByText("PDF bookmarks · 4 PDF pages", { exact: true }),
      ).toBeVisible({ timeout: 15_000 });
      await assertFocus();
      await button("Open section in PDF").click();
      await expect(view().getByLabel("Displayed page 1, PDF page 2 of 4")).toBeVisible();
    });

    await test.step("Complete a written quiz and a typed oral exam for the non-active chapter", async () => {
      await openCheckpoint();
      await panel().getByRole("button", { name: "Written Quiz", exact: true }).click();
      await button("Start quiz").click();
      await panel().getByRole("radio", { name: "2/4", exact: true }).check();
      await panel()
        .getByRole("textbox", { name: "Answer question 2", exact: true })
        .fill(quizAnswer);
      await button("Submit for grading").click();
      await assertQuizGrade();
      await page.screenshot({
        path: info.outputPath("tutor-written-quiz.png"),
        animations: "disabled",
      });

      await panel().getByRole("button", { name: "Oral Exam", exact: true }).click();
      await button("Start oral exam").click();
      for (const { prompt, answer } of defenses) {
        await expect(panel().getByText(prompt, { exact: true })).toBeVisible();
        await panel().getByRole("button", { name: "Type Answer Instead" }).click();
        await panel().getByRole("textbox", { name: "Your defense" }).fill(answer);
        await button("Send defense").click();
      }
      await assertOralGrade();
      await page.screenshot({
        path: info.outputPath("tutor-oral-exam.png"),
        animations: "disabled",
      });
      await button("Back to Tutor Chat").click();
      await assertFocus();
    });

    await test.step("Drill a specific concept and jump to its printed page without moving the lesson", async () => {
      await tab("Mind Map").click();
      await map().getByRole("button", { name: "Generate Mind Map" }).click();
      const selectConcept = () =>
        map()
          .getByRole("button", { name: `${mapConcept}, mastery 0 out of 5` })
          .click();
      await selectConcept();
      await map().getByRole("button", { name: "Expand to Center" }).click();
      const expanded = page.getByRole("region", { name: "Mind Map", exact: true });
      await expect(expanded.getByRole("button", { name: "Back to Tutor Chat" })).toBeFocused();
      await expect(
        expanded.getByRole("button", { name: `${mapConcept}, mastery 0 out of 5` }),
      ).toHaveAttribute("aria-pressed", "true");
      await page.screenshot({
        path: info.outputPath("tutor-mind-map.png"),
        animations: "disabled",
      });
      await expanded.getByRole("button", { name: "Back to Tutor Chat" }).click();
      await expect(map().getByRole("button", { name: "Drill in Tutor" })).toBeVisible();
      await map().getByRole("button", { name: "Drill in Tutor" }).click();
      await expect(page.getByText(drillQuestion, { exact: true })).toBeVisible();
      await tab("Mind Map").click();
      await selectConcept();
      await map().getByRole("button", { name: "Jump to p. 2", exact: true }).click();
      await expect(tab("PDF")).toHaveAttribute("aria-pressed", "true");
      await expect(view().getByLabel("Displayed page 2, PDF page 3 of 4")).toBeVisible();
      await expect(view().getByText(jumpPageText, { exact: true })).toBeVisible();
      await assertFocus();
      await page.screenshot({
        path: info.outputPath("tutor-drill-citation.png"),
        animations: "disabled",
      });
    });

    await test.step("Restart with the same Tutor chat, lesson and both stored results", async () => {
      await app!.close();
      app = undefined;
      await launch();
      await assertFocus();
      await expect(page.getByText(drillQuestion, { exact: true })).toBeVisible();
      const composer = page.getByRole("combobox", { name: "Message Tutor" });
      await composer.fill(continuation);
      await composer.press("Enter");
      await expect(page.getByText(continuationReply, { exact: true })).toBeVisible();
      await openCheckpoint();
      await panel().getByRole("button", { name: "Written Quiz", exact: true }).click();
      await assertQuizGrade();
      await panel().getByRole("button", { name: "Oral Exam", exact: true }).click();
      await assertOralGrade();
    });
    expect(provider.failures).toEqual([]);
  } finally {
    if (provider.failures.length)
      await info.attach("Tutor fixture errors", {
        body: provider.failures.join("\n\n"),
        contentType: "text/plain",
      });
    try {
      await app?.close();
    } finally {
      await provider.close();
      await rm(root, { recursive: true, force: true });
    }
  }
});
