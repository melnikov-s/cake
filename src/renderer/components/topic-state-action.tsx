import { observer } from "r-state-tree/react";
import type { MessageTopic } from "../../contracts/cake-chats/project-chat-topic";
import type { TranscriptInteractionStore } from "../stores/TranscriptInteractionStore";
import { CheckIcon, RestoreIcon } from "./ui/icons";
import { IconButton } from "./ui/icon-button";

/** Topics close and reopen from their heading the way to-dos do. */
export const TopicStateAction = observer(function TopicStateAction({
  topic,
  title,
  store,
}: {
  topic: MessageTopic;
  title: string;
  store: TranscriptInteractionStore;
}) {
  const closed = topic.state === "resolved";
  return (
    <>
      {closed && <span className="shrink-0 text-xs text-muted-foreground">Closed</span>}
      {store.canSetTopicState && (
        <IconButton
          iconSize="inline"
          disabled={store.changingTopic}
          tooltip={`${closed ? "Reopen" : "Close"} topic: ${title}`}
          className="opacity-0 disabled:opacity-0 group-hover/task-heading:opacity-100 group-hover/task-heading:disabled:opacity-30 group-has-[:focus-visible]/task-heading:opacity-100 group-has-[:focus-visible]/task-heading:disabled:opacity-30 [@media(pointer:coarse)]:opacity-100 [@media(pointer:coarse)]:disabled:opacity-30"
          onClick={(event) => {
            event.stopPropagation();
            void store.setTopicState({ id: topic.id, state: closed ? "active" : "resolved" });
          }}
        >
          {closed ? <RestoreIcon /> : <CheckIcon />}
        </IconButton>
      )}
    </>
  );
});
