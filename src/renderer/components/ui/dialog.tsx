import {
  forwardRef,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  type HTMLAttributes,
} from "react";
import { createPortal } from "react-dom";
import { cn } from "@/lib/utils";
import { registerFullscreenEscapeOverlay } from "@/lib/fullscreen-escape";

export interface DialogBackdropProps extends HTMLAttributes<HTMLDivElement> {
  onClose?: () => void;
  portalContainer?: Element | DocumentFragment | null;
}

export const DialogBackdrop = forwardRef<HTMLDivElement, DialogBackdropProps>(
  function DialogBackdrop({ className, onClose, portalContainer, children, inert, ...props }, ref) {
    const element = useRef<HTMLDivElement>(null);
    const close = useRef(onClose);
    close.current = onClose;
    useImperativeHandle(ref, () => element.current!, [portalContainer]);
    useLayoutEffect(() => {
      if (element.current && !inert)
        return registerFullscreenEscapeOverlay(element.current, () => close.current?.());
    }, [inert, portalContainer]);

    if (!("document" in globalThis)) return null;

    return createPortal(
      <div
        ref={element}
        role="dialog"
        aria-modal={!inert || undefined}
        inert={inert}
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose?.();
        }}
        className={cn(
          "fixed inset-0 z-50 grid place-items-center bg-black/25 dark:bg-black/45 p-6 backdrop-blur-[2px] motion-safe:animate-fade-in phone:pt-[max(0.5rem,var(--safe-top))] phone:pr-[max(0.5rem,var(--safe-right))] phone:pb-[max(0.5rem,var(--safe-bottom))] phone:pl-[max(0.5rem,var(--safe-left))]",
          className,
        )}
        {...props}
      >
        {children}
      </div>,
      portalContainer ?? document.body,
    );
  },
);

export const DialogContent = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  function DialogContent({ className, ...props }, ref) {
    return (
      <div
        ref={ref}
        className={cn(
          "w-full max-w-[34rem] rounded-xl border border-border/85 bg-card/95 p-5 text-card-foreground shadow-2xl ring-1 ring-black/5 dark:ring-white/10 backdrop-blur-xl motion-safe:animate-dialog-enter phone:max-h-[calc(100dvh-max(0.5rem,var(--safe-top))-max(0.5rem,var(--safe-bottom)))] phone:min-w-0 phone:overflow-y-auto phone:p-4",
          className,
        )}
        {...props}
      />
    );
  },
);

export const DialogHeader = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  function DialogHeader({ className, ...props }, ref) {
    return <div ref={ref} className={cn("flex flex-col gap-1.5", className)} {...props} />;
  },
);

export const DialogTitle = forwardRef<HTMLHeadingElement, HTMLAttributes<HTMLHeadingElement>>(
  function DialogTitle({ className, ...props }, ref) {
    return (
      <h2
        ref={ref}
        className={cn(
          "font-display text-base font-semibold tracking-tight leading-none",
          className,
        )}
        {...props}
      />
    );
  },
);

export const DialogDescription = forwardRef<
  HTMLParagraphElement,
  HTMLAttributes<HTMLParagraphElement>
>(function DialogDescription({ className, ...props }, ref) {
  return <p ref={ref} className={cn("text-xs text-muted-foreground", className)} {...props} />;
});

export const DialogFooter = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  function DialogFooter({ className, ...props }, ref) {
    return <div ref={ref} className={cn("mt-5 flex justify-end gap-2", className)} {...props} />;
  },
);
