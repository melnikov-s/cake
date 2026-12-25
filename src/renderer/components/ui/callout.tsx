import { cva, type VariantProps } from "class-variance-authority";
import { forwardRef, type HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { CautionIcon } from "./icons";

export const calloutVariants = cva(
  "gap-2 rounded-md p-3 text-xs leading-relaxed text-foreground transition-colors",
  {
    variants: {
      variant: {
        default: "grid bg-muted/65",
        info: "grid bg-accent/10",
        warning: "flex items-start bg-warning/15",
        error: "flex items-start bg-destructive/12",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

export interface CalloutProps
  extends HTMLAttributes<HTMLDivElement>, VariantProps<typeof calloutVariants> {}

/** Feedback on a tinted surface. Warnings and errors also carry an icon, not color alone. */
export const Callout = forwardRef<HTMLDivElement, CalloutProps>(function Callout(
  { className, variant, children, ...props },
  ref,
) {
  const alerting = variant === "warning" || variant === "error";
  return (
    <div ref={ref} className={cn(calloutVariants({ variant }), className)} {...props}>
      {alerting ? (
        <>
          <span
            aria-hidden="true"
            className={cn(
              "mt-[0.2em] shrink-0",
              variant === "error" ? "text-destructive" : "text-warning",
            )}
          >
            <CautionIcon size={13} />
          </span>
          <div className="grid min-w-0 flex-1 gap-1.5">{children}</div>
        </>
      ) : (
        children
      )}
    </div>
  );
});
