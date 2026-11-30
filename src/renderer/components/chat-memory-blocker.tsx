import { useEffect, useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import type { CakeChatMemoryBlocker } from "../../contracts/cake-chats/memory-blocker";
import type { ContextInspectorStore } from "../stores/ContextInspectorStore";
import { RootStore } from "../stores/RootStore";
import { SettingsModelChoiceField } from "./settings-model-choice-field";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { formatVisibleElapsed } from "./ui/loading-state";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";

const failureText = {
  configuration: "Choose an available summarization model.",
  "invalid-request":
    "Cake built an invalid summarization request. This is a Cake bug, not a problem with the model. Retry, or report it if it keeps happening.",
  authentication: "Sign in to the model’s provider or choose another model.",
  transient: "The provider did not respond after a retry. Try again or choose another model.",
  "empty-summary": "The model returned an empty summary. Try again or choose another model.",
  "tool-output":
    "The model returned a tool call instead of a summary. Choose another model or retry.",
  "output-limit": "The model reached its output limit. Choose another model or retry.",
  "completion-failed": "The model could not produce a summary. Try again or choose another model.",
} satisfies Record<CakeChatMemoryBlocker["reason"], string>;

/** "fireworks/accounts/fireworks/models/deepseek-v4" → "deepseek-v4"; callers keep the full ID. */
function memoryModelDisplayName(model: string) {
  return model.split(/[/:]/).findLast(Boolean) ?? model;
}

function RetryingLabel() {
  const [startedAt] = useState(() => Date.now());
  const [now, setNow] = useState(startedAt);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);
  const elapsed = formatVisibleElapsed(now - startedAt);
  return (
    <>
      <span
        className="size-3 rounded-full border border-muted-foreground/35 border-t-foreground motion-safe:animate-spin"
        aria-hidden="true"
      />
      Retrying…
      {elapsed && <span className="tabular-nums">{elapsed}</span>}
    </>
  );
}

export const ChatMemoryBlocker = observer(function ChatMemoryBlocker({
  store,
}: {
  store: ContextInspectorStore;
}) {
  const settings = useStore(RootStore).settingsStore;
  const blocked = store.memoryBlocker;
  if (!blocked) return null;
  const busy = store.retryingMemory || Boolean(store.status?.activity);
  // Cake's own bug: naming the model or offering model settings would misdirect the user.
  const modelFault = blocked.reason !== "invalid-request";
  const retryDisabled = busy || !store.canRetryMemory || settings.cakeChat.saving;
  return (
    <Callout
      variant="warning"
      // The composer dock overlays the transcript, which scrolls beneath it: stay opaque.
      className="pointer-events-auto mb-2 bg-[color-mix(in_oklab,var(--warning)_15%,var(--composer))]"
      aria-label="Chat paused: memory summarization failed"
    >
      <div role="status">
        <p className="font-medium">Chat paused: memory summarization failed</p>
        <p className="break-words">
          {modelFault && blocked.model && (
            <>
              <span
                className="inline-block max-w-full truncate align-bottom font-medium"
                title={blocked.model}
              >
                {memoryModelDisplayName(blocked.model)}
              </span>
              {" · "}
            </>
          )}
          {failureText[blocked.reason]}
        </p>
      </div>
      {store.memoryRetryError && <p role="alert">{store.memoryRetryError}</p>}
      <div className="flex flex-wrap gap-2">
        {modelFault && (
          <Popover>
            <PopoverTrigger variant="outline" size="sm">
              Model settings
            </PopoverTrigger>
            <PopoverContent
              side="top"
              align="start"
              className="w-[min(32rem,calc(100vw-2rem))]"
              aria-label="Summarization model settings"
            >
              <SettingsModelChoiceField
                settings={settings}
                setting="summarizationModel"
                label="Summarization model"
                description="Used to preserve chat history when context is compacted."
              />
              {settings.cakeChat.error && (
                <p className="px-3.5 text-xs text-destructive" role="alert">
                  {settings.cakeChat.error}
                </p>
              )}
            </PopoverContent>
          </Popover>
        )}
        <Button
          size="sm"
          // A faded primary fill is unreadable on the warning tint; disabled uses the outline.
          variant={retryDisabled ? "outline" : "default"}
          className={busy ? "gap-1.5 text-muted-foreground disabled:opacity-100" : undefined}
          disabled={retryDisabled}
          onClick={() => void store.retryMemory()}
        >
          {busy ? <RetryingLabel /> : "Retry"}
        </Button>
      </div>
    </Callout>
  );
});
