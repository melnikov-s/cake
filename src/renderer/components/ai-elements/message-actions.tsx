import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { cn } from "@/lib/utils";
import { usePhoneLayout } from "@/lib/phone-layout";
import { IconSizeProvider } from "../ui/icon-size";
import {
  messageActionPlacement,
  messageActionViewport,
  type MessageActionAlign,
  type MessageActionPlacement,
} from "@/lib/message-action-placement";

/**
 * One toolbar for every message kind, moved without remounting its buttons or
 * changing their semantics.
 */
export function MessageActions({
  align = "start",
  inline = false,
  header,
  children,
}: {
  align?: MessageActionAlign;
  /** Compact disclosures keep actions in their header, without exterior reserved rows. */
  inline?: boolean;
  /** Room in a card's own header. The actions wait there while the card's end is out of
   * view, so no row is reserved above it and opening the card does not move its header. */
  header?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const phone = usePhoneLayout();
  const clearanceRef = useRef<HTMLDivElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [placement, setPlacement] = useState<MessageActionPlacement>({ kind: "footer" });
  const [footerHeight, setFooterHeight] = useState(28);
  const [clearanceHeight, setClearanceHeight] = useState(28);

  useLayoutEffect(() => {
    if (inline || phone) return;
    const slot = slotRef.current;
    const toolbar = toolbarRef.current;
    const message = slot?.parentElement;
    const scroller = slot?.closest<HTMLElement>(".transcript");
    if (!slot || !toolbar || !message || !scroller) return;
    // The composer overlays the transcript's bottom and grows with its draft.
    const dock = scroller
      .closest('[data-slot="chat"]')
      ?.querySelector<HTMLElement>(':scope > [data-slot="composer-dock"]');
    let frame: number | undefined;
    const update = () => {
      frame = undefined;
      const bounds = scroller.getBoundingClientRect();
      const messageBounds = message.getBoundingClientRect();
      // Neither reserved action row is part of the message body. Keep both in
      // flow regardless of placement so scrolling never changes message height.
      let bodyTop = Infinity;
      let bodyBottom = messageBounds.top;
      for (let child = slot.previousElementSibling; child; child = child.previousElementSibling) {
        if (child === clearanceRef.current) continue;
        // Annotation markers can follow the body in DOM order without being its
        // bottom boundary. Measure all preceding content, not just the last node.
        const bounds = child.getBoundingClientRect();
        bodyTop = Math.min(bodyTop, bounds.top);
        bodyBottom = Math.max(bodyBottom, bounds.bottom);
      }
      const items = Array.from(toolbar.children, (child) => child.getBoundingClientRect());
      if (!items.length) return;
      const gap = Number.parseFloat(getComputedStyle(toolbar).gap) || 0;
      const row = {
        width: items.reduce((sum, item) => sum + item.width, 0) + gap * (items.length - 1),
        height: Math.max(...items.map((item) => item.height)),
      };
      const bodyGap = Number.parseFloat(getComputedStyle(message).rowGap) || 0;
      setClearanceHeight(row.height + Math.max(0, 8 - bodyGap));
      const column = {
        width: Math.max(...items.map((item) => item.width)),
        height: items.reduce((sum, item) => sum + item.height, 0) + gap * (items.length - 1),
      };
      // Without layout (an empty message or transcript box) there is nothing to
      // place against, so keep the in-flow footer rather than hiding the actions.
      const laidOut =
        messageBounds.height > 0 && scroller.clientWidth > 0 && scroller.clientHeight > 0;
      const viewportPlacement: MessageActionPlacement = !laidOut
        ? { kind: "footer" }
        : messageActionPlacement({
            message: {
              top: Number.isFinite(bodyTop) ? bodyTop : messageBounds.top,
              bottom: bodyBottom,
              left: messageBounds.left,
              right: messageBounds.right,
            },
            viewport: messageActionViewport({
              scroller: {
                top: bounds.top,
                left: bounds.left,
                clientTop: scroller.clientTop,
                clientLeft: scroller.clientLeft,
                clientWidth: scroller.clientWidth,
                clientHeight: scroller.clientHeight,
              },
              window: { width: window.innerWidth, height: window.innerHeight },
              composerTop: (
                dock?.querySelector<HTMLElement>('[data-slot="composer-stack"]') ?? dock
              )?.getBoundingClientRect().top,
            }),
            row,
            column,
            align,
          });
      // Use the footer slot as the containing block. Fixed positioning would
      // instead be captured by the transcript's CSS query container.
      const slotBounds = slot.getBoundingClientRect();
      const headerBounds = header?.current?.getBoundingClientRect();
      const headerRow = header?.current?.parentElement?.getBoundingClientRect();
      const cardPlacement: MessageActionPlacement =
        headerBounds && headerRow && headerBounds.top > headerRow.top + headerRow.height / 2
          ? // The card is too narrow for actions in its header, so their room wrapped out of it.
            { kind: "footer" }
          : headerBounds &&
              viewportPlacement.kind !== "footer" &&
              headerBounds.top >= bounds.top &&
              headerBounds.bottom <= bounds.bottom
            ? {
                kind: "above",
                top: headerBounds.top + (headerBounds.height - row.height) / 2,
                left: headerBounds.right - row.width,
              }
            : viewportPlacement;
      const next: MessageActionPlacement =
        "top" in cardPlacement
          ? {
              ...cardPlacement,
              top: cardPlacement.top - slotBounds.top,
              left: cardPlacement.left - slotBounds.left,
            }
          : cardPlacement;
      setPlacement((current) =>
        current.kind === next.kind &&
        (!("top" in current) ||
          ("top" in next && current.top === next.top && current.left === next.left))
          ? current
          : next,
      );
      if (toolbar.dataset.placement === "footer")
        setFooterHeight(toolbar.getBoundingClientRect().height);
    };
    const schedule = () => {
      if (frame === undefined) frame = requestAnimationFrame(update);
    };
    update();
    // Capture also handles an outer pane scrolling. Content observation covers
    // streaming and earlier rows growing without a scroll event.
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule);
    const observer = "ResizeObserver" in globalThis ? new ResizeObserver(schedule) : undefined;
    for (const element of [message, scroller, toolbar, dock]) {
      if (element) observer?.observe(element);
    }
    // The list resizes its content and moves rows from inside its own ResizeObserver delivery
    // (fc455223). Resize-observing that content here would add a shallower notification during
    // that delivery ("ResizeObserver loop completed with undelivered notifications"), so watch
    // the list's own size and position writes instead.
    const content = scroller.firstElementChild;
    const layout = "MutationObserver" in globalThis ? new MutationObserver(schedule) : undefined;
    if (content)
      layout?.observe(content, { attributes: true, attributeFilter: ["style"], subtree: true });
    return () => {
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      observer?.disconnect();
      layout?.disconnect();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [align, children, header, inline, phone]);

  if (inline)
    return (
      <div
        data-slot="message-action-toolbar"
        data-placement="inline"
        aria-label="Message actions"
        className="flex shrink-0 items-center gap-1"
      >
        <IconSizeProvider size="inline">{children}</IconSizeProvider>
      </div>
    );

  // Without hover there is nothing to reveal the actions, so they stay in a quiet row
  // below the message and need no room above it.
  if (phone)
    return (
      <div
        data-slot="message-actions"
        className={cn("-mx-3 -mt-1 -mb-2 flex", align === "end" && "justify-end")}
      >
        <div
          data-slot="message-action-toolbar"
          data-placement="footer"
          aria-label="Message actions"
          className="flex flex-wrap items-center opacity-70"
        >
          <IconSizeProvider size="inline">{children}</IconSizeProvider>
        </div>
      </div>
    );

  const floating = "top" in placement;
  const hidden = placement.kind === "hidden";
  return (
    <>
      {/* The grid places this stable exterior row before the body, including
          after a Work log card. Its normal grid gap separates actions and body. */}
      {!header && (
        <div
          ref={clearanceRef}
          data-slot="message-action-clearance"
          aria-hidden="true"
          className="-order-1 h-7"
          style={{ height: clearanceHeight }}
        />
      )}
      <div
        ref={slotRef}
        data-slot="message-actions"
        className="relative mt-1.5 min-h-7"
        style={{ minHeight: footerHeight }}
      >
        <div
          ref={toolbarRef}
          data-slot="message-action-toolbar"
          data-placement={placement.kind}
          aria-label="Message actions"
          aria-hidden={hidden || undefined}
          inert={hidden}
          className={cn(
            "flex min-h-7 items-center gap-1 opacity-0 transition-opacity group-hover/msg:opacity-100 group-focus-within/msg:opacity-100",
            placement.kind === "side" ? "flex-col" : "flex-wrap",
            align === "end" && "justify-end",
            floating && "z-20 w-max rounded-md bg-background",
            header && placement.kind === "above" && "bg-card",
          )}
          style={
            floating
              ? { position: "absolute", top: placement.top, left: placement.left }
              : hidden
                ? { visibility: "hidden" }
                : undefined
          }
        >
          <IconSizeProvider size="inline">{children}</IconSizeProvider>
        </div>
      </div>
    </>
  );
}
