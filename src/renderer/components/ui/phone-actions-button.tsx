import { useTouchLayout } from "@/lib/phone-layout";
import { IconButton } from "./icon-button";
import { MoreIcon } from "./icons";

/** A visible route to a context menu on phones and other touch screens: iOS sends no
 * `contextmenu` for a long press. */
export function PhoneActionsButton({
  label,
  popup = "dialog",
  className,
  onOpen,
}: {
  label: string;
  popup?: "dialog" | "menu";
  className?: string;
  onOpen(x: number, y: number): void;
}) {
  if (!useTouchLayout()) return null;
  return (
    <IconButton
      ariaLabel={label}
      aria-haspopup={popup}
      className={className}
      onClick={(event) => {
        // The row around it, or the drawer, must not take this as a choice of destination.
        event.stopPropagation();
        const rect = event.currentTarget.getBoundingClientRect();
        onOpen(rect.right, rect.bottom);
      }}
    >
      <MoreIcon />
    </IconButton>
  );
}
