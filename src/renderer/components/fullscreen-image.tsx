import { useRef, useState } from "react";
import { observer } from "r-state-tree/react";
import { useImageCopy } from "@/lib/use-image-copy";
import { cn } from "@/lib/utils";
import { ImageBlindersButton, useImageBlinders } from "./chat-image-blinders";
import { FullscreenSurface, type FullscreenNavigation } from "./fullscreen-surface";
import { Callout } from "./ui/callout";
import { ContextMenu } from "./ui/context-menu";
import { CopyButton } from "./ui/copy-button";
import { LoadingState } from "./ui/loading-state";

const imageClassName =
  "max-h-[calc(100vh-112px)] max-w-full rounded-lg border border-border/65 bg-card object-contain shadow-xl";

const ImagePixels = observer(function ImagePixels({
  src,
  alt,
  blinders: shared,
  onError,
}: {
  src: string;
  alt: string;
  blinders?: ReturnType<typeof useImageBlinders>;
  onError(): void;
}) {
  const own = useImageBlinders();
  const blinders = shared ?? own;
  const image = useRef<HTMLImageElement>(null);
  return (
    <>
      <img
        ref={shared ? image : own.imageRef}
        src={src}
        alt={alt}
        tabIndex={-1}
        draggable={false}
        className={cn(imageClassName, blinders.className)}
        onLoad={(event) => own.onLoad(event.currentTarget)}
        onError={() => {
          own.onError();
          onError();
        }}
      />
      <ImageBlindersButton blinders={blinders} focusAfterReveal={shared ? image : own.imageRef} />
    </>
  );
});

export interface FullscreenImageSource {
  /** Missing while it loads. */
  readonly src: string | undefined;
  /** Why there is no image to show. */
  readonly problem?: string;
  readonly alt: string;
  readonly caption?: string;
  readonly eyebrow?: string;
  /** Those of the same image in the chat, so that both show the same. */
  readonly blinders?: ReturnType<typeof useImageBlinders>;
  readonly copying?: ReturnType<typeof useImageCopy>;
}

/** One image in full screen. The surface stays when `src` changes to another one. */
export function FullscreenImage({
  src,
  problem,
  alt,
  caption,
  eyebrow = "Image preview",
  blinders,
  copying,
  navigation,
  onClose,
}: FullscreenImageSource & {
  navigation?: FullscreenNavigation;
  onClose(): void;
}) {
  const own = useImageCopy(src);
  const { copy, error } = copying ?? own;
  const [broken, setBroken] = useState<string>();
  const unavailable =
    problem ?? (src && broken === src ? "Cake can't show this image." : undefined);
  const shown = unavailable === undefined ? src : undefined;
  return (
    <FullscreenSurface
      eyebrow={eyebrow}
      mode="canvas"
      title={alt}
      navigation={navigation}
      toolbar={shown && <CopyButton label="image" copy={copy} />}
      onClose={onClose}
    >
      <figure
        className={cn(
          "m-0 flex h-full w-full flex-col items-center justify-center gap-3 bg-muted/35 p-8",
          navigation && "px-14 phone:px-4",
        )}
      >
        {shown ? (
          <ContextMenu
            label="Image actions"
            items={[{ label: "Copy image", onSelect: () => void copy().catch(() => undefined) }]}
            className="relative max-w-full"
          >
            <ImagePixels
              key={shown}
              src={shown}
              alt={alt}
              blinders={blinders}
              onError={() => setBroken(shown)}
            />
          </ContextMenu>
        ) : unavailable === undefined ? (
          <LoadingState label={`Loading ${alt}`} />
        ) : (
          <div role="note" className="max-w-[600px] text-center text-xs text-muted-foreground">
            <p className="font-medium text-foreground">Image not available</p>
            {/* Misses name each absolute path tried, one per line. */}
            <p className="mt-1 whitespace-pre-line break-all">{unavailable}</p>
          </div>
        )}
        {error && <Callout variant="error">{error}</Callout>}
        {caption && (
          <figcaption className="max-w-[600px] text-center text-xs wrap-anywhere text-muted-foreground">
            {caption}
          </figcaption>
        )}
      </figure>
    </FullscreenSurface>
  );
}
