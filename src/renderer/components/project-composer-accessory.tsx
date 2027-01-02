import { Avatar } from "@/components/ui/avatar";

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
        data-tooltip="Resolved session"
      />
    ),
  };
}
