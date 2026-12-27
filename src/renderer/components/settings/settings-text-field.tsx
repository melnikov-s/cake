import { SettingsRow } from "./settings-row";
import { useEffect, useState } from "react";
import { Input } from "../ui/input";

export function SettingsTextField({
  id,
  label,
  description,
  help,
  value,
  placeholder,
  onApply,
}: {
  id?: string;
  label: string;
  description?: string;
  help?: string;
  value: string;
  placeholder?: string;
  onApply(value: string): void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <SettingsRow id={id} label={label} description={description} help={help}>
      {(field) => (
        <Input
          {...field}
          dictation={false}
          className="font-mono"
          value={draft}
          placeholder={placeholder}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            if (draft !== value) onApply(draft);
          }}
        />
      )}
    </SettingsRow>
  );
}
