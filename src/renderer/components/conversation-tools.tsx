import { observer, useStore } from "r-state-tree/react";
import { CakeChatSessionStore } from "../stores/CakeChatSessionStore";
import type { ProjectSessionStore } from "../stores/ProjectSessionStore";
import { RootStore } from "../stores/RootStore";
import { SideChatsMenu } from "./side-chats-menu";
import { TerminalButton } from "./terminal-button";

/** A conversation's Terminal and side chats, at the end of the row that names it. */
export const ConversationTools = observer(function ConversationTools({
  session,
  onOpen,
}: {
  session: ProjectSessionStore | CakeChatSessionStore;
  /** Reveals the owning chat, where it may be hidden, for the side chat to show in. */
  onOpen?(): void;
}) {
  const root = useStore(RootStore);
  const permanent = session instanceof CakeChatSessionStore;
  if (!permanent && session.isForkPreview) return null;
  const terminal =
    permanent ||
    (!session.remoteWorkspace && !root.sessionCatalogStore.find(session.sessionId)?.resolved);
  const sideChats = !permanent || root.mergeQueueStore.shownProject === undefined;
  return (
    <>
      {terminal && <TerminalButton />}
      {sideChats && <SideChatsMenu store={session} countPlacement="inline" onOpen={onOpen} />}
    </>
  );
});
