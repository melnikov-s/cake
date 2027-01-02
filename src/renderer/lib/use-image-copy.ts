import { useState } from "react";
import { useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import { imageClipboardData } from "./image-clipboard";

/** Clipboard feedback is local to the preview, never persisted with the attachment. */
export function useImageCopy(src: string | undefined) {
  const root = useStore(RootStore);
  const [failure, setFailure] = useState<{ src: string; message: string }>();
  const copy = async () => {
    setFailure(undefined);
    if (!src) return;
    try {
      await root.copyImage(await imageClipboardData(src));
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setFailure({ src, message: `Could not copy image: ${message}` });
      throw cause;
    }
  };
  return { copy, error: failure?.src === src ? failure?.message : undefined };
}
