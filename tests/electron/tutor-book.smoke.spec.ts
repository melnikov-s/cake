import { createServer } from "node:http";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { _electron as electron } from "../../scripts/queued-electron.mjs";
import { defaultApplicationState } from "../../src/contracts/application/application-data";
import { tutorPdfFixture } from "../fixtures/tutor-pdf";

const firstPassage = "A unit fraction has numerator one.";
const secondPassage = "Equivalent fractions represent the same quantity.";
const title = "Fraction Book Fixture";
const bookPdf = tutorPdfFixture({
  title,
  fontSize: 12,
  pageOne: 2,
  pages: [
    [
      "Fraction Book Fixture",
      "Cover for a study guide with several examples of fraction notation.",
    ],
    ["Section 1.1 Unit Fractions", "The denominator tells how many equal parts make the whole."],
    [firstPassage, "A half and a third each describe one part of a different whole."],
    [
      "Section 2.1 Equal Values",
      secondPassage,
      "Multiply both terms by the same factor to keep the value.",
    ],
    // The section planner splits on a heading only after enough source text has accrued.
    ...Array.from({ length: 3 }, (_, page) =>
      Array.from(
        { length: 20 },
        (_, row) =>
          `Worked example ${page * 20 + row + 1}: Divide the numerator and denominator by the same nonzero factor.`,
      ),
    ),
    ["Section 2.2 Comparing Values", "Use equal denominators to compare the numerators."],
  ],
  bookmarks: [
    { title: "Fraction foundations", page: 2 },
    { title: "Equivalent fractions", page: 4 },
  ],
});

interface ModelMessage {
  role: string;
  content: unknown;
}
interface ModelRequest {
  messages: ModelMessage[];
  tools?: { function: { name: string } }[];
}
const systemText = (request: ModelRequest | undefined) =>
  request?.messages
    .filter(({ role }) => role === "system" || role === "developer")
    .map(({ content }) => String(content))
    .join("\n") ?? "";

