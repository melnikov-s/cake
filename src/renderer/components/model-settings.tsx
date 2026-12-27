import { useId } from "react";
import type { ModelSetting, ModelSettingValues } from "../lib/model-settings";
import { HelpTip } from "./ui/help-tip";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { Switch } from "./ui/switch";

const controlClassName = "w-40 shrink-0 text-xs";

function ModelSettingControl({
  id,
  setting: { control, value, choices, unset, unavailable, change },
  onChange,
}: {
  id: string;
  setting: ModelSetting;
  onChange(values: ModelSettingValues): void;
}) {
  if (control === "switch")
    return (
      <Switch
        id={id}
        checked={value === "true"}
        onCheckedChange={(checked) => onChange(change(String(checked)))}
      />
    );
  if (control === "choice")
    return (
      <Select
        id={id}
        className={controlClassName}
        value={value}
        onChange={(event) => onChange(change(event.target.value))}
      >
        {unset !== undefined && <option value="">{unset}</option>}
        {unavailable !== undefined && (
          <option value={value} disabled>
            {unavailable} (unavailable)
          </option>
        )}
        {choices?.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label}
          </option>
        ))}
      </Select>
    );
  return (
    <Input
      dictation={false}
      id={id}
      className={controlClassName}
      type={control === "secret" ? "password" : control}
      step={control === "number" ? "any" : undefined}
      value={value}
      placeholder={unset}
      onChange={(event) => onChange(change(event.target.value))}
    />
  );
}

/** A model's settings, one row each. What a model runs on only decides which rows there are. */
export function ModelSettings({
  settings,
  onChange,
}: {
  settings: readonly ModelSetting[];
  onChange(values: ModelSettingValues): void;
}) {
  const id = useId();
  if (!settings.length) return null;
  return (
    // The inset leaves room for focus rings, which the scrolling area would cut off.
    <section
      aria-label="Model settings"
      className="-mx-1 grid max-h-60 gap-2 overflow-y-auto p-1 text-xs"
    >
      {settings.map((setting) => (
        <div
          key={setting.id}
          data-slot="model-setting"
          className="flex min-h-8 items-center justify-between gap-3"
        >
          <span className="flex min-w-0 items-center gap-1">
            <label htmlFor={`${id}-${setting.id}`} className="min-w-0 break-words font-medium">
              {setting.label}
            </label>
            {setting.help && <HelpTip subject={setting.label.toLowerCase()} text={setting.help} />}
          </span>
          <ModelSettingControl id={`${id}-${setting.id}`} setting={setting} onChange={onChange} />
        </div>
      ))}
    </section>
  );
}
