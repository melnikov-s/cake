import { useRef, useState, type ComponentProps } from "react";
import { observer } from "r-state-tree/react";
import { ImageBlindersButton, useImageBlinders } from "./chat-image-blinders";
import { FileViewer } from "./file-viewer";
import { Button } from "@/components/ui/button";
import { AttachmentTile } from "@/components/ui/attachment-tile";
import { cn } from "@/lib/utils";
import { useImageCopy } from "@/lib/use-image-copy";
import { ContextMenu } from "@/components/ui/context-menu";
import { calloutVariants } from "@/components/ui/callout";

type ImagePreviewProps = {
  src: string;
  alt: string;
  caption?: string;
  className?: string;
  imageClassName?: string;
  presentation?: "image" | "attachment";
  /** Which of its message's files it is, so that full screen leads to the other images of the chat. */
  file?: string;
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
  file,
  onRemove,
}: ImagePreviewProps) {
  const [open, setOpen] = useState(false);
  const blinders = useImageBlinders();
  const previewButton = useRef<HTMLButtonElement>(null);
  const inlineImage: ComponentProps<"img"> = {
    ref: blinders.imageRef,
    src,
    alt,
    onLoad: (event) => blinders.onLoad(event.currentTarget),
    onError: blinders.onError,
  };
  const copying = useImageCopy(src);
  const { copy, error } = copying;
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
                data-tooltip={alt}
                draggable={false}
                className={cn("h-full w-full rounded-[7px] object-cover", blinders.className)}
              />
            }
            imageActions={
              <ImageBlindersButton
                blinders={blinders}
                focusAfterReveal={previewButton}
                // Leave room for the attachment's dismiss action, including its touch target.
                className={
                  onRemove ? "top-1 right-7 [@media(any-pointer:coarse)]:right-13" : undefined
                }
              />
            }
            previewRef={previewButton}
            ariaLabel={`View ${alt} enlarged`}
            onClick={() => setOpen(true)}
            onRemove={onRemove}
          />
        ) : (
          <>
            <Button
              ref={previewButton}
              variant="ghost"
              className={cn(
                "block h-auto max-w-full cursor-zoom-in overflow-hidden rounded-lg p-0 leading-none hover:bg-transparent",
                className,
              )}
              aria-label={`View ${alt} enlarged`}
              data-tooltip="View enlarged"
              onClick={() => setOpen(true)}
            >
              <img {...inlineImage} className={cn(imageClassName, blinders.className)} />
            </Button>
            <ImageBlindersButton blinders={blinders} focusAfterReveal={previewButton} />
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
      {open && (
        <FileViewer
          file={file}
          type="image"
          image={{ src, alt, caption, blinders, copying }}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
});
