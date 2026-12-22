import type { IntegrationCatalog, IntegrationOption } from "../../integration-sdk";

type Field = Pick<IntegrationOption, "id" | "label" | "type" | "secret">;

/** An integration written before `secret` existed cannot mark a credential, but its name tells. */
const credentialName =
  /secret|passw(?:or)?d|passphrase|credential|(?:api|private)[-_ ]?key|(?:access|api|auth|bearer|id|refresh|session)[-_ ]?token|^token$/i;

/** Whether an option's value must stay out of pickers, message text and agent results. */
export function isSecretOption(id: string, fields: readonly Field[] = []): boolean {
  const field = fields.find((candidate) => candidate.id === id);
  if (field?.secret !== undefined) return field.secret;
  if (field && field.type !== "string") return false;
  return credentialName.test(id) || credentialName.test(field?.label ?? "");
}

/** The catalog without the value of any credential. The integration still applies its own. */
export function publicCatalog(catalog: IntegrationCatalog): IntegrationCatalog {
  const { options: shared = [], defaults } = catalog;
  const publicField = (field: IntegrationOption): IntegrationOption => {
    if (!isSecretOption(field.id, [field])) return field;
    const { default: _value, ...rest } = field;
    return { ...rest, secret: true };
  };
  return {
    ...catalog,
    models: catalog.models.map((model) =>
      model.options ? { ...model, options: model.options.map(publicField) } : model,
    ),
    ...(catalog.options ? { options: shared.map(publicField) } : null),
    ...(defaults?.options
      ? {
          defaults: {
            ...defaults,
            options: Object.fromEntries(
              Object.entries(defaults.options).filter(([id]) => !isSecretOption(id, shared)),
            ),
          },
        }
      : null),
  };
}

/** Names that integrations use for the option that sets reasoning effort. */
const effortOptions = new Set([
  "effort",
  "reasoning",
  "reasoningeffort",
  "reasoninglevel",
  "thinking",
  "thinkingeffort",
  "thinkinglevel",
]);
export const isEffortOption = (id: string) =>
  effortOptions.has(id.toLowerCase().replaceAll(/[^a-z]/g, ""));
