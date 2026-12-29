import { cn } from "@/lib/utils";
import type { CakeArtifactV1 } from "../../contracts/artifacts/artifact-contract";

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
      srcDoc={isolatedDocument(
        artifact.payload.html,
        "img-src data:; media-src data:; style-src 'unsafe-inline'",
      )}
    />
  );
}

function isolatedDocument(body: string, policy: string) {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; ${policy}; form-action 'none'; base-uri 'none'"><style>html{color-scheme:light dark;font:14px system-ui}body{margin:12px;overflow:auto}svg,img,video{max-width:100%;height:auto}</style></head><body>${body}</body></html>`;
}
