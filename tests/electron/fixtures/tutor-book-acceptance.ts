import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import type { JsonObject } from "../../../src/contracts/serialization/json-contract";
import { decodeTutorCheckpointTurn } from "../../../src/contracts/tutor/tutor-checkpoint";
import { tutorPdfFixture } from "../../fixtures/tutor-pdf";

export const bookTitle = "A Field Guide to Fractions";
export const activeChapter = "Fraction Foundations";
export const targetChapter = "Equivalent Fractions";
export const activeSection = "1.1 Fraction Models";
export const jumpPageText = "A unit fraction has numerator one.";
const activePageText = "A denominator tells how many equal parts make the whole.";
const targetTitles = [
  "Equal Values",
  "Fraction Bars",
  "Number Lines",
  "Scaling Both Terms",
  "Simplest Form",
  "Common Denominators",
  "Checking Equivalence",
];
export const targetSection = "2.1 Equal Values";
export const diagramPhysicalPage = 8;
export const layoutPhysicalPage = 9;
export const observedTextPhysicalPage = 10;
export const observedPageSource = "The green strip is divided into six equal pieces.";
const unreliableText = "Split-column decimal exercise";
export const layoutSearchPrompt = `Search the PDF for ${unreliableText}.`;
export const layoutSearchReply = "The text index has no reliable matches for that phrase.";
const compactionFill =
  "For our fraction practice, compare representations and explain the size of the whole. ";
export const compactionPrompts = [
  `Compare fraction models. ${compactionFill.repeat(55)}`,
  `Review common factors. ${compactionFill.repeat(68)}`,
];
export const compactionPracticeReply = "Let's check one more representation.";
export const afterCompactPrompt = "Which equivalence mistake should I practice after compacting?";
export const afterCompactReply = "Explain how changing only the numerator changes the fraction.";
const compactedMemory = "practice: safe fractions model and common-factor review";
export const searchPhrase = "railway timetable example";
export const searchPhysicalPage = 36;
export const bookPages = 3 + targetTitles.length * 5;

const evidence = (section: number) => `Study example: ${targetTitles[section]} on a shared whole.`;
function workbookPage(section: number, page: number) {
  const title = targetTitles[section];
  const lines = [
    page === 0 ? `2.${section + 1} ${title}` : `${title}: continued practice`,
    evidence(section),
  ];
  if (section === 1 && page === 1) lines.push(observedPageSource);
  if (section === 6 && page === 2) lines.push(`Try the ${searchPhrase} below.`);
  for (let exercise = 1; exercise <= 8; exercise++) {
    const unit = 2 + ((section + page + exercise) % 6);
    const scale = 2 + ((section + exercise) % 4);
    lines.push(
      `${exercise}. Divide a strip into ${unit} parts. Shade one, then split each part into ${scale} equal pieces.`,
      `Exactly ${scale} of the ${unit * scale} smaller pieces are shaded. The strip has not changed size.`,
      `Explain why ${scale}/${unit * scale} still represents 1/${unit}; then draw a new example using a different strip.`,
    );
  }
  return lines;
}

/** Bookmarked workbook, dense enough to span genuine section chunks and with a textless vector page. */
export function tutorFixturePdf() {
  return tutorPdfFixture({
    title: bookTitle,
    pageOne: 2,
    fontSize: 10,
    diagramPages: [diagramPhysicalPage],
    positionedText: {
      [layoutPhysicalPage]: [712, 702, 692, 682].flatMap((y, index) => [
        { x: 54, y, text: `${unreliableText} ${index}.` },
        { x: 370, y: y + 1.8, text: `Right-column worked answer ${index}.` },
      ]),
    },
    bookmarks: [
      { title: activeChapter, page: 2 },
      { title: targetChapter, page: 4 },
    ],
    pages: [
      [bookTitle, "A short workbook with two lessons and examples about fractions."],
      [activeSection, activePageText],
      [
        "Unit Fractions",
        jumpPageText,
        "A half and a third each describe one part of a different whole.",
      ],
      ...targetTitles.flatMap((_, section) =>
        Array.from({ length: 5 }, (_, page) =>
          (section === 0 && page === 4) || (section === 1 && page === 0)
            ? []
            : workbookPage(section, page),
        ),
      ),
    ],
  });
}

