import { artifactKindLabel, artifactKindLabels } from "../lib/artifact-kind";
import { Callout } from "@/components/ui/callout";
import { MetaList } from "@/components/ui/meta-list";
import { useState, type ReactNode } from "react";
import type { SourceLocation } from "../../contracts/editor/source-location";
import { observer } from "r-state-tree/react";
import { AnnotationIcon, ArtifactIcon } from "@/components/ui/icons";
import { SearchInput } from "@/components/ui/search-input";
import { LoadingState } from "@/components/ui/loading-state";
import { NavItem } from "@/components/ui/nav-item";
import { Select } from "@/components/ui/select";
import { decodeArtifactLineageId } from "../../contracts/artifacts/artifact-lineage";
import type { ArtifactLibraryStore } from "../stores/ArtifactLibraryStore";
import type { ArtifactReferencePreviewStore } from "../stores/ArtifactReferencePreviewStore";
import type { SessionCatalogStore } from "../stores/SessionCatalogStore";
import type { InlineWidgetStore } from "../stores/InlineWidgetStore";
import { ArtifactLineageDetail } from "./artifact-lineage-detail";
import { HistoryEdge } from "./history-edge";

const displayDate = (value: string) =>
  new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(value));

export const ArtifactLibrary = observer(function ArtifactLibrary({
  store,
  referencePreviews,
  sessions,
  inlineWidgets,
  onOpenSourceLocation,
  wrapArtifact,
}: {
  store: ArtifactLibraryStore;
  referencePreviews: ArtifactReferencePreviewStore;
  sessions: SessionCatalogStore;
  inlineWidgets: InlineWidgetStore;
  onOpenSourceLocation?(location: SourceLocation): void;
  wrapArtifact?(artifactId: string, children: ReactNode): ReactNode;
}) {
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  return (
    <div className="grid h-full min-h-0 grid-cols-[17.5rem_minmax(0,1fr)] max-[720px]:grid-cols-1">
      <aside className="flex min-h-0 flex-col border-r border-border/65 bg-sidebar max-[720px]:max-h-72 max-[720px]:border-b max-[720px]:border-r-0">
        <div className="grid shrink-0 gap-2 border-b border-border/55 p-2.5">
          <SearchInput
            label="Search artifact library"
            placeholder="Search artifacts"
            value={store.search}
            onValueChange={(value) => store.setSearch(value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void store.load();
            }}
          />
          <Select
            size="sm"
            aria-label="Artifact scope"
            value={store.globalOnly ? "global" : "all"}
            onChange={(event) => store.setGlobalOnly(event.target.value === "global")}
          >
            <option value="all">All artifacts</option>
            <option value="global">Global artifacts</option>
          </Select>
          <div className="flex items-center justify-between gap-2">
            <Select
              className="flex-1"
              size="sm"
              aria-label="Filter artifacts by kind"
              value={store.kind}
              onChange={(event) => store.setKind(event.target.value)}
            >
              <option value="all">All kinds</option>
              {Object.entries(artifactKindLabels)
                .filter(([kind]) => kind !== "architecture")
                .map(([kind, label]) => (
                  <option key={kind} value={kind}>
                    {label}
                  </option>
                ))}
            </Select>
            {store.count !== undefined && (
              <span className="shrink-0 px-1 text-xs tabular-nums text-muted-foreground">
                {store.count} {store.count === 1 ? "artifact" : "artifacts"}
              </span>
            )}
          </div>
        </div>
        <div ref={setScroller} className="min-h-0 flex-1 overflow-y-auto p-2 pb-safe-2">
          {store.loading && store.lineages.length === 0 ? (
            <LoadingState label="Loading artifact library" />
          ) : store.error && !store.readingMore ? (
            <Callout variant="error" role="alert">
              {store.error}
            </Callout>
          ) : store.lineages.length === 0 && !store.hasMore ? (
            <div className="p-6 text-center text-xs text-muted-foreground">
              No artifacts match this view.
            </div>
          ) : (
            <nav className="grid gap-0.5" aria-label="Artifacts">
              {store.lineages.map((lineage) => (
                <NavItem
                  key={lineage.id}
                  icon={
                    lineage.latest?.kind === "message-board" ? (
                      <AnnotationIcon size={14} />
                    ) : (
                      <ArtifactIcon />
                    )
                  }
                  label={lineage.title ?? lineage.id}
                  description={
                    <span className="flex min-w-0 gap-x-2">
                      <MetaList
                        className="shrink-0 gap-x-2"
                        items={[
                          lineage.latest && artifactKindLabel(lineage.latest.kind),
                          lineage.global && "Global",
                        ]}
                      />
                      <span className="min-w-0 truncate">
                        {lineage.latest?.kind === "message-board"
                          ? (store.boardPreviews[lineage.id] ?? "Shared family coordination")
                          : (lineage.description ??
                            `Updated ${displayDate(lineage.latest?.publishedAt ?? lineage.createdAt)}, r${lineage.latestRevision}`)}
                      </span>
                    </span>
                  }
                  active={store.detailStore.selectedLineageId === lineage.id}
                  aria-current={
                    store.detailStore.selectedLineageId === lineage.id ? "page" : undefined
                  }
                  onClick={() => void store.detailStore.select(decodeArtifactLineageId(lineage.id))}
                />
              ))}
            </nav>
          )}
          <HistoryEdge
            side="newer"
            scroller={scroller}
            what="more artifacts"
            page={store.hasMore ? store.loadedCount : undefined}
            loading={store.loading && store.readingMore}
            paused={store.loading}
            error={store.readingMore ? store.error : undefined}
            onLoad={() => void store.loadMore()}
          />
        </div>
      </aside>
      <section className="min-h-0 overflow-hidden bg-background">
        <ArtifactLineageDetail
          key={store.detailStore.selectedLineageId}
          store={store.detailStore}
          referencePreviews={referencePreviews}
          activeSessionId={store.activeSessionId}
          sessions={sessions}
          inlineWidgets={inlineWidgets}
          onOpenSourceLocation={onOpenSourceLocation}
          wrapArtifact={wrapArtifact}
        />
      </section>
    </div>
  );
});
