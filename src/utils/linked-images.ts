import type { Nodes } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import {
  bareSourceReference,
  localPathFromFileUrl,
  nonPathHref,
  parseSourceLocation,
} from "./source-location";

const parser = unified().use(remarkParse).use(remarkGfm);
const imagePath = /\.(?:avif|png|jpe?g|gif|webp|svg)$/i;
const mentionsImage = /\.(?:avif|png|jpe?g|gif|webp|svg)(?![a-z0-9])/i;

/** Paths of local image files that a message shows or links to, as written. Paths in code are not
 * links. */
export function linkedImagePaths(markdown: string): string[] {
  if (!mentionsImage.test(markdown)) return [];
  const paths = new Set<string>();
  const add = (target: string) => {
    const reference = localPathFromFileUrl(target);
    if (!reference || nonPathHref.test(reference)) return;
    // A destination in angle brackets can have spaces, which a source location cannot.
    const path = parseSourceLocation(reference)?.path ?? reference;
    if (imagePath.test(path)) paths.add(path);
  };
  const visit = (node: Nodes) => {
    if (node.type === "image" || node.type === "link" || node.type === "definition") add(node.url);
    // Cake turns file names in prose into links.
    if (node.type === "text")
      for (const [, , reference] of node.value.matchAll(bareSourceReference))
        if (reference) add(reference);
    if ("children" in node && node.type !== "link") node.children.forEach(visit);
    // A linked image is still shown.
    if (node.type === "link")
      for (const child of node.children) if (child.type === "image") add(child.url);
  };
  visit(parser.parse(markdown));
  return [...paths];
}
