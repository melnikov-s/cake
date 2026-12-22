import { observer } from "r-state-tree/react";
import type { IntegrationsStore } from "../stores/IntegrationsStore";
import { integrationLabel } from "./settings-model-eligibility";
import { Select } from "./ui/select";

export const IntegrationChoice = observer(function IntegrationChoice({
  integrations,
  value = "pi",
  all = false,
  onChange,
}: {
  integrations: IntegrationsStore;
  value?: string;
  /** Adds an empty value for every integration at once. */
  all?: boolean;
  onChange(value: string): void;
}) {
  const entries = integrations.selectable;
  if (
    (all ? !value || value === "pi" : value === "pi") &&
    !entries.some((entry) => entry.id !== "pi")
  )
    return null;
  return (
    <label className="flex items-center justify-between gap-3 text-xs font-medium">
      Integration
      <Select
        className="max-w-52 text-xs"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      >
        {all && <option value="">All</option>}
        {value !== "pi" && !entries.some((entry) => entry.id === "pi") && (
          <option value="pi">Pi</option>
        )}
        {!(all && !value) && !entries.some((entry) => entry.id === value) && (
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
