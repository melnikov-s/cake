import { observer } from "r-state-tree/react";
import {
  WAITING_QUESTION,
  type ConversationModeStore,
  type ConversationModeTarget,
} from "../stores/ConversationModeStore";
import { Button } from "./ui/button";
import { IconButton } from "./ui/icon-button";
import { SpeakerOffIcon } from "./ui/icons";
import { VoiceConversationControls } from "./ui/voice-conversation-controls";
import { VoiceMessageControls } from "./ui/voice-message-controls";

/** Shown while the user has said something that is not sent, in the chat and on a widget. */
export const UnsentVoiceControls = observer(function UnsentVoiceControls({
  conversation,
  subtle,
  className,
}: {
  conversation: ConversationModeStore;
  subtle?: boolean;
  className?: string;
}) {
  return (
    <VoiceMessageControls
      canClear={conversation.canClear}
      canSend={conversation.canSend}
      sending={conversation.sendPending}
      onClear={() => conversation.clearUnsent()}
      onSend={() => conversation.sendNow()}
      subtle={subtle}
      className={className}
    />
  );
});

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
      {/* Also while a widget holds the words: the chat can cover the widget's own controls. */}
      {selected && <UnsentVoiceControls conversation={conversation} subtle />}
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
    <IconButton
      tooltip="Stop answer"
      className="rounded-full bg-accent/10 text-accent hover:bg-accent/20 hover:text-accent active:bg-accent/25"
      onClick={() => conversation.interrupt()}
    >
      <SpeakerOffIcon />
    </IconButton>
  );
});

const noticeClass = "flex items-center gap-2 px-2 pb-2 text-xs text-muted-foreground";
const noticeButtonClass = "h-6 shrink-0 px-2 font-normal";

/** Above the words that Cake holds back: the user stopped in the middle of a sentence, or it is not
 * their turn. */
export const VoiceWaitingNotice = observer(function VoiceWaitingNotice({
  conversation,
  target,
}: {
  conversation: ConversationModeStore;
  target: ConversationModeTarget;
}) {
  // A widget that has joined holds the words, and shows it in its own toolbar.
  const reason = conversation.keepsWords
    ? "Sent when the agent is done"
    : conversation.waitingForMore
      ? WAITING_QUESTION
      : undefined;
  if (!reason || conversation.turns || conversation.sessionId !== target.sessionId) return null;
  return (
    <div className={noticeClass} role="status">
      <span className="min-w-0">{reason}</span>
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
