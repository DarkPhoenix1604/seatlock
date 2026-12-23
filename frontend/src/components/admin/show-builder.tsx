"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, type FormEvent } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Eyebrow } from "@/components/ui/eyebrow";
import { Field } from "@/components/ui/field";
import { Heading } from "@/components/ui/heading";
import type { ApiError } from "@/lib/api/client";
import { admin } from "@/lib/api/endpoints";
import type { Show } from "@/lib/api/types";
import { formatCount } from "@/lib/format";
import { asApiError } from "@/lib/retry";
import { isSignedOut, withAuth } from "@/lib/session/session";

import { HallPreview } from "./hall-preview";
import { ADD_ROW_ID, RowsEditor, rowFieldId } from "./rows-editor";
import {
  emptyDraft,
  istInputValue,
  validateDraft,
  withRowAdded,
  type DraftErrors,
  type RowField,
  type ShowDraft,
} from "./show-draft";

const ROW_FIELDS: RowField[] = ["label", "count", "tier", "price"];

function firstErrorId(errors: DraftErrors, draft: ShowDraft): string | null {
  if (errors.title) return "show-title";
  if (errors.venue) return "show-venue";
  if (errors.startsAt) return "show-starts";
  for (const row of draft.rows) {
    const rowErrors = errors.byRow[row.key];
    const field = rowErrors ? ROW_FIELDS.find((name) => rowErrors[name]) : undefined;
    if (field) return rowFieldId(row.key, field);
  }
  return errors.rows ? ADD_ROW_ID : null;
}

function describeFailure(problem: ApiError): string {
  if (problem.isTransient) {
    return "The API did not answer, so the show may not exist yet. Press Create show again: the same request cannot make a second copy.";
  }
  return `The API refused the show: ${problem.detail ?? problem.title}`;
}

/**
 * The "Create show" form: details, the seat-map builder, and a live preview
 * of the hall drawn by the show page's own seat map. Mistakes are named
 * next to their fields once the admin first tries to create, and stay live.
 */
