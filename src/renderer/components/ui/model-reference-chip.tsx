import type { ModelReferenceSelection } from "../../../contracts/model-presets/model-reference";
import { modelReferenceLabel } from "../../../contracts/model-presets/model-reference";

export const modelReferenceChipClassName =
  "inline-flex max-w-64 align-baseline items-center truncate rounded-[6px] bg-accent/12 px-1.5 py-[1px] text-xs font-medium leading-5 text-[color-mix(in_oklab,var(--accent)_82%,var(--foreground))]";

/** A model mention, deliberately not a session configuration control. */
export function ModelReferenceChip({ model }: { model: ModelReferenceSelection }) {
  return (
    <span
      className={modelReferenceChipClassName}
      title={`${model.provider}/${model.modelId}`}
      data-slot="model-reference"
    >
      {modelReferenceLabel(model)}
    </span>
  );
}
