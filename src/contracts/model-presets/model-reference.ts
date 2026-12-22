import { Schema } from "effect";
import type { IntegrationOption } from "../../integration-sdk";
import { isEffortOption, isSecretOption } from "../models/model-options";
import {
  ModelReferenceSelection,
  isPiSelection,
  type ExplicitCakeModelSelection,
} from "./cake-model-selection";

/**
 * Describes a selection for message text. That text reaches transcripts and model providers, so
 * a credential is only named; launching the reference takes its value from the preset.
 */
export function modelReference(
  selection: ExplicitCakeModelSelection,
  display: Pick<ModelReferenceSelection, "presetName" | "integrationName">,
  fields: readonly IntegrationOption[] = [],
): ModelReferenceSelection {
  if (isPiSelection(selection)) return { ...selection, ...display };
  const { options = {}, ...rest } = selection;
  const secret = Object.keys(options).filter((id) => isSecretOption(id, fields));
  const open = Object.entries(options).filter(([id]) => !secret.includes(id));
  return {
    ...rest,
    ...(open.length ? { options: Object.fromEntries(open) } : null),
    ...display,
    ...(secret.length ? { withheldOptions: secret } : null),
  };
}

/** Message text, not an instruction to change the current session or launch an agent. */
export function serializeModelReference(model: ModelReferenceSelection): string {
  return `<cake-model>${JSON.stringify(model).replaceAll("<", "\\u003c")}</cake-model>`;
}

export interface ModelReferenceSegment {
  text: string;
  start: number;
  end: number;
  model?: ModelReferenceSelection;
}

/** Invalid/ordinary text stays literal. Offsets always address the original message. */
export function splitModelReferences(text: string): ModelReferenceSegment[] {
  const segments: ModelReferenceSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(/<cake-model>([^\n]*?)<\/cake-model>/g)) {
    let model: ModelReferenceSelection;
    try {
      const value: unknown = JSON.parse(match[1]!);
      if (!Schema.is(ModelReferenceSelection)(value)) continue;
      model = value;
    } catch {
      continue;
    }
    const start = match.index;
    if (start > cursor)
      segments.push({ text: text.slice(cursor, start), start: cursor, end: start });
    cursor = start + match[0].length;
    segments.push({ text: match[0], start, end: cursor, model });
  }
  if (cursor < text.length)
    segments.push({ text: text.slice(cursor), start: cursor, end: text.length });
  return segments;
}

const optionText = (value: Schema.Json) =>
  Schema.is(Schema.String)(value) ? value : JSON.stringify(value);

/** Like the composer's model button, an integration's reference names the model itself. Its
 * preset is among the details. */
export function modelReferenceLabel(model: ModelReferenceSelection): string {
  if (isPiSelection(model))
    return `${model.presetName ?? model.modelId} · ${model.thinkingLevel}${model.fastMode ? " · Fast" : ""}`;
  const effort = Object.entries(model.options ?? {}).find(([id]) => isEffortOption(id));
  return [
    model.integrationName ?? model.integration,
    model.modelId || "Default model",
    ...(effort ? [optionText(effort[1])] : []),
  ].join(" · ");
}

/** Message text for a place that cannot show chips, such as a heading. */
export function labelModelReferences(text: string): string {
  return splitModelReferences(text)
    .map((part) => (part.model ? modelReferenceLabel(part.model) : part.text))
    .join("");
}

/** Everything a reference holds, for its tooltip. */
export function modelReferenceDetails(model: ModelReferenceSelection): string {
  const identity = `${model.provider}/${model.modelId}`;
  if (isPiSelection(model)) return identity;
  return [
    `Integration: ${model.integrationName ?? model.integration}`,
    `Model: ${model.modelId ? identity : "Default model"}`,
    ...(model.presetName ? [`Preset: ${model.presetName}`] : []),
    ...Object.entries(model.options ?? {}).map(([id, value]) => `${id}: ${optionText(value)}`),
    ...(model.withheldOptions ?? []).map((id) => `${id}: kept in the preset`),
  ].join("\n");
}
