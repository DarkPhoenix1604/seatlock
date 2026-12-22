import { useId, type ComponentProps, type ReactNode } from "react";

import { cn } from "@/lib/cn";

/**
 * A labelled text input. The label is a mono eyebrow above the box; a hint
 * or an error sits below and is tied to the input with aria-describedby, and
 * an error sets aria-invalid. Errors are marked by a word and a heavier ink
 * edge, not by red: red is reserved for seats that were just lost.
 */
export function Field({
  label,
  hint,
  error,
  id,
  className,
  ...input
}: Omit<ComponentProps<"input">, "children"> & {
  label: string;
  hint?: ReactNode;
  error?: ReactNode;
}) {
  const autoId = useId();
  const inputId = id ?? autoId;
  const noteId = `${inputId}-note`;
  const note = error ?? hint;
  return (
    <div className={cn("flex flex-col gap-2", className)}>
      <label htmlFor={inputId} className="font-mono text-meta uppercase text-muted">
        {label}
      </label>
      <input
        id={inputId}
        aria-invalid={error ? true : undefined}
        aria-describedby={note ? noteId : undefined}
        className={cn(
          "h-12 w-full rounded-sm bg-bg px-4 text-body text-fg ring-1 ring-inset ring-line-strong",
          "transition-[box-shadow] duration-200 placeholder:text-muted hover:ring-fg/45",
          "focus-visible:outline-offset-2 aria-invalid:ring-2 aria-invalid:ring-fg",
        )}
        {...input}
      />
      {note ? (
        <p id={noteId} className="flex items-baseline gap-2 text-small text-muted">
          {error ? <span className="font-mono text-meta uppercase text-fg">Error</span> : null}
          <span className={error ? "text-fg" : undefined}>{note}</span>
        </p>
      ) : null}
    </div>
  );
}
