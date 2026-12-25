import { IconButton } from "./icon-button";
import { InfoIcon } from "./icons";
import { TooltipBubble, useTooltip } from "./tooltip";
import { cn } from "@/lib/utils";

/** Secondary explanation beside a label, shown on hover, keyboard focus or tap. */
export function HelpTip({
  id,
  subject,
  text,
  className,
}: {
  /** Lets the described control reference the same text. */
  id?: string;
  subject: string;
  text: string;
  className?: string;
}) {
  const { anchor, hide, show } = useTooltip();
  return (
    <>
      <IconButton
        ariaLabel={`About ${subject}`}
        aria-description={text}
        iconSize="inline"
        className={cn(
          "size-5 [@media(pointer:coarse)]:min-h-7 [@media(pointer:coarse)]:min-w-7",
          className,
        )}
        onMouseEnter={(event) => show(event.currentTarget)}
        onMouseLeave={hide}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) show(event.currentTarget);
        }}
        onBlur={hide}
        onClick={(event) => show(event.currentTarget)}
      >
        <InfoIcon />
      </IconButton>
      {id && (
        <span id={id} hidden>
          {text}
        </span>
      )}
      {anchor && (
        <TooltipBubble label={text} anchor={anchor} wrap className="font-normal leading-snug" />
      )}
    </>
  );
}
