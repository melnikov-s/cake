import { useContext, useEffect, useMemo } from "react";
import { observer } from "r-state-tree/react";
import { isProjectChatSessionId } from "../../contracts/cake-chats/cake-chat-identity";
import type { AgentActivityEntry } from "../../utils/agent-activity";
import { groupTranscriptParts } from "../../utils/chat-transcript-items";
import { markdownSummary } from "../lib/message-summary";
import type { ChatStore } from "../stores/ChatStore";
import { ChatTranscriptBehaviorContext, UpdateScopeContext } from "./agent-activity-context";
import type { CanonicalTranscriptBehavior } from "./chat-message";
import { ChatTranscriptItem } from "./chat-transcript-item";
import { ConversationMarkdownProvider } from "./conversation-markdown-provider";
import { SessionMessage } from "./session-message";
import { SideChatContext } from "./side-chat-context";
import { Button } from "./ui/button";

const turnText = (entry: AgentActivityEntry) =>
  entry.parts
    .flatMap((part) => (part.kind === "text" && part.text.trim() ? [part.text] : []))
    .join("\n\n");

/** Its own words, because a phone shows no preview beside a title. */
export const backgroundTurnTitle = (entry: AgentActivityEntry) =>
  markdownSummary(turnText(entry)) ?? "Background work";

function EntryItems({
  entry,
  behavior,
}: {
  entry: AgentActivityEntry;
  behavior: CanonicalTranscriptBehavior;
}) {
  return groupTranscriptParts(entry.parts).map((item, index) => (
    <ChatTranscriptItem
      key={item.id}
      itemKey={item.id}
      item={item}
      index={index}
      arriving={false}
      errorFollowsUser={false}
      selected={false}
      behavior={behavior}
      loadingStartedAt={undefined}
    />
  ));
}

const BackgroundTurn = observer(function BackgroundTurn({
  entry,
  behavior,
}: {
  entry: AgentActivityEntry;
  behavior: CanonicalTranscriptBehavior;
}) {
  const text = turnText(entry);
  return (
    <SessionMessage
      label="Background work"
      title={backgroundTurnTitle(entry)}
      preview={text || undefined}
      {...behavior.store.transcriptInteraction.disclosure(entry.id)}
    >
      <EntryItems entry={entry} behavior={behavior} />
    </SessionMessage>
  );
});

/** What agents sent to this chat and what it did about it, newest first. */
export const AgentActivityList = observer(function AgentActivityList({
  store,
}: {
  store: ChatStore;
}) {
  const behavior = useContext(ChatTranscriptBehaviorContext);
  const sideChat = useContext(SideChatContext);
  const canonical = useMemo<CanonicalTranscriptBehavior>(
    () => ({
      store,
      ...behavior,
      hideTodoAssociations: !isProjectChatSessionId(store.id),
      openSideChat: sideChat ? (target) => sideChat.open(target) : undefined,
    }),
    [behavior, sideChat, store],
  );
  const interaction = store.transcriptInteraction;
  const reveal = interaction.activityReveal;
  // The sheet scrolls to the entry in a layout effect, which runs before this one.
  useEffect(() => {
    if (reveal) interaction.completeActivityReveal();
  }, [interaction, reveal]);
  const { history } = store;
  // A reply quotes a loaded message, not one of an older page.
  const older = useMemo<CanonicalTranscriptBehavior>(
    () => ({ ...canonical, onReplyToMessage: undefined }),
    [canonical],
  );
  const loaded = new Set(store.parts);
  const behaviorFor = ({ parts }: AgentActivityEntry) =>
    parts.every((part) => loaded.has(part)) ? canonical : older;
  return (
    <ConversationMarkdownProvider
      workspacePath={behavior.workspacePath}
      projectPath={behavior.projectPath}
      stateSessionId={behavior.messageReferenceSessionId}
    >
      <UpdateScopeContext value="activity">
        <div role="list" aria-label="Agent activity" className="chat-layout-compact min-w-0">
          {store.agentActivity.toReversed().map((entry) => (
            <div key={entry.id} role="listitem" data-inset-item={entry.id} className="min-w-0">
              {entry.kind === "turn" ? (
                <div className="pb-2">
                  <BackgroundTurn entry={entry} behavior={behaviorFor(entry)} />
                </div>
              ) : (
                <EntryItems entry={entry} behavior={behaviorFor(entry)} />
              )}
            </div>
          ))}
        </div>
      </UpdateScopeContext>
      {history?.hasMore && (
        <Button
          variant="ghost"
          size="sm"
          className="w-full"
          disabled={history.loading}
          onClick={() => void history.load()}
        >
          {history.loading ? "Loading earlier activity…" : "Load earlier activity"}
        </Button>
      )}
    </ConversationMarkdownProvider>
  );
});
