import { observer, useStore } from "r-state-tree/react";
import { usePhoneLayout } from "../lib/phone-layout";
import { RootStore } from "../stores/RootStore";
import { ConversationTools } from "./conversation-tools";
import { SessionToolsGroup } from "./session-tools-group";
import { ChatIcon, VsCodeIcon, WidgetIcon } from "./ui/icons";
import { StatusDot } from "./ui/status-dot";
import { workspaceListTabs } from "./workspace-list-tabs";
import { WorkspaceTabStrip } from "./workspace-tab-strip";
import { codeAvailable } from "./workspace-mode-controls";

/** The top bar of a phone or tablet held upright: every surface is a tab, one at a time. */
export const WorkspaceTabBar = observer(function WorkspaceTabBar({
  workspaceMode,
}: {
  workspaceMode?: "browser" | "vscode";
}) {
  const root = useStore(RootStore);
  const navigator = root.workspaceNavigatorStore;
  const session = root.workspaceSession;
  const phone = usePhoneLayout();
  const covered = navigator.visible;
  const widgetsActive = covered && navigator.showingWidget;
  const widget = navigator.selectedWidget;
  const working = Boolean(session?.conversationSessionStore.streaming);
  const workingDot = working && <StatusDot status="running" />;
  const tabs = [
    {
      id: "chat",
      label: "Chat",
      icon: <ChatIcon />,
      active: !covered && !workspaceMode,
      onSelect: () => navigator.showChat(),
      ariaLabel: working ? "Chat, working" : "Chat",
      counts: workingDot,
      badges: workingDot,
    },
    ...workspaceListTabs(
      root,
      covered && !navigator.showingWidget ? navigator.mode : undefined,
      true,
    ),
    {
      id: "widgets",
      label: "Widgets",
      icon: <WidgetIcon />,
      active: widgetsActive,
      onSelect: () => navigator.openWidgets(),
      title: widget ? `Widgets: ${root.widgetAttachmentStore.title(widget)}` : "Widgets",
      ariaLabel: "Widgets",
    },
    ...(codeAvailable(root) && !phone
      ? [
          {
            id: "code",
            label: "Code",
            icon: <VsCodeIcon />,
            active: !covered && workspaceMode === "vscode",
            onSelect: () => {
              navigator.close();
              if (workspaceMode !== "vscode")
                void root.projectWorkbenchStore.presentationStore.openIde();
            },
            ariaLabel: "VS Code",
          },
        ]
      : []),
  ];
  return (
    <>
      <WorkspaceTabStrip bar label="Views" tabs={tabs} />
      {session && (
        <div className="flex shrink-0 items-center before:h-5 before:w-px before:bg-hairline before:content-[''] not-has-[button]:hidden">
          <SessionToolsGroup>
            <ConversationTools session={session} inBar onOpen={() => navigator.showChat()} />
          </SessionToolsGroup>
        </div>
      )}
    </>
  );
});
