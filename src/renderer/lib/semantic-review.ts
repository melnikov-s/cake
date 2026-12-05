import type { SessionReviewScope } from "../../contracts/application/session-review";
import type { UiPart } from "../../contracts/conversations/session-contract";
import type { SemanticReviewFile } from "../../contracts/reviews/semantic-review";
import { initialReviewQuestion, reviewFlowHeading } from "../../contracts/reviews/review-flow";

export interface ReviewFile extends SemanticReviewFile {
  key: string;
  branch: string;
}
export interface ReviewDocument {
  title: string;
  target: SessionReviewScope;
  parentId: string;
  workspacePath: string;
  files: ReviewFile[];
  subjects: string[];
  notes: string[];
  flowLinks: string[];
  thread: string;
}

interface ReviewEvidence {
  file: ReviewFile;
  symbol: string;
}

/** A flow can cite only changed declarations whose full file patch fit in Review Chat's snapshot. */
export function reviewPatchMaterial(files: readonly ReviewFile[]) {
  let patches = "";
  let linkLength = 0;
  const links: string[] = [];
  for (const file of files) {
    const entry = `${file.path}\n${file.diff}\n`;
    const remaining = 150_000 - patches.length;
    if (!remaining) break;
    patches += entry.slice(0, remaining);
    if (!file.diff || entry.length > remaining) continue;
    for (const { name: symbol } of file.symbols) {
      const href = `#review/${file.key}#${symbol}`;
      // The ordinary Review Chat fragment format separates path and symbol by #.
      if (/[\s#%()<>[\]\\]/.test(file.key) || /[\s#%()<>[\]\\]/.test(symbol)) continue;
      if (linkLength + href.length + 1 > 24_000) break;
      linkLength += href.length + 1;
      links.push(href);
    }
  }
  return { patches, links };
}

export interface ReviewFlowStep extends ReviewEvidence {
  label: string;
  via?: string;
  children: ReviewFlowStep[];
}

/** Read only the finished opening answer. Later Review Chat turns are not overview content. */
export function reviewChangeFlow(
  parts: readonly UiPart[],
  files: readonly ReviewFile[],
  links: readonly string[],
): { step: ReviewFlowStep; openingPartId: string; commentary: string } | undefined {
  const opening = parts.findIndex((p) => p.kind === "text" && p.role === "user");
  const question = parts[opening];
  if (question?.kind !== "text" || question.text !== initialReviewQuestion) return;
  let answer: Extract<UiPart, { kind: "text" }> | undefined;
  for (const part of parts.slice(opening + 1)) {
    if (part.kind !== "text") continue;
    if (part.role === "user") break;
    if (part.role !== "assistant") continue;
    if (part.status !== "complete") return;
    answer ??= part;
  }
  if (!answer) return;
  const [heading, ...lines] = answer.text.trim().split(/\r?\n/);
  if (heading !== reviewFlowHeading) return;
  if (lines[0] === "") lines.shift();
  const end = lines.findIndex((line) => !line.trim());
  const steps = end < 0 ? lines : lines.slice(0, end);
  if (steps.length < 2 || steps.length > 6) return;
  const stack: ReviewFlowStep[] = [];
  const labels = new Set<string>();
  for (const line of steps) {
    const item =
      /^( {0,10})- (?:\*\*([^*]{1,64})\*\* → )?\[([^[\]\r\n]{1,100})\]\((#review\/[^\s()]+)\)$/.exec(
        line,
      );
    if (!item) return;
    const [, indent, via, rawLabel, href] = item;
    const label = rawLabel!.trim();
    const depth = indent!.length / 2;
    const [path, symbol] = href!.slice(8).split("#");
    const file = links.includes(href!) ? files.find((file) => file.key === path) : undefined;
    const target =
      file && symbol && file.symbols.some((item) => item.name === symbol)
        ? { file, symbol }
        : undefined;
    if (!target || !label || labels.has(label) || !Number.isInteger(depth) || depth > stack.length)
      return;
    if (depth === 0 ? stack.length || via !== undefined : !via?.trim()) return;
    labels.add(label);
    const step: ReviewFlowStep = { ...target, label, via: via?.trim(), children: [] };
    if (depth > 0) stack[depth - 1]!.children.push(step);
    stack.splice(depth, stack.length, step);
  }
  return {
    step: stack[0]!,
    openingPartId: answer.id,
    commentary:
      end < 0
        ? ""
        : lines
            .slice(end + 1)
            .join("\n")
            .trim(),
  };
}
