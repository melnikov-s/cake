import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ROOT_CONVERSATION_ID } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { fixtureDefaultPreset, writeFixtureModels } from "./fixtures/fixture-model";
import {
  activeChapter,
  activeSection,
  afterCompactPrompt,
  afterCompactReply,
  ambiguousDiagramPrompt,
  ambiguousDiagramReply,
  bookPages,
  bookTitle,
  broadSearchPrompt,
  broadSearchReply,
  compactionPracticeReply,
  compactionPrompts,
  continuation,
  continuationReply,
  defenses,
  diagnosticAnswers,
  diagnosticFollowups,
  diagramPhysicalPage,
  diagramPrompt,
  diagramReply,
  difficultyReply,
  drillQuestion,
  examTitle,
  gradeRecall,
  gradeRecallReply,
  jumpPageText,
  layoutPhysicalPage,
  layoutSearchPrompt,
  layoutSearchReply,
  mapConcept,
  missingObservedPageReply,
  observedDiagramReply,
  observedPagePrompt,
  observedPageSource,
  observedTextPhysicalPage,
  observedTextReply,
  quizAnswer,
  quizKey,
  quizRubric,
  quizSummary,
  quizTitle,
  searchPhysicalPage,
  searchPhrase,
  searchPrompt,
  searchReply,
  startTutorProvider,
  targetChapter,
  targetSection,
  tutorFixturePdf,
  unbookmarkedTitle,
  unbookmarkedTutorPdf,
  weakestArea,
} from "./fixtures/tutor-book-acceptance";

