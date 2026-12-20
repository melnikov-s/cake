import { useRef } from "react";
import { observer, useStore } from "r-state-tree/react";
import { Avatar } from "@/components/ui/avatar";
import { SessionAssistantPopover } from "@/components/session-assistant";
import { RootStore } from "../stores/RootStore";
import type { ProjectSessionStore } from "../stores/ProjectSessionStore";

export function projectComposerAccessory(sessionId: string) {
  return {
    visible: true,
    content: (
      <Avatar
        kind="session"
        seed={sessionId}
        resolved
        className="size-7"
        role="img"
        aria-label="Resolved session"
        title="Resolved session"
      />
    ),
  };
}

// The companion shortcut still needs a popup anchor, not a toolbar slot.
export const ProjectCompanion = observer(function ProjectCompanion({
  session,
}: {
  session: ProjectSessionStore;
}) {
  const root = useStore(RootStore);
  const anchorRef = useRef<HTMLSpanElement>(null);
  return (
    <>
      <span ref={anchorRef} aria-hidden="true" className="absolute size-0" />
      <SessionAssistantPopover
        store={root.sessionAssistantStore}
        seed={session.sessionId}
        anchorRef={anchorRef}
        restoreFocus={() =>
          session.conversationSessionStore.composerStore.draftStore.requestFocus()
        }
      />
    </>
  );
});
