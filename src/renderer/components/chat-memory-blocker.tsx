import { observer, useStore } from "r-state-tree/react";
import type { CakeChatMemoryBlocker } from "../../contracts/cake-chats/memory-blocker";
import type { ContextInspectorStore } from "../stores/ContextInspectorStore";
import { RootStore } from "../stores/RootStore";
import { SettingsModelChoiceField } from "./settings-model-choice-field";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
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
  return (
    <Callout
      variant="warning"
      className="pointer-events-auto mb-2"
      aria-label="Chat paused: memory summarization failed"
    >
      <div role="status">
        <p className="font-medium">Chat paused: memory summarization failed</p>
        <p className="break-words">
          {modelFault && blocked.model ? `${blocked.model} · ` : ""}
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
          disabled={busy || !store.canRetryMemory || settings.cakeChat.saving}
          onClick={() => void store.retryMemory()}
        >
          {busy ? "Retrying…" : "Retry"}
        </Button>
      </div>
    </Callout>
  );
});
