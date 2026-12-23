import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-45 select-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground shadow-[0_1px_0_0_rgba(255,255,255,0.18)_inset,0_10px_28px_-10px_rgba(139,92,246,0.75)] hover:bg-[hsl(258_90%_71%)] active:translate-y-px",
        secondary:
          "bg-white/[0.055] text-foreground border border-white/[0.08] shadow-[0_1px_0_0_rgba(255,255,255,0.05)_inset] hover:bg-white/[0.09] hover:border-white/[0.14] active:translate-y-px",
        outline:
          "border border-white/[0.1] bg-transparent text-foreground hover:bg-white/[0.055] hover:border-white/[0.17]",
        ghost: "text-muted-foreground hover:text-foreground hover:bg-white/[0.06]",
        destructive:
          "bg-destructive/90 text-destructive-foreground shadow-[0_8px_24px_-12px_rgba(244,63,94,0.8)] hover:bg-destructive",
        "destructive-outline":
          "border border-destructive/30 bg-destructive/[0.07] text-rose-300 hover:bg-destructive/15 hover:border-destructive/50",
        success:
          "bg-success text-success-foreground hover:bg-emerald-300 shadow-[0_8px_24px_-12px_rgba(52,211,153,0.7)]",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-9 px-3.5 [&_svg]:size-4",
        sm: "h-8 rounded-md px-2.5 text-[13px] [&_svg]:size-3.5",
        xs: "h-7 rounded-md px-2 text-xs [&_svg]:size-3",
        lg: "h-11 rounded-xl px-5 text-[15px] [&_svg]:size-[18px]",
        icon: "h-9 w-9 [&_svg]:size-4",
        "icon-sm": "h-8 w-8 rounded-md [&_svg]:size-4",
        "icon-xs": "h-7 w-7 rounded-md [&_svg]:size-3.5",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  loading?: boolean;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, loading = false, disabled, children, ...props }, ref) => (
    <button
      ref={ref}
      className={cn(buttonVariants({ variant, size, className }))}
      disabled={disabled || loading}
      {...props}
    >
      {loading ? <Loader2 className="animate-spin" aria-hidden="true" /> : null}
      {children}
    </button>
  ),
);
Button.displayName = "Button";

export { buttonVariants };
