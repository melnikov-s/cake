import { RootStore } from "../stores/RootStore";
import { observer, useStore } from "r-state-tree/react";
import { BranchIcon, VsCodeIcon } from "./ui/icons";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { Select } from "./ui/select";
import { LoadingState } from "./ui/loading-state";
import { DisclosureTrigger } from "./ui/disclosure-trigger";
import { ChangeStats } from "./ui/change-stats";
import { HelpTip } from "./ui/help-tip";
import { SegmentedControlButton, SegmentedControlGroup } from "./ui/segmented-control";
import { SessionChangeCommit } from "./session-change-commit";
import { SessionChangeFile } from "./session-change-file";
import { changeTotals } from "../../contracts/worktrees/worktree-changes";
import type { SessionChangesStore } from "../stores/SessionChangesStore";

export const SessionChangesPanel = observer(function SessionChangesPanel({
  store,
}: {
  store: SessionChangesStore;
}) {
  const root = useStore(RootStore);
  const review = root.semanticReviewStore;
  const sessionId = store.props.sessionId?.();
  const data = store.data;
  if (!data && store.loading && !store.error) return <LoadingState />;
  const dirty = data ? [...data.staged, ...data.unstaged] : [];
  const dirtyCount = new Set(dirty.map((file) => file.path)).size;
  return (
    <div className="h-full overflow-y-auto bg-sidebar/30 pb-4">
      {store.error && (
        <Callout variant="error" className="m-3">
          {store.error}
        </Callout>
      )}
      {data && (
        <>
          <div className="flex min-w-0 items-center gap-2 px-4 pt-3 pb-2 text-xs text-muted-foreground">
            <span className="shrink-0">
              <BranchIcon />
            </span>
            <span className="truncate font-medium text-foreground" title={data.branch}>
              {data.branch}
            </span>
            <span className="shrink-0">→</span>
            {data.base === null ? (
              <span className="truncate">No parent branch</span>
            ) : data.baseAlternatives.length > 1 ? (
              <Select
                size="sm"
                aria-label="Compare with"
                className="h-7 w-auto max-w-1/2 shrink-0 field-sizing-content truncate border-border/50 bg-muted/35 font-medium shadow-none enabled:hover:border-border enabled:hover:bg-muted/70"
                title={data.base}
                value={data.base}
                onChange={(event) => store.selectBase(event.target.value)}
              >
                {(data.baseAlternatives.some((candidate) => candidate.branch === data.base)
                  ? data.baseAlternatives
                  : [{ branch: data.base }, ...data.baseAlternatives]
                ).map(({ branch }) => (
                  <option key={branch} value={branch}>
                    {branch}
                  </option>
                ))}
              </Select>
            ) : (
              <span className="truncate" title={data.base}>
                {data.base}
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-2 px-4 pb-3">
            <Button
              variant="outline"
              size="sm"
              className="flex-1 basis-32 gap-1.5"
              onClick={() => void store.openWorkspaceChanges()}
            >
              <VsCodeIcon />
              Open in VS Code
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="flex-1 basis-32"
              disabled={!sessionId || !data.branchPointRevision}
              onClick={() => {
                if (sessionId) void review.open(sessionId).catch(() => undefined);
              }}
            >
              Review branch
            </Button>
          </div>
          <section aria-label="Committed" className="border-t border-border/75 pt-1.5 pb-2">
            <div className="flex items-center gap-1 px-4 py-2 text-xs font-medium">
              Committed
              <HelpTip
                subject="committed changes"
                text="Files show the net edits that this branch adds. Commits show each one that has not landed. Uncommitted edits are not included."
              />
              <span className="flex-1" />
              {!data.contributionUnavailableReason && <ChangeStats {...changeTotals(data.files)} />}
            </div>
            {data.contributionUnavailableReason && (
              <p className="px-4 pb-2 text-xs text-muted-foreground">
                Contribution unavailable: {data.contributionUnavailableReason}
              </p>
            )}
            <div className="px-4 pb-1.5">
              <SegmentedControlGroup
                size="sm"
                className="flex"
                aria-label="Show committed changes by"
              >
                {(
                  [
                    [
                      "files",
                      "Files",
                      data.contributionUnavailableReason ? undefined : data.files.length,
                    ],
                    ["commits", "Commits", data.totalCommits],
                  ] as const
                ).map(([view, label, count]) => (
                  <SegmentedControlButton
                    key={view}
                    size="sm"
                    className="flex-1 gap-1"
                    active={store.committedView === view}
                    disabled={count === undefined}
                    onClick={() => store.showCommitted(view)}
                  >
                    {label}
                    {count !== undefined && (
                      <span className="font-normal text-muted-foreground tabular-nums">
                        {count}
                      </span>
                    )}
                  </SegmentedControlButton>
                ))}
              </SegmentedControlGroup>
            </div>
            {store.committedView === "files" ? (
              data.files.length ? (
                data.files.map((file) => (
                  <SessionChangeFile key={file.path} file={file} store={store} contribution />
                ))
              ) : (
                <p className="px-4 py-3 text-xs text-muted-foreground">No net committed changes</p>
              )
            ) : (
              <>
                {data.commits.length === 0 && (
                  <p className="px-4 py-3 text-xs text-muted-foreground">No commits</p>
                )}
                {data.commits.map((commit) => (
                  <SessionChangeCommit key={commit.hash} commit={commit} store={store} />
                ))}
                {data.totalCommits > data.commits.length && (
                  <p className="px-4 py-2 text-xs text-muted-foreground">
                    Showing {data.commits.length} of {data.totalCommits} commits
                  </p>
                )}
              </>
            )}
          </section>
          <section className="border-t border-border/75 pt-1.5">
            <DisclosureTrigger
              title="Uncommitted"
              open={store.uncommittedExpanded}
              chevronPosition="start"
              className="px-4 py-2 hover:bg-muted/55"
              subtitle={dirtyCount}
              onClick={() => store.toggleUncommitted()}
            />
            {store.uncommittedExpanded && (
              <>
                {dirtyCount === 0 && (
                  <p className="px-4 py-3 text-xs text-muted-foreground">Working tree clean</p>
                )}
                {(["staged", "unstaged"] as const).map(
                  (group) =>
                    data[group].length > 0 && (
                      <section key={group} aria-label={group === "staged" ? "Staged" : "Unstaged"}>
                        <div className="flex items-center gap-2 px-4 pt-2 pb-1 text-xs text-muted-foreground">
                          <span>{group === "staged" ? "Staged" : "Unstaged"}</span>
                          <span>{data[group].length}</span>
                          <span className="flex-1" />
                          <ChangeStats {...changeTotals(data[group])} />
                        </div>
                        {data[group].map((file) => (
                          <SessionChangeFile key={file.path} file={file} store={store} />
                        ))}
                      </section>
                    ),
                )}
              </>
            )}
          </section>
        </>
      )}
    </div>
  );
});
