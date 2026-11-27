import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { JsonObject } from "../../../src/contracts/serialization/json-contract";
import { decodeTutorCheckpointTurn } from "../../../src/contracts/tutor/tutor-checkpoint";
import { tutorPdfFixture } from "../../fixtures/tutor-pdf";

export const bookTitle = "A Field Guide to Fractions";
export const activeChapter = "Fraction Foundations";
export const targetChapter = "Equivalent Fractions";
export const activeSection = "1.1 Fraction Models";
export const jumpPageText = "A unit fraction has numerator one.";
const targetPageText = "Equivalent fractions represent the same quantity.";

/** Three numbered pages after a cover, with the real outline and page-label tables. */
export function tutorFixturePdf() {
  return tutorPdfFixture({
    title: bookTitle,
    pageOne: 2,
    bookmarks: [
      { title: activeChapter, page: 2 },
      { title: targetChapter, page: 4 },
    ],
    pages: [
      [bookTitle, "A short workbook with two lessons and examples about fractions."],
      [activeSection, "A denominator tells how many equal parts make the whole."],
      [
        "Unit Fractions",
        jumpPageText,
        "A half and a third each describe one part of a different whole.",
      ],
      [
        "2.1 Equal Values",
        targetPageText,
        "Multiply both terms by the same factor to keep the value.",
      ],
    ],
  });
}

export const quizTitle = "Equivalence written checkpoint";
export const quizAnswer = "I multiplied both terms by two.";
export const quizSummary = "Compare how many pieces change with the size of each piece.";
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

interface Message {
  role: string;
  content: string | null | Array<{ type: string; text?: string }>;
}
interface Request {
  messages: Message[];
  tools?: Array<{ function: { name: string } }>;
}
const text = (message: Message | undefined): string => {
  const content = message?.content;
  return typeof content === "string" ? content : (content ?? []).map(({ text }) => text).join("\n");
};
const tool = (name: string, args: JsonObject = {}) => ({ name, args });

function script(messages: Message[]) {
  const userIndex = messages.findLastIndex(({ role }) => role === "user");
  const userText = text(messages[userIndex]);
  // The runtime's compactor uses this same fixture model but is not a Tutor learner turn.
  if (/^Compaction: (?:compress message|merge lines)/m.test(userText))
    return "practice: completed a fractions checkpoint";
  const replies = messages.slice(userIndex + 1).filter(({ role }) => role === "tool");
  const context = messages
    .filter(({ role }) => role === "system" || role === "developer")
    .map(text)
    .join("\n")
    .match(/^Current Tutor book context[^\n]+?: (\{.*\})$/m)?.[1];
  assert(context, "missing authoritative current-book context");
  // SAFETY: this is app-owned fixture context; malformed tool shapes fail the test.
  const active = JSON.parse(context) as {
    id: string;
    chapter: { id: string; title: string };
    section: { title: string };
  };
  assert.equal(active.chapter.title, activeChapter, "the action moved the learner's chapter");
  assert.equal(active.section.title, activeSection, "the action moved the learner's section");

  const action = decodeTutorCheckpointTurn(
    userText.match(/^\[Tutor checkpoint\] \{.*\}$/m)?.[0] ?? "",
  );
  if (action) {
    switch (action._tag) {
      case "Start": {
        if (!replies.length) return tool("tutor_get_checkpoint_source");
        if (replies.length > 1) return "Checkpoint ready.";
        // SAFETY: the reply is the source tool's JSON; accesses below check its expected contents.
        const source = JSON.parse(text(replies[0])) as {
          source: { label: string; section: { text: string; printedPages: number[] } };
        };
        assert(
          source.source.label.startsWith(targetChapter),
          "checkpoint resolved the wrong chapter",
        );
        assert(
          source.source.section.text.includes(targetPageText),
          "wrong source text for the checkpoint",
        );
        assert.deepEqual(source.source.section.printedPages, [3]);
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
                    { id: "correct", text: "2/4" },
                    { id: "wrong", text: "1/4" },
                  ],
                  correctOptionId: "correct",
                  rubricHint: "Scale both terms by two.",
                },
                {
                  id: "why",
                  kind: "short",
                  prompt: "What operation preserves value?",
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
          { questionId: "equal", answer: "correct" },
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

  if (userText.includes("Generate Mind Map"))
    return replies.length
      ? "The concept is in your Mind Map."
      : tool("tutor_set_mind_map", {
          itemId: active.id,
          chapterId: active.chapter.id,
          nodes: [{ id: "unit", label: mapConcept, summary: jumpPageText, level: 0, pages: "2" }],
          edges: [],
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
  const server = createServer(async (incoming, response) => {
    try {
      let body = "";
      for await (const part of incoming) body += part;
      // SAFETY: only the isolated Cake provider client calls this loopback fixture; bad shapes fail the test.
      const { messages, tools } = JSON.parse(body) as Request;
      const result = script(messages);
      if (typeof result !== "string")
        assert(
          tools?.some(({ function: spec }) => spec.name === result.name),
          `Tutor tool not registered: ${result.name}`,
        );
      const id = ++requestId;
      const chunk = (delta: JsonObject, finish_reason: "stop" | "tool_calls" | null = null) =>
        `data: ${JSON.stringify({ id: `tutor-fixture-${id}`, object: "chat.completion.chunk", created: 0, model: "fixture", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      response.writeHead(200, { "content-type": "text/event-stream" });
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
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((done) => server.close(() => done()));
    },
  };
}
