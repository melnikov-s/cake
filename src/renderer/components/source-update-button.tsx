import { observer, useStore } from "r-state-tree/react";
import type { SourceUpdateStatus } from "../../contracts/application/source-update";
import { cn } from "../lib/utils";
import { RootStore } from "../stores/RootStore";
import { IconButton } from "./ui/icon-button";
import { CautionIcon, ReloadIcon, UpdateIcon } from "./ui/icons";

export const sourceUpdateSteps = {
  dependencies: "Installing dependencies",
  build: "Building",
  restart: "Restarting",
} as const;

const tooltip = (update: Exclude<SourceUpdateStatus, { status: "none" }>) =>
  update.status === "available"
    ? `Update Cake, ${update.commits} new ${update.commits === 1 ? "commit" : "commits"}`
    : update.status === "updating"
      ? `Updating Cake, ${sourceUpdateSteps[update.step].toLowerCase()}`
      : "Update failed";

/** Only there while the checkout that Cake runs from has something newer. */
export const SourceUpdateButton = observer(function SourceUpdateButton({
  labelled = false,
}: {
  /** Adds the word "Update". The width and the word stay the same in every state, so nothing moves. */
  labelled?: boolean;
}) {
  const store = useStore(RootStore).sourceUpdateStore;
  const { update } = store;
  if (update.status === "none") return null;
  return (
    <IconButton
      data-slot="source-update"
      tooltip={tooltip(update)}
      aria-haspopup="dialog"
      className={cn(
        labelled &&
          "flex w-(--source-update-width) items-center justify-center gap-1.5 text-xs font-medium",
        update.status === "available" && "text-accent hover:text-accent",
        update.status === "failed" && "text-destructive hover:text-destructive",
      )}
      onClick={() => store.open()}
    >
      {update.status === "updating" ? (
        <span className="motion-safe:animate-spin">
          <ReloadIcon size={18} />
        </span>
      ) : update.status === "failed" ? (
        <CautionIcon size={18} />
      ) : (
        <UpdateIcon size={18} />
      )}
      {labelled && <span>Update</span>}
    </IconButton>
  );
});
