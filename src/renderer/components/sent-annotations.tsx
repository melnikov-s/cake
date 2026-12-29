import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Annotation, UiPart } from "../../contracts/conversations/session-contract";

type AnnotationPart = Extract<UiPart, { kind: "annotation" }>;

const graphemes = new Intl.Segmenter();
const previewCharacters = 320;
const previewLines = 6;

// Bound prose and selections with many short lines, without measuring layout or
// cutting a character in half. Only the preview is shortened, never the payload.
function excerptPreview(text: string): string | undefined {
  let characters = 0;
  let lines = 1;
  for (const { segment, index } of graphemes.segment(text)) {
    if (characters++ === previewCharacters || (/\r|\n/.test(segment) && ++lines > previewLines))
      return text.slice(0, index).trimEnd();
  }
}

export function SentAnnotation({
  annotation,
}: {
  annotation: Pick<Annotation, "selectedText" | "comment">;
}) {
  const excerptId = useId();
  const [expanded, setExpanded] = useState(false);
  const preview = excerptPreview(annotation.selectedText);
  return (
    <li className="min-w-0">
      <blockquote
        id={excerptId}
        className="whitespace-pre-wrap border-l-2 border-border pl-3 text-sm leading-relaxed text-muted-foreground"
      >
        {preview === undefined || expanded ? annotation.selectedText : `${preview}…`}
      </blockquote>
      {preview !== undefined && (
        <Button
          variant="ghost"
          size="sm"
          className="mt-0.5 underline underline-offset-2"
          aria-expanded={expanded}
          aria-controls={excerptId}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Show less" : "Show more"}
        </Button>
      )}
      {annotation.comment?.trim() && (
        <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed">{annotation.comment}</p>
      )}
    </li>
  );
}

export function SentAnnotations({
  parts,
  className,
}: {
  parts: readonly AnnotationPart[];
  className?: string;
}) {
  const labelId = useId();
  if (!parts.length) return null;
  // A saved part and a late live part can have different part IDs for the
  // same annotation. Only coalesce within this turn, never by quote or comment.
  const seen = new Set<string>();
  const groups = parts.map((part) => ({
    part,
    annotations: part.annotations.filter(({ id }) => {
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    }),
  }));
  return (
    <section
      data-slot="sent-annotations"
      aria-labelledby={labelId}
      className={cn(
        "grid min-w-0 gap-3 rounded-[14px] border border-hairline bg-user-message px-4 py-3 text-user-message-foreground [overflow-wrap:anywhere]",
        className,
      )}
    >
      <div id={labelId} className="text-xs font-semibold text-muted-foreground">
        Annotations
      </div>
      {groups.map(
        ({ part, annotations }) =>
          annotations.length > 0 && (
            <ul
              key={part.id}
              data-part-id={part.id}
              data-pending-incoming={part.pendingIncoming || undefined}
              aria-label={part.pendingIncoming ? "Pending incoming update" : undefined}
              className={cn("grid min-w-0 gap-3", part.pendingIncoming && "opacity-50")}
            >
              {annotations.map((annotation) => (
                <SentAnnotation key={annotation.id} annotation={annotation} />
              ))}
            </ul>
          ),
      )}
    </section>
  );
}
