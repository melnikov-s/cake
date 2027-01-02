import { Fragment, useLayoutEffect, useRef } from "react";
import { useListPlace } from "../hooks/use-list-place";
import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import { ConversationNavigatorRow } from "./conversation-navigator-row";
import { PlusIcon } from "./ui/icons";
import { IconButton } from "./ui/icon-button";
import { ConversationNavigatorSearch } from "./conversation-navigator-search";
import { ConversationNavigatorGroupHeader } from "./conversation-navigator-group-header";
import { ConversationNavigatorGroup } from "./conversation-navigator-group";
import { canShowAutoMerge } from "./auto-merge-toggle";
import { MergeQueueNavigatorSection } from "./merge-queue/merge-queue-navigator-section";
import { ShowMoreButton } from "./show-more-button";

export function projectSessionListLabel(projectPath: string | undefined) {
  return projectPath === undefined ? "All Sessions" : "Project Sessions";
}

/** Shared source list for Project Sessions, All Sessions, and cross-project My Sessions. */
export const ConversationNavigator = observer(function ConversationNavigator({
  projectPath,
  mine = false,
}: {
  projectPath: string | undefined;
  mine?: boolean;
}) {
  const root = useStore(RootStore);
  const store = root.conversationNavigatorStore;
  const list = root.sidebarStore.sessionListStore;
  const query = store.query(projectPath, mine);
  const groups = mine
    ? []
    : store.rowGroups(projectPath, (path) => ({
        autoMerge: canShowAutoMerge(root.projectCatalogStore.find(path)),
        mergeQueue: root.mergeQueueStore.listed(path),
      }));
  const myRows = mine ? store.mySessionsRows : [];
  const scope = mine ? "my-sessions" : (projectPath ?? "cake-chat");
  const place = useListPlace(`sessions:${scope}`);
  const scroller = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (place.initial && scroller.current) scroller.current.scrollTop = place.initial.offset;
  }, [place.initial]);
  const empty = mine ? !myRows.length : !groups.some((group) => !query.trim() || group.hasMatches);
  const emptyStatus = empty && (
    <p role="status" className="px-2 py-4 text-sm text-muted-foreground">
      {root.listsLoading ? "Loading…" : query.trim() ? "No matching conversations" : "No sessions"}
    </p>
  );
  return (
    <section
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      aria-label={mine ? "My Sessions" : projectSessionListLabel(projectPath)}
    >
      <div className="flex min-w-0 items-center gap-1.5 px-3.5 pt-3 pb-2">
        <ConversationNavigatorSearch key={scope} projectPath={projectPath} mine={mine} />
        <IconButton
          tooltip={
            projectPath ? "New session in this project" : "Choose destination for new session"
          }
          onClick={() => {
            if (projectPath) void root.navigationStore.createSession(projectPath);
            else root.newSessionStore.show();
          }}
        >
          <PlusIcon />
        </IconButton>
      </div>
      <div
        ref={scroller}
        onScroll={({ currentTarget }) =>
          place.remember(() => ({ offset: currentTarget.scrollTop }))
        }
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pb-safe-3"
        aria-label="Session conversations"
      >
        {mine ? (
          <>
            {myRows.map(({ node, depth }) => (
              <ConversationNavigatorRow
                key={node.key}
                node={node}
                depth={depth}
                projectPath={projectPath}
                mine
              />
            ))}
            {emptyStatus}
          </>
        ) : (
          <section aria-label="Projects">
            {groups.map(
              ({ path, name, home, headingKey, expanded, active, mergeQueue, archive }) => {
                const queue = mergeQueue && (
                  <MergeQueueNavigatorSection
                    projectPath={path}
                    rows={mergeQueue}
                    containingProjectPath={home ? path : undefined}
                  />
                );
                return (
                  <section key={path} aria-label={name} data-project-path={path}>
                    {home ? (
                      <ConversationNavigatorRow
                        node={home.node}
                        depth={0}
                        projectPath={projectPath}
                      />
                    ) : store.isPinnedOpen(projectPath, headingKey) ? (
                      <h3 className="px-2 py-2 text-sm font-medium">{name}</h3>
                    ) : (
                      <ConversationNavigatorGroupHeader
                        label={name}
                        expanded={expanded}
                        onToggle={() => store.toggleExpanded(projectPath, headingKey)}
                      />
                    )}
                    <div>
                      {active.map((group) => (
                        <Fragment key={group.kind}>
                          {group.kind === "delegated" && queue}
                          <ConversationNavigatorGroup
                            group={group}
                            path={path}
                            projectPath={projectPath}
                            containingProjectPath={home ? path : undefined}
                          />
                        </Fragment>
                      ))}
                      {!active.some((group) => group.kind === "delegated") && queue}
                      {archive && (
                        <>
                          <ConversationNavigatorGroupHeader
                            label="Resolved sessions"
                            count={archive.count}
                            expanded={archive.expanded}
                            onToggle={() => list.setArchiveExpanded(path, !archive.expanded)}
                          />
                          {archive.expanded && (
                            <section aria-label="Resolved sessions">
                              {archive.rows.map(({ node, depth }) => (
                                <ConversationNavigatorRow
                                  key={node.key}
                                  node={node}
                                  depth={depth}
                                  containingProjectPath={home ? path : undefined}
                                  projectPath={projectPath}
                                />
                              ))}
                              {archive.hasMore && (
                                <ShowMoreButton
                                  onClick={() => list.showMoreSessions(path, "resolved")}
                                />
                              )}
                            </section>
                          )}
                        </>
                      )}
                    </div>
                  </section>
                );
              },
            )}
            {emptyStatus}
          </section>
        )}
        {store.error && (
          <p role="alert" className="px-2 py-2 text-xs text-destructive">
            {store.error}
          </p>
        )}
      </div>
    </section>
  );
});
