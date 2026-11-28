import { useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef } from "react";
import { observer, useOptionalStore } from "r-state-tree/react";
import { sampleImageBrightness, type ImageBrightness } from "../lib/image-brightness";
import { cn } from "../lib/utils";
import { RootStore } from "../stores/RootStore";
import { Button } from "./ui/button";

/** Call from an observer keyed to one image source so inline and fullscreen share its blinders. */
export function useImageBlinders() {
  const appearance = useOptionalStore(RootStore)?.settingsStore.appearance;
  const enabled = appearance?.blindersEnabled ?? false;
  const classify = appearance?.shadeChatImages ?? false;
  const [brightness, setBrightness] = useState<ImageBrightness>();
  const [removed, setRemoved] = useState(false);
  const image = useRef<HTMLImageElement>(null);

  useLayoutEffect(() => {
    // An image can already be complete when entering dark mode or enabling the setting.
    if (classify && !brightness && image.current?.complete)
      setBrightness(sampleImageBrightness(image.current));
  }, [classify, brightness]);

  return {
    className:
      enabled &&
      !removed &&
      (!brightness ? "dark:opacity-0" : brightness !== "dark" ? "dark:brightness-[0.25]" : ""),
    imageRef: image,
    onLoad(node: HTMLImageElement) {
      if (classify && !brightness) setBrightness(sampleImageBrightness(node));
    },
    onError() {
      setBrightness("dark");
    },
    showControl: enabled && (brightness === "bright" || brightness === "unknown"),
    removed,
    toggle: () => setRemoved((value) => !value),
  };
}

export function ImageBlindersButton({
  blinders,
  alt,
}: {
  blinders: ReturnType<typeof useImageBlinders>;
  alt: string;
}) {
  if (!blinders.showControl) return null;
  const label = blinders.removed ? "Restore blinders" : "Remove blinders";
  return (
    <Button
      size="sm"
      variant="outline"
      // With touch (including hybrid devices), keep the action tappable without hover.
      className="absolute right-[min(0.5rem,10%)] bottom-[min(0.5rem,10%)] hidden dark:inline-flex [@media(hover:hover)_and_(not_(any-pointer:coarse))]:pointer-events-none [@media(hover:hover)_and_(not_(any-pointer:coarse))]:opacity-0 group-hover/blinders:pointer-events-auto group-hover/blinders:opacity-100 focus-visible:pointer-events-auto focus-visible:opacity-100"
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
type ChatImageProps = ComponentPropsWithoutRef<"img"> & { frameClassName?: string };

export function ChatImage(props: ChatImageProps) {
  return <ChatImageSource key={props.src} {...props} />;
}

const ChatImageSource = observer(function ChatImageSource({
  className,
  frameClassName,
  onLoad,
  onError,
  ...props
}: ChatImageProps) {
  const blinders = useImageBlinders();
  return (
    <span className={cn("group/blinders relative inline-block max-w-full", frameClassName)}>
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
      <ImageBlindersButton blinders={blinders} alt={props.alt ?? ""} />
    </span>
  );
});
