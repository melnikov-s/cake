import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { observer } from "r-state-tree/react";
import type { ChatTranscriptBehavior } from "./chat-message";
import type { BrowserStore } from "../stores/BrowserStore";
import type { ChatStore } from "../stores/ChatStore";
import type { SideChatStore } from "../stores/SideChatStore";
import { Chat } from "./chat";
import { SideChatLayout } from "./side-chat-layout";
import { NestedChat } from "./nested-chat";
import { WorkspaceChatLayout } from "./workspace-chat-layout";
import { useChatTitle } from "./conversation-title";
import { ChatActionsContext, WorkspaceHeader } from "./ui/workspace-header";
import { Button } from "./ui/button";
import { IconButton } from "./ui/icon-button";
import { Input } from "./ui/input";
import {
  BackIcon,
  CloseIcon,
  ForwardIcon,
  HomeIcon,
  InspectIcon,
  ReloadIcon,
  StarIcon,
  StopIcon,
} from "./ui/icons";
import { BrowserFavoritesBar } from "./browser-favorites-bar";
import { cn } from "../lib/utils";

/** Browser Mode workspace with native Chromium viewport and the authoritative project chat. */
export const BrowserWorkspace = observer(function BrowserWorkspace({
  browser,
  projectChat,
  chatShown = true,
  sideChat,
  headerLeading,
  headerActions,
  conversationHeader,
  projectComposerHeader,
  widgets,
  projectComposerContent,
  projectComposerLeadingAccessory,
  sessionTitle,
  terminalDock,
  onHeaderMenu,
  transcriptBehavior,
}: {
  browser: BrowserStore;
  projectChat: ChatStore;
  /** The companion shows the conversation, and so its title. */
  chatShown?: boolean;
  sideChat: SideChatStore;
  headerLeading?: ReactNode;
  headerActions?: ReactNode;
  conversationHeader?: ReactNode;
  projectComposerHeader?: ReactNode;
  widgets?: ComponentProps<typeof Chat>["widgets"];
  projectComposerContent?: ReactNode;
  projectComposerLeadingAccessory?: ComponentProps<typeof Chat>["composerLeadingAccessory"];
  sessionTitle: string;
  terminalDock?: ReactNode;
  onHeaderMenu?(bottom: number): void;
  transcriptBehavior: ChatTranscriptBehavior;
}) {
  const chatTitle = useChatTitle();
  // The companion chat's own row names the conversation and has its buttons.
  const chatHasHeader = Boolean(chatTitle) && chatShown;
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [confirmClose, setConfirmClose] = useState<string>();
  const confirming = confirmClose !== undefined && confirmClose === browser.sessionId;

  useLayoutEffect(() => {
    const element = viewportRef.current;
    if (!element) return;
    const measure = () => {
      const bounds = element.getBoundingClientRect();
      browser.setMeasuredBounds({
        x: bounds.left,
        y: bounds.top,
        width: bounds.width,
        height: bounds.height,
      });
    };
    measure();
    const resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(element);
    window.addEventListener("resize", measure);
    return () => {
      resizeObserver.disconnect();
      window.removeEventListener("resize", measure);
      browser.setMeasuredBounds(undefined);
    };
  }, [browser]);

  const conversation = (
    <SideChatLayout
      store={sideChat}
      renderChat={(store, composerHeader, main) => (
        <NestedChat
          store={store}
          header={main && chatTitle}
          composerHeader={composerHeader}
          parentBehavior={transcriptBehavior}
        />
      )}
    >
      <Chat
        className="h-full"
        widgets={widgets}
        store={projectChat}
        header={chatTitle}
        transcriptBehavior={transcriptBehavior}
        composerHeader={projectComposerHeader}
        composerContent={projectComposerContent}
        composerLeadingAccessory={projectComposerLeadingAccessory}
      />
    </SideChatLayout>
  );

  const workspace = (
    <div className="flex h-full min-h-0 flex-col bg-background">
      {/* Matches the 44px companion header beside it (c7c99e7f). */}
      <div
        data-tooltip-placement="above"
        className="flex h-11 shrink-0 items-center gap-1.5 border-b border-border/65 bg-background/95 px-2.5"
      >
        <div className="flex shrink-0 items-center gap-0.5">
          <IconButton
            tooltipPlacement="above"
            tooltip="Back"
            disabled={!browser.canGoBack}
            onClick={() => void browser.action("back")}
          >
            <BackIcon />
          </IconButton>
          <IconButton
            tooltipPlacement="above"
            tooltip="Forward"
            disabled={!browser.canGoForward}
            onClick={() => void browser.action("forward")}
          >
            <ForwardIcon />
          </IconButton>
          <IconButton
            tooltipPlacement="above"
            tooltip={browser.loading ? "Stop loading" : "Reload"}
            onClick={() => void browser.action(browser.loading ? "stop" : "reload")}
          >
            {browser.loading ? <StopIcon /> : <ReloadIcon />}
          </IconButton>
          <IconButton
            tooltipPlacement="above"
            tooltip="Home"
            aria-keyshortcuts="Shift+F10"
            onClick={() => void browser.goHome()}
            onContextMenu={(event) => {
              event.preventDefault();
              void browser.showHomeMenu(event.clientX, event.clientY);
            }}
            onKeyDown={(event) => {
              if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
                event.preventDefault();
                const { left, bottom } = event.currentTarget.getBoundingClientRect();
                void browser.showHomeMenu(left, bottom);
              }
            }}
          >
            <HomeIcon />
          </IconButton>
        </div>
        <div className="relative min-w-0 flex-1 [-webkit-app-region:no-drag]">
          <Input
            className="h-7 rounded-md border-border/70 bg-muted/55 pr-8 pl-3 font-mono text-xs transition-colors hover:bg-muted/80 focus-visible:bg-card"
            aria-label="Browser address"
            value={browser.address}
            onFocus={() => browser.beginAddressEditing()}
            onBlur={() => browser.endAddressEditing()}
            onChange={(event) => browser.setAddress(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void browser.navigate(event.currentTarget.value);
            }}
          />
          <IconButton
            className="absolute top-0.5 right-0.5 size-6"
            iconSize="inline"
            tooltipPlacement="above"
            tooltip="Add to favorites or set as home page"
            aria-haspopup="menu"
            disabled={!browser.pageAddress}
            onClick={(event) => {
              const { left, bottom } = event.currentTarget.getBoundingClientRect();
              void browser.showPageMenu(left, bottom + 2);
            }}
          >
            <span className={cn(browser.pageIsFavorite && "text-accent")}>
              <StarIcon filled={browser.pageIsFavorite} />
            </span>
          </IconButton>
        </div>
        <div className="flex items-center gap-1 [-webkit-app-region:no-drag]">
          <IconButton
            tooltipPlacement="above"
            tooltip="Select an element"
            aria-pressed={browser.inspecting}
            onClick={() => void browser.inspect()}
          >
            <InspectIcon />
          </IconButton>
          <IconButton
            tooltipPlacement="above"
            tooltip="Close browser page"
            disabled={!browser.hasOpenPage}
            aria-expanded={confirming}
            onClick={() => setConfirmClose(confirming ? undefined : browser.sessionId)}
          >
            <CloseIcon />
          </IconButton>
        </div>
      </div>
      <BrowserFavoritesBar browser={browser} />
      {confirming && (
        <div
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/65 px-3 py-2 text-xs"
          role="group"
          aria-label="Close browser page confirmation"
        >
          <p className="mr-auto">
            Closing this page clears unsaved changes, history, and automation state.
          </p>
          <Button size="sm" variant="outline" onClick={() => setConfirmClose(undefined)}>
            Keep page
          </Button>
          <Button
            size="sm"
            variant="destructive"
            onClick={() => {
              setConfirmClose(undefined);
              void browser.closePage(confirmClose);
            }}
          >
            Close page
          </Button>
        </div>
      )}
      {browser.error ? (
        <div className="border-b border-destructive/25 bg-destructive/8 px-3.5 py-2 text-xs text-destructive">
          {browser.error}
        </div>
      ) : null}
      <div ref={viewportRef} className="min-h-0 flex-1" aria-label="Browser viewport" />
    </div>
  );

  return (
    <WorkspaceChatLayout
      workspace={workspace}
      workspaceHeader={
        <WorkspaceHeader title={headerLeading} hidden={chatHasHeader}>
          {headerActions}
        </WorkspaceHeader>
      }
      workspaceLabel="Browser workspace"
      chatSidebarVisible={browser.chatSidebarVisible}
      chatSidebarWidth={browser.chatSidebarWidth}
      onChatSidebarWidthChange={(width) => browser.setChatSidebarWidth(width)}
      terminalDock={terminalDock}
      onHeaderMenu={onHeaderMenu}
      chatSidebar={
        <ChatActionsContext value={chatHasHeader ? headerActions : undefined}>
          {!chatTitle && (
            <header className="box-content flex h-title-bar shrink-0 select-none items-center justify-between gap-3 border-b border-border/65 bg-sidebar/30 px-4 [-webkit-app-region:drag]">
              <strong className="block min-w-0 flex-1 truncate text-xs font-semibold text-foreground">
                {sessionTitle}
              </strong>
            </header>
          )}
          {conversationHeader}
          <div className="min-h-0 flex-1">{conversation}</div>
        </ChatActionsContext>
      }
    />
  );
});
