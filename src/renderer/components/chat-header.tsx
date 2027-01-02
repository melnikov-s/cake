import { useContext, useLayoutEffect, useRef, type ReactNode } from "react";
import { ChatActionsContext } from "./ui/workspace-header";

/** Total height the header covers, for content that must start or stop below it. */
export const chatHeaderSpaceClassName = "h-[calc(3rem+1px)] touch:h-[calc(4rem+1px)]";

/** The header's surface, on the transcript's scroller. It is opaque, so a dark image scrolling
 * under the row does not show between its parts. It sits over messages, but under section headings
 * (which the list stacks from 1000), so a heading joining the row is never behind it. The
 * scrollbar starts below the header, whose buttons would cover it. */
export const chatHeaderSurfaceClassName =
  "before:pointer-events-none before:sticky before:top-0 before:z-999 before:-mb-[calc(3rem+1px)] before:block before:h-[calc(3rem+1px)] touch:before:-mb-[calc(4rem+1px)] touch:before:h-[calc(4rem+1px)] before:bg-background before:content-[''] [&::-webkit-scrollbar-track]:mt-[calc(3rem+1px)] touch:[&::-webkit-scrollbar-track]:mt-[calc(4rem+1px)]";

/** The conversation's identity and buttons, on the row where its transcript pins section headings.
 *
 * It sits outside the transcript so scrolling and loading never remount it. While a heading
 * holds the row (`data-heading-pinned` on the chat, kept by `useHeadingDock`) that heading
 * supplies the row's rule, starts after `--chat-identity-width`, and ends at the buttons:
 * `--chat-actions-overlap` is how far they reach into the reading column, negative when they
 * stand past it.
 *
 * The identity and the rule follow the reading column; the buttons sit at the pane's right edge.
 * In a narrow pane and on an upright phone the buttons drop their counts, so the title keeps some
 * room and no button is lost. There a pinned heading leaves the project little more than its artwork.
 */
export function ChatHeader({ children }: { children: ReactNode }) {
  const actions = useContext(ChatActionsContext);
  const headerRef = useRef<HTMLDivElement>(null);
  const columnRef = useRef<HTMLDivElement>(null);
  const identityRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const hasActions = Boolean(actions);
  useLayoutEffect(() => {
    const host = headerRef.current?.parentElement;
    const column = columnRef.current;
    const identity = identityRef.current;
    if (!host || !column || !identity) return;
    const measure = () => {
      const buttons = actionsRef.current;
      host.style.setProperty("--chat-identity-width", `${identity.offsetWidth}px`);
      host.style.setProperty("--chat-identity-height", `${identity.offsetHeight}`);
      host.style.setProperty(
        "--chat-actions-overlap",
        buttons
          ? `${column.getBoundingClientRect().right - buttons.getBoundingClientRect().left}px`
          : "0px",
      );
    };
    measure();
    const observer = "ResizeObserver" in globalThis ? new ResizeObserver(measure) : undefined;
    for (const element of [column, identity, actionsRef.current])
      if (element) observer?.observe(element);
    return () => {
      observer?.disconnect();
      host.style.removeProperty("--chat-identity-width");
      host.style.removeProperty("--chat-identity-height");
      host.style.removeProperty("--chat-actions-overlap");
    };
  }, [hasActions]);
  return (
    <div
      ref={headerRef}
      data-slot="chat-header"
      className="@container/chat-header pointer-events-none absolute inset-x-0 top-0 z-10 pb-3"
    >
      {/* The column's inset is the transcript's: its mirrored scrollbar gutter (see .transcript)
          and padding, or more once the column has its full width. */}
      <div className="[--chat-gutter:3rem] in-[.chat-layout-compact]:[--chat-gutter:1rem] phone:[--chat-gutter:0.75rem] [--scrollbar-gutter:21px] phone:[--scrollbar-gutter:4px]">
        <div className="relative flex h-[calc(2.25rem+1px)] touch:h-[calc(3.25rem+1px)] min-w-0 items-start gap-2 ps-(--column-inset) pe-2 phone:pe-1 [--column-inset:max(var(--scrollbar-gutter)+var(--chat-gutter),(100cqw-48rem)/2)] [--column-width:calc(100cqw-2*var(--column-inset))]">
          <div
            ref={columnRef}
            aria-hidden="true"
            className="absolute inset-x-(--column-inset) inset-y-0 border-b border-hairline transition-[border-color] delay-200 duration-0 motion-reduce:delay-0 in-data-heading-pinned:border-transparent in-data-heading-pinned:delay-0"
          />
          <div
            ref={identityRef}
            data-slot="chat-identity"
            // This and the rule return only after a leaving heading has cleared the row.
            className="pointer-events-auto relative flex h-7 touch:h-11 max-w-(--column-width) min-w-0 items-center bg-background transition-[max-width] delay-200 duration-0 motion-reduce:delay-0 in-data-heading-pinned:max-w-[max(4.25rem,calc((var(--column-width)-max(0px,var(--chat-actions-overlap,0px)))*0.4-6px))] phone:@max-[30rem]/chat-header:in-data-heading-pinned:max-w-17 in-data-heading-pinned:delay-0"
          >
            <div className="-ms-1 min-w-0">{children}</div>
            <span
              aria-hidden="true"
              className="hidden shrink-0 text-xs text-muted-foreground in-data-heading-pinned:block"
            >
              ›
            </span>
          </div>
          {actions && (
            <div
              ref={actionsRef}
              data-slot="chat-actions"
              className="pointer-events-auto relative ms-auto flex h-7 shrink-0 items-center gap-0.5 bg-background touch:h-11 @max-[21rem]/chat-header:[&_[data-slot=count-badge-anchor]]:hidden phone:@max-[30rem]/chat-header:[&_[data-slot=count-badge-anchor]]:hidden"
            >
              {actions}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
