import { observer, useStore } from "r-state-tree/react";
import { holdReasonsLabel, useTimeLeft } from "../../lib/merge-queue-status";
import type { ConversationProjectGroup } from "../../stores/ConversationNavigatorStore";
import { RootStore } from "../../stores/RootStore";
import { ConversationNavigatorRow } from "../conversation-navigator-row";
import { IconSizeProvider } from "../ui/icon-size";
import { MergeIcon } from "../ui/icons";
import { NavItem } from "../ui/nav-item";

/** The merge queue in a project's sessions, with the sessions that work for it. */
export const MergeQueueNavigatorSection = observer(function MergeQueueNavigatorSection({
  projectPath,
  rows,
  containingProjectPath,
}: {
  projectPath: string;
  rows: NonNullable<ConversationProjectGroup["mergeQueue"]>;
  containingProjectPath: string | undefined;
}) {
  const { mergeQueueStore, navigationStore } = useStore(RootStore);
  const left = useTimeLeft(mergeQueueStore.queue(projectPath).startsAt);
  const { title, short, facts, why } = mergeQueueStore.state(projectPath, left);
  const hold = holdReasonsLabel(mergeQueueStore.holdReasons(projectPath));
  return (
    <section aria-label="Merge queue" className="mt-2">
      <NavItem
        className="min-h-8 pr-2.5 pl-6.5 font-medium"
        active={mergeQueueStore.shownProject === projectPath}
        actionProps={{
          "aria-label": `Merge queue: ${title}`,
          "aria-description":
            [...new Set([...facts, why, hold])].filter(Boolean).join(", ") || undefined,
        }}
        icon={
          <IconSizeProvider size="inline">
            <MergeIcon />
          </IconSizeProvider>
        }
        label="Merge queue"
        badge={
          short && (
            <span className="font-normal tabular-nums" data-tooltip={hold}>
              {short}
            </span>
          )
        }
        description={
          why && (
            <span className="block truncate tabular-nums" data-tooltip={why}>
              {why}
            </span>
          )
        }
        onClick={() => void navigationStore.openMergeQueue(projectPath)}
      />
      {rows.map(({ node, depth, task }) => (
        <ConversationNavigatorRow
          key={node.key}
          node={node}
          depth={depth}
          task={task}
          containingProjectPath={containingProjectPath}
          projectPath={projectPath}
        />
      ))}
    </section>
  );
});
