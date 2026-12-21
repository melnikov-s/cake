import { useEffect, useState } from "react";
import { observer, useStore } from "r-state-tree/react";
import {
  MEMORY_SUMMARY_ATTEMPTS,
  messageTooLargeMessage,
  systemTooLargeMessage,
  type CakeChatMemoryBlocker,
  type CakeChatMemoryPause,
} from "../../contracts/cake-chats/memory-blocker";
import type { ContextInspectorStore } from "../stores/ContextInspectorStore";
import { RootStore } from "../stores/RootStore";
import { SettingsModelChoiceField } from "./settings-model-choice-field";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { formatVisibleElapsed } from "./ui/loading-state";

const failureText = {
  configuration: "Choose an available summarization model.",
  "invalid-request":
    "Cake built an invalid summarization request. This is a Cake bug, not a problem with the model. Retry, or report it if it keeps happening.",
  authentication: "Sign in to the model’s provider or choose another model.",
  // Only these three reasons are retried before they are reported (see memory-work.ts).
  transient: `The provider did not respond after ${MEMORY_SUMMARY_ATTEMPTS} attempts. Try again or choose another model.`,
  "empty-summary": `The model returned an empty summary ${MEMORY_SUMMARY_ATTEMPTS} times. Try again or choose another model.`,
  "tool-output": `The model returned a tool call instead of a summary ${MEMORY_SUMMARY_ATTEMPTS} times. Try again or choose another model.`,
  "output-limit": "The model reached its output limit. Choose another model or retry.",
  "completion-failed": "The model could not produce a summary. Try again or choose another model.",
} satisfies Record<CakeChatMemoryBlocker["reason"], string>;

/** "fireworks/accounts/fireworks/models/deepseek-v4" → "deepseek-v4"; callers keep the full ID. */
function memoryModelDisplayName(model: string) {
  return model.split(/[/:]/).findLast(Boolean) ?? model;
}

const tokens = (value: number) => value.toLocaleString("en-US");

function BusyLabel({ label }: { label: string }) {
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
      {label}
      {elapsed && <span className="tabular-nums">{elapsed}</span>}
    </>
  );
}

function FailureLine({ failure }: { failure: CakeChatMemoryBlocker }) {
  // Cake's own bug: naming the model would misdirect the user.
  const showModel = failure.reason !== "invalid-request" && failure.model;
  return (
    <p className="break-words">
      {showModel && (
        <>
          <span
            className="inline-block max-w-full truncate align-bottom font-medium"
            title={failure.model}
          >
            {memoryModelDisplayName(failure.model!)}
          </span>
          {" · "}
        </>
      )}
      {failureText[failure.reason]}
    </p>
  );
}

// The composer dock overlays the transcript, which scrolls beneath it: stay opaque.
const dockedSurface = {
  warning: "pointer-events-auto mb-2 bg-[color-mix(in_oklab,var(--warning)_15%,var(--composer))]",
  destructive:
    "pointer-events-auto mb-2 bg-[color-mix(in_oklab,var(--destructive)_15%,var(--composer))]",
};

/** Dead end: neither summaries nor trimming can shrink what remains. No buttons that cannot help. */
function ContextDeadEnd({ pause }: { pause: CakeChatMemoryPause }) {
  const fit = pause.fit!;
  const recovery = fit.recovery;
  const detail =
    recovery.kind === "system-too-large"
      ? systemTooLargeMessage(recovery.systemTokens, fit.limitTokens)
      : recovery.kind === "message-too-large"
        ? messageTooLargeMessage(recovery.messageTokens, fit.limitTokens)
        : "";
  const title =
    recovery.kind === "system-too-large"
      ? "Chat paused: the system prompt is larger than the context limit"
      : "Chat paused: the latest message is larger than the context limit";
  return (
    <Callout variant="error" className={dockedSurface.destructive} aria-label={title}>
      <div role="status">
        <p className="font-medium">{title}</p>
        <p className="break-words">{detail}</p>
      </div>
    </Callout>
  );
}

const pausedTitle = "Chat paused: context is full and memory summaries are failing";

