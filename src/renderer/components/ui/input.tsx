import { cva, type VariantProps } from "class-variance-authority";
import { forwardRef, type InputHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

const inputVariants = cva(
  "flex w-full min-w-0 rounded-md border border-border bg-card text-foreground shadow-2xs transition-colors placeholder:text-muted-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/25 disabled:cursor-not-allowed disabled:opacity-50",
  {
    variants: {
      size: {
        default: "h-8 px-2.5 text-xs phone:min-h-11",
        sm: "h-7 px-2 text-xs phone:min-h-11",
        lg: "h-9 px-3 text-sm phone:min-h-11",
      },
      variant: {
        default: "bg-card",
        ghost:
          "border-transparent bg-transparent shadow-none hover:bg-muted focus-visible:border-border focus-visible:bg-card",
      },
    },
    defaultVariants: {
      size: "default",
      variant: "default",
    },
  },
);

export interface InputProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "size">, VariantProps<typeof inputVariants> {}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { className, type = "text", size, variant, ...props },
  ref,
) {
  return (
    <input
      ref={ref}
      type={type}
      className={cn(
        type === "checkbox" ? "accent-primary" : inputVariants({ size, variant }),
        className,
      )}
      {...props}
    />
  );
});
