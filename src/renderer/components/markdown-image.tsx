import type { ComponentProps, ReactNode } from "react";
import { ImagePreview } from "@/components/image-preview";
import { linkedFileKey } from "@/lib/conversation-files";
import { useLoadedImage, type ImageReader } from "@/lib/use-loaded-image";

type MarkdownImageProps = Omit<ComponentProps<"img">, "src"> & {
  src?: string;
  artifactReference?: string;
  resourcePath?: string;
  caption?: string;
  loadImage?: ImageReader;
  renderArtifactReference?(reference: string, label?: ReactNode): ReactNode;
};

export function MarkdownImage({
  alt = "Image",
  artifactReference,
  loadImage,
  renderArtifactReference,
  src,
  resourcePath,
  caption,
}: MarkdownImageProps) {
  const loaded = useLoadedImage(resourcePath, loadImage);
  const error = loaded?.error;

  if (artifactReference && renderArtifactReference)
    return renderArtifactReference(artifactReference, alt);
  if (error)
    return (
      <span
        role="note"
        className="inline-flex max-w-full flex-col gap-0.5 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
      >
        <span className="font-medium text-foreground">Image not available: {alt}</span>
        {caption && <span className="font-mono break-all">{caption}</span>}
        {/* Misses name each absolute path tried, one per line. */}
        <span className="whitespace-pre-line break-all">{error}</span>
      </span>
    );
  const displaySrc = resourcePath ? loaded?.src : src;
  if (!displaySrc)
    return (
      <span className="inline-flex rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
        Loading image…
      </span>
    );
  return (
    <ImagePreview
      src={displaySrc}
      alt={alt}
      caption={caption}
      file={linkedFileKey(resourcePath ?? displaySrc)}
    />
  );
}
