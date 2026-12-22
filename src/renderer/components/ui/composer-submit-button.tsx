import { IconButton, type IconButtonProps } from "./icon-button";
import { SendIcon } from "./icons";
import { cn } from "@/lib/utils";

/** Shared submit treatment for chat and annotation composers. */
export function ComposerSubmitButton(
  props: IconButtonProps & { type?: "submit"; children?: never },
) {
  return (
    <IconButton
      {...props}
      type="submit"
      className={cn(
        "size-7 rounded-full bg-accent text-accent-foreground shadow-[inset_0_1px_0_rgb(255_255_255/0.25),0_2px_8px_color-mix(in_oklab,var(--accent)_35%,transparent)] hover:brightness-110 disabled:opacity-40",
        props.className,
      )}
    >
      <SendIcon />
    </IconButton>
  );
}
