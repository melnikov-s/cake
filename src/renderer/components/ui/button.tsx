import { cva, type VariantProps } from "class-variance-authority";
import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { IconSizeProvider, useIconRole, type IconSize } from "./icon-size";

const buttonVariants = cva(
  "inline-flex items-center justify-center whitespace-nowrap rounded-md text-xs font-medium tracking-[-0.005em] transition-all outline-none select-none active:scale-[0.99] focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-45",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground shadow-2xs hover:bg-primary/90 active:bg-primary/85",
        destructive:
          "bg-destructive text-destructive-foreground shadow-2xs hover:bg-destructive/90 active:bg-destructive/85",
        outline:
          "border border-border bg-card text-foreground shadow-2xs hover:bg-muted/70 active:bg-muted",
        /** An action inside running text or a metadata line; pair with size "inline". */
        link: "justify-start text-left text-accent underline-offset-2 hover:underline active:scale-100",
        ghost: "text-muted-foreground hover:bg-muted/80 hover:text-foreground active:bg-muted",
      },
      size: {
        default: "h-8 px-3 text-xs phone:min-h-11",
        sm: "h-7 px-2.5 text-xs phone:min-h-11",
        lg: "h-9 px-4 text-sm phone:min-h-11",
        inline: "h-auto rounded-xs p-0 whitespace-normal [overflow-wrap:anywhere]",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends
    Omit<ButtonHTMLAttributes<HTMLButtonElement>, "title">,
    VariantProps<typeof buttonVariants> {
  iconSize?: IconSize;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { className, variant, size, iconSize, children, type = "button", ...props },
  ref,
) {
  const inheritedIconSize = useIconRole();
  return (
    <button
      ref={ref}
      className={cn(buttonVariants({ variant, size }), className)}
      type={type}
      {...props}
    >
      <IconSizeProvider size={iconSize ?? inheritedIconSize ?? "navigation"}>
        {children}
      </IconSizeProvider>
    </button>
  );
});
