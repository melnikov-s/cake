import { useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef } from "react";
import { observer, useOptionalStore } from "r-state-tree/react";
import { sampleImageBrightness, type ImageBrightness } from "../lib/image-brightness";
import { cn } from "../lib/utils";
import { RootStore } from "../stores/RootStore";
import { Button } from "./ui/button";

/** Call from an observer keyed to one image source. Reveal can be shared with its preview. */
export function useImageBlinders() {
  const appearance = useOptionalStore(RootStore)?.settingsStore.appearance;
  const enabled = appearance?.blindersEnabled ?? false;
  const classify = appearance?.shadeChatImages ?? false;
  const [brightness, setBrightness] = useState<ImageBrightness>();
  const [revealed, setRevealed] = useState(false);
  const image = useRef<HTMLImageElement>(null);

  useLayoutEffect(() => {
    // An image can already be complete when entering dark mode or enabling the setting.
    if (classify && !brightness && image.current?.complete)
      setBrightness(sampleImageBrightness(image.current));
  }, [classify, brightness]);

  return {
    className:
      enabled &&
      !revealed &&
      (!brightness ? "dark:opacity-0" : brightness !== "dark" ? "dark:brightness-[0.25]" : ""),
    imageRef: image,
    onLoad(node: HTMLImageElement) {
      if (classify && !brightness) setBrightness(sampleImageBrightness(node));
    },
    onError() {
      setBrightness("dark");
    },
    showControl: enabled && (brightness === "bright" || brightness === "unknown"),
    revealed,
    toggle: () => setRevealed((value) => !value),
  };
}

export function ImageRevealButton({
  blinders,
  alt,
  className,
}: {
  blinders: ReturnType<typeof useImageBlinders>;
  alt: string;
  className?: string;
}) {
  if (!blinders.showControl) return null;
  const label = blinders.revealed ? "Shade image" : "Reveal image";
  return (
    <Button
      size="sm"
      variant="outline"
      className={cn("hidden dark:inline-flex", className)}
      aria-label={alt ? `${label}: ${alt}` : label}
      onClick={(event) => {
        event.preventDefault(); // Markdown may link the image.
        event.stopPropagation();
        blinders.toggle();
      }}
    >
      {label}
    </Button>
  );
}

/** For native chat images without their own preview trigger. */
type ChatImageProps = ComponentPropsWithoutRef<"img"> & { revealClassName?: string };

export function ChatImage(props: ChatImageProps) {
  return <ChatImageSource key={props.src} {...props} />;
}

const ChatImageSource = observer(function ChatImageSource({
  className,
  revealClassName,
  onLoad,
  onError,
  ...props
}: ChatImageProps) {
  const blinders = useImageBlinders();
  return (
    <>
      <img
        {...props}
        ref={blinders.imageRef}
        className={cn(className, blinders.className)}
        onLoad={(event) => {
          blinders.onLoad(event.currentTarget);
          onLoad?.(event);
        }}
        onError={(event) => {
          blinders.onError();
          onError?.(event);
        }}
      />
      <ImageRevealButton blinders={blinders} alt={props.alt ?? ""} className={revealClassName} />
    </>
  );
});