// Playwright requires a destructured fixture argument, even when Electron is launched in the test.
// oxlint-disable-next-line no-empty-pattern
test("Tutor answers from displayed PDF pages, grades another chapter, and restores the lesson and grades", async ({}, info) => {
  test.setTimeout(180_000);
  const root = await mkdtemp(join(tmpdir(), "cake-tutor-book-smoke-"));
  const cakeHome = join(root, "cake");
  const repo = resolve(import.meta.dirname, "../..");
  const pdf = join(root, "fractions.pdf");
  const source = process.env.CAKE_PACKAGED_APP;
  const installed = join(root, "Cake.app");
  const provider = await startTutorProvider();
  let app: ElectronApplication | undefined;
  let page: Page;
  const launch = async () => {
    app = await electron.launch({
      ...(source
        ? { executablePath: join(installed, "Contents", "MacOS", "Cake"), args: [] }
        : { args: [repo] }),
      cwd: source ? root : repo,
      env: {
        ...process.env,
        ...(source && {
          PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
          NODE_PATH: "",
          ELECTRON_RENDERER_URL: "",
          ELECTRON_RUN_AS_NODE: "",
        }),
        CAKE_ELECTRON_SMOKE: "1",
        CAKE_ELECTRON_USER_DATA: join(root, "user-data"),
        CAKE_HOME: cakeHome,
        PI_CODING_AGENT_DIR: join(cakeHome, "pi"),
        PI_CODING_AGENT_SESSION_DIR: "",
      },
    });
    page = await app.firstWindow();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "light" });
    await page.getByRole("button", { name: "Open Tutor" }).click();
    await page.mouse.move(380, 90);
    if (source) {
      expect(
        await app.evaluate(({ app }) => ({ path: app.getAppPath(), packaged: app.isPackaged })),
      ).toEqual({
        path: await realpath(join(installed, "Contents", "Resources", "app")),
        packaged: true,
      });
    }
  };
  const workspace = () => page.getByRole("complementary", { name: "Workspace" });
  const tab = (name: string) => workspace().getByRole("button", { name, exact: true });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const panel = () => page.locator('[data-slot="tutor-checkpoint-panel"]');
  const send = async (text: string) => {
    const editor = page.getByRole("combobox", { name: "Message Tutor" });
    await editor.fill(text);
    await editor.press("Enter");
  };
  const view = () => workspace().getByRole("region", { name: `PDF: ${bookTitle}` });
  const viewedPageBadge = () => page.locator('[data-slot="tutor-viewed-page"]');
  const assertViewedPage = (physicalPage: number) =>
    expect(viewedPageBadge()).toHaveText(
      `Viewing PDF ${physicalPage} · printed ${physicalPage - 1}`,
    );
  const map = () => workspace().getByRole("region", { name: "Mind Map", exact: true });
  let originalHintPhysicalPage = 0;
  const assertFocus = async () => {
    await expect(button(`${activeChapter} · ${activeSection}`)).toBeVisible();
  };
  const capture = async (screen: string) => {
    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveCSS(
        "--background",
        colorScheme === "dark" ? /^oklch\(0?\.205 0?\.006 255\)$/ : /^oklch\(0?\.98 0?\.003 250\)$/,
      );
      await page.screenshot({
        path: info.outputPath(`${screen}-${colorScheme}.png`),
        animations: "disabled",
      });
    }
  };
  const assertPrivateQuiz = async () => {
    await expect(page.getByText("Prepared written quiz", { exact: true })).toBeVisible();
    // A public activity must not offer the normal tool-argument or work-log disclosure.
    await expect(button("Prepared written quiz")).toHaveCount(0);
    await expect(page.locator('[data-slot="activity-group"]')).toHaveCount(0);
    for (const privateValue of ["correctOptionId", "rubricHint", quizKey, quizRubric])
      await expect(page.getByText(privateValue, { exact: false })).toHaveCount(0);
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
    if (source) await cp(resolve(source), installed, { recursive: true, verbatimSymlinks: true });
    const model = await writeFixtureModels(cakeHome, {
      baseUrl: `${provider.origin}/v1`,
      input: ["text", "image"],
    });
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
        workspace().getByText(`PDF bookmarks · ${bookPages} PDF pages`, { exact: true }),
      ).toBeVisible({ timeout: 15_000 });
      await assertFocus();
      await expect(
        page.getByText("How did you partition the strip?", { exact: true }),
      ).toBeVisible();
      await button("Open section in PDF").click();
      await expect(view().getByLabel(`Displayed page 1, PDF page 2 of ${bookPages}`)).toBeVisible();
      await tab("Chapters").click();
      const browse = workspace().getByRole("button", { name: new RegExp(`^${targetChapter}`) });
      await expect(browse).toHaveAttribute("aria-expanded", "false");
      await browse.click();
      await expect(browse).toHaveAttribute("aria-expanded", "true");
      await expect(
        workspace().getByRole("button", { name: new RegExp(`^${targetSection}`) }),
      ).toBeVisible();
      await expect(workspace().getByText(/Limited source text/)).toBeVisible();
      await assertFocus();
    });

    await test.step("Complete a written quiz and a typed oral exam for the non-active chapter", async () => {
      await openCheckpoint();
      await panel().getByRole("button", { name: "Written Quiz", exact: true }).click();
      await button("Start quiz").click();
      await expect.poll(() => provider.quizStreaming).toBe(true);
      await expect(panel().getByRole("heading", { name: quizTitle })).toBeVisible();
      await button("Back to Tutor Chat").click();
      await expect(button("Stop")).toBeVisible();
      await assertPrivateQuiz();
      provider.releaseQuiz();
      await expect(button("Stop")).toBeHidden();
      await assertPrivateQuiz();
      await tab("Chapters").click();
      const browseTarget = workspace().getByRole("button", {
        name: new RegExp(`^${targetChapter}`),
      });
      if ((await browseTarget.getAttribute("aria-expanded")) === "false")
        await browseTarget.click();
      await expect(tab("Written Quiz · Resume")).toBeVisible();
      await expect(workspace().getByText("1 unfinished assessment", { exact: true })).toBeVisible();
      await capture("tutor-unfinished-assessment");
      await openCheckpoint();
      await panel().getByRole("button", { name: "Written Quiz", exact: true }).click();
      await panel().getByRole("radio", { name: "2/4", exact: true }).check();
      await panel()
        .getByRole("textbox", { name: "Answer question 2", exact: true })
        .fill(quizAnswer);
      const hint = panel().getByRole("button", { name: "Show page hint", exact: true });
      const reviewHint = () => panel().getByRole("button", { name: /^Review p\. \d+$/ });
      await expect(hint).toBeVisible();
      await expect(reviewHint()).toHaveCount(0);
      await expect(panel()).not.toContainText(/\bp\. \d+/);
      await hint.click();
      await expect(reviewHint()).toBeVisible();
      await expect(hint).toHaveCount(0);
      const hintPage = Number((await reviewHint().innerText()).match(/\d+/)?.[0]);
      originalHintPhysicalPage = hintPage + 1;
      await expect(
        view().getByLabel(
          `Displayed page ${hintPage}, PDF page ${originalHintPhysicalPage} of ${bookPages}`,
        ),
      ).toBeVisible();
      await panel().getByRole("button", { name: "Oral Exam", exact: true }).click();
      await panel().getByRole("button", { name: "Written Quiz", exact: true }).click();
      await expect(panel().getByRole("textbox", { name: "Answer question 2" })).toHaveValue(
        quizAnswer,
      );
      await button("Back to Tutor Chat").click();
      await assertPrivateQuiz();
      await openCheckpoint();
      await panel().getByRole("button", { name: "Written Quiz", exact: true }).click();
      await expect(panel().getByRole("radio", { name: "2/4", exact: true })).toBeChecked();
      await expect(panel().getByRole("textbox", { name: "Answer question 2" })).toHaveValue(
        quizAnswer,
      );
      await expect(reviewHint()).toBeVisible();
      await button("Submit for grading").click();
      await assertQuizGrade();
      await capture("tutor-written-quiz");

      await panel().getByRole("button", { name: "Oral Exam", exact: true }).click();
      await button("Start oral exam").click();
      for (const { prompt, answer } of defenses) {
        await expect(panel().getByText(prompt, { exact: true })).toBeVisible();
        await panel().getByRole("button", { name: "Type Answer Instead" }).click();
        await panel().getByRole("textbox", { name: "Your defense" }).fill(answer);
        if (prompt === defenses[1]!.prompt) await capture("tutor-oral-defense-in-progress");
        await button("Send defense").click();
      }
      await assertOralGrade();
      await capture("tutor-oral-exam");
      await button("Back to Tutor Chat").click();
      await assertFocus();
    });

    await test.step("Place only after three learner answers, set book difficulty, and show scoped progress", async () => {
      for (const [index, answer] of diagnosticAnswers.entries()) {
        await send(answer);
        await expect(page.getByText(diagnosticFollowups[index]!, { exact: true })).toBeVisible();
      }
      await button("Harder").click();
      await expect(page.getByText(difficultyReply, { exact: true })).toBeVisible();
      await expect(page.locator('[data-slot="tutor-section-context"]')).toContainText(
        "Harder · 1/2",
      );
      await expect(button("Next section suggested")).toBeVisible();
      await assertFocus();
      await tab("Chapters").click();
      const target = workspace().getByRole("button", { name: new RegExp(`^${targetChapter}`) });
      if ((await target.getAttribute("aria-expanded")) === "false") await target.click();
      await expect(
        workspace().getByText("1/3 chapters at independent mastery", { exact: true }),
      ).toBeVisible();
      await expect(tab("Written Quiz · 75%")).toBeVisible();
      await expect(tab("Oral Exam · 67% · retry")).toBeVisible();
      await capture("tutor-chapters");
      await tab("Library").click();
      await expect(
        workspace().getByText(`${activeChapter} · ${activeSection}`, { exact: false }),
      ).toBeVisible();
      await expect(workspace().getByText(/1 assessment to retry/)).toBeVisible();
      await capture("tutor-library");
    });

    await test.step("Ground normal Tutor chat in the displayed or named PDF page without moving the lesson", async () => {
      await send(searchPrompt);
      await expect(page.getByText(searchReply, { exact: true })).toBeVisible();
      await button(`Open PDF citation p. ${searchPhysicalPage - 1}`).click();
      await expect(
        view().getByLabel(
          `Displayed page ${searchPhysicalPage - 1}, PDF page ${searchPhysicalPage} of ${bookPages}`,
        ),
      ).toBeVisible();
      await expect(view().locator(".textLayer")).toContainText(searchPhrase);
      await assertFocus();
      await capture("tutor-dense-pdf-search");
      await send(broadSearchPrompt);
      await expect(page.getByText(broadSearchReply, { exact: true })).toBeVisible();
      await send(diagramPrompt);
      await expect(page.getByText(diagramReply, { exact: true })).toBeVisible();
      await expect(
        view().getByLabel(
          `Displayed page ${searchPhysicalPage - 1}, PDF page ${searchPhysicalPage} of ${bookPages}`,
        ),
      ).toBeVisible();
      await assertFocus();
      await button(`Open PDF citation p. ${diagramPhysicalPage - 1}`).click();
      await expect(
        view().getByLabel(
          `Displayed page ${diagramPhysicalPage - 1}, PDF page ${diagramPhysicalPage} of ${bookPages}`,
        ),
      ).toBeVisible();
      await expect(
        view().getByText(/No selectable text on this page.*does not use OCR/),
      ).toBeVisible();
      await expect(
        view().locator(`[data-tutor-pdf-page="${diagramPhysicalPage}"] canvas`),
      ).toBeVisible();
      await assertViewedPage(diagramPhysicalPage);
      await send(observedPagePrompt);
      await expect(page.getByText(observedDiagramReply, { exact: true })).toBeVisible();
      await expect(
        view().getByLabel(
          `Displayed page ${diagramPhysicalPage - 1}, PDF page ${diagramPhysicalPage} of ${bookPages}`,
        ),
      ).toBeVisible();
      await assertFocus();
      await capture("tutor-textless-diagram");
      await view().getByRole("button", { name: "Next PDF page", exact: true }).click();
      await expect(
        view().getByLabel(
          `Displayed page ${layoutPhysicalPage - 1}, PDF page ${layoutPhysicalPage} of ${bookPages}`,
        ),
      ).toBeVisible();
      await expect(view().getByText(/reading order is unreliable/)).toBeVisible();
      await expect(view().locator(".textLayer")).toContainText("Split-column decimal exercise");
      await send(layoutSearchPrompt);
      await expect(page.getByText(layoutSearchReply, { exact: true })).toBeVisible();
      await assertFocus();
      await capture("tutor-unreliable-pdf-layout");
      await view().getByRole("button", { name: "Next PDF page", exact: true }).click();
      const displayedTextPage = view().getByLabel(
        `Displayed page ${observedTextPhysicalPage - 1}, PDF page ${observedTextPhysicalPage} of ${bookPages}`,
      );
      await expect(displayedTextPage).toBeVisible();
      await expect(view().locator(".textLayer")).toContainText(observedPageSource);
      await assertViewedPage(observedTextPhysicalPage);
      provider.holdNextObservedContext();
      await send(observedPagePrompt);
      await expect.poll(() => provider.observedContextWaiting).toBe(true);
      const displayedLayoutPage = view().getByLabel(
        `Displayed page ${layoutPhysicalPage - 1}, PDF page ${layoutPhysicalPage} of ${bookPages}`,
      );
      try {
        // Change the real viewer after Send but before the provider emits the context call.
        await view().getByRole("button", { name: "Previous PDF page", exact: true }).click();
        await expect(displayedLayoutPage).toBeVisible();
        await assertViewedPage(layoutPhysicalPage);
      } finally {
        provider.releaseObservedContext();
      }
      await expect(page.getByText(observedTextReply, { exact: true })).toBeVisible();
      await expect(displayedLayoutPage).toBeVisible();
      await assertFocus();
      await capture("tutor-pdf-page-pinned-at-send");
      await tab("Library").click();
      await expect(view()).toBeHidden();
      await expect(viewedPageBadge()).toHaveCount(0);
      await send(observedPagePrompt);
      await expect(page.getByText(missingObservedPageReply, { exact: true })).toBeVisible();
      await assertFocus();
      await send(ambiguousDiagramPrompt);
      await expect(page.getByText(ambiguousDiagramReply, { exact: true })).toBeVisible();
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
      await expect(
        expanded.getByRole("button", { name: "Equal parts, mastery 4 out of 5" }),
      ).toBeVisible();
      await capture("tutor-mind-map");
      await expanded.getByRole("button", { name: "Back to Tutor Chat" }).click();
      await expect(map().getByRole("button", { name: "Drill in Tutor" })).toBeVisible();
      await map().getByRole("button", { name: "Drill in Tutor" }).click();
      await expect(page.getByText(drillQuestion, { exact: true })).toBeVisible();
      await tab("Mind Map").click();
      await selectConcept();
      await map().getByRole("button", { name: "Jump to p. 2", exact: true }).click();
      await expect(tab("PDF")).toHaveAttribute("aria-pressed", "true");
      await expect(view().getByLabel(`Displayed page 2, PDF page 3 of ${bookPages}`)).toBeVisible();
      await expect(view().getByText(jumpPageText, { exact: true })).toBeVisible();
      await assertFocus();
      await capture("tutor-drill-citation");
    });

    await test.step("Keep transient PDF evidence out of Pi history and restore Tutor chat, lesson and grades", async () => {
      await app!.close();
      app = undefined;
      const storage = await openNodeSqliteStorage(
        join(cakeHome, "pi", "tutor", "coordinator.sqlite"),
      );
      try {
        // Inspect the committed Pi entries, not the rendered transcript or filtered next request.
        const { items, next } = await storage.scanEntries(
          { conversationId: ROOT_CONVERSATION_ID },
          512,
          undefined,
          BACKGROUND_CONTEXT,
        );
        expect(next).toBeUndefined();
        const history = JSON.stringify(items);
        expect(history).toContain(observedDiagramReply);
        expect(history).toContain(observedTextReply);
        expect(history).not.toContain(observedPageSource);
        expect(history).not.toContain(`Try the ${searchPhrase} below.`);
        expect(history).not.toMatch(/iVBORw0KGgo|%PDF-|JVBERi0|data:application\/pdf/);
      } finally {
        await storage.close(BACKGROUND_CONTEXT);
      }
      await launch();
      await assertFocus();
      await expect(page.getByText(drillQuestion, { exact: true })).toBeVisible();
      await send(continuation);
      await expect(page.getByText(continuationReply, { exact: true })).toBeVisible();
      await tab("Mind Map").click();
      await map()
        .getByRole("button", { name: `${mapConcept}, mastery 0 out of 5` })
        .click();
      await map().getByRole("button", { name: "Jump to p. 2", exact: true }).click();
      await expect(view().getByLabel(`Displayed page 2, PDF page 3 of ${bookPages}`)).toBeVisible();
      await view().getByRole("button", { name: "Set page as 1", exact: true }).click();
      await expect(view().getByLabel(`Displayed page 1, PDF page 3 of ${bookPages}`)).toBeVisible();
      await app!.close();
      app = undefined;
      await launch();
      await assertFocus();
      await tab("Mind Map").click();
      await map()
        .getByRole("button", { name: `${mapConcept}, mastery 0 out of 5` })
        .click();
      await expect(map().getByRole("button", { name: "Jump to p. 2", exact: true })).toHaveCount(0);
      await map().getByRole("button", { name: "Jump to p. 1", exact: true }).click();
      await expect(view().getByLabel(`Displayed page 1, PDF page 3 of ${bookPages}`)).toBeVisible();
      await expect(view().getByText(jumpPageText, { exact: true })).toBeVisible();
      await openCheckpoint();
      await panel().getByRole("button", { name: "Written Quiz", exact: true }).click();
      await assertQuizGrade();
      const correctedHintPage = originalHintPhysicalPage - 2;
      const correctedHint = panel().getByRole("button", {
        name: `Review p. ${correctedHintPage}`,
        exact: true,
      });
      await expect(correctedHint).toBeVisible();
      await expect(
        panel().getByRole("button", { name: `Review p. ${correctedHintPage + 1}`, exact: true }),
      ).toHaveCount(0);
      await correctedHint.click();
      await expect(
        view().getByLabel(
          `Displayed page ${correctedHintPage}, PDF page ${originalHintPhysicalPage} of ${bookPages}`,
        ),
      ).toBeVisible();
      await panel().getByRole("button", { name: "Oral Exam", exact: true }).click();
      await assertOralGrade();
      await button("Back to Tutor Chat").click();
      await expect(button("Next section suggested")).toBeEnabled();
      await assertFocus();
      await button("Next section suggested").click();
      await expect(button(`${targetChapter} · ${targetSection}`)).toBeVisible();
      await expect(
        page.getByText("What makes two fractions equivalent?", { exact: true }),
      ).toBeVisible();
      await send(gradeRecall);
      await expect(page.getByText(gradeRecallReply, { exact: true })).toBeVisible();
    });
    await test.step("Run the public Tutor /compact command with filtered memory", async () => {
      for (const [index, practice] of compactionPrompts.entries()) {
        await send(practice);
        await expect(
          page.getByText(compactionPracticeReply, { exact: true }).nth(index),
        ).toBeVisible();
      }
      await send("/compact");
      await expect.poll(() => provider.memoryRequests).toBeGreaterThan(0);
      await expect(page.getByRole("combobox", { name: "Message Tutor" })).toHaveValue("");
      await send(afterCompactPrompt);
      await expect(page.getByText(afterCompactReply, { exact: true })).toBeVisible();
      await expect(page.getByText(quizKey, { exact: false })).toHaveCount(0);
      await expect(page.getByText(quizRubric, { exact: false })).toHaveCount(0);
    });
    await test.step("Import an unbookmarked PDF and render text through the packaged Japanese CMap", async () => {
      const secondPdf = join(root, "bilingual.pdf");
      await writeFile(secondPdf, unbookmarkedTutorPdf());
      await app!.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      }, secondPdf);
      await tab("Library").click();
      await tab("Upload PDF Book").click();
      await expect(
        workspace().getByText("Estimated outline · 3 PDF pages", { exact: true }),
      ).toBeVisible({ timeout: 20_000 });
      await expect(page.getByText("What does a ratio compare?", { exact: true })).toBeVisible();
      await button("Open section in PDF").click();
      const unbookmarkedView = workspace().getByRole("region", {
        name: `PDF: ${unbookmarkedTitle}`,
      });
      await expect(unbookmarkedView.getByText(/Printed numbering is unverified/)).toBeVisible();
      await expect(unbookmarkedView.locator(".textLayer")).toContainText("日本語");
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
