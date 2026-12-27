import { SettingsRow } from "./settings-row";
import { useEffect, useState } from "react";
import { Textarea } from "../ui/textarea";

export function SettingsLinesField({
  id,
  label,
  description,
  help,
  value,
  onApply,
}: {
  id?: string;
  label: string;
  description?: string;
  help?: string;
  value: ReadonlyArray<string>;
  onApply(value: string[]): void;
}) {
  const serialized = value.join("\n");
  const [draft, setDraft] = useState(serialized);
  useEffect(() => setDraft(serialized), [serialized]);
  return (
    <SettingsRow id={id} label={label} description={description} help={help} control="stacked">
      {(field) => (
        <Textarea
          {...field}
          dictation={false}
          className="min-h-16 w-full font-mono text-xs"
          value={draft}
          rows={3}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            const next = draft
              .split("\n")
              .map((item) => item.trim())
              .filter(Boolean);
            if (next.join("\n") !== serialized) onApply(next);
          }}
        />
      )}
    </SettingsRow>
  );
}
