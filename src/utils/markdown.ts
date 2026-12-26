import type { Nodes } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";

const parser = unified().use(remarkParse).use(remarkGfm);

const formattingNodeTypes = new Set<Nodes["type"]>([
  "blockquote",
  "break",
  "code",
  "definition",
  "delete",
  "emphasis",
  "footnoteDefinition",
  "footnoteReference",
  "heading",
  "image",
  "imageReference",
  "inlineCode",
  "link",
  "linkReference",
  "list",
  "strong",
  "table",
  "thematicBreak",
]);

function containsFormatting(node: Nodes): boolean {
  if (formattingNodeTypes.has(node.type)) return true;
  return "children" in node && node.children.some(containsFormatting);
}

/** Returns whether CommonMark/GFM parsing finds formatting that changes presentation. */
export function shouldRenderMarkdown(source: string): boolean {
  return containsFormatting(parser.parse(source));
}

export function markdownLinkTargets(source: string): string[] {
  const targets: string[] = [];
  const visit = (node: Nodes) => {
    if (node.type === "link") targets.push(node.url);
    if ("children" in node) node.children.forEach(visit);
  };
  visit(parser.parse(source));
  return targets;
}

/** A label that has no usable target, so Markdown leaves its brackets in the text; or a bare
 * Cake link, some of which Cake makes clickable. */
const textLink =
  /(?<![\w\]\\])\[([^[\]\\\n]+)\](?:\([^()\n]*\))?|cake:\/\/[^\s()<>[\]`]*[^\s()<>[\]`.,;:!?]/gi;
const linkPrefix = /^(?:[a-z][a-z0-9+.-]*:(?:\/\/)?|www\.)/i;

/** Replaces each link and image that `keep` rejects with its label. A URL without a label loses
 * its scheme, so that it stays readable but does not become a link again. */
export function removeMarkdownLinks(source: string, keep: (target: string) => boolean): string {
  let result = "";
  let end = 0;
  const visit = (node: Nodes) => {
    const from = node.position?.start.offset;
    const to = node.position?.end.offset;
    if (from === undefined || to === undefined) return;
    const written = source.slice(from, to);
    const replace = (text: string) => {
      result += source.slice(end, from) + text;
      end = to;
    };
    if (node.type === "text")
      return replace(
        written.replace(textLink, (match, label?: string) =>
          label !== undefined ? label : keep(match) ? match : match.replace(linkPrefix, ""),
        ),
      );
    if (node.type === "image" || node.type === "imageReference") return replace(node.alt ?? "");
    if (node.type === "definition") return replace("");
    if (node.type === "link" || node.type === "linkReference") {
      const labelled = written.startsWith("[");
      if (node.type === "link" && keep(node.url)) {
        if (labelled) node.children.forEach(visit);
        return;
      }
      if (!labelled) return replace(written.replace(/^<|>$/g, "").replace(linkPrefix, ""));
      const first = node.children[0]?.position?.start.offset;
      const last = node.children.at(-1)?.position?.end.offset;
      return replace(first === undefined ? "" : source.slice(first, last));
    }
    if ("children" in node) node.children.forEach(visit);
  };
  visit(parser.parse(source));
  result += source.slice(end);
  // Removing one link can complete another, as in `[[a](b)](c)`. Each pass shortens the text.
  return result === source ? result : removeMarkdownLinks(result, keep);
}
