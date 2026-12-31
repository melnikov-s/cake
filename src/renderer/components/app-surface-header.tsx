import { useLayoutEffect } from "react";
import { observer, useStore } from "r-state-tree/react";
import { Avatar } from "@/components/ui/avatar";
import { IconButton } from "@/components/ui/icon-button";
import { BackIcon, CloseIcon } from "@/components/ui/icons";
import { isMacPlatform } from "@/lib/platform";
import { cn } from "@/lib/utils";
import { RootStore } from "../stores/RootStore";
import { SessionChatHomeButton } from "./session-chat-home-button";

export const AppSurfaceHeader = observer(function AppSurfaceHeader() {
  const root = useStore(RootStore);
  const store = root.projectWorkbenchStore;
  const projectOpen = store.projectOpenStore;
  const session = store.activeSession;
  const surface = root.appShellStore.surface;
  const applicationView = root.appShellStore.coversLeftBar;
  const extensionUi = root.extensionUiStore;
  const returnToWorkbench = () => root.navigationStore.returnToWorkbench();
  const nativeCloseLeavesView = applicationView && isMacPlatform && !root.props.browserHost;
  useLayoutEffect(() => {
    if (!nativeCloseLeavesView) return;
    return root.fullscreenSurfaceStore.openApplicationView(() =>
      root.navigationStore.returnToWorkbench(),
    );
  }, [nativeCloseLeavesView, root]);
  return (
    <header
      data-slot="workspace-header"
      className={cn(
        // The rail already covers part of the window controls; only the rest needs clearing here.
        "relative box-content flex h-title-bar min-w-0 items-center justify-between overflow-hidden border-b pr-5 pl-[max(1.25rem,calc(var(--window-controls-width,0px)-var(--project-rail-width,0px)))] [app-region:drag]",
        applicationView
          ? "border-hairline-subtle phone:pr-[calc(0.25rem+var(--safe-right))] phone:pl-[calc(0.25rem+var(--safe-left))]"
          : "border-transparent pr-[calc(var(--shell-controls-width)+0.25rem)] touch:pl-[var(--shell-navigation-width)] phone:pr-[calc(0.25rem+var(--safe-right))] phone:pl-[calc(var(--shell-navigation-width)+var(--safe-left))]",
      )}
    >
      <div className="flex w-0 min-w-0 flex-1 items-center gap-3">
        {applicationView && (
          <IconButton
            className="grid size-7 place-items-center rounded-lg bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground [app-region:no-drag]"
            tooltip="Back to chat"
            onClick={returnToWorkbench}
          >
            <BackIcon size={18} />
          </IconButton>
        )}
        <SessionChatHomeButton />
        {surface === "workbench" && session && (
          <Avatar
            kind="project"
            seed={projectOpen.projectName}
            customIcon={
              projectOpen.projectPath
                ? root.projectCatalogStore.find(projectOpen.projectPath)?.settings.icon
                : undefined
            }
            className="size-5"
            title={projectOpen.projectName}
            aria-hidden="true"
          />
        )}
        <strong className="block min-w-0 max-w-full truncate text-sm font-semibold">
          {surface === "usage"
            ? "Usage"
            : surface === "automations"
              ? "Automations"
              : surface === "automation-session"
                ? (root.automationSessionsStore.selectedSession?.displayTitle ?? "Automation run")
                : surface === "settings"
                  ? "Settings"
                  : surface === "artifact-library"
                    ? "All artifacts"
                    : surface === "cake-chat"
                      ? "Cake Chat"
                      : (extensionUi.title ?? (session ? store.sessionTitle : "Cake"))}
        </strong>
      </div>
      {surface === "artifact-library" && (
        <IconButton tooltip="Close all artifacts" onClick={returnToWorkbench}>
          <CloseIcon size={18} />
        </IconButton>
      )}
    </header>
  );
});
