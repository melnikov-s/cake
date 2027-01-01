import { useEffect, useMemo } from "react";
import { Markdown } from "@/components/ai-elements/markdown";
import { ChatImage } from "./chat-image-blinders";
import { FileCard, formatBytes } from "./file-card";
import { MediaPlayer } from "./media-player";
import { Button } from "@/components/ui/button";
import type { CakeArtifactV1 } from "../../contracts/artifacts/artifact-contract";

export function FileArtifact({
  artifact,
}: {
  artifact: Extract<CakeArtifactV1, { kind: "file" }>;
}) {
  const { name, mimeType, data, byteSize } = artifact.payload;
  const bytes = useMemo(() => decodeBase64(data), [data]);
  const url = useMemo(
    () => URL.createObjectURL(new Blob([bytes], { type: mimeType })),
    [bytes, mimeType],
  );
  useEffect(() => () => URL.revokeObjectURL(url), [url]);

  const download = () => {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
  };

  if (mimeType === "text/markdown") return <Markdown>{new TextDecoder().decode(bytes)}</Markdown>;
  if (mimeType.startsWith("text/") || isTextualApplication(mimeType))
    return (
      <pre className="overflow-auto rounded-lg border border-border/75 bg-card/50 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">
        {new TextDecoder().decode(bytes)}
      </pre>
    );
  if (mimeType.startsWith("image/"))
    return (
      <ChatImage
        className="max-h-full max-w-full rounded-lg border border-border/65 object-contain"
        src={url}
        alt={artifact.title ?? name}
      />
    );
  if (mimeType.startsWith("audio/") || mimeType.startsWith("video/"))
    return (
      <MediaPlayer
        mediaType={mimeType.startsWith("audio/") ? "audio" : "video"}
        src={url}
        title={artifact.title ?? name}
      />
    );
  if (mimeType === "application/pdf")
    return (
      <iframe
        className="min-h-96 w-full rounded-lg border border-border/65 bg-background"
        src={url}
        title={artifact.title ?? name}
        sandbox=""
      />
    );

  return (
    <FileCard name={name} detail={`${mimeType}, ${formatBytes(byteSize)}`}>
      <Button variant="outline" size="sm" onClick={download}>
        Download file
      </Button>
    </FileCard>
  );
}

function decodeBase64(data: string) {
  const binary = atob(data);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function isTextualApplication(mimeType: string) {
  return [
    "application/json",
    "application/xml",
    "application/yaml",
    "application/javascript",
  ].includes(mimeType);
}
