import type { ReactNode } from "react";
import { SettingsRow } from "./settings-row";
import { Switch } from "../ui/switch";

export function SettingsToggle({
  id,
  label,
  description,
  help,
  checked,
  disabled,
  onChange,
}: {
  id?: string;
  label: string;
  description?: ReactNode;
  help?: string;
  checked: boolean;
  disabled?: boolean;
  onChange(checked: boolean): void;
}) {
  return (
    <SettingsRow id={id} label={label} description={description} help={help} control="fit">
      {(field) => (
        <Switch
          {...field}
          aria-label={label}
          checked={checked}
          disabled={disabled}
          onCheckedChange={onChange}
        />
      )}
    </SettingsRow>
  );
}
