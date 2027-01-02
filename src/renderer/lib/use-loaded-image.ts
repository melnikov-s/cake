import { useEffect, useState } from "react";

export type ImageReader = (
  path: string,
  signal: AbortSignal,
) => Promise<{ readonly data: string; readonly mimeType: string }>;

/** Reads an image that a message names by its path or attachment link. */
export function useLoadedImage(path: string | undefined, read: ImageReader | undefined) {
  const [loaded, setLoaded] = useState<{ path: string; src?: string; error?: string }>();

  useEffect(() => {
    setLoaded(undefined);
    if (!path) return;
    if (!read) {
      setLoaded({ path, error: "No image source is available" });
      return;
    }
    const controller = new AbortController();
    void read(path, controller.signal).then(
      ({ data, mimeType }) => {
        if (!controller.signal.aborted) setLoaded({ path, src: `data:${mimeType};base64,${data}` });
      },
      (cause) => {
        if (!controller.signal.aborted)
          setLoaded({ path, error: cause instanceof Error ? cause.message : String(cause) });
      },
    );
    return () => controller.abort();
  }, [read, path]);

  return loaded?.path === path ? loaded : undefined;
}
