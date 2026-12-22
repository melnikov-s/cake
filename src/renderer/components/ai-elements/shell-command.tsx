import { useState } from "react";
import type { UiPart } from "../../../contracts/conversations/session-contract";
import { cn } from "@/lib/utils";
import { Badge } from "../ui/badge";
import { DisclosureTrigger } from "../ui/disclosure-trigger";
import { TerminalIcon } from "../ui/icons";
import { fencedCode, Markdown } from "./markdown";

function commandStatus(state: Extract<UiPart, { kind: "command" }>["state"]) {
  return state === "running" ? "running" : state === "success" ? "complete" : "failed";
}

/** Renders a user-invoked `!` or `!!` command independently from agent work logs. */
export function ShellCommand({
  part,
  timeline = false,
}: {
  part: Extract<UiPart, { kind: "command" }>;
  timeline?: boolean;
}) {
  const [expanded, setExpanded] = useState(true);
  const hasOutput = part.output.length > 0;
  const open = hasOutput && expanded;
  const prefix = part.excludeFromContext ? "!!" : "!";

  return (
    <div
      data-slot="shell-command"
      className={
        timeline ? "min-w-0" : "overflow-hidden rounded-xl border border-border/80 bg-muted/35"
      }
    >
      <DisclosureTrigger
        className={timeline ? "work-log-step-trigger relative disabled:opacity-100" : "px-4 py-3"}
        title={`${prefix} ${part.command}`}
        status={commandStatus(part.state)}
        open={open}
        disabled={!hasOutput}
        chevronPosition={timeline ? "inline" : "end"}
        showChevron={!timeline || hasOutput}
        badge={
          part.excludeFromContext ? (
            <Badge variant="mono" size="xs">
              no context
            </Badge>
          ) : undefined
        }
        trailing={<TerminalIcon />}
        onClick={() => setExpanded((value) => !value)}
      />
      {hasOutput && (
        <div
          data-slot="shell-command-output"
          className={cn(
            "max-h-64 overflow-auto pb-3",
            timeline ? "ps-[23px] pe-2" : "border-t border-border/60 px-4",
          )}
          hidden={!open}
        >
          <Markdown className="pt-3 text-xs" streaming={part.state === "running"}>
            {fencedCode(part.output, "text")}
          </Markdown>
        </div>
      )}
    </div>
  );
}
