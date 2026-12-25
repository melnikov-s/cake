import { SettingsRow } from "./settings-row";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";

export function SettingsPromptField({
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
      {(field) => (
        <Textarea
          {...field}
          dictation
          aria-label={label}
          className="min-h-28 w-full text-xs"
          value={draft}
          placeholder={defaultValue}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            if (changed) onApply(draft);
          }}
        />
      )}
    </SettingsRow>
  );
}
