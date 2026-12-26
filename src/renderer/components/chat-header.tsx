import { useLayoutEffect, useRef, type ReactNode } from "react";

/** Total height the header covers, for content that must start or stop below it. */
export const chatHeaderSpaceClassName = "h-[calc(3rem+1px)] touch:h-[calc(4rem+1px)]";

/** The header's surface, on the transcript's scroller: over messages, but under section headings
 * (which the list stacks from 1000), so a heading joining the row is never behind it. */
export const chatHeaderSurfaceClassName =
  "before:pointer-events-none before:sticky before:top-0 before:z-999 before:-mb-[calc(3rem+1px)] before:block before:h-[calc(3rem+1px)] touch:before:-mb-[calc(4rem+1px)] touch:before:h-[calc(4rem+1px)] before:bg-background/88 before:backdrop-blur-md before:content-[''] in-data-heading-pinned:before:opacity-0 in-data-heading-pinned:before:transition-opacity in-data-heading-pinned:before:duration-200 motion-reduce:before:transition-none";

/** The conversation's identity, on the row where its transcript pins section headings.
 *
 * It sits outside the transcript so scrolling and loading never remount it. While a heading
 * holds the row (`data-heading-pinned` on the chat, kept by `useHeadingDock`) that heading
 * supplies the row's surface and rule, and starts after `--chat-identity-width`.
 */
export function ChatHeader({ children }: { children: ReactNode }) {
  const headerRef = useRef<HTMLDivElement>(null);
  const identityRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = headerRef.current?.parentElement;
    const identity = identityRef.current;
    if (!host || !identity) return;
    const measure = () => {
      host.style.setProperty("--chat-identity-width", `${identity.offsetWidth}px`);
      host.style.setProperty("--chat-identity-height", `${identity.offsetHeight}`);
    };
    measure();
    const observer = "ResizeObserver" in globalThis ? new ResizeObserver(measure) : undefined;
    observer?.observe(identity);
    return () => {
      observer?.disconnect();
      host.style.removeProperty("--chat-identity-width");
      host.style.removeProperty("--chat-identity-height");
    };
  }, []);
  return (
    <div
      ref={headerRef}
      data-slot="chat-header"
      // The inset matches the transcript's mirrored scrollbar gutters (see .transcript).
      className="pointer-events-none absolute inset-x-[21px] top-0 z-10 pb-3 phone:inset-x-1"
    >
      <div className="mx-auto w-full max-w-[75rem] min-w-0 px-12 in-[.chat-layout-compact]:px-4 phone:px-3">
        <div className="mx-auto flex h-[calc(2.25rem+1px)] touch:h-[calc(3.25rem+1px)] w-full max-w-3xl min-w-0 items-start border-b border-hairline transition-[border-color] delay-200 duration-0 motion-reduce:delay-0 in-data-heading-pinned:border-transparent in-data-heading-pinned:delay-0">
          <div
            ref={identityRef}
            data-slot="chat-identity"
            // This and the rule return only after a leaving heading has cleared the row.
            className="pointer-events-auto flex h-7 touch:h-11 max-w-full min-w-0 items-center bg-background transition-[max-width] delay-200 duration-0 motion-reduce:delay-0 in-data-heading-pinned:max-w-[calc(40%-6px)] in-data-heading-pinned:delay-0"
          >
            <div className="-ms-1 min-w-0">{children}</div>
            <span
              aria-hidden="true"
              className="hidden shrink-0 text-xs text-muted-foreground in-data-heading-pinned:block"
            >
              ›
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
