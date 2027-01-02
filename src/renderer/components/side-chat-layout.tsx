import { useCallback, useContext, useId, type ReactNode } from "react";
import { ConversationFocusContext } from "../lib/conversation-focus-context";
import { observer, useOptionalStore } from "r-state-tree/react";
import { AccessoryPanelLayout } from "@/components/ui/accessory-panel-layout";
import { SidePanel } from "@/components/ui/side-panel";
import { PaneTabs } from "@/components/ui/pane-tabs";
import { Button } from "@/components/ui/button";
import { RootStore } from "../stores/RootStore";
import { CakeChatSessionStore } from "../stores/CakeChatSessionStore";
import type { ChatStore } from "../stores/ChatStore";
import type { SideChatStore } from "../stores/SideChatStore";
import { SideChatContext } from "./side-chat-context";
import { useChatTitle } from "./conversation-title";
import { ArtifactMenuSurface } from "./artifact-menu-surface";
import { ModelSummary } from "./model-summary";
import { SideChatsMenu } from "./side-chats-menu";
import { SessionChangesPanel } from "./session-changes-panel";
import { cn } from "@/lib/utils";
import { IconButton } from "./ui/icon-button";
import { CheckIcon, MergeResolveIcon, ReloadIcon } from "./ui/icons";

export const SideChatLayout = observer(function SideChatLayout({
  store,
  children,
  renderChat,
  hideArtifact = false,
}: {
  store: SideChatStore;
  children: ReactNode;
  /** `main` is false in the side panel, which has its own title. */
  renderChat(store: ChatStore, composerHeader: ReactNode, main: boolean): ReactNode;
  /** Fullscreen already hosts this artifact; do not recursively render it in its chat drawer. */
  hideArtifact?: boolean;
}) {
  const focusConversation = useContext(ConversationFocusContext);
  const root = useOptionalStore(RootStore);
  const chatTitle = useChatTitle();
  const owner = root?.workspaceSession;
  // The to-do bar above this layout already names the chat and has its buttons.
  const todoBar = owner instanceof CakeChatSessionStore && owner.todos.openSubject !== undefined;
  const target = hideArtifact && store.target?.artifact ? undefined : store.target;
  const parentChatStore = target?.chatStore ? target.parentChatStore : undefined;
  const registerPrimaryVisibility = useCallback(
    (isVisible: () => boolean) => {
      // Fullscreen readers share this Store but are dismissed before capture handoff.
      if (hideArtifact) return () => {};
      return store.registerPrimaryChatVisibility(() => !parentChatStore && isVisible());
    },
    [store, parentChatStore, hideArtifact],
  );
  const tabId = useId();
  const panelId = `${tabId}-panel`;
  const tabs = store.tabs;
  const selectedTab =
    target?.navigationTarget?.kind === "side-chat" ? target.navigationTarget.threadId : undefined;
  const showTabs = tabs.length > 1 && selectedTab !== undefined;
  const model = target?.model?.();
  const title = target?.currentTitle?.() ?? target?.title ?? "";
  const isSideChat = Boolean(
    target && (target.pending || (target.chatStore && !target.key.startsWith("subagent:"))),
  );
  const showExitActions = isSideChat && Boolean(target?.resolve);
  const dockActions = Boolean(
    target?.chatStore?.composerVisible && (target.merge || showExitActions),
  );
  const mergeAction = target?.merge && (
    <Button
      variant={showExitActions ? "default" : "outline"}
      size="sm"
      className={showExitActions ? "flex-1 gap-1.5" : "gap-1.5"}
      disabled={store.resolving}
      aria-busy={target.merge.pending}
      onClick={async () => {
        const merged = await target.merge?.run();
        if (merged && store.target === target) store.closeRemovedTab();
      }}
    >
      <MergeResolveIcon />
      {target.merge.label}
    </Button>
  );
  const actions = (
    <div
      data-slot="side-chat-actions"
      role="group"
      aria-label="Side chat actions"
      className={cn(
        "flex shrink-0 flex-wrap items-center justify-end gap-2",
        dockActions ? "pb-composer-gap" : "border-t border-border/65 bg-sidebar/30 px-3 py-2",
      )}
    >
      {mergeAction}
      {showExitActions && (
        <Button
          variant="outline"
          size="sm"
          className="flex-1 gap-1.5"
          disabled={store.resolving || target?.merge?.pending}
          onClick={() => void store.closeAndResolve()}
        >
          <CheckIcon />
          Close and resolve
        </Button>
      )}
    </div>
  );
  const composerHeader = dockActions && actions;
  // Subagents retain their focused presentation; user side chats use the responsive accessory.
  if (focusConversation && target?.chatStore && target.key.startsWith("subagent:"))
    return (
      <SideChatContext.Provider value={store}>
        <section
          data-slot="focused-secondary-conversation"
          aria-label={title}
          className="flex h-full min-h-0 min-w-0 flex-col"
        >
          <div className="min-h-0 flex-1">{renderChat(target.chatStore, composerHeader, true)}</div>
        </section>
      </SideChatContext.Provider>
    );
  return (
    <SideChatContext.Provider value={store}>
      <AccessoryPanelLayout
        dataSlot="side-chat-layout"
        replacementHeader={hideArtifact || todoBar ? undefined : chatTitle}
        open={Boolean(target)}
        registerPrimaryVisibility={registerPrimaryVisibility}
        width={target?.changes?.width ?? store.width}
        resizeLabel={target?.changes ? "Resize changes" : "Resize side chat"}
        onWidthChange={(width) =>
          target?.changes ? target.changes.setWidth(width) : store.setWidth(width)
        }
        panel={
          target?.artifact ? (
            <ArtifactMenuSurface paneStore={target.artifact} />
          ) : target ? (
            <SidePanel
              title={title}
              compact={isSideChat}
              className={isSideChat ? "side-chat-panel" : undefined}
              eyebrow={isSideChat ? "Side Chat" : target.eyebrow?.()}
              closeLabel={isSideChat ? "Close side chat" : undefined}
              onClose={() => store.close()}
              headerActions={
                target.changes ? (
                  <IconButton
                    tooltip="Refresh changes"
                    disabled={target.changes.loading}
                    onClick={() => void target.changes?.refresh()}
                  >
                    <ReloadIcon />
                  </IconButton>
                ) : (
                  <>
                    {target.navigationTarget?.kind === "side-chat" && (
                      <SideChatsMenu store={{ sessionId: target.navigationTarget.sessionId }} />
                    )}
                    {model && <ModelSummary {...model} className="max-w-[65%]" />}
                    {!dockActions && !showExitActions && mergeAction}
                  </>
                )
              }
            >
              <div className="flex h-full min-h-0 min-w-0 flex-col">
                {showTabs && (
                  <PaneTabs
                    id={tabId}
                    label="Side chats"
                    items={tabs}
                    value={selectedTab}
                    panelId={panelId}
                    onValueChange={(threadId) => store.selectTab(threadId)}
                  />
                )}
                {showExitActions && !dockActions && actions}
                <div
                  key={target.key}
                  id={panelId}
                  role={showTabs ? "tabpanel" : undefined}
                  aria-labelledby={showTabs ? `${tabId}-${selectedTab}` : undefined}
                  className="min-h-0 min-w-0 flex-1"
                >
                  {target.pending ? (
                    <div className="flex flex-col gap-3 p-3">
                      <p role="status" className="text-xs text-muted-foreground">
                        {target.pending.message()}
                      </p>
                      {target.pending.retry && (
                        <Button variant="outline" size="sm" onClick={target.pending.retry}>
                          Retry opening
                        </Button>
                      )}
                    </div>
                  ) : target.changes ? (
                    <SessionChangesPanel store={target.changes} />
                  ) : (
                    renderChat(target.chatStore, composerHeader, false)
                  )}
                </div>
              </div>
            </SidePanel>
          ) : null
        }
      >
        {target?.chatStore && target.parentChatStore
          ? renderChat(target.parentChatStore, null, true)
          : children}
      </AccessoryPanelLayout>
    </SideChatContext.Provider>
  );
});
