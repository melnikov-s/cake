import type { ComponentProps, ReactNode } from "react";
import type { Store } from "r-state-tree";
import { observer, StoreProvider } from "r-state-tree/react";
import { Chat } from "./chat";
import { NestedChat } from "./nested-chat";
import { useChatTitle } from "./conversation-title";
import { SideChatLayout } from "./side-chat-layout";
import type { ChatStore } from "../stores/ChatStore";
import type { SideChatStore } from "../stores/SideChatStore";

export type ConversationChatProps = Omit<ComponentProps<typeof Chat>, "store">;

export type PrimarySessionStore = Store & {
  readonly conversationSessionStore: {
    readonly chatStore: ChatStore;
    readonly sideChatStore: SideChatStore;
  };
};

/** Keep loading/readiness reads in this pane’s own observed render, not a layout callback. */
export const FocusedConversationPane = observer(function FocusedConversationPane<
  T extends PrimarySessionStore,
>({
  session,
  chatProps,
  wrapPane,
}: {
  session: T;
  chatProps(session: T): ConversationChatProps;
  wrapPane?(session: T, children: ReactNode): ReactNode;
}) {
  const props = chatProps(session);
  const header = useChatTitle();
  const conversation = (
    <SideChatLayout
      store={session.conversationSessionStore.sideChatStore}
      renderChat={(sideChatStore, composerHeader, main) => (
        <NestedChat
          store={sideChatStore}
          header={main && header}
          composerHeader={composerHeader}
          composerFocusEnabled
          parentBehavior={props.transcriptBehavior}
        />
      )}
    >
      <Chat
        store={session.conversationSessionStore.chatStore}
        header={header}
        composerFocusEnabled
        {...props}
      />
    </SideChatLayout>
  );
  return (
    <StoreProvider store={session}>
      {wrapPane ? wrapPane(session, conversation) : conversation}
    </StoreProvider>
  );
});
