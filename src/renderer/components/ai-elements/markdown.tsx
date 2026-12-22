import {
  Children,
  cloneElement,
  createContext,
  isValidElement,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useDeferredValue,
  useMemo,
  useState,
} from "react";
import type { ComponentProps, ReactNode } from "react";
import { observer } from "r-state-tree/react";
import type { Code, Root, RootContent } from "mdast";
import remarkParse from "remark-parse";
import {
  defaultRehypePlugins,
  parseMarkdownIntoBlocks,
  Streamdown,
  type Components,
  type ExtraProps,
  type StreamdownProps,
} from "streamdown";
import { unified } from "unified";
import { usePhoneLayout } from "../../lib/phone-layout";
import { DiagramContext } from "../../lib/diagram-context";
import { supportsSyntaxHighlightLanguage, syntaxHighlighter } from "@/lib/syntax-highlighter";
import { useEditorColorTheme } from "@/lib/resolved-color-theme";
import { cn } from "@/lib/utils";
import type { SourceLocation } from "../../../contracts/editor/source-location";
import { parseSubagentLink, subagentLink } from "../../../contracts/subagents/subagent-reference";
import {
  canvasLink,
  parseCanvasLink,
  type CanvasTarget,
} from "../../../contracts/project-canvas/canvas-link";
import { parseSessionLink, sessionLink } from "../../../contracts/conversations/message-reference";
import { parseSourceLocation } from "../../../utils/source-location";
import { resolveSessionLinkReference } from "../../../contracts/project-sessions/session-reference";
import { sessionDisplayId } from "../../lib/session-display-id";
import { Link, type LinkProps } from "../ui/link";
import { MarkdownTable } from "../ui/markdown-table";
import { ModelReferenceChip, modelReferenceChipClassName } from "../ui/model-reference-chip";
import { LinkIcon } from "../ui/icons";
import type { SessionPurpose } from "../../../contracts/project-sessions/session-purpose";
import { SessionPurposeIndicator } from "../ui/session-purpose-indicator";
import type { ModelReferenceSelection } from "../../../contracts/model-presets/cake-model-selection";
import { splitModelReferences } from "../../../contracts/model-presets/model-reference";
import { FullscreenSurface } from "../fullscreen-surface";
import { PeleDiagram } from "../pele-diagram";
import { MarkdownImage } from "../markdown-image";
import { MarkdownCodeBlock, streamingCodeMarker } from "./markdown-code-block";

/** Matches web-style hrefs that must never be treated as workspace file paths. */
const canvasPathPrefix = "/__cake_canvas__/";
const canvasTargetFromHref = (href: string) =>
  parseCanvasLink(
    href.startsWith(canvasPathPrefix)
      ? `cake://canvas/${href.slice(canvasPathPrefix.length)}`
      : href,
  );
const canvasHref = (ref: string) => canvasPathPrefix + ref.slice("cake://canvas/".length);
const bareCanvasReference =
  /(^|[\s(])(cake:\/\/canvas\/project-chat:[a-f0-9]{64}\/[a-f0-9-]{36}(?:@r[1-9][0-9]*)?)(?=$|[\s),.;!?])/g;