// Use the built Electron app with its real SQLite, PDF workers and renderer CSP.
// Stub OS file-picker return (hidden windows) and the LLM provider, not Cake's IPC.
test("Tutor Book Mode imports, grounds, cites and quotes one PDF section without moving the lesson", async ({}, info) => {
  test.setTimeout(100_000);
  const root = await mkdtemp(join(tmpdir(), "cake-tutor-book-smoke-"));
  const cakeHome = join(root, "cake");
  const userData = join(root, "user-data");
  const pdfPath = join(root, "fraction-book.pdf");
  const repo = resolve(import.meta.dirname, "../..");
  const requests: ModelRequest[] = [];
  const firstQuestion = "Why does a unit fraction have numerator one?";
  const secondQuestion = "What makes two fractions equivalent?";
  const chapterStarts = () =>
    requests.filter((request) =>
      JSON.stringify(request.messages.at(-1)?.content).includes("Start the chapter diagnostic"),
    );
  const server = createServer(async (incoming, response) => {
    let body = "";
    for await (const part of incoming) body += part;
    const request = JSON.parse(body) as ModelRequest;
    const chunk = (delta: object, finish_reason: string | null = null) =>
      `data: ${JSON.stringify({ id: "tutor-book-fixture", object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
    if (/Compaction: (?:compress message|merge lines)/.test(body)) {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.end(
        chunk({ content: "practice: fractions" }) + chunk({}, "stop") + "data: [DONE]\n\n",
      );
      return;
    }
    requests.push(request);
    const latest = request.messages.at(-1);
    const prompt = JSON.stringify(latest?.content);
    const shouldCite =
      latest?.role === "user" &&
      JSON.stringify(latest.content).includes("Show me the unit fraction definition");
    const bookId = systemText(request).match(/"kind":"book","id":"([a-f0-9-]+)"/)?.[1];
    const citation = { bookId, page: { printedPage: 2 }, quoteSnippet: firstPassage };
    const delta = shouldCite
      ? {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: "call-citation",
              type: "function",
              function: { name: "tutor_cite_page", arguments: JSON.stringify(citation) },
            },
          ],
        }
      : {
          role: "assistant",
          content: prompt.includes("Start the chapter diagnostic")
            ? systemText(request).includes(secondPassage)
              ? secondQuestion
              : firstQuestion
            : prompt.includes("Start the diagnostic")
              ? "How are ratios and proportions related?"
              : latest?.role === "tool"
                ? "What is the numerator in a unit fraction?"
                : "How would you explain the selected example?",
        };
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end(chunk(delta) + chunk({}, shouldCite ? "tool_calls" : "stop") + "data: [DONE]\n\n");
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined;
  const launch = () =>
    electron.launch({
      ...(process.env.CAKE_BOOK_PACKAGED_EXECUTABLE
        ? { executablePath: process.env.CAKE_BOOK_PACKAGED_EXECUTABLE, args: [] }
        : { args: [repo] }),
      cwd: repo,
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
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No provider fixture address");
    await writeFile(pdfPath, bookPdf);
    await mkdir(join(cakeHome, "state"), { recursive: true });
    await mkdir(join(cakeHome, "pi"), { recursive: true });
    const presetId = "00000000-0000-4000-8000-000000000001";
    const selection = { provider: "fixture", modelId: "fixture", thinkingLevel: "off" };
    await writeFile(
      join(cakeHome, "state/application.json"),
      JSON.stringify({
        version: 7,
        data: {
          ...defaultApplicationState(),
          defaultModelPresetId: presetId,
          utilityModel: selection,
          modelPresets: [{ ...selection, id: presetId, name: "Fixture", fastMode: false }],
        },
      }),
    );
    await writeFile(
      join(cakeHome, "pi/models.json"),
      JSON.stringify({
        providers: {
          fixture: {
            baseUrl: `http://127.0.0.1:${address.port}/v1`,
            apiKey: "fixture",
            api: "openai-completions",
            models: [
              {
                id: "fixture",
                name: "Fixture",
                reasoning: false,
                input: ["text"],
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                contextWindow: 128_000,
                maxTokens: 8192,
              },
            ],
          },
        },
      }),
    );
    app = await launch();
    let page = await app.firstWindow();
    await app.evaluate(({ dialog }, source) => {
      let attempts = 0;
      const replacement: typeof dialog.showOpenDialog = async (owner: unknown) => {
        if (!owner || typeof owner !== "object" || !("webContents" in owner))
          throw new Error("Picker must have a BrowserWindow owner");
        attempts++;
        return attempts === 1
          ? { canceled: true, filePaths: [] }
          : { canceled: false, filePaths: [source] };
      };
      dialog.showOpenDialog = replacement;
    }, pdfPath);
    const openTutor = async () => {
      await page.getByRole("button", { name: "Open Tutor" }).click();
      // Move off the dynamic rail after opening Tutor; the expanded rail intentionally overlays chat.
      await page.mouse.move(380, 90);
      await expect(
        page.getByRole("navigation", { name: "Projects and global utilities" }),
      ).toHaveAttribute("data-expanded", "false");
    };
    const workspace = () => page.getByRole("complementary", { name: "Workspace" });
    const upload = () => workspace().getByRole("button", { name: "Upload PDF Book" });
    const library = () => workspace().getByRole("button", { name: "Library", exact: true });
    const context = () => page.locator('[data-slot="tutor-section-context"]');
    const send = async (text: string) => {
      const editor = page.getByRole("combobox", { name: "Message Tutor" });
      await editor.fill(text);
      await editor.press("Enter");
    };
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setContentSize(1300, 900),
    );
    await openTutor();
    await upload().click();
    await expect(upload()).toBeEnabled();
    await expect(workspace().getByText("No books yet.")).toBeVisible();
    await upload().click();
    await expect(context()).toContainText("Section 1.1 Unit Fractions", { timeout: 20_000 });
    await expect(workspace().getByText(/PDF bookmarks/)).toBeVisible();
    await expect(page.getByText(firstQuestion, { exact: true })).toBeVisible();
    expect(chapterStarts()).toHaveLength(1);
    expect(systemText(chapterStarts()[0])).toContain(firstPassage);
    expect(systemText(chapterStarts()[0])).not.toContain(secondPassage);
    await send("Show me the unit fraction definition");
    const citationChip = () => page.getByRole("button", { name: "Open PDF citation p. 2" }).first();
    await expect(citationChip()).toBeVisible();
    const citedAnswer = page.locator('[data-slot="transcript-item"]').filter({
      has: page.getByText("What is the numerator in a unit fraction?", { exact: true }),
    });
    await expect(citedAnswer).toBeVisible();
    await expect(
      citedAnswer
        .locator('[data-slot="tutor-answer-citations"]')
        .getByRole("button", { name: "Open PDF citation p. 2" }),
    ).toBeVisible();
    const tools = chapterStarts()[0]?.tools?.map(({ function: spec }) => spec.name) ?? [];
    expect(tools).toEqual(
      expect.arrayContaining(["tutor_cite_page", "tutor_get_active_context", "tutor_load_section"]),
    );
    expect(tools.every((name) => name.startsWith("tutor_"))).toBe(true);
    await citationChip().click();
    expect(await workspace().locator("[data-pdf-location]").getAttribute("data-pdf-location")).toBe(
      "3",
    );
    const textLayer = () => workspace().locator(".textLayer");
    await expect(textLayer()).toContainText(firstPassage, { timeout: 20_000 });
    await expect
      .poll(() =>
        page.evaluate(() =>
          [...(CSS.highlights.get("tutor-cited-passage") ?? [])].map((r) => r.toString()),
        ),
      )
      .toContain(firstPassage);
    await page.screenshot({ path: info.outputPath("tutor-book-mode.png"), animations: "disabled" });
    await workspace().screenshot({
      path: info.outputPath("tutor-book-citation-pane.png"),
      animations: "disabled",
    });
    const beforeQuote = requests.length;
    const run = textLayer().getByText(firstPassage, { exact: true });
    const bounds = await run.boundingBox();
    if (!bounds) throw new Error("No rendered PDF text run");
    const y = bounds.y + bounds.height / 2;
    await page.mouse.move(bounds.x + 1, y);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width - 0.5, y, { steps: 16 });
    await page.mouse.up();
    await expect
      .poll(() => page.evaluate(() => window.getSelection()?.toString()))
      .toContain("unit fraction");
    await workspace().getByRole("button", { name: "Ask Tutor", exact: true }).click();
    await expect(
      page.getByRole("button", { name: "Remove PDF · p. 2", exact: true }),
    ).toBeVisible();
    expect(requests).toHaveLength(beforeQuote);
    await send("How would I recognize it?");
    await expect(
      page.getByText("How would you explain the selected example?", { exact: true }),
    ).toBeVisible();
    const quotedTurn = JSON.stringify(requests.at(-1)?.messages.at(-1));
    expect(quotedTurn).toContain("cake-tutor-quote");
    expect(quotedTurn).toContain("unit fraction has numerator one");
    expect(JSON.stringify(requests)).not.toMatch(/%PDF-|JVBERi0|data:application\/pdf|source\.pdf/);
    await workspace().getByRole("button", { name: "Chapters", exact: true }).click();
    const otherChapter = workspace().getByRole("button", { name: /^Equivalent fractions/ });
    await expect(otherChapter).toHaveAttribute("aria-expanded", "false");
    await otherChapter.click();
    await expect(otherChapter).toHaveAttribute("aria-expanded", "true");
    await expect(context()).toContainText("Section 1.1 Unit Fractions");
    expect(chapterStarts()).toHaveLength(1); // Disclosing a chapter does not select its source.
    await workspace()
      .getByRole("button", { name: /^Section 2\.1 Equal Values/ })
      .click();
    await expect(context()).toContainText("Section 2.1 Equal Values");
    await expect(page.getByText(secondQuestion, { exact: true })).toBeVisible();
    expect(chapterStarts()).toHaveLength(2);
    expect(systemText(chapterStarts()[1])).toContain(secondPassage);
    expect(systemText(chapterStarts()[1])).not.toContain(firstPassage);
    await workspace()
      .getByRole("button", { name: /^Section 2\.2 Comparing Values/ })
      .click();
    await expect(context()).toContainText("Section 2.2 Comparing Values");
    await workspace()
      .getByRole("button", { name: /^Section 2\.1 Equal Values/ })
      .click();
    await expect(context()).toContainText("Section 2.1 Equal Values");
    await citationChip().click();
    await expect(workspace().locator("[data-pdf-location]")).toHaveAttribute(
      "data-pdf-location",
      "3",
    );
    await expect(context()).toContainText("Section 2.1 Equal Values");
    await workspace().getByRole("button", { name: "Set page as 1" }).click();
    await expect(workspace().locator("[data-pdf-location]")).toContainText("p. 1 / 8");
    const beforeSwitch = requests.length;
    await send("Teach this current section.");
    await expect.poll(() => requests.length).toBeGreaterThan(beforeSwitch);
    expect(systemText(requests.at(-1))).toContain(secondPassage);
    expect(systemText(requests.at(-1))).not.toContain(firstPassage);
    await expect(
      page.getByRole("button", { name: "Open PDF citation p. 1" }).first(),
    ).toBeVisible();
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    await openTutor();
    await expect(context()).toContainText("Section 2.1 Equal Values");
    await expect(page.getByText(secondQuestion, { exact: true })).toBeVisible();
    const chapters = workspace().getByRole("button", { name: "Chapters", exact: true });
    await chapters.click();
    const firstSection = workspace().getByRole("button", { name: /^Section 1\.1 Unit Fractions/ });
    if (!(await firstSection.isVisible()))
      await workspace()
        .getByRole("button", { name: /^Fraction foundations/ })
        .click();
    await firstSection.click();
    await expect(context()).toContainText("Section 1.1 Unit Fractions");
    await page.getByRole("button", { name: "Open PDF citation p. 1" }).first().click();
    await expect(textLayer()).toContainText(firstPassage);
    await library().click();
    await expect(workspace().getByRole("button", { name: new RegExp(title) })).toHaveCount(1);
    expect(await readdir(join(userData, "tutor", "books"))).toHaveLength(1);

    await workspace().getByRole("button", { name: "New Socratic Topic" }).click();
    await workspace().getByRole("textbox", { name: "Topic name" }).fill("Proportions");
    await workspace().getByRole("button", { name: "Create topic", exact: true }).click();
    const topic = page.getByRole("heading", { name: "Proportions", exact: true });
    await expect(topic).toBeVisible();
    await expect
      .poll(() =>
        requests.some((request) =>
          JSON.stringify(request.messages.at(-1)?.content).includes("Start the diagnostic"),
        ),
      )
      .toBe(true);
    await expect(
      page.getByText("How are ratios and proportions related?", { exact: true }),
    ).toBeVisible();
    expect(chapterStarts()).toHaveLength(2);
    const tabs = workspace().getByRole("group", { name: "Tutor content" });
    const pdfTab = tabs.getByRole("button", { name: "PDF", exact: true });
    await expect(pdfTab).toHaveCount(0);
    await page.getByRole("button", { name: "Open PDF citation p. 1" }).first().click();
    await expect(pdfTab).toHaveAttribute("aria-pressed", "true");
    await expect(workspace().locator("[data-pdf-location]")).toHaveAttribute(
      "data-pdf-location",
      "3",
    );
    await expect(textLayer()).toContainText(firstPassage);
    await expect(topic).toBeVisible();
    await expect(context()).toHaveCount(0);
    const beforeTopicTurn = requests.length;
    await send("Teach me the difference between ratios and proportions.");
    await expect.poll(() => requests.length).toBeGreaterThan(beforeTopicTurn);
    expect(requests.at(-1)?.tools?.map(({ function: spec }) => spec.name)).not.toContain(
      "tutor_get_pdf_context",
    );
    await library().click();
    await expect(pdfTab).toHaveCount(0);
  } finally {
    await app?.close();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
});