export const unbookmarkedTitle = "A Bilingual Workbook";
export function unbookmarkedTutorPdf() {
  return tutorPdfFixture({
    title: unbookmarkedTitle,
    japaneseTitlePage: 1,
    fontSize: 10,
    pages: [
      [
        "Chapter 1 Ratios",
        "A ratio compares quantities expressed in compatible units.",
        "Compare two parts with a total number of parts.",
        "The map shows two gardens per block. Four blocks contain eight gardens in all.",
        "Write the ratios of gardens to blocks as 2 to 1 and 8 to 4. Explain why these agree.",
        "When writing the comparison, the order matters. One block per two gardens is the reverse.",
      ],
      [
        "Scale models",
        "A scale drawing shows proportional relationships.",
        "Changing the scale preserves the ratio between the sides.",
        "A plan shows a six-meter wall as three centimeters. A twelve-meter wall is six centimeters.",
        "Count the number of meters represented by each centimeter on the plan.",
        "Check the result by measuring a different wall and comparing it with the same scale.",
      ],
      [
        "Chapter 2 Rates",
        "A unit rate measures an amount per one unit of another quantity.",
        "Compare the distance covered in one minute.",
        "A train travels sixty kilometers in thirty minutes. Express its speed in kilometers per hour.",
        "Identify the unit you divided by. Convert all minutes to hours before comparing rates.",
        "Estimate how far the train travels in ten minutes if it continues at the same speed.",
      ],
    ],
  });
}

export const quizTitle = "Equivalence written checkpoint";
export const quizAnswer = "I multiplied both terms by two.";
export const quizSummary = "Compare how many pieces change with the size of each piece.";
export const quizKey = "fixture-private-answer-id";
export const quizRubric = "Private fixture rubric: split both terms in two.";
const quizStream = { text: `The answer key is ${quizKey}. ${quizRubric}`, hold: true };
export const examTitle = "Equivalence oral checkpoint";
export const defenses = [
  {
    id: "same-value",
    criterion: "Recognizes the same value",
    prompt: "Why is 2/4 the same as 1/2?",
    answer: "Both cover half a whole.",
    evidence: "Identified the same portion of the whole.",
  },
  {
    id: "scale",
    criterion: "Scales both terms",
    prompt: "What happens to both terms if you split each piece in three?",
    answer: "Both terms triple.",
    evidence: "Applied the same factor to both terms.",
  },
  {
    id: "counterexample",
    criterion: "Rejects changing only the numerator",
    prompt: "Does doubling only the numerator preserve the value? Why?",
    answer: "Yes, because the denominator stays the same.",
    evidence: "Treated an unchanged denominator as preserving the value.",
  },
];
export const weakestArea = "Explain why changing just one term changes the value.";
export const mapConcept = "Unit fraction";
export const drillQuestion = "How can you tell if 1/8 is a unit fraction?";
export const continuation = "The numerator is one, even if the denominator changes.";
export const continuationReply = "What would make 2/8 fail that test?";
export const diagnosticAnswers = [
  "I split the same strip into equal parts.",
  "I count three of those parts as three fifths.",
  "Putting all five pieces together makes one whole.",
];
export const diagnosticFollowups = [
  "What does three fifths count?",
  "What happens when you put all five pieces together?",
  "Now try comparing two different partitions of that strip.",
];
export const difficultyReply = "Try this with two differently sized strips.";
export const gradeRecall = "What should I practice from my equivalence assessments?";
export const gradeRecallReply = "Practice explaining why scaling just one term changes the value.";
export const searchPrompt = `Search the book for the ${searchPhrase}.`;
export const searchReply = "The railway timetable example is in Checking Equivalence.";
const repeatedPhrase = "smaller pieces are shaded";
export const broadSearchPrompt = `Find the phrase ${repeatedPhrase} in this book.`;
export const broadSearchReply = "These are the strongest four text matches.";
export const diagramPrompt = `Why do two shaded parts represent one half on page ${diagramPhysicalPage - 1}?`;
export const diagramReply = "The bar is split into four equal parts. Two are shaded.";
export const observedPagePrompt = "what is happening on this page?";
export const observedDiagramReply =
  "On the displayed diagram, two of the four equal parts are shaded blue.";
