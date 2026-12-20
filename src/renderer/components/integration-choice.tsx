import { observer } from "r-state-tree/react";
import type { IntegrationsStore } from "../stores/IntegrationsStore";
import { integrationLabel } from "./settings-model-eligibility";
import { Select } from "./ui/select";

export const IntegrationChoice = observer(function IntegrationChoice({
  integrations,
  value = "pi",
  onChange,
}: {
  integrations: IntegrationsStore;
  value?: string;
  onChange(value: string): void;
}) {
  const entries = integrations.entries.filter((entry) => !entry.error);
  if (value === "pi" && !entries.some((entry) => !entry.builtin)) return null;
  return (
    <label className="flex items-center justify-between gap-3 text-xs font-medium">
      Integration
      <Select
        className="max-w-52 text-xs"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {value !== "pi" && !entries.some((entry) => entry.id === "pi") && (
          <option value="pi">Pi</option>
        )}
        {!entries.some((entry) => entry.id === value) && (
          <option value={value} disabled>
            {value ? `${value} (unavailable)` : "Choose integration"}
          </option>
        )}
        {entries.map((entry) => (
          <option key={entry.id} value={entry.id}>
            {integrationLabel(integrations, entry.id, entry.name)}
          </option>
        ))}
      </Select>
    </label>
  );
});
