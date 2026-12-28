import type { ProjectSettings } from "../../contracts/application/application-data";
import { RadioGroup } from "./ui/radio-group";

/** The same direct-merge permission choice in Add project and Project Settings. */
export function ProjectMergeWorkflowField({
  value,
  onChange,
  disabled,
  hasMergeQueue = false,
}: {
  value: ProjectSettings["worktreeLanding"];
  onChange(value: ProjectSettings["worktreeLanding"]): void;
  disabled?: boolean;
  /** The queue's own setting then says when work merges. */
  hasMergeQueue?: boolean;
}) {
  return (
    <section className="grid gap-1.5">
      <RadioGroup
        label="Merge workflow"
        variant="cards"
        value={value}
        onValueChange={onChange}
        disabled={disabled}
        options={[
          {
            value: "merge",
            label: "Merge with Cake",
            description:
              "Allow Cake to merge work into the project’s target branch. Manual merging is still available.",
          },
          {
            value: "pull-request",
            label: "Merge outside Cake",
            description:
              "Use pull requests, reviews, CI, or a merge queue outside Cake. Cake won’t offer direct merge actions.",
          },
        ]}
      />
      {!hasMergeQueue && (
        <p className="px-0.5 text-xs text-muted-foreground">Auto-merge is set separately.</p>
      )}
    </section>
  );
}