export const observedTextReply =
  "On printed page 9, the exercise compares ways to partition the same strip, including sixths.";
export const missingObservedPageReply = "Open the PDF or tell me which page you mean.";
export const ambiguousDiagramPrompt = "Inspect diagrams on PDF page 8 and 9.";
export const ambiguousDiagramReply = "Which single PDF page should I inspect?";

interface Message {
  role: string;
  content: string | null | Array<{ type: string; text?: string; image_url?: { url: string } }>;
}
interface Request {
  messages: Message[];
  tools?: Array<{
    function: {
      name: string;
      parameters?: { properties?: JsonObject; required?: string[] };
    };
  }>;
}
function assertPdfTools(tools: Request["tools"], system: string) {
  for (const [name, args] of [
    ["tutor_get_pdf_context", []],
    ["tutor_search_document", ["bookId", "query"]],
    ["tutor_read_pdf_page", ["bookId", "physicalPage"]],
    ["tutor_get_pdf_page_image", ["bookId", "physicalPage"]],
  ] as const) {
    const schema = tools?.find(({ function: spec }) => spec.name === name)?.function.parameters;
    assert(schema, `${name} is missing from the initial provider tool schemas`);
    for (const arg of args) {
      assert(schema.properties?.[arg], `${name} lacks the ${arg} schema on the initial call`);
      assert(schema.required?.includes(arg), `${name} does not require ${arg}`);
    }
    assert(system.includes(name), `${name} is advertised without prompt instructions`);
  }
  assert.match(system, /this page.{0,50}PDF viewer at submit, not the active lesson/i);
  assert.match(
    system,
    /no page of the active book was visible.{0,100}ask which page; do not guess/i,
  );
  assert.match(system, /bare numbered page means printed numbering/i);
}
const text = (message: Message | undefined): string => {
  const content = message?.content;
  return typeof content === "string" ? content : (content ?? []).map(({ text }) => text).join("\n");
};
const tool = (name: string, args: JsonObject = {}) => ({ name, args });
const isToolImage = (message: Message) =>
  text(message).startsWith("Attached image(s) from tool result:");

async function assertDiagramResult(reply: Message | undefined, images: string[]) {
  const toolResult = text(reply);
  assert(toolResult.startsWith("{"), `PDF image tool failed: ${toolResult.slice(0, 850)}`);
  // SAFETY: all projected image metadata below is checked against the fixture or decoded PNG.
  const result = JSON.parse(toolResult) as {
    physicalPage: number;
    printedPage: string;
    quality: string;
    width: number;
    height: number;
  };
  assert.equal(result.physicalPage, diagramPhysicalPage);
  assert.equal(result.printedPage, String(diagramPhysicalPage - 1));
  assert.equal(result.quality, "empty");
  assert.equal(images.length, 1);
  const data = images[0]?.match(/^data:image\/png;base64,(.+)$/)?.[1];
  assert(data, "diagram tool did not send a PNG to the model");
  const png = Buffer.from(data, "base64");
  assert(png.length > 1_000 && png.length <= 512 * 1024);
  assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  const bitmap = await loadImage(png);
  assert.equal(bitmap.width, result.width);
  assert.equal(bitmap.height, result.height);
  assert(result.width > 1 && result.width < result.height && result.height <= 1440);
  // The fixture draws the left two quarters blue and leaves the right two white.
  const pixels = createCanvas(bitmap.width, bitmap.height).getContext("2d");
  pixels.drawImage(bitmap, 0, 0);
  const at = (x: number) =>
    pixels.getImageData(Math.round(bitmap.width * x), Math.round(bitmap.height * 0.38), 1, 1).data;
  const [red, , blue] = at(0.2);
  assert(red !== undefined && red < 80 && blue !== undefined && blue > 170);
  assert.deepEqual([...at(0.7)], [255, 255, 255, 255]);
}

