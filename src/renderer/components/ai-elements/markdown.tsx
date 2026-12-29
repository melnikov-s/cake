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
import { subagentLink } from "../../../contracts/subagents/subagent-reference";
import { sessionLink } from "../../../contracts/conversations/message-reference";
import {
  isCakeHref,
  parseCakeLink,
  todoLink,
  type CakeLink,
} from "../../../contracts/conversations/cake-link";
import { openCakeLink } from "../../lib/open-cake-link";
import {
  bareSourceReference,
  localPathFromFileUrl,
  nonPathHref,
  parseSourceLocation,
} from "../../../utils/source-location";
import {
  resolveSessionLinkReference,
  resolveShortId,
  sessionReference,
} from "../../../contracts/project-sessions/session-reference";
import {
  CakeReferenceLink,
  emptyPillClassName,
  emptyTodoTooltip,
  linkLabelText,
} from "../ui/cake-reference-link";
import { Link, type LinkProps } from "../ui/link";
import { MarkdownTable } from "../ui/markdown-table";
import { ModelReferenceChip, modelReferenceChipClassName } from "../ui/model-reference-chip";
import { LinkIcon, TodoIcon } from "../ui/icons";
import type { SessionPurpose } from "../../../contracts/project-sessions/session-purpose";
import { SessionPurposeIndicator } from "../ui/session-purpose-indicator";
import type { ModelReferenceSelection } from "../../../contracts/model-presets/cake-model-selection";
import { splitModelReferences } from "../../../contracts/model-presets/model-reference";
import { FullscreenSurface } from "../fullscreen-surface";
import { PeleDiagram } from "../pele-diagram";
import { MarkdownImage } from "../markdown-image";
import { MarkdownCodeBlock, streamingCodeMarker } from "./markdown-code-block";

