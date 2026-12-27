import { useEffect } from "react";
import { observer } from "r-state-tree/react";
import type { ChatConfigurationStore } from "../stores/ChatConfigurationStore";
import { Button } from "./ui/button";
import { Markdown } from "@/components/ai-elements/markdown";
import { Message, MessageLabel } from "@/components/ai-elements/message";
import type { UiPart } from "../../contracts/conversations/session-contract";
import type { SourceLocation } from "../../contracts/editor/source-location";

export const CompactionMessage = observer(function CompactionMessage({
  configuration,
  part,
  plainText,
  onOpenSourceLocation,
}: {
  configuration?: ChatConfigurationStore;
  part: Extract<UiPart, { kind: "compaction" }>;
  plainText?: boolean;
  onOpenSourceLocation?(location: SourceLocation): void;
}) {
  const discover = configuration?.canHandoff && !configuration.catalog.integrations.loaded;
  useEffect(() => {
    if (discover) void configuration?.catalog.integrations.ensureLoaded();
  }, [configuration, discover]);
  return (
    <Message className="mx-auto w-full max-w-2xl">
      <MessageLabel>Cake</MessageLabel>
      <details className="overflow-hidden rounded-xl border border-accent/25 bg-card/85 marker:text-accent">
        <summary className="flex cursor-pointer items-baseline gap-2.5 px-3.5 py-3">
          <strong className="text-xs font-semibold">Context compacted</strong>
          <span className="text-xs text-muted-foreground">
            {part.tokensBefore.toLocaleString()} tokens summarized
          </span>
        </summary>
        <div className="max-h-[28rem] overflow-y-auto border-t border-border/70 p-3.5 pt-0">
          {plainText ? (
            <div className="whitespace-pre-wrap break-words">{part.summary}</div>
          ) : (
            <Markdown onOpenSourceLocation={onOpenSourceLocation}>{part.summary}</Markdown>
          )}
        </div>
      </details>
      {configuration?.offersHandoff && (
        <Button
          size="sm"
          variant="ghost"
          className="self-start text-xs text-accent"
          onClick={() => configuration.chooseHandoff()}
        >
          Hand off to another integration…
        </Button>
      )}
    </Message>
  );
});