const nonPathHref = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i;
const workspacePathPrefix = "/__cake_workspace__/";
const sessionPathPrefix = "/__cake_session__/";
const artifactPathPrefix = "/__cake_artifact__/";
const subagentPathPrefix = "/__cake_subagent__/";
const modelReferencePathPrefix = "/__cake_model_reference__/";
const protectedMarkdown = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`|!?\[[^\]]*\]\([^)]+\))/g;
const bareSourceReference =
  /(^|[\s(])((?:[^\s/:#()[\],]+\/)*[^\s/:#()[\],]+\.[a-z](?:[a-z0-9._+-]*[a-z0-9_+-])?(?::\d+(?::\d+)?|#L\d+(?:-L?\d+)?(?:,L\d+(?:-L?\d+)?)*)?)(?=$|[\s),.;!?])/gi;
// Cake operation names are prose, not workspace files. Explicit paths/links remain authored.
const cakeOperationReference =
  /^(?:app|projects|sessions|session|session-labels|context|models|settings|interview|artifacts|boards|widgets|plugins|vscode|browser|subagents|notifications|worktrees|messages|attachments|todos|canvas)\.(?:abort|add|append|authoring|cancel|cdp|clear|close|compact|completions|create|current|debug|delete|discard|enter|entry|events|follow|fork|get|help|history|info|link|list|merge|open|parallel|patch|pending|present|preview|project|prompt|publish|proposeSquashMessage|queue|read|remove|rename|reorder|replace|reply|reports|resolve|restore|run|schedule|scheduled|script|search|select|selection|selections|send|session|set|settings|source|split|start|state|status|stop|thread|unlink|update|usage|user|wait|window)(?:[.-][a-z0-9-]+)*$/i;
const bareArtifactReference =
  /(^|[\s(])(cake:\/\/artifact\/[A-Za-z0-9][A-Za-z0-9._:-]*(?:@r[1-9][0-9]*)?)(?=$|[\s),.;!?])/g;

type AnchorProps = LinkProps & { node?: unknown };
type ImageProps = ComponentProps<"img"> & { node?: unknown };

type MarkdownLinkActions = {
  openExternalUrl(url: string): void;
  openArtifact?(reference: string): void;
  openCanvas?(target: CanvasTarget): void;
  openSession(sessionId: string, messageId?: string, attachmentId?: string): void;
  openSubagent?(parentSessionId: string, handleId: string, messageId?: string): void;
  sessionTitle?(sessionId: string): string | undefined;
  /** Exact source metadata, requested by structured cards only, not prose links. */
  lookupSessionSource?(
    sessionId: string,
    signal: AbortSignal,
  ): Promise<{ readonly title: string } | undefined>;
  sessionPurpose?(sessionId: string): SessionPurpose | undefined;
  sessionIds?(): readonly string[];
  loadWorkspaceImage?(
    path: string,
    signal: AbortSignal,
  ): Promise<{ readonly data: string; readonly mimeType: string }>;
  loadAttachmentImage?(
    reference: string,
    signal: AbortSignal,
  ): Promise<{ readonly data: string; readonly mimeType: string }>;
  renderArtifactReference?(reference: string, label?: ReactNode): ReactNode;
  renderArtifactEmbed?(reference: string, label?: string, surfaceId?: string): ReactNode;
};

const MarkdownLinkContext = createContext<MarkdownLinkActions | undefined>(undefined);

/** Reuse the conversation's navigation for structured source attribution. */
export function useMarkdownLinkActions() {
  return useContext(MarkdownLinkContext);
}

export function MarkdownLinkProvider({
  actions,
  children,
}: {
  actions: MarkdownLinkActions;
  children: ReactNode;
}) {
  return <MarkdownLinkContext value={actions}>{children}</MarkdownLinkContext>;
}

function sessionTargetFromHref(href: string) {
  return parseSessionLink(
    href.startsWith(sessionPathPrefix)
      ? `cake://session/${href.slice(sessionPathPrefix.length)}`
      : href,
  );
}

function subagentTargetFromHref(href: string) {
  return parseSubagentLink(
    href.startsWith(subagentPathPrefix)
      ? `cake://subagent/${href.slice(subagentPathPrefix.length)}`
      : href,
  );
}

function sourceHref(reference: string) {
  // Keep dot segments and fragments opaque until our click handler sees the originating path.
  return `${workspacePathPrefix}${encodeURIComponent(reference)}`;
}

function sourceReferenceFromHref(href: string) {
  if (!href.startsWith(workspacePathPrefix)) return href.startsWith("./") ? href.slice(2) : href;
  try {
    return decodeURIComponent(href.slice(workspacePathPrefix.length));
  } catch {
    return undefined;
  }
}

function workspaceImagePathFromSrc(src: string) {
  const reference = sourceReferenceFromHref(src);
  if (!reference) return undefined;
  if (nonPathHref.test(reference)) return undefined;
  const location = parseSourceLocation(reference);
  return location && !location.range && !location.ranges && !location.view
    ? location.path
    : undefined;
}

function artifactReferenceFromHref(href: string) {
  try {
    if (href.startsWith(artifactPathPrefix)) {
      const reference = decodeURIComponent(href.slice(artifactPathPrefix.length));
      return /^cake:\/\/artifact\/[A-Za-z0-9][A-Za-z0-9._:-]*(?:@r[1-9][0-9]*)?$/.test(reference)
        ? reference
        : undefined;
    }
    const url = new URL(href);
    if (url.protocol !== "cake:" || url.hostname !== "artifact") return undefined;
    const id = decodeURIComponent(url.pathname.slice(1));
    return /^[A-Za-z0-9][A-Za-z0-9._:-]*(?:@r[1-9][0-9]*)?$/.test(id)
      ? `cake://artifact/${id}`
      : undefined;
  } catch {
    return undefined;
  }
}

