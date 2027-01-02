import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import { Avatar } from "./ui/avatar";
import { Button } from "./ui/button";
import { Callout } from "./ui/callout";
import { IconButton } from "./ui/icon-button";
import { ArtifactIcon, CakeIcon, PlusIcon } from "./ui/icons";
import { LoadingState } from "./ui/loading-state";
import { WidgetDirectoryRow } from "./widget-directory-row";

export const WidgetDirectory = observer(function WidgetDirectory() {
  const root = useStore(RootStore);
  const directory = root.widgetDirectoryStore;
  const pinned = root.widgetAttachmentStore.availableTabWidgets;
  const { recent, context } = directory;
  const project = context?.project && root.projectCatalogStore.find(context.project.path);
  const browse = (kind: "widget" | "all") => {
    const library = root.artifactLibraryStore;
    library.setKind(kind);
    library.setSearch("");
    library.globalOnly = false;
    void library.load();
    root.navigationStore.showArtifactLibrary(context?.session?.sessionId);
  };
  return (
    <section aria-label="Widgets" className="flex min-h-0 flex-1 flex-col pb-(--safe-bottom)">
      <header className="flex h-12 shrink-0 items-center gap-2 pr-2 pl-4">
        {project ? (
          <Avatar
            kind="project"
            seed={project.name}
            customIcon={project.settings.icon}
            className="size-[18px] shrink-0"
            aria-hidden="true"
          />
        ) : (
          <CakeIcon />
        )}
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold" data-tooltip={project?.name}>
          {project?.name ?? (context?.session ? "Cake Chat" : "Widgets")}
        </h2>
        <IconButton tooltip="Add widget" onClick={() => browse("widget")}>
          <PlusIcon />
        </IconButton>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        {pinned.length > 0 && (
          <>
            <h3 className="px-4 pt-2 pb-1 text-xs font-semibold text-muted-foreground">Pinned</h3>
            {pinned.map((item) => (
              <WidgetDirectoryRow key={item.id} item={item} />
            ))}
          </>
        )}
        {recent.length > 0 && (
          <>
            <h3 className="px-4 pt-3 pb-1 text-xs font-semibold text-muted-foreground">
              {project ? "Recent in this project" : "Recent in this chat"}
            </h3>
            {recent.map((item) => (
              <WidgetDirectoryRow key={`${item.lineageId}@${item.revision}`} item={item} />
            ))}
          </>
        )}
        {directory.error ? (
          <Callout role="alert" variant="error" className="mx-3">
            {directory.error}
            <Button variant="ghost" size="sm" onClick={() => directory.reload()}>
              Retry
            </Button>
          </Callout>
        ) : (
          !recent.length &&
          !pinned.length &&
          (directory.loading ? (
            <LoadingState label="Loading widgets" />
          ) : (
            <div className="flex flex-col items-center gap-3 px-4 py-8 text-sm text-muted-foreground">
              {project ? "No widgets in this project yet." : "No widgets here yet."}
              <Button variant="outline" onClick={() => browse("widget")}>
                Add from library
              </Button>
            </div>
          ))
        )}
      </div>
      <footer className="shrink-0 border-t border-hairline-subtle px-2 py-1.5">
        <Button
          variant="ghost"
          className="h-9 w-full justify-start gap-2 px-2 text-sm font-normal text-foreground/80"
          onClick={() => browse("all")}
        >
          <ArtifactIcon />
          Browse all artifacts
        </Button>
      </footer>
    </section>
  );
});
