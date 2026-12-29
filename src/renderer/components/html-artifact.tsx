import { cn } from "@/lib/utils";
import type { CakeArtifactV1 } from "../../contracts/artifacts/artifact-contract";
import { staticHtmlDocument } from "../../utils/static-html-document";

export function HtmlArtifact({
  artifact,
  fill = false,
  frameless = false,
}: {
  artifact: Extract<CakeArtifactV1, { kind: "html" }>;
  fill?: boolean;
  frameless?: boolean;
}) {
  return (
    <iframe
      // Fullscreen owns the viewport; the document inside owns content scrolling.
      className={cn(
        "w-full bg-background",
        !frameless && "rounded-lg border border-border",
        fill && "h-full min-h-0",
      )}
      style={fill ? undefined : { height: artifact.payload.height ?? 240 }}
      title={artifact.title ?? artifact.id}
      sandbox=""
      referrerPolicy="no-referrer"
      srcDoc={staticHtmlDocument(artifact.payload.html)}
    />
  );
}