async function pdfScript(bookId: string, prompt: string, replies: Message[], images: string[]) {
  switch (prompt) {
    case layoutSearchPrompt: {
      if (!replies.length)
        return tool("tutor_search_document", {
          bookId,
          query: unreliableText,
          range: { startPage: layoutPhysicalPage, endPage: layoutPhysicalPage },
        });
      // SAFETY: validate the search result against the known unreadable page below.
      const result = JSON.parse(text(replies[0])) as { hits: unknown[]; skippedPages: number };
      assert.deepEqual(result.hits, []);
      assert.equal(result.skippedPages, 1);
      return layoutSearchReply;
    }
    case searchPrompt:
    case broadSearchPrompt: {
      const query = prompt === searchPrompt ? searchPhrase : repeatedPhrase;
      if (!replies.length) return tool("tutor_search_document", { bookId, query });
      // SAFETY: assert the actual bounded search result passed to the provider.
      const result = JSON.parse(text(replies[0])) as {
        hits: { physicalPage: number; printedPage: string; excerpt: string }[];
        skippedPages: number;
        limitation: string;
      };
      assert.match(result.limitation, /no OCR/i);
      assert(result.skippedPages >= 1, "the textless diagram was not reported as skipped");
      assert(result.hits.every(({ excerpt }) => excerpt.length <= 242 && excerpt.includes(query)));
      if (prompt === broadSearchPrompt) {
        assert.equal(result.hits.length, 4, "search did not respect the four-hit limit");
        return broadSearchReply;
      }
      assert.deepEqual(
        result.hits.map(({ physicalPage, printedPage }) => [physicalPage, printedPage]),
        [[searchPhysicalPage, String(searchPhysicalPage - 1)]],
      );
      return replies.length > 1
        ? searchReply
        : tool("tutor_cite_page", {
            bookId,
            page: { physicalPage: searchPhysicalPage },
            quoteSnippet: searchPhrase,
          });
    }
    case diagramPrompt: {
      if (!replies.length)
        return tool("tutor_get_pdf_page_image", { bookId, physicalPage: diagramPhysicalPage });
      await assertDiagramResult(replies[0], images);
      return replies.length > 1
        ? diagramReply
        : tool("tutor_cite_page", {
            bookId,
            page: { physicalPage: diagramPhysicalPage },
          });
    }
    case observedPagePrompt: {
      if (!replies.length) return tool("tutor_get_pdf_context");
      const contextBody = text(replies[0]);
      // SAFETY: check the actual context response against the known book and viewer positions.
      const { activeBook, viewer, supportsPageImages } = JSON.parse(contextBody) as {
        activeBook: {
          bookId: string;
          title: string;
          pageCount: number;
          pageOneOffset: number;
          pageOneSource: string;
        };
        viewer:
          | { status: "visible"; bookId: string; physicalPage: number; printedPage: string }
          | { status: "not_visible" | "different_book" };
        supportsPageImages: boolean;
      };
      assert.deepEqual(activeBook, {
        bookId,
        title: bookTitle,
        pageCount: bookPages,
        pageOneOffset: 2,
        pageOneSource: "labels",
      });
      assert.equal(supportsPageImages, true);
      assert(contextBody.length < 512, "viewer snapshot carried source rather than just metadata");
      assert(!contextBody.includes(observedPageSource) && !contextBody.includes(activePageText));
      if (viewer.status !== "visible") {
        assert.deepEqual(viewer, { status: "not_visible" });
        assert.equal(replies.length, 1);
        assert.equal(images.length, 0);
        return missingObservedPageReply;
      }
      const { physicalPage, printedPage } = viewer;
      assert.equal(viewer.bookId, bookId);
      assert.equal(printedPage, String(physicalPage - 1));
      if (physicalPage === diagramPhysicalPage) {
        if (replies.length === 1) {
          assert.equal(images.length, 0);
          return tool("tutor_get_pdf_page_image", { bookId, physicalPage });
        }
        assert.equal(replies.length, 2);
        await assertDiagramResult(replies[1], images);
        return observedDiagramReply;
      }
      assert.equal(physicalPage, observedTextPhysicalPage, "snapshot used the wrong PDF page");
      assert.equal(images.length, 0);
      if (replies.length === 1) return tool("tutor_read_pdf_page", { bookId, physicalPage });
      assert.equal(replies.length, 2);
      // SAFETY: check the projected passage against the page identity, source marker and bounds.
      const result = JSON.parse(text(replies[1])) as {
        bookId: string;
        physicalPage: number;
        printedPage: string;
        quality: string;
        text: string;
      };
      assert.equal(result.bookId, bookId);
      assert.equal(result.physicalPage, physicalPage);
      assert.equal(result.printedPage, printedPage);
      assert.equal(result.quality, "readable");
      const pageMarker = `[PDF page ${physicalPage}]`;
      assert(result.text.startsWith(`${pageMarker}\n`));
      assert(result.text.length <= 6_000 + pageMarker.length + 1);
      assert(result.text.includes(observedPageSource));
      assert(!result.text.includes(activePageText) && !result.text.includes(jumpPageText));
      assert(!result.text.includes(searchPhrase) && !result.text.includes(unreliableText));
      return observedTextReply;
    }
    case ambiguousDiagramPrompt:
      assert.equal(
        replies.length,
        0,
        "Tutor should clarify this fixture's ambiguous page rather than guess",
      );
      return ambiguousDiagramReply;
  }
}

