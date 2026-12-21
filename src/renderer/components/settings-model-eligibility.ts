import type { ModelCatalogStore } from "../stores/ModelCatalogStore";
import type { IntegrationsStore } from "../stores/IntegrationsStore";

export function integrationLabel(integrations: IntegrationsStore, id: string, name: string) {
  if (id === "pi") return name;
  const ambiguous =
    name === "Pi" ||
    integrations.selectable.some((entry) => entry.id !== id && entry.name === name);
  return ambiguous ? `${name} (${id})` : name;
}

export function integrationName(catalog: ModelCatalogStore, integration = "pi") {
  if (integration === "pi") return "Pi";
  const name =
    catalog.integrations.entries.find((entry) => entry.id === integration)?.name ??
    catalog.catalogs.find((entry) => entry.integration === integration)?.name ??
    integration;
  return integrationLabel(catalog.integrations, integration, name);
}

export function modelEligibility(catalog: ModelCatalogStore, integration = "pi") {
  return integration === "pi"
    ? "Pi · Sessions and permanent chats"
    : `${integrationName(catalog, integration)} · Sessions only`;
}
