import { observer, useStore } from "r-state-tree/react";
import type { ConversationRowGroup } from "../stores/ConversationNavigatorStore";
import { RootStore } from "../stores/RootStore";
import { AutoMergeToggle } from "./auto-merge-toggle";
import { ConversationNavigatorGroupHeader } from "./conversation-navigator-group-header";
import { ConversationNavigatorRow } from "./conversation-navigator-row";
import { ShowMoreButton } from "./show-more-button";

/** One project's My Sessions or Delegated. */
export const ConversationNavigatorGroup = observer(function ConversationNavigatorGroup({
  group: { kind, label, count, expanded, running, autoMerge, rows, hasMore },
  path,
  projectPath,
  containingProjectPath,
}: {
  group: ConversationRowGroup;
  path: string;
  projectPath: string | undefined;
  containingProjectPath: string | undefined;
}) {
  const root = useStore(RootStore);
  const list = root.sidebarStore.sessionListStore;
  return (
    <section aria-label={count ? label : undefined} data-project-path={path}>
      <ConversationNavigatorGroupHeader
        label={count ? label : undefined}
        count={count}
        expanded={expanded}
        collapsedSummary={
          running === undefined ? undefined : `${count} delegated, ${running} running`
        }
        hiddenActivity={!expanded ? list.sessionKindGroupActivity(path, kind) : undefined}
        actions={autoMerge && <AutoMergeToggle projectPath={path} />}
        onToggle={
          projectPath === undefined
            ? () => root.conversationNavigatorStore.toggleKind(projectPath, path, kind, expanded)
            : undefined
        }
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
      {hasMore && <ShowMoreButton onClick={() => list.showMoreSessions(path, kind)} />}
    </section>
  );
});
