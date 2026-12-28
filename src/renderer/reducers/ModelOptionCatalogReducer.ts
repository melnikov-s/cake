import { Schema } from "effect";
import { applySnapshot, type Snapshot } from "r-state-tree";
import {
  modelOptionSchema,
  type ModelOption as ModelOptionRecord,
} from "../../contracts/conversations/session-contract";
import { modelOptionKey } from "../../utils/model-option-key";
import { projectionId } from "../../utils/projection-id";
import type { Conversation } from "../models/Conversation";
import type { ModelOption } from "../models/ModelOption";
import { ModelOptionCatalog } from "../models/ModelOptionCatalog";
import { RootProjection } from "../models/RootProjection";
import { withoutRepeats } from "./readableParts";

const sameRecords = Schema.toEquivalence(Schema.Array(modelOptionSchema));

/** Points a session at the catalog that equals its runtime's models, instead of a copy. */
export function applyModelOptions(
  session: Conversation,
  records: readonly ModelOptionRecord[],
  integration: string | undefined,
) {
  if (!records.length) {
    session.modelCatalog = undefined;
    return;
  }
  const matches = (catalog: ModelOptionCatalog) =>
    catalog.integration === integration && sameRecords(catalog.records, records);
  const current = session.modelCatalog;
  if (current && matches(current)) return;
  const root = session.parent;
  if (!(root instanceof RootProjection))
    throw new Error("Session projection must belong to RootProjection");
  const equal = root.modelCatalogs.find(matches);
  if (equal) {
    session.modelCatalog = equal;
    return;
  }
  const inUse = new Set(
    root.conversations.flatMap((other) =>
      other !== session && other.modelCatalog ? [other.modelCatalog] : [],
    ),
  );
  if (current && !inUse.has(current)) {
    updateCatalog(current, records, integration, session.sessionId);
    return;
  }
  const catalog = ModelOptionCatalog.create({ id: crypto.randomUUID() });
  updateCatalog(catalog, records, integration, session.sessionId);
  root.modelCatalogs.push(catalog);
  session.modelCatalog = catalog;
  // Sessions that closed or moved on leave their former catalog behind.
  for (let index = root.modelCatalogs.length - 1; index >= 0; index -= 1) {
    const other = root.modelCatalogs[index]!;
    if (other !== catalog && !inUse.has(other)) root.modelCatalogs.splice(index, 1);
  }
}

function updateCatalog(
  catalog: ModelOptionCatalog,
  records: readonly ModelOptionRecord[],
  integration: string | undefined,
  sessionId: string,
) {
  const distinct = withoutRepeats(
    records,
    (record) => modelOptionKey(record, integration),
    sessionId,
  );
  const options = distinct.map((record): Snapshot<ModelOption> => {
    const {
      provider,
      id,
      integration: _integration,
      options: _options,
      defaults: _defaults,
      ...option
    } = record;
    const key = modelOptionKey({ provider, id }, integration);
    return { ...option, id: projectionId(catalog.id, key), llmModel: { id: key } };
  });
  const current = catalog.options;
  // r-state-tree replaces the child array wrapper during snapshot hydration,
  // even when member identities and order are unchanged. Update those children
  // directly so capability and label updates don't look like membership changes.
  if (
    options.length === current.length &&
    options.every((option, index) => option.id === current[index]!.id)
  )
    // A matching projection ID also fixes the LLM identity. Rewriting that
    // reference would notify provider readers even with the same target.
    options.forEach(({ llmModel: _llmModel, ...option }, index) =>
      applySnapshot(current[index]!, option),
    );
  else applySnapshot(catalog, { options });
  catalog.integration = integration;
  catalog.records = records;
}
