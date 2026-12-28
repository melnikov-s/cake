import type { Nodes } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { Annotation, UiPart } from "../contracts/conversations/session-contract";

const openTag = "<cake-action>";
const answerTag = /<cake-action>([^<\n]+)<\/cake-action>/y;
/** A tag whose end has not arrived yet. */
const unfinishedTag = new RegExp(
  `(?:<(?:${Array.from({ length: openTag.length - 2 }, (_, index) => openTag.slice(1, index + 2)).join("|")})?|${openTag}[^<\\n]*(?:<[^>\\n]*)?)$`,
);
const maximumAnswers = 4;
/** Marks where a tag was while its line is tidied. Private use, so no message contains it. */
const removed = "\uE000";

const parser = unified().use(remarkParse).use(remarkGfm);
const sentences = new Intl.Segmenter(undefined, { granularity: "sentence" });

export interface MessageAnswers {
  /** What the buttons say, which is also what a click sends. */
  labels: readonly string[];
  /** The question as plain text, placed like a selection in the message. */
  question: Pick<
    Annotation,
    "selectedText" | "startOffset" | "endOffset" | "contextBefore" | "contextAfter"
  >;
}

export interface AnswerableText {
  /** The message without its answer tags. */
  text: string;
  answers?: MessageAnswers;
}

function plainText(node: Nodes): string {
  if (node.type === "text" || node.type === "inlineCode") return node.value;
  if (node.type === "break") return "\n";
  return "children" in node ? node.children.map(plainText).join("") : "";
}

function questionIn(markdown: string, tagOffset: number): MessageAnswers["question"] | undefined {
  const blocks: { text: string; start: number; before: boolean }[] = [];
  let plain = "";
  const visit = (node: Nodes) => {
    if (node.type === "blockquote") return;
    if (node.type === "paragraph" || node.type === "heading") {
      const text = plainText(node);
      if (!text.trim()) return;
      if (plain) plain += "\n";
      blocks.push({
        text,
        start: plain.length,
        before: (node.position?.start.offset ?? 0) < tagOffset,
      });
      plain += text;
    } else if ("children" in node) node.children.forEach(visit);
  };
  visit(parser.parse(markdown));
  const nearest = [
    ...blocks.filter(({ before }) => before).toReversed(),
    ...blocks.filter(({ before }) => !before),
  ];
  const asked = nearest.flatMap(({ text, start }) => {
    const question = [...sentences.segment(text)].findLast(({ segment }) =>
      segment.trimEnd().endsWith("?"),
    );
    return question ? [{ text: question.segment, start: start + question.index }] : [];
  })[0];
  const found = asked ?? nearest[0];
  if (!found) return undefined;
  const selectedText = found.text.trim();
  const startOffset = found.start + found.text.indexOf(selectedText);
  const endOffset = startOffset + selectedText.length;
  return {
    selectedText,
    startOffset,
    endOffset,
    contextBefore: plain.slice(Math.max(0, startOffset - 320), startOffset),
    contextAfter: plain.slice(endOffset, endOffset + 320),
  };
}

/** Takes the answer tags out of an agent's message. Tags in code or a quote are only text. */
export function readAnswerTags(source: string, streaming = false): AnswerableText {
  const markdown = streaming ? source.replace(unfinishedTag, "") : source;
  if (!markdown.includes(openTag)) return { text: markdown };
  const labels = new Set<string>();
  let marked = "";
  let end = 0;
  let first = -1;
  const visit = (node: Nodes) => {
    if (node.type === "blockquote") return;
    if (node.type === "html") {
      const start = node.position?.start.offset ?? -1;
      if (start < end) return;
      answerTag.lastIndex = start;
      const match = answerTag.exec(markdown);
      const label = match?.[1]?.trim();
      if (!match || !label) return;
      labels.add(label);
      marked += markdown.slice(end, start) + removed;
      end = answerTag.lastIndex;
      if (first < 0) first = marked.length - 1;
    } else if ("children" in node) node.children.forEach(visit);
  };
  visit(parser.parse(markdown));
  if (!labels.size) return { text: markdown };
  marked += markdown.slice(end);
  const question = questionIn(marked.replaceAll(removed, " "), first);
  // Without a question nothing says what the labels answer, so they stay in the text.
  if (!question) {
    const remaining = [...labels];
    return { text: marked.replaceAll(removed, () => remaining.shift() ?? "") };
  }
  return {
    text: marked
      // A line or list item that held only answers would stay behind empty.
      .replace(/^[ \t]*(?:[-*+]|\d+[.)])?[ \t]*(?:\uE000[ \t]*)+(?:\n|$)/gm, "")
      .replace(/[ \t]*\uE000/g, "")
      .trimEnd(),
    answers: { labels: [...labels].slice(0, maximumAnswers), question },
  };
}

/** The annotations in sent and waiting messages that are about one message. */
export function annotationsOn(
  entryId: string,
  sent: Iterable<Pick<Extract<UiPart, { kind: "annotation" }>, "annotations">>,
): Annotation[] {
  return [...sent].flatMap(({ annotations }) =>
    annotations.filter((item) => item.entryId === entryId && item.artifactId === undefined),
  );
}
