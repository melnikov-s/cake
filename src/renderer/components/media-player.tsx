/** Sound or video from a file, with the browser's own controls. */
export function MediaPlayer({
  mediaType,
  src,
  title,
  onError,
}: {
  mediaType: "audio" | "video";
  src: string;
  title: string;
  onError?(): void;
}) {
  if (mediaType === "audio")
    return (
      <audio
        className="w-full"
        src={src}
        aria-label={title}
        data-tooltip={title}
        onError={onError}
        controls
      />
    );
  return (
    <video
      className="max-h-full w-full rounded-lg border border-border/65"
      src={src}
      aria-label={title}
      data-tooltip={title}
      onError={onError}
      // Without it, an iPhone plays every video full screen.
      playsInline
      controls
    />
  );
}
