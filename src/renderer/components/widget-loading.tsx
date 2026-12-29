import { ProgressBar } from "@/components/ui/progress-bar";

/** Covers a widget's frame until it shows something. A large widget takes a while to download. */
export function WidgetLoading({ title, downloaded }: { title: string; downloaded?: number }) {
  return (
    <div
      role="status"
      aria-label={`Loading ${title}`}
      className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background text-xs text-muted-foreground motion-safe:animate-fade-in"
    >
      <span>{downloaded === 1 ? "Starting widget…" : "Loading widget…"}</span>
      {downloaded !== undefined && downloaded < 1 && (
        <div className="w-48">
          <ProgressBar value={downloaded} label={`Download of ${title}`} />
        </div>
      )}
    </div>
  );
}
