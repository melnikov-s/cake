import { useState, type ComponentProps } from "react";
import { observer } from "r-state-tree/react";
import { ImageRevealButton, useImageBlinders } from "./chat-image-blinders";
import { FullscreenSurface } from "@/components/fullscreen-surface";
import { Button } from "@/components/ui/button";
import { AttachmentTile } from "@/components/ui/attachment-tile";
import { cn } from "@/lib/utils";
import { useImageCopy } from "@/lib/use-image-copy";
import { ContextMenu } from "@/components/ui/context-menu";
import { CopyButton } from "@/components/ui/copy-button";
import { Callout, calloutVariants } from "@/components/ui/callout";

type ImagePreviewProps = {
  src: string;
  alt: string;
  caption?: string;
  className?: string;
  imageClassName?: string;
  presentation?: "image" | "attachment";
  onRemove?(): void;
};

/** Renders an image that opens in Cake's shared fullscreen surface. */
export function ImagePreview(props: ImagePreviewProps) {
  return <ImagePreviewSource key={props.src} {...props} />;
}

const ImagePreviewSource = observer(function ImagePreviewSource({
  src,
  alt,
  caption,
  className,
  imageClassName,
  presentation = "image",
  onRemove,
}: ImagePreviewProps) {
  const [open, setOpen] = useState(false);
  const blinders = useImageBlinders();
  const inlineImage: ComponentProps<"img"> = {
    ref: blinders.imageRef,
    src,
    alt,
    onLoad: (event) => blinders.onLoad(event.currentTarget),
    onError: blinders.onError,
  };
  const { copy, error } = useImageCopy(src);
  const items = [{ label: "Copy image", onSelect: () => void copy().catch(() => undefined) }];

  return (
    <>
      <ContextMenu
        as={presentation === "image" ? "span" : "div"}
        label="Image actions"
        items={items}
        className={cn("relative inline-block max-w-full", className)}
      >
        {presentation === "attachment" ? (
          <AttachmentTile
            name={alt}
            image={
              <img
                {...inlineImage}
                title={alt}
                draggable={false}
                className={cn("h-full w-full rounded-md object-contain", blinders.className)}
              />
            }
            imageActions={
              <ImageRevealButton
                blinders={blinders}
                alt={alt}
                className="absolute bottom-1 left-1"
              />
            }
            ariaLabel={`View ${alt} enlarged`}
            onClick={() => setOpen(true)}
            onRemove={onRemove}
          />
        ) : (
          <>
            <Button
              variant="ghost"
              className={cn(
                "inline-block h-auto max-w-full cursor-zoom-in overflow-hidden rounded-lg p-0 leading-none hover:bg-transparent",
                className,
              )}
              aria-label={`View ${alt} enlarged`}
              title="View enlarged"
              onClick={() => setOpen(true)}
            >
              <img {...inlineImage} className={cn(imageClassName, blinders.className)} />
            </Button>
            <ImageRevealButton blinders={blinders} alt={alt} className="absolute bottom-1 left-1" />
          </>
        )}
      </ContextMenu>
      {error &&
        !open && (
          // Markdown images remain phrasing content even when copying fails.
          <span role="alert" className={calloutVariants({ variant: "error" })}>
            {error}
          </span>
        )}
      {open ? (
        <FullscreenSurface
          eyebrow="Image preview"
          mode="canvas"
          title={alt}
          toolbar={
            <>
              <ImageRevealButton blinders={blinders} alt={alt} />
              <CopyButton label="image" copy={copy} />
            </>
          }
          onClose={() => setOpen(false)}
        >
          <figure className="m-0 flex h-full w-full flex-col items-center justify-center gap-3 bg-muted/35 p-8">
            <ContextMenu label="Image actions" items={items} className="contents">
              <img
                src={src}
                alt={alt}
                draggable={false}
                className={cn(
                  "max-h-[calc(100vh-112px)] max-w-full rounded-lg border border-border/65 bg-card object-contain shadow-xl",
                  blinders.className,
                )}
              />
            </ContextMenu>
            {error && <Callout variant="error">{error}</Callout>}
            {caption ? (
              <figcaption className="max-w-[600px] text-center text-xs text-muted-foreground">
                {caption}
              </figcaption>
            ) : null}
          </figure>
        </FullscreenSurface>
      ) : null}
    </>
  );
});