/** `file:///tmp/a.png` becomes `/tmp/a.png`; other targets are returned unchanged. */
function localPathFromFileUrl(target: string) {
  if (!/^file:\/\//i.test(target)) return target;
  try {
    const url = new URL(target);
    return url.hostname && url.hostname !== "localhost"
      ? undefined
      : decodeURIComponent(url.pathname);
  } catch {
    return undefined;
  }
}

/** Makes Cake session links and workspace source references parseable and clickable. */
function prepareMarkdownLinks(markdown: string, sourceLinks: boolean, workspaceImages: boolean) {
  return markdown
    .split(protectedMarkdown)
    .map((segment, index) => {
      if (index % 2 === 1) {
        return segment.replace(
          /\]\(([^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)$/,
          (match, target: string) => {
            if (target.startsWith(modelReferencePathPrefix)) return match;
            if (canvasTargetFromHref(target)) return `](${canvasHref(target)})`;
            const subagent = subagentTargetFromHref(target);
            if (subagent)
              return `](${subagentPathPrefix}${subagentLink(subagent.parentSessionId, subagent.handleId, subagent.messageId).slice("cake://subagent/".length)})`;
            const session = sessionTargetFromHref(target);
            if (session)
              return `](${sessionPathPrefix}${sessionLink(session.sessionId, session.messageId, session.attachmentId).slice("cake://session/".length)})`;
            const artifactReference = artifactReferenceFromHref(target);
            if (artifactReference)
              return `](${artifactPathPrefix}${encodeURIComponent(artifactReference)})`;
            // Streamdown blocks bare relative image URLs before our renderer sees
            // them. Rewrite local paths, including file: URLs for images, so
            // Cake's image reader can load them from anywhere on this host.
            const image = workspaceImages && segment.startsWith("![");
            const path = image ? localPathFromFileUrl(target) : target;
            return (sourceLinks || image) && path && parseSourceLocation(path)
              ? `](${sourceHref(path)})`
              : match;
          },
        );
      }
      const withArtifacts = segment
        .replace(bareCanvasReference, (match, prefix: string, reference: string) =>
          parseCanvasLink(reference)
            ? `${prefix}[Project Canvas](${canvasHref(reference)})`
            : match,
        )
        .replace(
          bareArtifactReference,
          (_match, prefix: string, reference: string) =>
            `${prefix}[${reference}](${artifactPathPrefix}${encodeURIComponent(reference)})`,
        );
      if (!sourceLinks) return withArtifacts;
      return withArtifacts.replace(
        bareSourceReference,
        (match, prefix: string, reference: string) =>
          !cakeOperationReference.test(reference) && parseSourceLocation(reference)
            ? `${prefix}[${reference}](${sourceHref(reference)})`
            : match,
      );
    })
    .join("");
}

function normalizeLatexMathDelimiters(markdown: string) {
  const normalizeText = (text: string) =>
    text
      .replace(/\\\[([\s\S]*?)\\\]/g, (_match, body: string) => `$$${body}$$`)
      .replace(/\\\((.*?)\\\)/g, (_match, body: string) => `$${body}$`);
  let result = "";
  let text = "";
  let fence: { marker: "`" | "~"; length: number } | undefined;

  const flushText = () => {
    result += normalizeText(text);
    text = "";
  };

  for (const line of markdown.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    if (fence) {
      flushText();
      result += line;
      const closingFence = line.match(/^ {0,3}(`+|~+)[ \t]*(?:\n|$)/)?.[1];
      if (closingFence?.[0] === fence.marker && closingFence.length >= fence.length)
        fence = undefined;
      continue;
    }

    const openingFence = line.match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
    if (
      openingFence &&
      (openingFence[0] === "~" ||
        !line.slice(line.indexOf(openingFence) + openingFence.length).includes("`"))
    ) {
      flushText();
      result += line;
      fence = {
        marker: openingFence.startsWith("`") ? "`" : "~",
        length: openingFence.length,
      };
      continue;
    }

    let cursor = 0;
    while (cursor < line.length) {
      const opening = line.indexOf("`", cursor);
      if (opening < 0) break;
      let openingEnd = opening + 1;
      while (line[openingEnd] === "`") openingEnd += 1;
      const delimiter = line.slice(opening, openingEnd);
      let closing = line.indexOf(delimiter, openingEnd);
      while (
        closing >= 0 &&
        (line[closing - 1] === "`" || line[closing + delimiter.length] === "`")
      )
        closing = line.indexOf(delimiter, closing + delimiter.length);
      if (closing < 0) break;

      text += line.slice(cursor, opening);
      flushText();
      const closingEnd = closing + delimiter.length;
      result += line.slice(opening, closingEnd);
      cursor = closingEnd;
    }
    text += line.slice(cursor);
  }

  flushText();
  return result;
}

function linkLabelText(label: ReactNode): string {
  return Children.toArray(label)
    .map((child) =>
      isValidElement<{ children?: ReactNode }>(child)
        ? linkLabelText(child.props.children)
        : String(child),
    )
    .join("");
}

/** Row text and icon navigation omit the inline prose chip. */
type LinkPresentation = "chip" | "text" | "icon";

function linkAnchor(
  allProps: AnchorProps,
  actions?: MarkdownLinkActions,
  presentation: LinkPresentation = "chip",
  showSessionPurpose = true,
) {
  const props = {
    ...allProps,
    showIcon: presentation === "icon" ? false : (allProps.showIcon ?? true),
    className: cn(
      presentation === "icon" &&
        // Matches IconButton so an icon link reads as one more action in a toolbar.
        "grid size-7 shrink-0 place-items-center rounded-md font-normal text-muted-foreground no-underline transition-colors hover:bg-muted/85 hover:text-foreground active:bg-muted",
      allProps.className,
    ),
  };
  delete props.node;
  const href = props.href;
  const canvasTarget = href ? canvasTargetFromHref(href) : undefined;
  if (canvasTarget)
    return (
      <Link
        {...props}
        href={canvasLink(canvasTarget)}
        onClick={(event) => {
          event.preventDefault();
          actions?.openCanvas?.(canvasTarget);
        }}
      />
    );
  const artifactReference = href ? artifactReferenceFromHref(href) : undefined;
  // An icon action keeps its label and toolbar styling; the prose chip would add a second glyph.
  if (artifactReference && presentation === "icon" && actions?.openArtifact) {
    const { openArtifact } = actions;
    return (
      <Link
        {...props}
        href={artifactReference}
        onClick={(event) => {
          event.preventDefault();
          openArtifact(artifactReference);
        }}
      />
    );
  }
  if (artifactReference && actions?.renderArtifactReference)
    return actions.renderArtifactReference(
      artifactReference,
      props.children === artifactReference ? undefined : props.children,
    );
  const subagent = href ? subagentTargetFromHref(href) : undefined;
  if (subagent) {
    const reference = subagentLink(subagent.parentSessionId, subagent.handleId, subagent.messageId);
    return (
      <Link
        {...props}
        href={reference}
        title={presentation === "icon" ? (props.title ?? reference) : reference}
        onClick={(event) => {
          event.preventDefault();
          actions?.openSubagent?.(subagent.parentSessionId, subagent.handleId, subagent.messageId);
        }}
        showIcon={false}
      >
        {showSessionPurpose && presentation !== "icon" && (
          <span aria-hidden="true" className="mr-1 inline-flex">
            <SessionPurposeIndicator purpose="subagent" />
          </span>
        )}
        {props.children}
      </Link>
    );
  }
  const session = href ? sessionTargetFromHref(href) : undefined;
  if (session) {
    const ids = actions?.sessionIds?.() ?? [];
    const resolved = resolveSessionLinkReference(session.sessionId, ids);
    const sessionId = resolved.ok ? resolved.sessionId : session.sessionId;
    const title = actions?.sessionTitle?.(sessionId)?.trim() || undefined;
    // Generic picker labels use the passive catalog; authored report labels stay literal.
    const displayLabel = (label: ReactNode): ReactNode => {
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- ReactNode is an already-typed React union, not an unparsed input.
      if (typeof label === "string") {
        if (/^session$/i.test(label.trim())) return title ?? label;
        const target = resolveSessionLinkReference(label, [...ids, sessionId]);
        return target.ok && target.sessionId === sessionId
          ? sessionDisplayId(sessionId, ids)
          : label;
      }
      if (
        isValidElement<{ children?: ReactNode; node?: { tagName?: string } }>(label) &&
        (label.type === "code" || label.props.node?.tagName === "code")
      )
        return cloneElement(label, {}, displayLabel(label.props.children));
      return label;
    };
    const children = Children.toArray(props.children);
    const label = children.length === 1 ? displayLabel(children[0]) : props.children;
    const reference = sessionLink(sessionId, session.messageId, session.attachmentId);
    const labelText = linkLabelText(label);
    const chip = presentation === "chip";
    // An icon link is an action whose glyph is its only label; a purpose glyph would be a second icon.
    const purpose =
      showSessionPurpose && presentation !== "icon"
        ? actions?.sessionPurpose?.(sessionId)
        : undefined;
    return (
      <Link
        {...props}
        href={reference}
        title={
          (presentation === "icon" ? props.title : undefined) ??
          [labelText, title !== labelText ? title : undefined, reference].filter(Boolean).join("\n")
        }
        showIcon={false}
        data-slot="session-reference"
        className={cn(
          chip
            ? [
                modelReferenceChipClassName,
                "mx-0.5 gap-1 align-[-0.125em] no-underline hover:bg-accent/20",
              ]
            : presentation === "icon"
              ? undefined
              : "block min-w-0 font-normal no-underline hover:underline",
          props.className,
        )}
        onClick={(event) => {
          event.preventDefault();
          if (session.attachmentId)
            actions?.openSession(sessionId, undefined, session.attachmentId);
          else if (session.messageId) actions?.openSession(sessionId, session.messageId);
          else actions?.openSession(sessionId);
        }}
      >
        {purpose ? (
          <SessionPurposeIndicator purpose={purpose} />
        ) : chip ? (
          <LinkIcon className="size-3 shrink-0 text-muted-foreground" />
        ) : null}
        {presentation === "icon" ? (
          label
        ) : (
          <span className={chip ? "min-w-0 truncate" : "line-clamp-2 [overflow-wrap:anywhere]"}>
            {label}
          </span>
        )}
      </Link>
    );
  }
  const external = href ? /^https?:\/\//i.test(href) : false;
  return (
    <Link
      {...props}
      href={artifactReference ?? href}
      title={(presentation === "icon" ? props.title : undefined) ?? artifactReference ?? href}
      target="_blank"
      rel="noreferrer"
      onClick={
        external && actions
          ? (event) => {
              event.preventDefault();
              actions.openExternalUrl(href!);
            }
          : props.onClick
      }
    />
  );
}

/** Structured links reuse exactly the same destination handling as conversation Markdown. */
export const MarkdownLink = observer(function MarkdownLink({
  onOpenSourceLocation,
  presentation,
  showSessionPurpose,
  ...allProps
}: AnchorProps & {
  onOpenSourceLocation?(location: SourceLocation): void;
  presentation?: LinkPresentation;
  showSessionPurpose?: boolean;
}) {
  const actions = useMarkdownLinkActions();
  const phone = usePhoneLayout();
  const href = allProps.href;
  const reference = href ? sourceReferenceFromHref(href) : undefined;
  const location = reference ? parseSourceLocation(reference) : undefined;
  if (
    !onOpenSourceLocation ||
    !href ||
    !location ||
    (nonPathHref.test(href) && !href.startsWith(workspacePathPrefix))
  )
    return linkAnchor(allProps, actions, presentation, showSessionPurpose);
  // Keep source references readable, without an editor entry point on phones.
  if (phone) return <span>{allProps.children}</span>;
  const props = { showIcon: true, ...allProps, href: reference };
  delete props.node;
  return (
    <Link
      {...props}
      title={reference}
      onClick={(event) => {
        event.preventDefault();
        onOpenSourceLocation(location);
      }}
    />
  );
});

const configuredPlugins = {
  code: syntaxHighlighter,
};

const codeLanguagePattern = /language-([^\s]+)/;
const inlineElements = ["a", "code", "strong", "em", "del"];
// Without rehype-raw, authored HTML stays literal text.
const htmlFreeRehypePlugins = Object.entries(defaultRehypePlugins)
  .filter(([name]) => name !== "raw")
  .map(([, plugin]) => plugin);

/**
 * Own fenced renderers here rather than through Streamdown's MarkdownCode:
 * its position-only memoization can retain old diagram source/metadata when
 * an update leaves the code node's line/column bounds unchanged.
 */
function MarkdownPre({ node, children }: ComponentProps<"pre"> & ExtraProps) {
  const code = node?.children[0];
  if (code?.type === "element" && code.tagName === "code") {
    const classes = code.properties.className;
    const language =
      (Array.isArray(classes) ? classes.join(" ") : String(classes ?? "")).match(
        codeLanguagePattern,
      )?.[1] ?? "";
    const text = code.children.map((child) => (child.type === "text" ? child.value : "")).join("");
    const meta = code.properties.metastring;
    const metadata = meta == null ? undefined : String(meta);
    return language === "mermaid" ? (
      <PeleDiagram code={text} meta={metadata} />
    ) : (
      <MarkdownCodeBlock code={text} language={language} meta={metadata} isIncomplete={false} />
    );
  }
  // Preserve Streamdown's block-code treatment for other preformatted content.
  return isValidElement<{ "data-block"?: string }>(children)
    ? cloneElement(children, { "data-block": "true" })
    : children;
}

type FenceLocation = {
  contentStart: number;
  incomplete: boolean;
  languageEnd: number;
  languageStart: number;
  linePrefix: string;
  normalizedLanguage: string;
  openingInfoEnd: number;
};

const markdownParser = unified().use(remarkParse);

// Only rule out the impossible case. Remark still decides whether a run of
// markers is a fence, including inside blockquotes and list items.
const mayContainCodeFence = (markdown: string) =>
  markdown.includes("```") || markdown.includes("~~~");

/** A lone diagram already owns its fullscreen action in the diagram toolbar. */
export function isStandaloneDiagram(markdown: string): boolean {
  if (!mayContainCodeFence(markdown)) return false;
  const { children } = markdownParser.parse(markdown);
  return children.length === 1 && children[0]?.type === "code" && children[0].lang === "mermaid";
}

const closingFenceLine = /^(?:(?: {0,3}>[ \t]?)*[ \t]*)(`+|~+)[ \t]*$/;
const listMarkerAtEnd = /(?:[-+*]|\d+[.)])[ \t]+$/;

function finalCodeNode(markdown: string) {
  let finalCode: Code | undefined;
  const visit = (node: Root | RootContent) => {
    if (node.type === "code") finalCode = node;
    if ("children" in node) for (const child of node.children) visit(child);
  };
  visit(markdownParser.parse(markdown));
  return finalCode;
}

function lastFence(markdown: string): FenceLocation | undefined {
  const code = finalCodeNode(markdown);
  const openingStart = code?.position?.start?.offset;
  const codeEnd = code?.position?.end?.offset;
  const language = code?.lang;
  if (
    openingStart === undefined ||
    codeEnd === undefined ||
    !language ||
    (!supportsSyntaxHighlightLanguage(language) && language.toLowerCase() !== "mermaid")
  )
    return undefined;

  const openingLineBreak = markdown.indexOf("\n", openingStart);
  const contentStart = openingLineBreak < 0 ? markdown.length : openingLineBreak + 1;
  const openingInfoEnd =
    openingLineBreak < 0
      ? markdown.length
      : markdown[openingLineBreak - 1] === "\r"
        ? openingLineBreak - 1
        : openingLineBreak;
  const openingLine = markdown.slice(openingStart, openingInfoEnd);
  const opening = openingLine.match(/^(`{3,}|~{3,})/)?.[1];
  if (!opening) return undefined;
  const relativeLanguageStart = openingLine.indexOf(language, opening.length);
  if (relativeLanguageStart < 0) return undefined;

  const rawCode = markdown.slice(openingStart, codeEnd);
  const finalLine = rawCode.slice(rawCode.lastIndexOf("\n") + 1);
  const closing = finalLine.match(closingFenceLine)?.[1];
  const hasClosingFence =
    closing !== undefined && closing[0] === opening[0] && closing.length >= opening.length;
  const endsAtStreamingEdge = /^(?:\r?\n)?$/.test(markdown.slice(codeEnd));
  const incomplete = !hasClosingFence && endsAtStreamingEdge;
  const openingLineStart = markdown.lastIndexOf("\n", openingStart - 1) + 1;
  const openingPrefix = markdown.slice(openingLineStart, openingStart);
  const linePrefix = openingPrefix.replace(listMarkerAtEnd, (marker) => " ".repeat(marker.length));
  const languageStart = openingStart + relativeLanguageStart;
  return {
    contentStart,
    incomplete,
    languageEnd: languageStart + language.length,
    languageStart,
    linePrefix,
    normalizedLanguage: language.toLowerCase(),
    openingInfoEnd,
  };
}

function markChangingFence(markdown: string, mutableCode: boolean) {
  if (!mayContainCodeFence(markdown)) return markdown;
  const finalFence = lastFence(markdown);
  if (!finalFence || (!mutableCode && !finalFence.incomplete)) return markdown;
  const markedOpening = `${markdown.slice(0, finalFence.languageStart)}${finalFence.normalizedLanguage}${markdown.slice(finalFence.languageEnd, finalFence.openingInfoEnd)} ${streamingCodeMarker}${markdown.slice(finalFence.openingInfoEnd, finalFence.contentStart)}`;
  if (finalFence.contentStart === finalFence.openingInfoEnd) return markedOpening;
  return `${markedOpening}${finalFence.linePrefix}${streamingCodeMarker}\n${markdown.slice(finalFence.contentStart)}`;
}

export type MarkdownProps = Omit<
  StreamdownProps,
  | "children"
  | "components"
  | "isAnimating"
  | "mode"
  | "mermaid"
  | "parseMarkdownIntoBlocksFn"
  | "plugins"
  | "skipHtml"
> & {
  children: string;
  /** Keeps only the currently incomplete code fence plain while content streams. */
  streaming?: boolean;
  /** Marks the final fenced block itself as changing even when its fence is synthetically closed. */
  mutableCode?: boolean;
  /** Normalizes conventional LaTeX delimiters after streamed content settles. */
  normalizeLatexDelimiters?: boolean;
  /** User-message model mentions remain noninteractive chips without disabling Markdown. */
  renderModelReferences?: boolean;
  /** Exact references already rendered at their publication position in this conversation. */
  omitArtifactEmbeds?: readonly string[];
  /** Invoked when the reader selects a workspace source reference. */
  onOpenSourceLocation?(location: SourceLocation): void;
  /**
   * Keeps links, code and emphasis but flattens blocks into one run of text,
   * so a caller can line-clamp a preview without headings or lists changing its height.
   */
  inline?: boolean;
  /** Shows authored HTML as literal text instead of rendering sanitized elements. */
  omitHtml?: boolean;
};

type RichMarkdownPlugins = Partial<Pick<NonNullable<StreamdownProps["plugins"]>, "math">>;

const MathMarkdown = lazy(async () => {
  const [{ math }] = await Promise.all([
    import("@streamdown/math"),
    import("katex/dist/katex.min.css"),
  ]);
  return {
    default: (props: MarkdownProps) => <MarkdownRenderer {...props} richPlugins={{ math }} />,
  };
});

function richMarkdownFeatures(source: string, normalizeLatexDelimiters = true) {
  return {
    math: /\$\$/.test(source) || (normalizeLatexDelimiters && /\\\(|\\\[/.test(source)),
  };
}

export function Markdown(props: MarkdownProps) {
  // Keep math plugin selection stable as streaming settles.
  const features = richMarkdownFeatures(
    props.children,
    props.streaming || props.normalizeLatexDelimiters !== false,
  );
  const RichMarkdown = features.math ? MathMarkdown : undefined;
  if (!RichMarkdown) return <MarkdownRenderer {...props} />;
  return (
    <Suspense fallback={<MarkdownRenderer {...props} />}>
      <RichMarkdown {...props} />
    </Suspense>
  );
}

function MarkdownRenderer({
  children,
  className,
  streaming = false,
  mutableCode = false,
  normalizeLatexDelimiters = true,
  renderModelReferences = false,
  omitArtifactEmbeds,
  onOpenSourceLocation,
  inline = false,
  omitHtml = false,
  richPlugins,
  ...props
}: MarkdownProps & { richPlugins?: RichMarkdownPlugins }) {
  const theme = useEditorColorTheme();
  const linkActions = useContext(MarkdownLinkContext);
  const [fullscreenDiagram, setFullscreenDiagram] = useState<string>();
  const [fullscreenTable, setFullscreenTable] = useState<ReactNode>();
  const plugins = useMemo(
    () => (richPlugins ? { ...configuredPlugins, ...richPlugins } : configuredPlugins),
    [richPlugins],
  );
  const references = useMemo(() => {
    const models = new Map<string, ModelReferenceSelection>();
    const source = renderModelReferences
      ? children
          .split(protectedMarkdown)
          .map((chunk, index) =>
            index % 2
              ? chunk
              : splitModelReferences(chunk)
                  .map((part) => {
                    if (!part.model) return part.text;
                    const href = `${modelReferencePathPrefix}${models.size}`;
                    models.set(href, part.model);
                    return `[Model reference](${href})`;
                  })
                  .join(""),
          )
          .join("")
      : children;
    return { source, models };
  }, [children, renderModelReferences]);
  const normalizedSource = useMemo(
    () =>
      normalizeLatexDelimiters
        ? normalizeLatexMathDelimiters(references.source)
        : references.source,
    [references.source, normalizeLatexDelimiters],
  );
  const sourceLinks = Boolean(onOpenSourceLocation);
  const workspaceImages = Boolean(linkActions?.loadWorkspaceImage);
  const source = useMemo(
    () => prepareMarkdownLinks(normalizedSource, sourceLinks, workspaceImages),
    [normalizedSource, sourceLinks, workspaceImages],
  );
  // Streaming updates are lower priority than scrolling and other input. Keeping
  // Streamdown on its previous source during the urgent render also lets React
  // coalesce token-sized updates before parsing the growing Markdown again.
  const deferredSource = useDeferredValue(source);
  const deferredRenderedSource = streaming ? deferredSource : source;
  // Mark the one logical fence that is still changing. The custom code renderer
  // reads fence metadata, so duplicate source text in settled blocks cannot be
  // mistaken for the active block and the shared highlighter remains stable.
  const renderedSource = streaming
    ? markChangingFence(deferredRenderedSource, mutableCode)
    : deferredRenderedSource;
  const navigateDiagram = useCallback(
    (href: string) => {
      const artifact = artifactReferenceFromHref(href);
      if (artifact) {
        linkActions?.openArtifact?.(artifact);
        return;
      }
      const session = sessionTargetFromHref(href);
      if (session) {
        const resolved = resolveSessionLinkReference(
          session.sessionId,
          linkActions?.sessionIds?.() ?? [],
        );
        linkActions?.openSession(
          resolved.ok ? resolved.sessionId : session.sessionId,
          session.messageId,
          session.attachmentId,
        );
        return;
      }
      const subagent = subagentTargetFromHref(href);
      if (subagent) {
        linkActions?.openSubagent?.(
          subagent.parentSessionId,
          subagent.handleId,
          subagent.messageId,
        );
        return;
      }
      const location = sourceReferenceFromHref(href);
      const source =
        location && !nonPathHref.test(location) ? parseSourceLocation(location) : undefined;
      if (source) {
        onOpenSourceLocation?.(source);
        return;
      }
      if (/^https?:\/\//i.test(href)) linkActions?.openExternalUrl(href);
    },
    [linkActions, onOpenSourceLocation],
  );
  const diagramActions = useMemo(
    () => ({
      openFullscreen: setFullscreenDiagram,
      navigate: navigateDiagram,
    }),
    [navigateDiagram],
  );
  const components = useMemo<Components>(() => {
    const openSourceLocation = onOpenSourceLocation;
    return {
      pre: MarkdownPre,
      table(allProps) {
        const props = { ...allProps };
        delete props.node;
        return <MarkdownTable {...props} onFullscreen={setFullscreenTable} />;
      },
      p({ node, children, ...paragraphProps }) {
        // Only a standalone artifact image is a block embed. Prose links and
        // images mixed with text retain their ordinary inline link behavior.
        const image = node?.children.length === 1 ? node.children[0] : undefined;
        if (
          image?.type === "element" &&
          image.tagName === "img" &&
          linkActions?.renderArtifactEmbed
        ) {
          const src = image.properties.src;
          const reference = src ? artifactReferenceFromHref(String(src)) : undefined;
          if (reference && omitArtifactEmbeds?.includes(reference)) return null;
          if (reference)
            return linkActions.renderArtifactEmbed(
              reference,
              image.properties.alt === undefined ? undefined : String(image.properties.alt),
              String(node?.position?.start.offset ?? 0),
            );
        }
        return <p {...paragraphProps}>{children}</p>;
      },
      a({ node, ...allProps }) {
        const reference = references.models.get(allProps.href ?? "");
        if (reference) return <ModelReferenceChip model={reference} />;
        // Linked images keep their image presentation, not a text-link adornment.
        const containsImage = (children: NonNullable<typeof node>["children"]): boolean =>
          children.some(
            (child) =>
              child.type === "element" &&
              (child.tagName === "img" || containsImage(child.children)),
          );
        const hasImage = node && containsImage(node.children);
        return (
          <MarkdownLink
            {...allProps}
            showIcon={!hasImage}
            onOpenSourceLocation={openSourceLocation}
          />
        );
      },
      img(allProps: ImageProps) {
        const props = { ...allProps };
        delete props.node;
        const src = props.src;
        const artifactReference = src ? artifactReferenceFromHref(src) : undefined;
        const workspacePath = src ? workspaceImagePathFromSrc(src) : undefined;
        const attachment = src ? sessionTargetFromHref(src) : undefined;
        const attachmentReference = attachment?.attachmentId
          ? sessionLink(attachment.sessionId, undefined, attachment.attachmentId)
          : undefined;
        return (
          <MarkdownImage
            {...props}
            key={src}
            artifactReference={artifactReference}
            resourcePath={attachmentReference ?? workspacePath}
            caption={workspacePath}
            loadImage={
              attachmentReference
                ? linkActions?.loadAttachmentImage
                : linkActions?.loadWorkspaceImage
            }
            renderArtifactReference={linkActions?.renderArtifactReference}
          />
        );
      },
    };
  }, [linkActions, omitArtifactEmbeds, onOpenSourceLocation, references.models]);
  return (
    <>
      <DiagramContext value={diagramActions}>
        <Streamdown
          key={theme === "light" || theme === "dark" ? "builtin" : theme.id}
          {...props}
          components={components}
          className={cn(
            "markdown-content min-w-0 max-w-full break-words [overflow-wrap:anywhere] [&_[data-streamdown=code-block-body]]:overflow-x-hidden [&_[data-streamdown=code-block-body]_pre]:whitespace-pre-wrap [&_[data-streamdown=code-block-body]_pre]:[overflow-wrap:anywhere]",
            inline && "space-y-0",
            className,
          )}
          isAnimating={false}
          // One static block keeps the line breaks between flattened blocks as spaces.
          mode={inline ? "static" : "streaming"}
          {...(inline && { allowedElements: inlineElements, unwrapDisallowed: true })}
          {...(omitHtml && { rehypePlugins: htmlFreeRehypePlugins })}
          parseMarkdownIntoBlocksFn={parseMarkdownIntoBlocks}
          plugins={plugins}
          skipHtml
        >
          {renderedSource}
        </Streamdown>
      </DiagramContext>
      {fullscreenTable && (
        <FullscreenSurface
          eyebrow="Table"
          title="Table"
          onClose={() => setFullscreenTable(undefined)}
        >
          {fullscreenTable}
        </FullscreenSurface>
      )}
      {fullscreenDiagram && (
        <FullscreenSurface
          eyebrow="Diagram"
          mode="canvas"
          title="Diagram"
          onClose={() => setFullscreenDiagram(undefined)}
        >
          <DiagramContext value={diagramActions}>
            <PeleDiagram code={fullscreenDiagram} fullscreen />
          </DiagramContext>
        </FullscreenSurface>
      )}
    </>
  );
}

export function fencedCode(source: string, language: string) {
  const longestFence = Math.max(
    0,
    ...Array.from(source.matchAll(/`+/g), (match) => match[0].length),
  );
  const fence = "`".repeat(Math.max(3, longestFence + 1));
  return `${fence}${language}\n${source}\n${fence}`;
}
