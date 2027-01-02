import type { ReactNode, Ref } from "react";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { IconButton } from "./icon-button";
import { CloseIcon } from "./icons";
import { PopoverTrigger } from "./popover";

/** One fixed-size composer surface with image thumbnails or file labels. */
export function AttachmentTile({
  name,
  displayName = name,
  imageSrc,
  image,
  imageActions,
  previewRef,
  caption,
  onRemove,
  onClick,
  popover = false,
  ariaLabel,
}: {
  name: string;
  displayName?: string;
  imageSrc?: string;
  /** Custom thumbnail and separate actions, so an image action never nests inside a preview button. */
  image?: ReactNode;
  imageActions?: ReactNode;
  previewRef?: Ref<HTMLButtonElement>;
  /** One muted line under a text label, e.g. where the attachment came from. */
  caption?: ReactNode;
  onRemove?(): void;
  onClick?(): void;
  popover?: boolean;
  ariaLabel?: string;
}) {
  const isImage = Boolean(image || imageSrc);
  const bodyClassName = cn(
    "flex h-full w-full items-center justify-center rounded-[8px] font-mono text-xs font-normal leading-4 text-foreground",
    isImage ? "overflow-hidden p-0" : caption ? "flex-col gap-0.5 px-3 py-2" : "px-3 py-2",
  );
  const content =
    image ??
    (imageSrc ? (
      <img
        src={imageSrc}
        alt={name}
        data-tooltip={name}
        draggable={false}
        className="h-full w-full rounded-[7px] object-cover"
      />
    ) : (
      <>
        <span
          className="min-w-0 line-clamp-2 whitespace-pre-line text-center [overflow-wrap:anywhere]"
          data-slot="attachment-label"
          data-tooltip={name}
        >
          {displayName}
        </span>
        {caption && (
          <span
            className="flex max-w-full min-w-0 items-center gap-1 font-sans text-muted-foreground"
            data-slot="attachment-caption"
          >
            {caption}
          </span>
        )}
      </>
    ));
  return (
    <div
      className={cn(
        "relative shrink-0 rounded-[8px] border border-hairline transition-colors",
        isImage ? "h-12 w-[4.5rem] bg-chassis/70" : "h-14 w-44 bg-card/60",
      )}
      data-slot="attachment-tile"
    >
      {popover ? (
        <PopoverTrigger variant="ghost" className={bodyClassName} aria-label={ariaLabel}>
          {content}
        </PopoverTrigger>
      ) : onClick ? (
        <Button
          ref={previewRef}
          variant="ghost"
          className={bodyClassName}
          aria-label={ariaLabel}
          onClick={onClick}
        >
          {content}
        </Button>
      ) : (
        <div className={bodyClassName}>{content}</div>
      )}
      {imageActions}
      {onRemove && (
        <IconButton
          iconSize="inline"
          className={cn(
            "absolute",
            isImage
              ? "-right-1.5 -top-1.5 size-[18px] rounded-full bg-foreground text-background shadow-sm hover:scale-105 hover:bg-foreground hover:text-background"
              : "right-1 top-1 size-5 rounded-md",
          )}
          tooltip={`Remove ${name}`}
          onClick={onRemove}
        >
          <CloseIcon size={isImage ? 10 : 12} />
        </IconButton>
      )}
    </div>
  );
}