const workspacePathPrefix = "/__cake_workspace__/";
const cakeLinkPathPrefix = "/__cake_link__/";
const modelReferencePathPrefix = "/__cake_model_reference__/";
const protectedMarkdown = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`|!?\[[^\]]*\]\([^)]+\))/g;
// Cake operation names are prose, not workspace files. Explicit paths/links remain authored.
const cakeOperationReference =
  /^(?:app|projects|sessions|session|session-labels|context|models|settings|interview|artifacts|boards|widgets|plugins|vscode|browser|subagents|notifications|worktrees|messages|attachments|todos)\.(?:abort|add|append|authoring|cancel|cdp|clear|close|compact|create|current|debug|delete|discard|enter|entry|events|follow|fork|get|help|history|info|link|list|merge|open|parallel|patch|pending|present|preview|project|prompt|proposeSquashMessage|queue|read|remove|rename|reorder|replace|reply|reports|resolve|restore|run|schedule|scheduled|script|search|select|selection|selections|send|session|set|settings|source|split|start|state|status|stop|thread|unlink|update|usage|user|wait|window)(?:[.-][a-z0-9-]+)*$/i;
const bareArtifactReference =
  /(^|[\s(])(cake:\/\/artifact\/[A-Za-z0-9][A-Za-z0-9._:-]*(?:@r[1-9][0-9]*)?)(?=$|[\s),.;!?])/g;

type AnchorProps = LinkProps & { node?: unknown };
type ImageProps = ComponentProps<"img"> & { node?: unknown };

type LinkedItemSummary = { readonly title: string; readonly state?: string };

type MarkdownLinkActions = {
  openExternalUrl(url: string): void;
  openArtifact?(reference: string): void;
  openSession(sessionId: string, messageId?: string, attachmentId?: string): void;
  openSubagent?(parentSessionId: string, handleId: string, messageId?: string): void;
  openTodo?(todoId: string): void;
  sessionTitle?(sessionId: string): string | undefined;
  /** What a session is doing, in words, when the window knows it. */
  sessionState?(sessionId: string): string | undefined;
  /** `empty` when the window knows that the to-do's conversation has nothing to show. */
  todoSummary?(todoId: string): (LinkedItemSummary & { readonly empty: boolean }) | undefined;
  subagentSummary?(parentSessionId: string, handleId: string): LinkedItemSummary | undefined;
  /** The title of a linked item that this window has not loaded. Asked for one link at a time. */
  lookupLinkTitle?(href: string, signal: AbortSignal): Promise<string | undefined>;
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
  /** `compact` is for lists and cards; message text distinguishes titles from other words. */
  renderArtifactReference?(reference: string, label?: ReactNode, compact?: boolean): ReactNode;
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

function cakeLinkFromHref(href: string) {
  if (!href.startsWith(cakeLinkPathPrefix)) return parseCakeLink(href);
  try {
    return parseCakeLink(decodeURIComponent(href.slice(cakeLinkPathPrefix.length)));
  } catch {
    return undefined;
  }
}

function artifactReferenceFromHref(href: string) {
  const link = cakeLinkFromHref(href);
  return link?.type === "artifact" ? link.reference : undefined;
}

type HtmlElement = NonNullable<ExtraProps["node"]>;

/**
 * Runs before the sanitizer, which refuses every `cake:` address. Links that open something pass
 * it as an opaque path. A wrong Cake link is an agent's mistake, not a danger, so it becomes its
 * label. So does a link whose address is still streaming. Other schemes stay with the sanitizer.
 */
function resolveCakeLinks() {
  const resolve = (parent: Pick<HtmlElement, "children">) => {
    parent.children = parent.children.map((node) => {
      if (node.type !== "element") return node;
      resolve(node);
      const image = node.tagName === "img";
      if (!image && node.tagName !== "a") return node;
      const target = String(node.properties[image ? "src" : "href"] ?? "");
      if (target !== "streamdown:incomplete-link") {
        if (!isCakeHref(target)) return node;
        if (parseCakeLink(target)) {
          node.properties[image ? "src" : "href"] =
            `${cakeLinkPathPrefix}${encodeURIComponent(target)}`;
          return node;
        }
      }
      return {
        type: "element",
        tagName: "span",
        properties: {},
        children: image
          ? [{ type: "text", value: String(node.properties.alt || "Image") }]
          : node.children,
      } satisfies HtmlElement;
    });
  };
  return resolve;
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

/** Makes bare Cake references and workspace source references parseable and clickable. */
function prepareMarkdownLinks(markdown: string, sourceLinks: boolean, workspaceImages: boolean) {
  return markdown
    .split(protectedMarkdown)
    .map((segment, index) => {
      if (index % 2 === 1) {
        return segment.replace(
          /\]\(([^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\)$/,
          (match, target: string) => {
            if (target.startsWith(modelReferencePathPrefix)) return match;
            if (isCakeHref(target)) return match;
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
      const withArtifacts = segment.replace(
        bareArtifactReference,
        (_match, prefix: string, reference: string) => `${prefix}[${reference}](${reference})`,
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

/**
 * `prose` is message text. The others are for compact places: `chip` cuts a long label, and `text`
 * and `icon` leave the chip out.
 */
type LinkPresentation = "prose" | "chip" | "text" | "icon";

/** A Cake link in message text, named from what the window already knows about its item. */
function proseCakeLink(
  link: CakeLink,
  { children, className, title: _title, showIcon: _showIcon, ...props }: AnchorProps,
  actions: MarkdownLinkActions | undefined,
) {
  delete props.node;
  const lookupTitle = actions?.lookupLinkTitle;
  const shared = { ...props, className, lookupTitle };
  switch (link.type) {
    case "artifact":
      return actions?.renderArtifactReference?.(link.reference, children);
    case "subagent": {
      const worker = actions?.subagentSummary?.(link.parentSessionId, link.handleId);
      return (
        <CakeReferenceLink
          {...shared}
          kind="Subagent"
          itemId={link.handleId}
          title={worker?.title}
          state={worker?.state}
          icon={<SessionPurposeIndicator purpose="subagent" />}
          href={subagentLink(link.parentSessionId, link.handleId, link.messageId)}
          data-slot="subagent-reference"
          onClick={(event) => {
            event.preventDefault();
            actions?.openSubagent?.(link.parentSessionId, link.handleId, link.messageId);
          }}
        >
          {children}
        </CakeReferenceLink>
      );
    }
    case "todo": {
      const todo = actions?.todoSummary?.(link.todoId);
      return (
        <CakeReferenceLink
          {...shared}
          kind="To-do"
          itemId={link.todoId}
          title={todo?.title}
          state={todo?.state}
          empty={todo?.empty}
          icon={<TodoIcon size={12} />}
          href={todoLink(link.todoId)}
          data-slot="todo-reference"
          onClick={(event) => {
            event.preventDefault();
            actions?.openTodo?.(link.todoId);
          }}
        >
          {children}
        </CakeReferenceLink>
      );
    }
    case "session": {
      const resolved = resolveSessionLinkReference(link.sessionId, actions?.sessionIds?.() ?? []);
      const sessionId = resolved.ok ? resolved.sessionId : link.sessionId;
      const purpose = actions?.sessionPurpose?.(sessionId);
      // An ID in the label still tells sessions apart while the title is unknown.
      const labelled = resolveShortId(linkLabelText(children).trim(), [sessionId], "session").ok;
      return (
        <CakeReferenceLink
          {...shared}
          kind="Session"
          itemId={sessionId}
          title={actions?.sessionTitle?.(sessionId)?.trim() || undefined}
          fallback={labelled ? sessionReference(sessionId) : undefined}
          state={actions?.sessionState?.(sessionId)}
          icon={
            purpose ? (
              <SessionPurposeIndicator purpose={purpose} />
            ) : (
              <LinkIcon className="size-3" />
            )
          }
          href={sessionLink(sessionId, link.messageId, link.attachmentId)}
          data-slot="session-reference"
          onClick={(event) => {
            event.preventDefault();
            openLinkedSession(link, actions);
          }}
        >
          {children}
        </CakeReferenceLink>
      );
    }
  }
}

function openLinkedSession(
  link: Extract<CakeLink, { type: "session" }>,
  actions: MarkdownLinkActions | undefined,
) {
  // As written: this window may not know of another session with the same short ID.
  if (link.attachmentId) actions?.openSession(link.sessionId, undefined, link.attachmentId);
  else if (link.messageId) actions?.openSession(link.sessionId, link.messageId);
  else actions?.openSession(link.sessionId);
}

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
  const link = href ? cakeLinkFromHref(href) : undefined;
  if (presentation === "prose" && link) {
    // Without a conversation's artifact reader, the plain link below still shows where it leads.
    const prose = proseCakeLink(link, allProps, actions);
    if (prose) return prose;
  }
  const artifactReference = link?.type === "artifact" ? link.reference : undefined;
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
      true,
    );
  if (link?.type === "subagent") {
    const reference = subagentLink(link.parentSessionId, link.handleId, link.messageId);
    return (
      <Link
        {...props}
        href={reference}
        title={presentation === "icon" ? (props.title ?? reference) : reference}
        onClick={(event) => {
          event.preventDefault();
          actions?.openSubagent?.(link.parentSessionId, link.handleId, link.messageId);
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
  const chip = presentation === "chip";
  const conversationClass = cn(
    chip
      ? [
          modelReferenceChipClassName,
          "mx-0.5 gap-1 align-[-0.125em] no-underline hover:bg-accent/20",
        ]
      : presentation === "icon"
        ? undefined
        : "block min-w-0 font-normal no-underline hover:underline",
    props.className,
  );
  const conversationLabel = (label: ReactNode) =>
    presentation === "icon" ? (
      label
    ) : (
      <span className={chip ? "min-w-0 truncate" : "line-clamp-2 [overflow-wrap:anywhere]"}>
        {label}
      </span>
    );
  if (link?.type === "todo") {
    const reference = todoLink(link.todoId);
    const todo = actions?.todoSummary?.(link.todoId);
    return (
      <Link
        {...props}
        href={reference}
        disabled={todo?.empty}
        title={
          todo?.empty
            ? emptyTodoTooltip(todo.title, todo.state)
            : ((presentation === "icon" ? props.title : undefined) ??
              `${linkLabelText(props.children)}\n${reference}`)
        }
        showIcon={false}
        data-slot="todo-reference"
        className={cn(conversationClass, todo?.empty && chip && emptyPillClassName)}
        onClick={(event) => {
          event.preventDefault();
          actions?.openTodo?.(link.todoId);
        }}
      >
        {chip && (
          <span className="inline-flex shrink-0 text-muted-foreground">
            <TodoIcon size={12} />
          </span>
        )}
        {conversationLabel(props.children)}
      </Link>
    );
  }
  if (link?.type === "session") {
    const session = link;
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
        return target.ok && target.sessionId === sessionId ? sessionReference(sessionId) : label;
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
        className={conversationClass}
        onClick={(event) => {
          event.preventDefault();
          openLinkedSession(session, actions);
        }}
      >
        {purpose ? (
          <SessionPurposeIndicator purpose={purpose} />
        ) : chip ? (
          <LinkIcon className="size-3 shrink-0 text-muted-foreground" />
        ) : null}
        {conversationLabel(label)}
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
    cakeLinkFromHref(href) ||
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
const { raw: htmlPlugin, ...safetyPlugins } = defaultRehypePlugins;
// Without rehype-raw, authored HTML stays literal text.
const htmlFreeRehypePlugins = [resolveCakeLinks, ...Object.values(safetyPlugins)];
const rehypePlugins = [...(htmlPlugin ? [htmlPlugin] : []), ...htmlFreeRehypePlugins];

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

const OmittedArtifactEmbeds = createContext<readonly string[] | undefined>(undefined);

// Keep the paragraph mounted when a token arrives. Replacing the pointer-down
// target cancels native selection before the first drag movement.
function MarkdownParagraph({
  node,
  children,
  ...paragraphProps
}: ComponentProps<"p"> & ExtraProps) {
  const linkActions = useContext(MarkdownLinkContext);
  const omitArtifactEmbeds = useContext(OmittedArtifactEmbeds);
  // Only a standalone artifact image is a block embed. Prose links and
  // images mixed with text retain their ordinary inline link behavior.
  const image = node?.children.length === 1 ? node.children[0] : undefined;
  if (image?.type === "element" && image.tagName === "img" && linkActions?.renderArtifactEmbed) {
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
      const link = parseCakeLink(href);
      if (link) {
        if (linkActions) openCakeLink(link, linkActions);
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
      p: MarkdownParagraph,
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
            presentation={inline ? "chip" : "prose"}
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
        const link = src ? cakeLinkFromHref(src) : undefined;
        const attachmentReference =
          link?.type === "session" && link.attachmentId
            ? sessionLink(link.sessionId, undefined, link.attachmentId)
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
  }, [inline, linkActions, onOpenSourceLocation, references.models]);
  return (
    <>
      <DiagramContext value={diagramActions}>
        <OmittedArtifactEmbeds value={omitArtifactEmbeds}>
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
            rehypePlugins={omitHtml ? htmlFreeRehypePlugins : rehypePlugins}
            parseMarkdownIntoBlocksFn={parseMarkdownIntoBlocks}
            plugins={plugins}
            skipHtml
          >
            {renderedSource}
          </Streamdown>
        </OmittedArtifactEmbeds>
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