export function ShowBuilder({ onCreated, onForbidden }: { onCreated?: (show: Show) => void; onForbidden: () => void }) {
  const router = useRouter();
  const keys = useRef(1);
  const [draft, setDraft] = useState<ShowDraft>(() => emptyDraft("r0"));
  const [checkedAt, setCheckedAt] = useState(() => new Date());
  const [attempted, setAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // The picker's lower bound only; the time is checked again on submit.
  const [earliest] = useState(() => istInputValue(new Date()));
  // One Idempotency-Key per distinct request: sending the same body again
  // after a lost answer replays the first result rather than making a second
  // show, and any edit makes a new request with a new key.
  const sent = useRef<{ body: string; key: string } | null>(null);

  const shown = attempted ? validateDraft(draft, checkedAt).errors : null;

  const update = (patch: Partial<ShowDraft>) => setDraft((current) => ({ ...current, ...patch }));

  const changeRow = (key: string, field: RowField, value: string) =>
    setDraft((current) => ({
      ...current,
      rows: current.rows.map((row) => (row.key === key ? { ...row, [field]: value } : row)),
    }));

  const addRow = () => {
    const rows = withRowAdded(draft.rows, `r${keys.current++}`);
    setDraft({ ...draft, rows });
    setAnnouncement(`Row ${rows[rows.length - 1].label} added. ${rows.length} rows.`);
  };

  const removeRow = (key: string) => {
    const index = draft.rows.findIndex((row) => row.key === key);
    if (index === -1) return;
    const removed = draft.rows[index];
    const rows = draft.rows.filter((row) => row.key !== key);
    flushSync(() => {
      setDraft({ ...draft, rows });
      setAnnouncement(`Row ${removed.label.trim() || index + 1} removed. ${rows.length} ${rows.length === 1 ? "row" : "rows"} left.`);
    });
    // The focused button is gone: move to the row that took its place.
    const next = rows[index] ?? rows[index - 1];
    document.getElementById(next ? rowFieldId(next.key, "remove") : ADD_ROW_ID)?.focus();
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    const now = new Date();
    const { errors, body } = validateDraft(draft, now);
    // Rendered before focusing, so the field is announced with its error.
    flushSync(() => {
      setCheckedAt(now);
      setAttempted(true);
      setFormError(null);
    });
    if (!body) {
      const target = firstErrorId(errors, draft);
      if (target) document.getElementById(target)?.focus();
      return;
    }

    const json = JSON.stringify(body);
    if (sent.current?.body !== json) sent.current = { body: json, key: crypto.randomUUID() };
    const { key } = sent.current;
    setSubmitting(true);
    try {
      const show = await withAuth((token) => admin.createShow(token, body, key));
      sent.current = null;
      setDraft(emptyDraft(`r${keys.current++}`));
      setAttempted(false);
      onCreated?.(show);
      toast.success("Show created", {
        description: `${show.title} is on sale with ${formatCount(show.seats_total)} seats.`,
        action: { label: "Open", onClick: () => router.push(`/shows/${show.slug}`) },
      });
    } catch (error) {
      // Signed out: RequireAdmin is already on its way to the sign-in page.
      if (isSignedOut(error)) return;
      const problem = asApiError(error);
      if (problem.status === 403) onForbidden();
      else setFormError(describeFailure(problem));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section aria-labelledby="new-show-heading" className="col-span-12 flex flex-col gap-10 border-t border-line pt-10">
      <div className="flex flex-col gap-3">
        <Eyebrow index={1}>New show</Eyebrow>
        <Heading level="title" as="h2" id="new-show-heading">
          Add a show.
        </Heading>
      </div>
      {/* One column on a phone, in reading order. From lg the preview takes
          the right-hand columns (half, then seven of twelve from xl, where
          the form still fits a row on one line) and stays in view while rows
          are edited; the last row track takes up any height it needs. */}
      <form
        noValidate
        onSubmit={(event) => void submit(event)}
        className="grid grid-cols-1 gap-12 lg:grid-cols-12 lg:grid-rows-[auto_auto_1fr] lg:gap-x-6"
      >
        <div className="flex flex-col gap-6 lg:col-span-6 xl:col-span-5">
          <Eyebrow as="h3">Details</Eyebrow>
          <Field
            id="show-title"
            label="Title"
            value={draft.title}
            onChange={(event) => update({ title: event.target.value })}
            maxLength={200}
            autoComplete="off"
            error={shown?.title}
          />
          <Field
            id="show-venue"
            label="Venue"
            hint="With the city, as buyers will see it."
            value={draft.venue}
            onChange={(event) => update({ venue: event.target.value })}
            maxLength={200}
            autoComplete="off"
            error={shown?.venue}
          />
          <Field
            id="show-starts"
            type="datetime-local"
            label="Starts · IST"
            hint="India Standard Time, like every listing."
            min={earliest}
            value={draft.startsAt}
            onChange={(event) => update({ startsAt: event.target.value })}
            error={shown?.startsAt}
          />
        </div>
        <RowsEditor
          className="lg:col-span-6 lg:col-start-1 xl:col-span-5"
          rows={draft.rows}
          errors={shown ? shown.byRow : null}
          rowsError={shown?.rows}
          onChange={changeRow}
          onAdd={addRow}
          onRemove={removeRow}
        />
        <HallPreview
          className="self-start lg:sticky lg:top-6 lg:col-span-6 lg:col-start-7 lg:row-span-3 lg:row-start-1 xl:col-span-7 xl:col-start-6"
          rows={draft.rows}
        />
        <div className="flex flex-col items-stretch gap-4 self-start sm:items-start lg:col-span-6 lg:col-start-1 xl:col-span-5">
          {formError ? (
            <p role="alert" className="flex items-baseline gap-2 text-small">
              <span className="font-mono text-meta uppercase text-fg">Error</span>
              <span className="text-fg">{formError}</span>
            </p>
          ) : null}
          <Button type="submit" size="lg" arrow pending={submitting} pendingLabel="Creating">
            Create show
          </Button>
          <p className="text-small text-muted">A new show goes on sale at once. Shows can be cancelled, not edited.</p>
        </div>
        <p role="status" className="sr-only">
          {announcement}
        </p>
      </form>
    </section>
  );
}
