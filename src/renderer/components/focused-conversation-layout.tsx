import { useContext, type ReactNode } from "react";
import { observer } from "r-state-tree/react";
import { LoadingState } from "@/components/ui/loading-state";
import { SessionChatHomeButton } from "./session-chat-home-button";
import { WorkspaceActions, WorkspaceChromeContext, WorkspaceHeader } from "./ui/workspace-header";
import { cn } from "@/lib/utils";
import { ConversationErrorBoundary } from "./conversation-error-boundary";
import { ConversationViewError } from "./conversation-view-error";
import type { SessionLayoutStore } from "../stores/SessionLayoutStore";
import {
  FocusedConversationPane,
  type ConversationChatProps,
  type PrimarySessionStore,
} from "./focused-conversation-pane";

interface FocusedConversationLayoutProps<T extends PrimarySessionStore> {
  store: SessionLayoutStore;
  findSession(sessionId: string): T | undefined;
  chatProps(session: T): ConversationChatProps;
  title(sessionId: string): string;
  titleLeading?(sessionId: string): ReactNode;
  renderTitle?(sessionId: string): ReactNode;
  loadingLabel: string;
  /** The frameless drop-down retains its existing one-row destination/title chrome. */
  compactHeader?: boolean;
  renderHeader(session: T): ReactNode;
  wrapPane?(session: NoInfer<T>, children: ReactNode): ReactNode;
  /** Passive interaction scrolls or presses a key; clicking is not passive. */
  onInteract?(sessionId: string, passive: boolean): void;
}

export const FocusedConversationLayout = observer(function FocusedConversationLayout<
  T extends PrimarySessionStore,
>(props: FocusedConversationLayoutProps<T>) {
  const sessionId = props.store.focusedSessionId;
  if (!sessionId) return null;
  return (
    <ConversationErrorBoundary
      sessionId={sessionId}
      version={sessionId}
      fallback={(error, retry) => (
        <ConversationViewError
          title="This chat could not be shown"
          error={error}
          sessionId={sessionId}
          onRetry={retry}
        />
      )}
    >
      <FocusedConversationView {...props} />
    </ConversationErrorBoundary>
  );
});

const FocusedConversationView = observer(function FocusedConversationView<
  T extends PrimarySessionStore,
>({
  store,
  findSession,
  chatProps,
  title,
  titleLeading,
  renderTitle,
  loadingLabel,
  compactHeader = false,
  renderHeader,
  wrapPane,
  onInteract,
}: FocusedConversationLayoutProps<T>) {
  const titleInChat = useContext(WorkspaceChromeContext)?.titleInChat;
  const showPaneHeader = compactHeader || !titleInChat;
  const sessionId = store.focusedSessionId;
  if (!sessionId) return null;
  const session = findSession(sessionId);
  const actions = session && renderHeader(session);
  return (
    <section
      data-slot="session-pane"
      data-session-id={sessionId}
      data-focused="true"
      className={cn(
        "group/pane @container/session-pane relative grid h-full min-h-0 min-w-0 overflow-hidden bg-background",
        showPaneHeader ? "grid-rows-[auto_minmax(0,1fr)]" : "grid-rows-[minmax(0,1fr)]",
      )}
      onWheelCapture={() => onInteract?.(sessionId, true)}
      onKeyDownCapture={() => onInteract?.(sessionId, true)}
      onPointerDownCapture={() => onInteract?.(sessionId, false)}
    >
      {showPaneHeader ? (
        <WorkspaceHeader
          compact={compactHeader}
          titleLeading={compactHeader ? titleLeading?.(sessionId) : <SessionChatHomeButton />}
          title={
            renderTitle ? (
              renderTitle(sessionId)
            ) : (
              <strong className="min-w-0 flex-1 truncate text-sm font-semibold">
                {title(sessionId)}
              </strong>
            )
          }
        >
          {actions}
        </WorkspaceHeader>
      ) : (
        <WorkspaceActions>
          <SessionChatHomeButton />
          {actions}
        </WorkspaceActions>
      )}
      <div className="h-full min-h-0 min-w-0 overflow-hidden">
        {session ? (
          <FocusedConversationPane
            key={sessionId}
            session={session}
            chatProps={chatProps}
            wrapPane={wrapPane}
          />
        ) : (
          <LoadingState label={loadingLabel} />
        )}
      </div>
    </section>
  );
});
