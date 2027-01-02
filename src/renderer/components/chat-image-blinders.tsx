import { useLayoutEffect, useRef, useState, type ComponentPropsWithoutRef } from "react";
import { observer, useOptionalStore } from "r-state-tree/react";
import { sampleImageBrightness, type ImageBrightness } from "../lib/image-brightness";
import { cn } from "../lib/utils";
import { RootStore } from "../stores/RootStore";
import { IconButton } from "./ui/icon-button";
import { LiftVeilIcon } from "./ui/icons";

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
    showControl: enabled && !removed && (brightness === "bright" || brightness === "unknown"),
    reveal: () => setRemoved(true),
  };
}

export function ImageBlindersButton({
  blinders,
  className,
  focusAfterReveal = blinders.imageRef,
}: {
  blinders: ReturnType<typeof useImageBlinders>;
  className?: string;
  focusAfterReveal?: { readonly current: HTMLElement | null };
}) {
  if (!blinders.showControl) return null;
  return (
    <IconButton
      ariaLabel="Remove blinders"
      className={cn(
        "absolute top-[min(0.5rem,10%)] right-[min(0.5rem,10%)] hidden size-8 bg-popover text-popover-foreground shadow-xs ring-1 ring-border/75 hover:bg-muted focus-visible:outline-ring dark:grid [@media(any-pointer:coarse)]:size-11",
        className,
      )}
      onClick={(event) => {
        event.preventDefault(); // Markdown may link the image.
        event.stopPropagation();
        if (event.detail === 0) focusAfterReveal.current?.focus({ preventScroll: true });
        blinders.reveal();
      }}
    >
      <LiftVeilIcon />
    </IconButton>
  );
}

/** For native chat images without their own preview trigger. */
type ChatImageProps = Omit<ComponentPropsWithoutRef<"img">, "title"> & { frameClassName?: string };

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
    <span className={cn("relative inline-block max-w-full", frameClassName)}>
      <img
        tabIndex={-1}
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
      <ImageBlindersButton blinders={blinders} />
    </span>
  );
});
