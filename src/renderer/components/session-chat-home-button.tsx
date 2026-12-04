import type { Ref } from "react";
import { observer, useStore } from "r-state-tree/react";
import { RootStore } from "../stores/RootStore";
import { IconButton } from "./ui/icon-button";
import { ArrowLeftIcon } from "./ui/icons";

export function SessionBackButton({
  ref,
  destination,
  onClick,
  pending,
}: {
  ref?: Ref<HTMLButtonElement>;
  destination: string;
  onClick(): void;
  pending?: boolean;
}) {
  return (
    <IconButton
      ref={ref}
      data-slot="session-chat-home"
      className="rounded-full bg-sidebar/80 ring-1 ring-border/65"
      tooltip={`Back to ${destination}`}
      aria-disabled={pending || undefined}
      onClick={onClick}
    >
      <ArrowLeftIcon />
    </IconButton>
  );
}

/** A quiet, direct route out of a session to its owning conversation home. */
export const SessionChatHomeButton = observer(function SessionChatHomeButton({
  floating = false,
}: {
  floating?: boolean;
} = {}) {
  const root = useStore(RootStore);
  const navigation = root.navigationStore;
  const home = navigation.sessionChatHome;
  if (!home) return null;
  const destination = home.sourceSessionId
    ? "source conversation"
    : home.projectPath
      ? `Project Chat for ${root.projectCatalogStore.nameForPath(home.projectPath)}`
      : "Cake Chat";
  return (
    <nav
      aria-label="Session home"
      className={
        floating ? "absolute left-4 top-2 z-20 flex h-8 items-center" : "flex shrink-0 items-center"
      }
    >
      <SessionBackButton
        destination={destination}
        onClick={() => void navigation.returnToChatHome()}
      />
    </nav>
  );
});
