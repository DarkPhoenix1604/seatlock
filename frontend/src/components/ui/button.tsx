import { Slot } from "@radix-ui/react-slot";
import type { ButtonHTMLAttributes } from "react";

import { cn } from "@/lib/cn";

import { Arrow } from "./arrow";

type Variant = "primary" | "secondary" | "link";
type Size = "sm" | "md" | "lg";

const base =
  "group/button relative inline-flex select-none items-center justify-center gap-2 whitespace-nowrap font-medium " +
  "transition-[background-color,color,box-shadow,transform] duration-200 ease-out-soft " +
  "disabled:pointer-events-none disabled:opacity-45 aria-busy:pointer-events-none";

const variants: Record<Variant, string> = {
  primary: "rounded-full bg-accent text-accent-ink hover:bg-accent-hover active:scale-[0.98]",
  secondary:
    "rounded-full text-fg ring-1 ring-inset ring-line-strong hover:ring-fg/60 hover:bg-fg/[0.04] active:scale-[0.98]",
  // The link variant is text with an underline that draws in from the left.
  link:
    "rounded-sm px-0 text-fg bg-[linear-gradient(currentColor,currentColor)] bg-[length:0%_1px] bg-[position:0_100%] bg-no-repeat " +
    "hover:bg-[length:100%_1px] transition-[background-size] duration-300",
};

const sizes: Record<Size, string> = {
  sm: "h-9 px-4 text-small",
  md: "h-11 px-6 text-small",
  lg: "h-14 px-8 text-lead",
};

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: Size;
  /** Renders its child (a link) with button styling instead of a <button>. */
  asChild?: boolean;
  /** Trailing arrow that nudges 3px on hover. */
  arrow?: boolean;
  /**
   * Pending state: the label changes and the button is inert, but it keeps
   * its size. No spinner; the surrounding UI shows optimistic state instead.
   */
  pending?: boolean;
  pendingLabel?: string;
};

export function Button({
  variant = "primary",
  size = "md",
  asChild = false,
  arrow = false,
  pending = false,
  pendingLabel,
  className,
  children,
  type,
  ...props
}: ButtonProps) {
  const Comp = asChild ? Slot : "button";
  const content = (
    <>
      {pending && pendingLabel ? pendingLabel : children}
      {arrow ? (
        <Arrow className="transition-transform duration-200 ease-out-soft group-hover/button:translate-x-[3px]" />
      ) : null}
    </>
  );
  return (
    <Comp
      className={cn(base, variants[variant], variant !== "link" && sizes[size], variant === "link" && "h-auto", className)}
      aria-busy={pending || undefined}
      {...(asChild ? {} : { type: type ?? "button" })}
      {...props}
    >
      {asChild ? children : content}
    </Comp>
  );
}

export function ButtonArrow() {
  return <Arrow className="transition-transform duration-200 ease-out-soft group-hover/button:translate-x-[3px]" />;
}
