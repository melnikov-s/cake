import type { FootnoteDefinition, Nodes, Root } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { isCakeHref } from "../../contracts/conversations/cake-link";

/** Addresses that only the filter below writes. A widget's own links never keep one. */
export const footnotePathPrefix = "/__cake_footnote__/";
export const picturePathPrefix = "/__cake_message_picture__/";

export interface WidgetMessageMarkdownOptions {
  /** The pictures of the message. It can show no others. */
  readonly pictures: readonly string[];
  /** Keeps only the content of this footnote. */
  readonly footnote?: string;
}

type Child = Root["children"][number];
type Destination = { readonly url: string; readonly title?: string | null };

const opensOutside = (url: string) => /^(?:https?:\/\/|mailto:)/i.test(url) || isCakeHref(url);

/**
 * A remark plugin that reduces a widget's Markdown to what Cake shows of it. HTML is gone, pictures
 * come only from the message itself, links only lead somewhere the reader can go, and a footnote
 * reference becomes a link that the renderer turns into a button with the widget's own number.
 */
export function widgetMessageMarkdown({ pictures, footnote }: WidgetMessageMarkdownOptions) {
  return (root: Root) => {
    const footnotes = new Map<string, FootnoteDefinition>();
    const destinations = new Map<string, Destination>();
    const collect = (node: Nodes) => {
      if (node.type === "footnoteDefinition" && !footnotes.has(node.identifier))
        footnotes.set(node.identifier, node);
      if (node.type === "definition" && !destinations.has(node.identifier))
        destinations.set(node.identifier, node);
      if ("children" in node) node.children.forEach(collect);
    };
    collect(root);

    const picture = (alt: string | null | undefined, url: string | undefined): Child[] =>
      url !== undefined && pictures.includes(url)
        ? [{ type: "image", alt, url: `${picturePathPrefix}${url}` }]
        : alt
          ? [{ type: "text", value: alt }]
          : [];
    /** `linked`: inside a link or a footnote, where a number cannot open anything. */
    const shown = (nodes: readonly Nodes[], linked: boolean): Child[] =>
      nodes.flatMap((node): Child[] => {
        switch (node.type) {
          case "root":
          case "html":
          case "definition":
          case "footnoteDefinition":
            return [];
          case "footnoteReference": {
            const label = node.label ?? node.identifier;
            return linked || !footnotes.has(node.identifier)
              ? [{ type: "text", value: `[${label}]` }]
              : [
                  {
                    type: "link",
                    url: `${footnotePathPrefix}${encodeURIComponent(node.identifier)}`,
                    children: [{ type: "text", value: label }],
                  },
                ];
          }
          case "image":
            return picture(node.alt, node.url);
          case "imageReference":
            return picture(node.alt, destinations.get(node.identifier)?.url);
          case "link":
          case "linkReference": {
            const target = node.type === "link" ? node : destinations.get(node.identifier);
            if (!target || !opensOutside(target.url)) return shown(node.children, linked);
            const { url, title } = target;
            // SAFETY: the content of a link stays phrasing content.
            const children = shown(node.children, true) as Extract<
              Child,
              { type: "link" }
            >["children"];
            return [{ type: "link", url, title, children }];
          }
          case "code":
            // Cake doesn't draw diagrams that a widget wrote.
            return [node.lang === "mermaid" ? { ...node, lang: "text" } : node];
          default:
            if (!("children" in node)) return [node];
            // SAFETY: every replacement above is allowed where the replaced node was.
            return [{ ...node, children: shown(node.children, linked) } as Child];
        }
      });
    root.children =
      footnote === undefined
        ? shown(root.children, false)
        : shown(footnotes.get(footnote)?.children ?? [], true);
  };
}

const parser = unified().use(remarkParse).use(remarkGfm);

/** One line of the message's words, for a list. */
export function widgetMessageWords(markdown: string) {
  const root = parser.parse(markdown);
  widgetMessageMarkdown({ pictures: [] })(root);
  const words = (node: Nodes): string => {
    if (node.type === "link" && node.url.startsWith(footnotePathPrefix)) return "";
    if ("value" in node) return node.value;
    if (node.type === "break") return " ";
    if (!("children" in node)) return "";
    const phrasing = node.type === "paragraph" || node.type === "heading";
    return node.children.map(words).join("") + (phrasing ? " " : "");
  };
  return words(root).replace(/\s+/g, " ").trim();
}
