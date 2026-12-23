"use client";

import { useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Eyebrow } from "@/components/ui/eyebrow";
import { SpecList } from "@/components/ui/spec-list";
import { admin } from "@/lib/api/endpoints";
import type { Show } from "@/lib/api/types";
import { formatCount, formatShowDate, formatShowTime } from "@/lib/format";
import { asApiError } from "@/lib/retry";
import { isSignedOut, withAuth } from "@/lib/session/session";

// What POST /admin/shows/{id}/cancel does, in the order the API does it.
const CONSEQUENCES = [
  "Active holds end, and their seats are released.",
  "Unpaid orders are cancelled, and so are their pending payments.",
  "Paid orders are refunded in full through Stripe.",
  "Every ticket stops working. This cannot be undone.",
];

/**
 * The confirm step before a show is cancelled. A native modal <dialog>:
 * focus stays inside, Escape keeps the show, and the page behind is inert.
 * Closing hands focus back to the button that opened it. Cancelling is
 * idempotent in the API, so a retry after a lost answer is always safe, and
 * the copy says so.
 */
export function CancelShowDialog({
  show,
  onCancelled,
  onClose,
  onForbidden,
}: {
  show: Show;
  onCancelled: (show: Show) => void;
  onClose: () => void;
  onForbidden: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const titleId = useId();
  const listId = useId();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.showModal();
    // Focus starts on the title, not a button: on a short phone the dialog
    // scrolls, and focusing a button at its foot would scroll the show's
    // name out of view. Enter on the title does nothing, and Tab reaches
    // Keep the show first.
    headingRef.current?.focus();
    return () => {
      if (dialog.open) dialog.close();
    };
  }, []);

  const close = () => dialogRef.current?.close();

  const confirm = async () => {
    setPending(true);
    setError(null);
    try {
      const cancelled = await withAuth((token) => admin.cancelShow(token, show.id));
      onCancelled(cancelled);
      close();
    } catch (failure) {
      if (isSignedOut(failure)) return close();
      const problem = asApiError(failure);
      if (problem.status === 403) {
        close();
        onForbidden();
        return;
      }
      setError(
        problem.isTransient
          ? "The API did not answer, so the show may not be cancelled yet. Try again: cancelling twice is safe."
          : (problem.detail ?? problem.title),
      );
    } finally {
      setPending(false);
    }
  };

  const taken = show.seats_total - show.seats_available;
  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={listId}
      onClose={onClose}
      className="dialog m-auto max-h-[calc(100dvh-2.5rem)] w-[min(36rem,calc(100%-2.5rem))] overflow-y-auto rounded-card bg-raised p-5 text-fg ring-1 ring-inset ring-line-strong backdrop:bg-bg/80 md:p-8"
    >
      {/* Sized to fit a phone with its browser bars showing (about 620px):
          the date rides in the eyebrow rather than taking a spec row. */}
      <div className="flex flex-col gap-6 md:gap-7">
        <div className="flex flex-col gap-3">
          <Eyebrow>
            {formatShowDate(show.starts_at)} · {formatShowTime(show.starts_at)}
          </Eyebrow>
          <h2 ref={headingRef} id={titleId} tabIndex={-1} className="text-title font-medium text-balance outline-none">
            Cancel {show.title}?
          </h2>
        </div>
        <SpecList
          specs={[
            { label: "Venue", value: show.venue },
            { label: "Seats taken", value: `${formatCount(taken)} of ${formatCount(show.seats_total)}`, mono: true },
          ]}
        />
        <ol id={listId} className="flex flex-col gap-2">
          {CONSEQUENCES.map((text, index) => (
            <li key={text} className="grid grid-cols-[2.25rem_minmax(0,1fr)] items-baseline text-small">
              <span className="font-mono text-meta text-muted">{String(index + 1).padStart(2, "0")}</span>
              <span>{text}</span>
            </li>
          ))}
        </ol>
        {error ? (
          <p role="alert" className="flex items-baseline gap-2 text-small">
            <span className="font-mono text-meta uppercase text-fg">Error</span>
            <span>{error}</span>
          </p>
        ) : null}
        <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
          {/* Never disabled: a waking API can take a minute to answer, and the
              answer still updates the list after the dialog has closed. */}
          <Button variant="secondary" onClick={close}>
            Keep the show
          </Button>
          {/* Solid ink rather than the accent: the accent means go ahead,
              and red is kept for seat states. */}
          <Button
            onClick={() => void confirm()}
            pending={pending}
            pendingLabel="Cancelling"
            className="bg-fg text-bg hover:bg-fg/85"
          >
            Cancel show
          </Button>
        </div>
      </div>
    </dialog>
  );
}
