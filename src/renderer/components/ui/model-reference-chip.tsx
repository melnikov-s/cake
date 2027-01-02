import type { ModelReferenceSelection } from "../../../contracts/model-presets/cake-model-selection";
import {
  modelReferenceDetails,
  modelReferenceLabel,
  serializeModelReference,
} from "../../../contracts/model-presets/model-reference";
import { describedTooltip } from "./tooltip";

/** The fill and text color of anything that a message names, shared with links to Cake items. */
export const modelReferenceColorClassName =
  "bg-accent/12 text-[color-mix(in_oklab,var(--accent)_82%,var(--foreground))]";

export const modelReferenceChipClassName = `inline-flex max-w-64 align-baseline items-center truncate rounded-[6px] px-1.5 py-[1px] text-xs font-medium leading-5 ${modelReferenceColorClassName}`;

/** A model mention, deliberately not a session configuration control. */
export function ModelReferenceChip({ model }: { model: ModelReferenceSelection }) {
  return (
    <span
      className={modelReferenceChipClassName}
      {...describedTooltip(modelReferenceDetails(model))}
      data-slot="model-reference"
      data-message-reference={serializeModelReference(model)}
    >
      {modelReferenceLabel(model)}
    </span>
  );
}
