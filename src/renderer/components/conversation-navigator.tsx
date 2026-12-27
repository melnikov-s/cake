import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import { ConversationNavigatorRow } from "./conversation-navigator-row";
import { Button } from "./ui/button";
import { PlusIcon } from "./ui/icons";
import { IconButton } from "./ui/icon-button";
import { ConversationNavigatorSearch } from "./conversation-navigator-search";
import { ConversationNavigatorGroupHeader } from "./conversation-navigator-group-header";
import { AutoMergeToggle, canShowAutoMerge } from "./auto-merge-toggle";
import { MergeQueueButton } from "./merge-queue-button";

export function projectSessionListLabel(projectPath: string | undefined) {
  return projectPath === undefined ? "All Sessions" : "Project Sessions";
}

function ShowMoreButton({ onClick }: { onClick(): void }) {
  return (
    <Button variant="ghost" size="sm" className="w-full text-muted-foreground" onClick={onClick}>
      Show more
    </Button>
  );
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
    : store.rowGroups(projectPath, (path) => canShowAutoMerge(root.projectCatalogStore.find(path)));
  const myRows = mine ? store.mySessionsRows : [];
  const scope = mine ? "my-sessions" : (projectPath ?? "cake-chat");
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
            {groups.map(({ path, name, home, headingKey, expanded, active, archive }) => (
              <section key={path} aria-label={name} data-project-path={path}>
                {home ? (
                  <ConversationNavigatorRow node={home.node} depth={0} projectPath={projectPath} />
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
                  {active.map(
                    ({ kind, label, count, expanded, running, autoMerge, rows, hasMore }) => (
                      <section
                        key={kind}
                        aria-label={count ? label : undefined}
                        data-project-path={path}
                      >
                        <ConversationNavigatorGroupHeader
                          label={count ? label : undefined}
                          count={count}
                          expanded={expanded}
                          collapsedSummary={
                            running === undefined
                              ? undefined
                              : `${count} delegated, ${running} running`
                          }
                          hiddenActivity={
                            kind === "user" && !expanded
                              ? list.sessionKindGroupActivity(path, kind)
                              : undefined
                          }
                          actions={autoMerge && <AutoMergeToggle projectPath={path} />}
                          onToggle={
                            projectPath === undefined
                              ? () => store.toggleKind(projectPath, path, kind, expanded)
                              : undefined
                          }
                        />
                        {autoMerge && <MergeQueueButton projectPath={path} />}
                        {rows.map(({ node, depth }) => (
                          <ConversationNavigatorRow
                            key={node.key}
                            node={node}
                            depth={depth}
                            containingProjectPath={home ? path : undefined}
                            projectPath={projectPath}
                          />
                        ))}
                        {hasMore && (
                          <ShowMoreButton onClick={() => list.showMoreSessions(path, kind)} />
                        )}
                      </section>
                    ),
                  )}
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
            ))}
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
