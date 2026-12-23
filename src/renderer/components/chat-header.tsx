import { useLayoutEffect, useRef, type ReactNode } from "react";

/** Total height the header covers, for content that must start or stop below it. */
export const chatHeaderSpaceClassName = "h-[calc(3rem+1px)]";

/** The conversation's identity, on the row where its transcript pins section headings.
 *
 * It sits outside the transcript so scrolling and loading never remount it. While a heading
 * is pinned (`data-heading-pinned` on the chat, kept by the transcript) that heading supplies
 * the row's surface and rule, and starts after `--chat-identity-width`.
 */
export function ChatHeader({ children }: { children: ReactNode }) {
  const headerRef = useRef<HTMLDivElement>(null);
  const identityRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const host = headerRef.current?.parentElement;
    const identity = identityRef.current;
    if (!host || !identity) return;
    const measure = () =>
      host.style.setProperty("--chat-identity-width", `${identity.offsetWidth}px`);
    measure();
    const observer = "ResizeObserver" in globalThis ? new ResizeObserver(measure) : undefined;
    observer?.observe(identity);
    return () => {
      observer?.disconnect();
      host.style.removeProperty("--chat-identity-width");
    };
  }, []);
  return (
    <div
      ref={headerRef}
      data-slot="chat-header"
      // The inset matches the transcript's mirrored scrollbar gutters (see .transcript).
      className="pointer-events-none absolute inset-x-[21px] top-0 z-10 bg-background/88 pb-3 backdrop-blur-md in-data-heading-pinned:bg-transparent in-data-heading-pinned:backdrop-blur-none"
    >
      <div className="mx-auto w-full max-w-[75rem] min-w-0 px-6 pe-12 max-[620px]:ps-4 in-[.chat-layout-compact]:pe-4">
        <div className="mx-auto flex h-[calc(2.25rem+1px)] w-full max-w-3xl min-w-0 items-start border-b border-hairline in-data-heading-pinned:border-transparent">
          <div
            ref={identityRef}
            data-slot="chat-identity"
            className="pointer-events-auto flex h-7 max-w-full min-w-0 items-center bg-background in-data-heading-pinned:max-w-2/5 in-data-heading-pinned:pe-1.5"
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
