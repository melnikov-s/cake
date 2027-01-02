import { createContext, useContext, useEffect, useMemo, type ComponentProps } from "react";
import { observer } from "r-state-tree/react";
import { defaultRemarkPlugins, Streamdown, type Components, type ExtraProps } from "streamdown";
import type { WidgetMessage } from "../../contracts/widgets/widget-message";
import { pictureKey } from "../lib/conversation-files";
import {
  footnotePathPrefix,
  picturePathPrefix,
  widgetMessageMarkdown,
  type WidgetMessageMarkdownOptions,
} from "../lib/widget-message-markdown";
import type { TranscriptAttachmentImagesStore } from "../stores/TranscriptAttachmentImagesStore";
import {
  configuredPlugins,
  htmlFreeRehypePlugins,
  markdownClassName,
  MarkdownLink,
  MarkdownPre,
  useMarkdownLinkActions,
} from "./ai-elements/markdown";
import { ImagePreview } from "./image-preview";
import { Button } from "./ui/button";
import { DisclosureTrigger } from "./ui/disclosure-trigger";
import { ArtifactIcon } from "./ui/icons";
import { LoadingSpinner } from "./ui/loading-state";
import { MarkdownTable } from "./ui/markdown-table";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { WidgetMessageSource } from "./widget-message-source";

interface WidgetMessageContextValue {
  readonly text: string;
  readonly message: WidgetMessage;
  readonly images?: TranscriptAttachmentImagesStore;
  /** Inside a pop-up, where nothing opens another one. */
  readonly inPopover?: boolean;
}
const WidgetMessageContext = createContext<WidgetMessageContextValue | undefined>(undefined);

/** A picture that the message brought, read from the conversation that stored it. */
const WidgetMessagePicture = observer(function WidgetMessagePicture({
  name,
  alt = name,
  thumbnail = false,
}: {
  name: string;
  alt?: string;
  thumbnail?: boolean;
}) {
  const { message, images, inPopover } = useContext(WidgetMessageContext)!;
  const id = message.pictures.find((picture) => picture.name === name)?.reference.id;
  const { sessionId } = message;
  useEffect(() => {
    if (id) return images?.retain(id, sessionId);
  }, [id, images, sessionId]);
  const image = id ? images?.image(id) : undefined;
  if (image?.status === "ready")
    return inPopover ? (
      <img
        src={image.src}
        alt={alt}
        className="mx-auto mb-1.5 block h-auto max-w-full rounded-md"
      />
    ) : (
      <ImagePreview
        src={image.src}
        alt={alt}
        presentation={thumbnail ? "attachment" : "image"}
        file={id && pictureKey(id)}
        imageClassName={thumbnail ? undefined : "max-h-96 max-w-full object-contain"}
      />
    );
  return images && image?.status !== "unavailable" ? (
    <LoadingSpinner label={`Loading ${alt}`} />
  ) : (
    <span className="text-xs text-muted-foreground">Picture not available: {alt}</span>
  );
});

/** The widget's own number, which opens what the widget wrote about it. */
function Footnote({ id, children }: { id: string; children: ComponentProps<"a">["children"] }) {
  const message = useContext(WidgetMessageContext)!;
  const context = useMemo(() => ({ ...message, inPopover: true }), [message]);
  const number =
    "mx-0.5 inline-flex h-[1.2em] min-w-[1.2em] items-center justify-center rounded-full border border-accent px-[0.25em] align-[0.04em] text-xs font-semibold leading-none text-accent tabular-nums";
  // A waiting message is itself in a pop-up, which a second one would close.
  if (message.inPopover) return <span className={number}>{children}</span>;
  return (
    <Popover>
      <PopoverTrigger
        variant="ghost"
        size="inline"
        aria-label={`Footnote ${String(children)}`}
        className={`${number} relative cursor-pointer hover:bg-accent/15 hover:text-accent aria-expanded:bg-accent aria-expanded:text-accent-foreground touch:after:absolute touch:after:-inset-2.5 touch:after:content-['']`}
      >
        {children}
      </PopoverTrigger>
      <PopoverContent
        side="bottom"
        align="center"
        aria-label={`Footnote ${String(children)}`}
        initialFocusSelector="[data-slot=footnote-content]"
        className="max-h-[min(30rem,70dvh)] w-max max-w-[min(26rem,calc(100vw-1rem))] p-3 text-sm leading-relaxed"
      >
        <div tabIndex={-1} data-slot="footnote-content" className="outline-none [&_p]:m-0">
          <WidgetMessageContext value={context}>
            <WidgetMarkdown footnote={id} />
          </WidgetMessageContext>
        </div>
      </PopoverContent>
    </Popover>
  );
}