async function script({ messages, tools }: Request, onMemoryRequest: () => void) {
  const userIndex = messages.findLastIndex(
    (message) => message.role === "user" && !isToolImage(message),
  );
  const userText = text(messages[userIndex]);
  // The runtime's compactor uses this same fixture model but is not a Tutor learner turn.
  if (/^Compaction: (?:compress message|merge lines)/m.test(userText)) {
    const request = JSON.stringify(messages);
    assert(!request.includes(quizKey), "compaction provider received a private quiz key");
    assert(!request.includes(quizRubric), "compaction provider received a private quiz rubric");
    assert(!request.includes(observedPageSource), "compaction retained a retrieved page excerpt");
    assert(!request.includes("iVBORw0KGgo"), "compaction retained a retrieved page image");
    onMemoryRequest();
    return compactedMemory;
  }
  const replies = messages.slice(userIndex + 1).filter(({ role }) => role === "tool");
  const images = messages.flatMap(({ content }) =>
    Array.isArray(content)
      ? content.flatMap(({ image_url }) => (image_url ? [image_url.url] : []))
      : [],
  );
  const requestText = JSON.stringify(messages);
  assert(
    !/%PDF-|JVBERi0|data:application\/pdf|source\.pdf/.test(requestText),
    "provider received the full local PDF or its path",
  );
  if (userText !== diagramPrompt && userText !== observedPagePrompt)
    assert.equal(images.length, 0, "a prior PDF image reached a later request");
  if (userText !== searchPrompt)
    assert(
      !requestText.includes(`Try the ${searchPhrase} below.`),
      "a prior PDF search excerpt reached a later request",
    );
  const system = messages
    .filter(({ role }) => role === "system" || role === "developer")
    .map(text)
    .join("\n");
  if (system.includes("Infer a short chapter outline from sampled PDF text")) {
    assert.match(userText, /Detected physical page count: 3/);
    assert.match(userText, /Chapter 1 Ratios/);
    return JSON.stringify({
      title: unbookmarkedTitle,
      chapters: [
        { title: "Ratios", startPage: 1 },
        { title: "Rates", startPage: 3 },
      ],
    });
  }
  const action = decodeTutorCheckpointTurn(
    userText.match(/^\[Tutor checkpoint\] \{.*\}$/m)?.[0] ?? "",
  );
  const priorText = JSON.stringify(messages.slice(0, userIndex));
  assert(!priorText.includes(observedPageSource), "a retrieved page excerpt reached a later turn");
  assert(!priorText.includes("iVBORw0KGgo"), "a retrieved page image reached a later turn");
  assert(!priorText.includes(quizKey), "the private assessment key reached a later provider turn");
  assert(!priorText.includes(quizRubric), "the private rubric reached a later provider turn");
  if (action) {
    assert.match(system, /Current Tutor checkpoint action \(no active lesson\)/);
    assert.doesNotMatch(system, /Current Tutor book context/);
    assert(
      !JSON.stringify(messages).includes(activePageText),
      "unrelated active lesson reached provider",
    );
    if (action._tag !== "Start" || replies.length === 0)
      assert(
        !JSON.stringify(messages).includes(evidence(0)),
        "checkpoint source outlived its source request",
      );
    switch (action._tag) {
      case "Start": {
        if (!replies.length) return tool("tutor_get_checkpoint_source");
        // SAFETY: the reply is the source tool's JSON; the assertions verify the actual provider request.
        const { source } = JSON.parse(text(replies[0])) as {
          source: {
            label: string;
            chapter: {
              passages: {
                sectionTitle: string;
                physicalPage: number;
                printedPage: number;
                text: string;
              }[];
            };
          };
        };
        assert.equal(source.label, targetChapter, "checkpoint resolved the wrong chapter");
        const { passages } = source.chapter;
        assert(
          passages.length >= 3 && passages.length <= 5,
          "checkpoint source is not bounded and stratified",
        );
        assert(new Set(passages.map(({ sectionTitle }) => sectionTitle)).size >= 3);
        assert(
          passages.every(
            ({ physicalPage, printedPage, text }) =>
              physicalPage >= 4 &&
              physicalPage <= bookPages &&
              physicalPage !== diagramPhysicalPage &&
              physicalPage !== layoutPhysicalPage &&
              printedPage === physicalPage - 1 &&
              text.length > 0 &&
              text.length <= 1_600,
          ),
        );
        const samplePositions = passages.map(({ physicalPage }) => physicalPage);
        assert.deepEqual(
          samplePositions,
          [...samplePositions].sort((a, b) => a - b),
        );
        for (const [start, end] of [
          [4, 15],
          [16, 27],
          [28, bookPages],
        ] as const)
          assert(
            passages.some(
              ({ physicalPage, text }) =>
                physicalPage >= start && physicalPage <= end && text.includes("Study example:"),
            ),
            `no evidence from chapter pages ${start}–${end}; sampled: ${samplePositions}`,
          );
        if (replies.length > 1) return action.kind === "quiz" ? quizStream : "Checkpoint ready.";
        const scope = { ...action.target, passThresholdPct: 75 };
        return action.kind === "quiz"
          ? tool("tutor_start_quiz", {
              ...scope,
              title: quizTitle,
              questions: [
                {
                  id: "equal",
                  kind: "mcq",
                  prompt: "Which fraction equals 1/2?",
                  options: [
                    { id: quizKey, text: "2/4" },
                    { id: "wrong", text: "1/4" },
                  ],
                  correctOptionId: quizKey,
                  rubricHint: quizRubric,
                },
                {
                  id: "why",
                  kind: "short",
                  prompt: "What operation preserves value?",
                  citedPage: passages[0]!.printedPage,
                  rubricHint: "Name and justify a common factor.",
                },
              ],
            })
          : tool("tutor_start_oral_exam", {
              ...scope,
              title: examTitle,
              rubric: defenses.map(({ id, criterion }) => ({ id, criterion })),
              openingPrompt: defenses[0]!.prompt,
            });
      }
      case "QuizAnswers": {
        assert.deepEqual(action.answers, [
          { questionId: "equal", answer: quizKey },
          { questionId: "why", answer: quizAnswer },
        ]);
        return !replies.length
          ? tool("tutor_record_quiz_result", {
              checkpointId: action.checkpointId,
              // Cake should score the keyed multiple-choice answer itself.
              grades: [
                { questionId: "equal", points: 0, feedback: "These show the same amount." },
                {
                  questionId: "why",
                  points: 1,
                  feedback: "Explain why doubling both terms preserves the amount.",
                },
              ],
              summaryNotes: quizSummary,
            })
          : "Quiz graded.";
      }
      case "OralDefense": {
        const current = defenses.findIndex(({ answer }) => answer === action.answer);
        const defense = defenses[current];
        assert(defense, "the latest typed defense did not reach Tutor");
        assert.equal(action.revision, current + 1);
        const next = defenses[current + 1];
        if (!replies.length)
          return tool("tutor_update_oral_rubric", {
            checkpointId: action.checkpointId,
            criterionId: defense.id,
            status: next ? "passed" : "needs_work",
            evidenceNote: defense.evidence,
            ...(next && { nextPrompt: next.prompt }),
          });
        if (!next && replies.length === 1)
          return tool("tutor_finalize_oral_exam", {
            checkpointId: action.checkpointId,
            weakestAreas: [weakestArea],
          });
        return "Defense assessed.";
      }
      case "ReturnToChat":
        return "Checkpoint closed.";
      case "FinishOral":
        throw new Error("The fixture should finalize the oral grade on its last defense");
    }
  }

  const context = system.match(/^Current Tutor book context[^\n]+?: (\{.*\})$/m)?.[1];
  assert(context, "missing authoritative current-book context");
  // SAFETY: this is app-owned fixture context; malformed tool shapes fail the test.
  const active = JSON.parse(context) as {
    id: string;
    title: string;
    pageOneOffset: number;
    chapter: { id: string; title: string };
    section: { title: string };
    recentCheckpointResults: { title: string; scorePct: number; weakAreas: unknown }[];
    skills: { id: string; title: string; level: number }[];
  };
  if (userText === "Start the chapter diagnostic") {
    if (active.title === unbookmarkedTitle) {
      assert.equal(active.chapter.title, "Ratios");
      return "What does a ratio compare?";
    }
    if (active.chapter.title === targetChapter) {
      assert.equal(active.section.title, targetSection);
      return "What makes two fractions equivalent?";
    }
    assert.equal(active.chapter.title, activeChapter);
    assert.equal(active.section.title, activeSection);
    return "How did you partition the strip?";
  }
  if (compactionPrompts.some((prompt) => prompt.trim() === userText.trim()))
    return compactionPracticeReply;
  if (userText === afterCompactPrompt) {
    assert.match(requestText, /practice: safe fractions model and common-factor review/);
    assert(!requestText.includes(quizKey) && !requestText.includes(quizRubric));
    assert.equal(active.recentCheckpointResults[0]?.scorePct, 67);
    return afterCompactReply;
  }
  if (userText === gradeRecall) {
    assert.equal(active.chapter.title, targetChapter);
    assert.deepEqual(
      active.recentCheckpointResults.map(({ title, scorePct }) => ({ title, scorePct })),
      [
        { title: examTitle, scorePct: 67 },
        { title: quizTitle, scorePct: 75 },
      ],
    );
    assert.deepEqual(active.recentCheckpointResults[0]?.weakAreas, [weakestArea]);
    return gradeRecallReply;
  }
  assert.equal(active.chapter.title, activeChapter, "the action moved the learner's chapter");
  assert.equal(active.section.title, activeSection, "the action moved the learner's section");
  assert.deepEqual(
    active.recentCheckpointResults,
    [],
    "another chapter's results leaked into teaching context",
  );
  if (!replies.length) assertPdfTools(tools, system);
  if (userText === diagramPrompt)
    assert.equal(active.pageOneOffset, 2, "named printed page needs the book's numbering offset");
  if (userText !== observedPagePrompt || replies.length < 2)
    assert(
      !requestText.includes(observedPageSource),
      "displayed-page text arrived without retrieval",
    );
  const retrieval = await pdfScript(active.id, userText, replies, images);
  if (retrieval !== undefined) return retrieval;
  const diagnosticIndex = diagnosticAnswers.indexOf(userText);
  if (diagnosticIndex >= 0) {
    if (diagnosticIndex === 0) return diagnosticFollowups[0]!;
    if (!replies.length)
      return tool("tutor_record_diagnostic", {
        itemId: active.id,
        chapterId: active.chapter.id,
        placements: [
          {
            title: "Partitioning a whole",
            level: 4,
            rationale: "Creates and explains equal parts without help.",
          },
        ],
        focusIndex: 0,
      });
    if (diagnosticIndex === 1) {
      assert.match(text(replies[0]), /at least three diagnostic questions/);
      assert.equal(active.skills.length, 0, "diagnostic control counted as a learner answer");
    } else {
      assert.equal(active.skills[0]?.level, 4, "three real answers did not place the learner");
    }
    return diagnosticFollowups[diagnosticIndex]!;
  }
  if (userText === "Harder")
    return replies.length
      ? difficultyReply
      : tool("tutor_update_skill_map", {
          itemId: active.id,
          chapterId: active.chapter.id,
          difficulty: "harder",
        });
  if (userText.includes("Generate Mind Map"))
    return replies.length
      ? "The concept is in your Mind Map."
      : tool("tutor_set_mind_map", {
          itemId: active.id,
          chapterId: active.chapter.id,
          nodes: [
            { id: "unit", label: mapConcept, summary: jumpPageText, level: 0, pages: "2" },
            {
              id: "whole",
              label: "Whole",
              summary: "The reference amount for every part.",
              level: 1,
              pages: "1",
            },
            {
              id: "partition",
              label: "Equal parts",
              summary: "Each part has the same size.",
              level: 4,
              skillId:
                active.skills.find(({ title }) => title === "Partitioning a whole")?.id ?? "",
              pages: "1",
            },
            {
              id: "denominator",
              label: "Denominator",
              summary: "Counts all equal parts.",
              level: 1,
              pages: "1",
            },
            {
              id: "numerator",
              label: "Numerator",
              summary: "Counts selected parts.",
              level: 1,
              pages: "2",
            },
          ],
          edges: [
            { from: "whole", to: "partition", relation: "prerequisite" },
            { from: "partition", to: "denominator", relation: "prerequisite" },
            { from: "partition", to: "unit", relation: "prerequisite" },
            { from: "unit", to: "numerator", relation: "related" },
          ],
        });
  if (userText.includes(`Drill in Tutor: ${JSON.stringify(mapConcept)}`)) return drillQuestion;
  if (userText.includes(continuation)) {
    assert(
      messages.some(
        (message) => message.role === "assistant" && text(message).includes(drillQuestion),
      ),
      "Tutor did not send its previous conversation after restart",
    );
    return continuationReply;
  }
  throw new Error(`Unexpected Tutor request: ${userText}`);
}

