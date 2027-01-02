import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../../stores/RootStore";
import { meaningfulSessionTitle } from "../../lib/session-source-label";
import { ScheduledRows } from "../scheduled-prompts";
import { Button } from "../ui/button";
import { AutomationGroupHeading } from "./automation-group-heading";

function chatName(root: RootStore, sessionId: string) {
  const chat = root.cakeChatCatalogModel.sessions.find((item) => item.sessionId === sessionId);
  // Names of other projects' sessions load once the tab is open.
  if (!chat)
    return (
      meaningfulSessionTitle(root.sessionMetadataStore.sessionTitle(sessionId), sessionId) ??
      "Session"
    );
  return chat.projectPath
    ? `${root.projectCatalogStore.nameForPath(chat.projectPath)} / Project Chat`
    : "Cake Chat";
}

/** Messages and model changes that wait in the project's chats, or in any chat. */
export const WaitingInChats = observer(function WaitingInChats() {
  const root = useStore(RootStore);
  const store = root.automationsStore.waiting;
  if (store.messages.length === 0) return null;
  return (
    <section aria-label="Waiting in chats">
      <AutomationGroupHeading label="Waiting in chats" count={store.messages.length} />
      <div role="list" className="grid grid-cols-1 gap-1">
        <ScheduledRows
          store={store}
          chat={({ targetSessionId }) => (
            <Button
              variant="link"
              size="inline"
              className="min-w-0 shrink truncate font-normal text-inherit"
              onClick={() => void root.navigationStore.openSession(targetSessionId)}
            >
              {chatName(root, targetSessionId)}
            </Button>
          )}
        />
      </div>
    </section>
  );
});