const components: Components = {
  // Not Cake's usual renderer: that one loads remote pictures and shows other artifacts.
  img({ src, alt }: ComponentProps<"img"> & ExtraProps) {
    return src?.startsWith(picturePathPrefix) ? (
      <WidgetMessagePicture name={src.slice(picturePathPrefix.length)} alt={alt || undefined} />
    ) : null;
  },
  a({ node: _node, ...props }) {
    return props.href?.startsWith(footnotePathPrefix) ? (
      <Footnote id={decodeURIComponent(props.href.slice(footnotePathPrefix.length))}>
        {props.children}
      </Footnote>
    ) : (
      <MarkdownLink {...props} showIcon presentation="prose" />
    );
  },
  pre: MarkdownPre,
  table: ({ node: _node, ...props }) => <MarkdownTable {...props} />,
};

/** The message, or one of its footnotes, as Cake shows a widget's Markdown. */
function WidgetMarkdown({ footnote }: { footnote?: string }) {
  const { text, message } = useContext(WidgetMessageContext)!;
  const remarkPlugins = useMemo(() => {
    const options: WidgetMessageMarkdownOptions = {
      pictures: message.pictures.map(({ name }) => name),
      ...(footnote === undefined ? null : { footnote }),
    };
    return [
      ...Object.values(defaultRemarkPlugins),
      [widgetMessageMarkdown, options] satisfies [typeof widgetMessageMarkdown, unknown],
    ];
  }, [footnote, message]);
  return (
    <Streamdown
      mode="static"
      className={markdownClassName}
      components={components}
      plugins={configuredPlugins}
      remarkPlugins={remarkPlugins}
      rehypePlugins={htmlFreeRehypePlugins}
      skipHtml
    >
      {text}
    </Streamdown>
  );
}

/**
 * A message that the user sent from a widget. The widget wrote its text; the title and the way to
 * the exact source are Cake's.
 */
export function WidgetMessageBody({
  text,
  message,
  images,
  source,
  inPopover = false,
}: {
  text: string;
  message: WidgetMessage;
  images?: TranscriptAttachmentImagesStore;
  source: { open: boolean; onToggle(): void };
  inPopover?: boolean;
}) {
  const openArtifact = useMarkdownLinkActions()?.openArtifact;
  const context = useMemo(
    () => ({ text, message, images, inPopover }),
    [text, message, images, inPopover],
  );
  const title = message.widget.title?.trim() || message.widget.lineageId;
  const attached = message.pictures.filter((picture) => !picture.userOnly);
  const heading = (
    <>
      <span className="mt-0.5 shrink-0">
        <ArtifactIcon size={14} />
      </span>
      <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
    </>
  );
  const headingClassName =
    "flex w-fit max-w-full items-start gap-1.5 text-left text-sm font-semibold leading-snug text-muted-foreground";
  return (
    <WidgetMessageContext value={context}>
      <div data-slot="widget-message" className="flex min-w-0 flex-col gap-2 whitespace-normal">
        {openArtifact ? (
          <Button
            variant="ghost"
            size="inline"
            className={`${headingClassName} justify-start hover:bg-transparent hover:underline touch:min-h-8 touch:items-center`}
            aria-label={`Open ${title}`}
            onClick={() => openArtifact(`cake://artifact/${message.widget.lineageId}`)}
          >
            {heading}
          </Button>
        ) : (
          <div className={headingClassName}>{heading}</div>
        )}
        <WidgetMarkdown />
        {!inPopover && attached.length > 0 && (
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Pictures">
            {attached.map(({ name }) => (
              <WidgetMessagePicture key={name} name={name} thumbnail />
            ))}
          </div>
        )}
        <DisclosureTrigger
          title="Show what the agent received"
          open={source.open}
          chevronPosition="start"
          className="w-fit font-normal text-muted-foreground hover:text-foreground touch:min-h-8 [&_svg]:mt-0.5"
          onClick={source.onToggle}
        />
        {source.open && (
          <div className="flex min-w-0 flex-col gap-2 border-t border-border pt-2">
            <WidgetMessageSource text={text} />
            {attached.length > 0 && (
              <p className="m-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                Attached: {attached.map(({ name }) => name).join(", ")}
              </p>
            )}
          </div>
        )}
      </div>
    </WidgetMessageContext>
  );
}
