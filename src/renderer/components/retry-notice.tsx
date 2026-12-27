import { useEffect, useState } from "react";
import { observer } from "r-state-tree/react";
import type { ChatConfigurationStore } from "../stores/ChatConfigurationStore";
import { Button } from "./ui/button";
import { Callout } from "@/components/ui/callout";
import { MarkdownLink } from "./ai-elements/markdown";
import type { UiPart } from "../../contracts/conversations/session-contract";

function retryDuration(milliseconds: number) {
  const seconds = Math.ceil(Math.max(0, milliseconds) / 1_000);
  if (seconds < 60) return `${seconds} second${seconds === 1 ? "" : "s"}`;
  if (seconds < 3_600) return `${Math.ceil(seconds / 60)} minute${seconds <= 60 ? "" : "s"}`;
  return `${Math.ceil(seconds / 3_600)} hour${seconds <= 3_600 ? "" : "s"}`;
}

type Notice = Extract<UiPart, { kind: "notice" }>;

// Native history projects failures as notices, not the provider's original error code.
function blockedByLimit({ title, detail = "", retryAt }: Notice) {
  if (retryAt !== undefined) return false;
  if (title === "Compaction failed") return true;
  if (!["Claude couldn’t reply", "Claude couldn’t finish", "Model request failed"].includes(title))
    return false;
  const contextFull =
    /prompt (?:is )?too long|context_length_exceeded|maximum context length|context (?:window|limit) (?:is full|exceeded|reached)/i;
  const planExhausted =
    /usage_limit_reached|usage limit (?:reached|exceeded)|(?:hit|reached) your (?:[\w -]{1,48} )?limit\b/i;
  return contextFull.test(detail) || planExhausted.test(detail);
}

export const RetryNotice = observer(function RetryNotice({
  part,
  configuration,
}: {
  part: Notice;
  configuration?: ChatConfigurationStore;
}) {
  const handoff = configuration?.canHandoff && blockedByLimit(part) ? configuration : undefined;
  useEffect(() => {
    if (handoff) void handoff.catalog.integrations.ensureLoaded();
  }, [handoff]);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (part.retryAt === undefined) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [part.retryAt]);

  const retryAt = part.retryAt;
  const countdown =
    retryAt === undefined
      ? undefined
      : `Next retry in ${retryDuration(retryAt - now)}, at ${new Date(retryAt).toLocaleTimeString(
          [],
          {
            hour: "numeric",
            minute: "2-digit",
            second: retryAt - now < 60_000 ? "2-digit" : undefined,
          },
        )}. Press Stop to cancel.`;

  return (
    <Callout
      variant={part.tone === "error" ? "error" : part.tone === "warning" ? "warning" : "default"}
      role={part.tone === "error" ? "alert" : "status"}
    >
      <strong className="block text-xs font-semibold">
        {part.stopSource ? (
          <>
            Stopped by{" "}
            <MarkdownLink
              href={part.stopSource.href}
              presentation="text"
              className="inline font-semibold underline [&>span]:inline"
              showIcon={false}
              showSessionPurpose={false}
            >
              <span>{part.stopSource.title}</span>
            </MarkdownLink>
          </>
        ) : (
          part.title
        )}
      </strong>
      {part.detail && <span className="block text-xs text-muted-foreground">{part.detail}</span>}
      {countdown && <span className="block text-xs text-muted-foreground">{countdown}</span>}
      {handoff?.offersHandoff && (
        <Button
          size="sm"
          variant="outline"
          className="justify-self-start"
          onClick={() => handoff.chooseHandoff()}
        >
          Hand off to another integration…
        </Button>
      )}
    </Callout>
  );
});
