import { useContext, useLayoutEffect, type ReactNode } from "react";
import { observer, useStore } from "r-state-tree/react";
import type { ChatTranscriptBehavior } from "./chat-transcript";
import type { ChatStore } from "../stores/ChatStore";
import { RootStore } from "../stores/RootStore";
import { nestedTranscriptBehaviorFor } from "../lib/nested-transcript-behavior";
import { Chat } from "./chat";
import { IncomingMessagesBar } from "./incoming-messages";
import { LoadingState } from "./ui/loading-state";
import { BlockingInterviews } from "./blocking-interviews";
import { TranscriptVisibilityContext } from "./transcript-visibility-context";

/** One child-scoped capability assembly across normal, IDE and Browser hosts. */
export const NestedChat = observer(function NestedChat({
  store,
  parentBehavior,
  header,
  composerHeader,
  composerFocusEnabled = true,
  compact = true,
}: {
  store: ChatStore;
  parentBehavior?: ChatTranscriptBehavior;
  header?: ReactNode;
  composerHeader?: ReactNode;
  composerFocusEnabled?: boolean;
  compact?: boolean;
}) {
  const root = useStore(RootStore);
  const { workerTarget, ...behavior } = nestedTranscriptBehaviorFor(root, store, parentBehavior);
  const sideChat = root.props.browserHost
    ? root.discussionNavigationStore.session(store.id)?.model
    : undefined;
  const loading =
    sideChat &&
    !sideChat.transcriptCurrent &&
    !sideChat.observationError &&
    store.parts.length === 0;
  const { parentSessionId, handleId } = workerTarget ?? {};
  const transcriptVisible = useContext(TranscriptVisibilityContext);
  useLayoutEffect(() => {
    // A mounted reader (including a fullscreen artifact's drawer) can outlive
    // the owner's selection. A remembered, unmounted side-panel target cannot.
    if (transcriptVisible && parentSessionId && handleId)
      return root.subagentTranscriptDemand.retain({ parentSessionId, handleId });
  }, [root, parentSessionId, handleId, transcriptVisible]);
  return (
    <Chat
      store={store}
      embedded
      compact={compact}
      header={header}
      composerHeader={
        <>
          {composerHeader}
          <IncomingMessagesBar store={store} />
        </>
      }
      composerFocusEnabled={composerFocusEnabled}
      transcriptBehavior={behavior}
      empty={
        loading && (
          <div className="animate-[fade-in_120ms_ease-out_300ms_both]">
            <LoadingState label="Loading messages" />
          </div>
        )
      }
      composerContent={
        behavior.interviews && (
          <BlockingInterviews
            interviews={behavior.interviews}
            parts={store.parts}
            inlineWidgets={root.inlineWidgetStore}
          />
        )
      }
    />
  );
});