export const ChatProjectTurnRecovery = observer(function ChatProjectTurnRecovery({
  store,
}: {
  store: ContextInspectorStore;
}) {
  const action = store.recoveringProjectTurn;
  return (
    <Callout
      variant="warning"
      className={dockedSurface.warning}
      aria-label="Project Chat turn paused"
    >
      <div role="status">
        <p className="font-medium">Project Chat turn paused</p>
        <p>
          Continue the same turn with topic recall, or stop it. Queued messages stay behind it until
          you choose.
        </p>
      </div>
      {store.projectRecoveryError && <p role="alert">{store.projectRecoveryError}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={action !== undefined}
          onClick={() => void store.resolveProjectRecovery("continue")}
        >
          {action === "continue" ? "Continuing…" : "Reset and continue"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={action !== undefined}
          onClick={() => void store.resolveProjectRecovery("stop")}
        >
          {action === "stop" ? "Stopping…" : "Stop paused turn"}
        </Button>
      </div>
    </Callout>
  );
});

/** Blocks only when the next turn cannot fit. Offers exactly the actions that can make it fit. */
export const ChatMemoryPause = observer(function ChatMemoryPause({
  store,
}: {
  store: ContextInspectorStore;
}) {
  const settings = useStore(RootStore).settingsStore;
  const pause = store.memoryPause;
  if (!pause) return null;
  const fit = pause.fit;
  const recovery = fit?.recovery;
  if (recovery?.kind === "system-too-large" || recovery?.kind === "message-too-large")
    return <ContextDeadEnd pause={pause} />;
  const busy = store.retryingMemory || store.trimmingContext || Boolean(store.status?.activity);
  const modelFault = pause.failure.reason !== "invalid-request";
  const disabled = busy || !store.canRetryMemory || settings.cakeChat.saving;
  const trimLabel =
    recovery?.kind === "prune-drop" ? "Tool prune + drop oldest messages" : "Tool prune";
  return (
    <Callout variant="warning" className={dockedSurface.warning} aria-label={pausedTitle}>
      <div role="status">
        <p className="font-medium">{pausedTitle}</p>
        {fit && (
          <p>
            The next turn needs about {tokens(fit.totalTokens)} tokens; the limit is{" "}
            {tokens(fit.limitTokens)}.
          </p>
        )}
        <FailureLine failure={pause.failure} />
      </div>
      {store.memoryRetryError && <p role="alert">{store.memoryRetryError}</p>}
      {modelFault && (
        <>
          <SettingsModelChoiceField
            settings={settings}
            setting="summarizationModel"
            label="Summarization model"
            description="Used for this retry and for future summaries in every Cake Chat."
            inline
          />
          {settings.cakeChat.error && (
            <p className="text-destructive" role="alert">
              {settings.cakeChat.error}
            </p>
          )}
        </>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          // A faded primary fill is unreadable on the warning tint; disabled uses the outline.
          variant={disabled ? "outline" : "default"}
          className={
            store.retryingMemory ? "gap-1.5 text-muted-foreground disabled:opacity-100" : undefined
          }
          disabled={disabled}
          onClick={() => void store.retryMemory()}
        >
          {store.retryingMemory || (busy && !store.trimmingContext) ? (
            <BusyLabel label="Retrying…" />
          ) : (
            "Retry"
          )}
        </Button>
        {recovery && (
          <Button
            size="sm"
            variant="outline"
            className={
              store.trimmingContext
                ? "gap-1.5 text-muted-foreground disabled:opacity-100"
                : undefined
            }
            disabled={disabled}
            title={
              recovery.kind === "prune"
                ? "Remove tool calls and results from the active context and keep the dialogue. Nothing is deleted."
                : "Remove tool calls and results, then the oldest messages, until the next turn fits. Originals stay in the archive."
            }
            onClick={() => void store.trimContext()}
          >
            {store.trimmingContext ? <BusyLabel label="Trimming…" /> : trimLabel}
          </Button>
        )}
        {recovery && (
          <span className="text-muted-foreground">
            {recovery.kind === "prune"
              ? `Keeps the dialogue: about ${tokens(recovery.afterTokens)} tokens after.`
              : `About ${tokens(recovery.afterTokens)} tokens after. Dropped messages stay in the archive.`}
          </span>
        )}
      </div>
    </Callout>
  );
});

/** Summaries failing with headroom never block: the originals stay in context. */
export const ChatMemoryNotice = observer(function ChatMemoryNotice({
  store,
}: {
  store: ContextInspectorStore;
}) {
  const notice = store.memoryNotice;
  if (!notice) return null;
  return (
    <div
      role="status"
      aria-label="Memory summaries are failing"
      className="pointer-events-auto mb-2 flex min-w-0 items-center gap-2 rounded-md border border-border/60 bg-[color-mix(in_oklab,var(--muted)_65%,var(--composer))] px-3 py-1.5 text-xs text-muted-foreground"
    >
      <span className="min-w-0 flex-1 truncate" title={failureText[notice.reason]}>
        Memory summaries are failing
        {notice.reason !== "invalid-request" && notice.model
          ? ` (${memoryModelDisplayName(notice.model)})`
          : ""}
        . The chat continues with full history.
      </span>
      <Button
        size="sm"
        variant="ghost"
        className="h-6 px-2"
        onClick={() => store.dismissMemoryNotice()}
      >
        Dismiss
      </Button>
    </div>
  );
});