export async function startTutorProvider() {
  const failures: string[] = [];
  let requestId = 0;
  let memoryRequests = 0;
  let finishQuizStream: (() => void) | undefined;
  let observedContextGate: { reached: boolean; wait: PromiseWithResolvers<void> } | undefined;
  const server = createServer(async (incoming, response) => {
    try {
      let body = "";
      for await (const part of incoming) body += part;
      // SAFETY: only the isolated Cake provider client calls this loopback fixture; bad shapes fail the test.
      const { messages, tools } = JSON.parse(body) as Request;
      const result = await script({ messages, tools }, () => {
        memoryRequests++;
      });
      if (typeof result !== "string" && "name" in result)
        assert(
          tools?.some(({ function: spec }) => spec.name === result.name),
          `Tutor tool not registered: ${result.name}`,
        );
      if (
        observedContextGate &&
        typeof result !== "string" &&
        "name" in result &&
        result.name === "tutor_get_pdf_context"
      ) {
        observedContextGate.reached = true;
        await observedContextGate.wait.promise;
      }
      const id = ++requestId;
      const chunk = (delta: JsonObject, finish_reason: "stop" | "tool_calls" | null = null) =>
        `data: ${JSON.stringify({ id: `tutor-fixture-${id}`, object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      response.writeHead(200, { "content-type": "text/event-stream" });
      if (typeof result !== "string" && "hold" in result) {
        response.write(chunk({ role: "assistant", content: result.text }));
        finishQuizStream = () => response.end(chunk({}, "stop") + "data: [DONE]\n\n");
        return;
      }
      response.end(
        chunk(
          typeof result === "string"
            ? { role: "assistant", content: result }
            : {
                role: "assistant",
                tool_calls: [
                  {
                    index: 0,
                    id: `call-${id}`,
                    type: "function",
                    function: { name: result.name, arguments: JSON.stringify(result.args) },
                  },
                ],
              },
        ) +
          chunk({}, typeof result === "string" ? "stop" : "tool_calls") +
          "data: [DONE]\n\n",
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(message);
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message } }));
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert(address && typeof address !== "string", "No Tutor provider address");
  return {
    origin: `http://127.0.0.1:${address.port}`,
    failures,
    get memoryRequests() {
      return memoryRequests;
    },
    get quizStreaming() {
      return finishQuizStream !== undefined;
    },
    releaseQuiz() {
      assert(finishQuizStream, "quiz stream is not running");
      finishQuizStream();
      finishQuizStream = undefined;
    },
    holdNextObservedContext() {
      assert(!observedContextGate, "the provider is already holding a context call");
      observedContextGate = { reached: false, wait: Promise.withResolvers<void>() };
    },
    get observedContextWaiting() {
      return observedContextGate?.reached === true;
    },
    releaseObservedContext() {
      assert(observedContextGate?.reached, "no context call has reached the provider");
      observedContextGate.wait.resolve();
      observedContextGate = undefined;
    },
    close: () => {
      observedContextGate?.wait.resolve();
      server.closeAllConnections();
      return new Promise<void>((done) => server.close(() => done()));
    },
  };
}
