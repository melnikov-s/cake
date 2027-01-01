import { observer } from "r-state-tree/react";
import {
  WAITING_QUESTION,
  type ConversationModeStore,
  type ConversationModeTarget,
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
    <>
      <VoiceConversationControls
        active={selected && conversation.phase === "active"}
        preparing={selected && conversation.phase === "preparing"}
        reconnecting={selected && conversation.reconnecting}
        loadingVoice={selected && conversation.loadingVoice}
        muted={conversation.muted}
        sendProgress={selected ? conversation.sendProgress : undefined}
        onCancelSend={() => conversation.cancelPendingSend()}
        disabled={!target.canEnter()}
        onEnter={() => void conversation.enter(target)}
        onMute={(muted) => void conversation.setMuted(muted)}
        onExit={() => void conversation.exit()}
      />
      {selected && <StopAnswerButton conversation={conversation} />}
    </>
  );
});

/** The only way to silence an answer that speech can't interrupt, without ending voice mode. */
export const StopAnswerButton = observer(function StopAnswerButton({
  conversation,
}: {
  conversation: ConversationModeStore;
}) {
  if (conversation.interruptible || !conversation.speaking) return null;
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      className="shrink-0"
      onClick={() => conversation.interrupt()}
    >
      Stop answer
    </Button>
  );
});

const noticeClass = "flex items-center gap-2 px-2 pb-2 text-xs text-muted-foreground";
const noticeButtonClass = "h-6 shrink-0 px-2 font-normal";

/** Above the words that Cake holds back, because the user stopped in the middle of a sentence. */
export const VoiceWaitingNotice = observer(function VoiceWaitingNotice({
  conversation,
  target,
}: {
  conversation: ConversationModeStore;
  target: ConversationModeTarget;
}) {
  // A widget that has joined holds the words, and asks in its own toolbar.
  const waiting =
    conversation.waitingForMore &&
    !conversation.turns &&
    conversation.sessionId === target.sessionId;
  if (!waiting) return null;
  return (
    <div className={noticeClass} role="status">
      <span className="min-w-0">{WAITING_QUESTION}</span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={noticeButtonClass}
        onClick={() => void conversation.sendNow()}
      >
        Send now
      </Button>
    </div>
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
    <div className={noticeClass} role="status">
      <span className="min-w-0">{message}</span>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={noticeButtonClass}
        onClick={() => conversation.dismissStopNotice()}
      >
        Dismiss
      </Button>
    </div>
  );
});
