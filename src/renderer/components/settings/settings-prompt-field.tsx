import { SettingsRow } from "./settings-row";
import { useEffect, useState, type ReactNode } from "react";
import { observer } from "r-state-tree/react";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { useSettingChange } from "./settings-change-mark";

export const SettingsPromptField = observer(function SettingsPromptField({
  id,
  label,
  description,
  help,
  value,
  defaultValue,
  variables,
  onApply,
}: {
  id: string;
  label: string;
  description?: ReactNode;
  help?: string;
  value: string;
  defaultValue: string;
  variables?: string;
  onApply(value: string): void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const changed = draft !== value;
  const before = useSettingChange(id)?.settings.find(({ place }) => place?.targetId === id);
  return (
    <SettingsRow
      id={id}
      label={label}
      help={help}
      description={
        variables ? (
          <>
            {description} Variables: <span className="font-mono">{variables}</span>
          </>
        ) : (
          description
        )
      }
      control="stacked"
      action={
        <Button
          variant="outline"
          size="sm"
          disabled={!draft}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            setDraft("");
            if (value) onApply("");
          }}
        >
          Reset
        </Button>
      }
    >
      {(field) => {
        const input = (className: string) => (
          <Textarea
            {...field}
            aria-label={label}
            className={cn("w-full text-xs", className)}
            value={draft}
            placeholder={defaultValue}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => {
              if (changed) onApply(draft);
            }}
          />
        );
        return before ? (
          <PromptComparison before={before.beforeText} now={draft || defaultValue} input={input} />
        ) : (
          input("min-h-28")
        );
      }}
    </SettingsRow>
  );
});

const promptText =
  "min-h-28 p-2.5 text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]";

/** Marks the lines that the other version does not have. */
function ChangedLines({
  text,
  other,
  render,
}: {
  text: string;
  other: string;
  render(line: string): ReactNode;
}) {
  const kept = new Set(other.split("\n"));
  return text.split("\n").map((line, index) => (
    <span key={index}>
      {index > 0 && "\n"}
      {kept.has(line) ? line : render(line)}
    </span>
  ));
}

/** The old prompt beside the new one, which stays editable. Narrow, they are above each other. */
function PromptComparison({
  before,
  now,
  input,
}: {
  before: string;
  now: string;
  input(className: string): ReactNode;
}) {
  return (
    <div className="grid w-full min-w-0 gap-3 @min-[36rem]:grid-cols-2">
      <div className="grid min-w-0 grid-rows-[auto_1fr] gap-1">
        <span className="text-xs text-muted-foreground">Before</span>
        <div className={cn(promptText, "rounded-md border border-border/60 text-muted-foreground")}>
          <ChangedLines
            text={before}
            other={now}
            render={(line) => (
              <del className="rounded-xs bg-destructive/20 text-foreground/80 decoration-destructive/60">
                {line}
              </del>
            )}
          />
        </div>
      </div>
      <div className="grid min-w-0 grid-rows-[auto_1fr] gap-1">
        <span className="text-xs text-foreground">Now</span>
        <div className="relative min-w-0 rounded-md bg-card">
          {/* The same text under the field gives it its height and marks the new lines. */}
          <div
            aria-hidden="true"
            className={cn(promptText, "border border-transparent text-transparent")}
          >
            <ChangedLines
              text={now}
              other={before}
              render={(line) => (
                <mark className="rounded-xs bg-success/25 text-transparent">{line}</mark>
              )}
            />
          </div>
          <div className="absolute inset-0 grid [&>*]:h-full">
            {input("h-full resize-none overflow-hidden bg-transparent leading-relaxed")}
          </div>
        </div>
      </div>
    </div>
  );
}
