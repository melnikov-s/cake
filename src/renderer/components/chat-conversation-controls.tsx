import { observer } from "r-state-tree/react";
import type {
  ConversationModeStore,
  ConversationModeTarget,
} from "../stores/ConversationModeStore";
import { Button } from "./ui/button";
import { VoiceConversationControls } from "./ui/voice-conversation-controls";

export const ChatConversationControls = observer(function ChatConversationControls({
  conversation,
  target,
}: {
  conversation: ConversationModeStore;
  target: ConversationModeTarget;
}) {
  if (!conversation.enabled) return null;
  const selected = conversation.sessionId === target.sessionId;
  return (
    <VoiceConversationControls
      active={selected && conversation.phase === "active"}
      preparing={selected && conversation.phase === "preparing"}
      reconnecting={selected && conversation.reconnecting}
      loadingVoice={selected && conversation.loadingVoice}
      muted={conversation.muted}
      waitingForMore={selected && conversation.waitingForMore}
      sendProgress={selected ? conversation.sendProgress : undefined}
      onCancelSend={() => conversation.cancelPendingSend()}
      disabled={!target.canEnter()}
      onEnter={() => void conversation.enter(target)}
      onMute={(muted) => void conversation.setMuted(muted)}
      onExit={() => void conversation.exit()}
    />
  );
});

/** Stays until the user has read it: voice mode often ends while they look elsewhere. */
export const VoiceStopNotice = observer(function VoiceStopNotice({
  conversation,
  target,
}: {
  conversation: ConversationModeStore;
  target: ConversationModeTarget;
}) {
  const message = conversation.stopNotice(target.sessionId);
  if (!message) return null;
  return (
    <div className="flex items-center gap-2 px-2 pb-2 text-xs text-muted-foreground" role="status">
      <span className="min-w-0">{message}</span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-6 shrink-0 px-2 font-normal"
        onClick={() => conversation.dismissStopNotice()}
      >
        Dismiss
      </Button>
    </div>
  );
});
