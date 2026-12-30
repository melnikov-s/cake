import { useContext, useLayoutEffect, useRef, type ReactNode } from "react";
import { ChatActionsContext } from "./ui/workspace-header";

/** Total height the header covers, for content that must start or stop below it. */
export const chatHeaderSpaceClassName = "h-[calc(3rem+1px)] touch:h-[calc(4rem+1px)]";

/** The header's surface, on the transcript's scroller. It is opaque, so a dark image scrolling
 * under the row does not show between its parts. It sits over messages, but under section headings
 * (which the list stacks from 1000), so a heading joining the row is never behind it. */
export const chatHeaderSurfaceClassName =
  "before:pointer-events-none before:sticky before:top-0 before:z-999 before:-mb-[calc(3rem+1px)] before:block before:h-[calc(3rem+1px)] touch:before:-mb-[calc(4rem+1px)] touch:before:h-[calc(4rem+1px)] before:bg-background before:content-[''] in-data-heading-pinned:before:opacity-0 in-data-heading-pinned:before:transition-opacity in-data-heading-pinned:before:duration-200 motion-reduce:before:transition-none";

/** The conversation's identity and buttons, on the row where its transcript pins section headings.
 *
 * It sits outside the transcript so scrolling and loading never remount it. While a heading
 * holds the row (`data-heading-pinned` on the chat, kept by `useHeadingDock`) that heading
 * supplies the row's surface and rule, between `--chat-identity-width` and `--chat-actions-width`.
 *
 * In a narrow pane the row extends into the empty gutter and then the buttons drop their counts,
 * so the title keeps some room and no button is lost.
 */
export function ChatHeader({ children }: { children: ReactNode }) {
  const actions = useContext(ChatActionsContext);
  const headerRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const identityRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const hasActions = Boolean(actions);
  useLayoutEffect(() => {
    const host = headerRef.current?.parentElement;
    const row = rowRef.current;
    const identity = identityRef.current;
    if (!host || !row || !identity) return;
    const measure = () => {
      const buttons = actionsRef.current;
      // In a narrow pane the row runs past the reading column, where headings end.
      const pastColumn = Math.min(0, parseFloat(getComputedStyle(row).marginRight) || 0);
      host.style.setProperty("--chat-identity-width", `${identity.offsetWidth}px`);
      host.style.setProperty("--chat-identity-height", `${identity.offsetHeight}`);
      host.style.setProperty(
        "--chat-actions-width",
        buttons
          ? `${Math.max(0, row.getBoundingClientRect().right + pastColumn - buttons.getBoundingClientRect().left)}px`
          : "0px",
      );
    };
    measure();
    const observer = "ResizeObserver" in globalThis ? new ResizeObserver(measure) : undefined;
    for (const element of [row, identity, actionsRef.current])
      if (element) observer?.observe(element);
    return () => {
      observer?.disconnect();
      host.style.removeProperty("--chat-identity-width");
      host.style.removeProperty("--chat-identity-height");
      host.style.removeProperty("--chat-actions-width");
    };
  }, [hasActions]);
  return (
    <div
      ref={headerRef}
      data-slot="chat-header"
      // The inset matches the transcript's mirrored scrollbar gutters (see .transcript).
      className="@container/chat-header pointer-events-none absolute inset-x-[21px] top-0 z-10 pb-3 phone:inset-x-1"
    >
      <div className="mx-auto w-full max-w-[75rem] min-w-0 px-(--chat-gutter) [--chat-gutter:3rem] in-[.chat-layout-compact]:[--chat-gutter:1rem] phone:[--chat-gutter:0.75rem]">
        <div
          ref={rowRef}
          className="mx-auto flex h-[calc(2.25rem+1px)] touch:h-[calc(3.25rem+1px)] w-full max-w-3xl min-w-0 items-start gap-2 @max-[36rem]/chat-header:me-[calc(1rem-var(--chat-gutter))] @max-[36rem]/chat-header:w-auto border-b border-hairline transition-[border-color] delay-200 duration-0 motion-reduce:delay-0 in-data-heading-pinned:border-transparent in-data-heading-pinned:delay-0"
        >
          <div
            ref={identityRef}
            data-slot="chat-identity"
            // This and the rule return only after a leaving heading has cleared the row.
            className="pointer-events-auto flex h-7 touch:h-11 max-w-full min-w-0 items-center bg-background transition-[max-width] delay-200 duration-0 motion-reduce:delay-0 in-data-heading-pinned:max-w-[max(4.25rem,calc((100%-var(--chat-actions-width,0px))*0.4-6px))] in-data-heading-pinned:delay-0"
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
              className="pointer-events-auto ms-auto flex h-7 shrink-0 items-center gap-0.5 bg-background touch:h-11 @max-[20rem]/chat-header:[&_[data-slot=count-badge-anchor]]:hidden"
            >
              {actions}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
