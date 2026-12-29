import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";
import { TooltipBubble, useTooltip } from "./tooltip";
import { LinkIcon } from "./icons";

export type LinkProps = ComponentProps<"a"> & {
  /** The tooltip. The address by default; an empty string for none. */
  title?: string;
  /** A quiet affordance for navigable prose, without changing inline wrapping. */
  showIcon?: boolean;
  /** There is nothing to open yet. The text keeps its tooltip, also by keyboard, but is no link. */
  disabled?: boolean;
};

/** Shared inline navigation, independent of the destination's owning surface. */
export function Link({
  className,
  href,
  title,
  children,
  showIcon = false,
  disabled = false,
  onMouseEnter,
  onMouseLeave,
  onMouseDown,
  onFocus,
  onBlur,
  onClick,
  onKeyDown,
  ...props
}: LinkProps) {
  const { anchor, hide, show } = useTooltip();
  const destination = title ?? href;
  return (
    <>
      <a
        {...props}
        // Without an address this element has no link role and Enter does nothing. It stays the same
        // element, so that focus and an open tooltip survive when there is something to open.
        href={disabled ? undefined : href}
        tabIndex={disabled ? 0 : props.tabIndex}
        aria-description={destination || undefined}
        className={cn(
          "cursor-pointer font-semibold text-inherit underline decoration-solid decoration-current underline-offset-4 hover:decoration-2 focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
          disabled && "cursor-default decoration-dashed hover:decoration-auto",
          className,
        )}
        onMouseEnter={(event) => {
          // A title can arrive while the pointer already rests here.
          show(event.currentTarget);
          onMouseEnter?.(event);
        }}
        onMouseLeave={(event) => {
          hide();
          onMouseLeave?.(event);
        }}
        onMouseDown={(event) => {
          hide();
          onMouseDown?.(event);
        }}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) show(event.currentTarget);
          onFocus?.(event);
        }}
        onBlur={(event) => {
          hide();
          onBlur?.(event);
        }}
        onClick={(event) => {
          hide();
          if (!disabled) onClick?.(event);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") hide();
          onKeyDown?.(event);
        }}
      >
        {children}
        {showIcon && href && !disabled && (
          <LinkIcon className="ms-0.5 inline size-[0.75em] align-[-0.125em] opacity-60" />
        )}
      </a>
      {destination && anchor && (
        <TooltipBubble
          label={destination}
          anchor={anchor}
          wrap
          className="[overflow-wrap:anywhere]"
        />
      )}
    </>
  );
}
