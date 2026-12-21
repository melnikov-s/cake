import type { IntegrationsStore } from "../stores/IntegrationsStore";

/** Why an inherited model's integration cannot run it, and what the user can do about it. */
export function integrationOff(
  integrations: IntegrationsStore,
  id: string | undefined,
  inheritedFrom: string,
) {
  const entry = integrations.entries.find((candidate) => candidate.id === id);
  const [problem, remedy] = integrations.turnedOff(id)
    ? ["is turned off", "Turn it on"]
    : entry?.error
      ? [`could not start: ${entry.error.replace(/\.$/, "")}`, "Check it"]
      : ["is not installed", "Install it"];
  return `${inheritedFrom} needs ${entry?.name ?? `the ${id} integration`}, which ${problem}. ${remedy} in Settings → Integrations, or choose another model.`;
}
