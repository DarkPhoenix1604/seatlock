"use client";

import { useId, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Eyebrow } from "@/components/ui/eyebrow";
import { cn } from "@/lib/cn";

import { MAX_ROWS, type DraftRow, type RowErrors, type RowField } from "./show-draft";

/** Ids the form focuses: the first field to fix, or where focus goes after a removal. */
export const rowFieldId = (key: string, field: RowField | "remove") => `row-${key}-${field}`;
export const ADD_ROW_ID = "add-row";

const FIELD_NAMES: Record<RowField, string> = { label: "Row", count: "Seats", tier: "Tier", price: "Price" };

// A container query, not a breakpoint: the form's column is narrower than
// the viewport on a desktop and full width on a tablet. From 28rem a row is
// one line under column headers; below, two lines with their own labels.
const ONE_LINE = "@md:grid-cols-[3.5rem_3.75rem_minmax(0,1fr)_6rem_auto] @md:gap-x-2.5";

const INPUT =
  "h-11 w-full rounded-sm bg-bg px-3 text-small text-fg ring-1 ring-inset ring-line-strong transition-[box-shadow] " +
  "duration-200 hover:ring-fg/45 focus-visible:outline-offset-2 aria-invalid:ring-2 aria-invalid:ring-fg";

type Props = {
  rows: DraftRow[];
  /** Shown errors by row key; null until the first attempt to create. */
  errors: Record<string, RowErrors> | null;
  rowsError?: string;
  onChange: (key: string, field: RowField, value: string) => void;
  onAdd: () => void;
  onRemove: (key: string) => void;
  className?: string;
};

/** The seat-map builder: rows front to back, each a letter, a seat count, a tier and a price. */
export function RowsEditor({ rows, errors, rowsError, onChange, onAdd, onRemove, className }: Props) {
  const headingId = useId();
  const tiersId = useId();
  const noteId = useId();
  // Tiers typed so far, offered as suggestions so a tier is spelt one way.
  const tiers = [...new Set(rows.map((row) => row.tier.trim()).filter(Boolean))];

  return (
    <div
      role="group"
      aria-labelledby={headingId}
      aria-describedby={rowsError ? noteId : undefined}
      className={cn("flex min-w-0 flex-col gap-5", className)}
    >
      <div className="flex flex-col gap-2">
        <Eyebrow as="h3">
          <span id={headingId}>Seating</span>
        </Eyebrow>
        <p className="text-small text-muted">Front row first. Each row&apos;s seats are numbered from 1.</p>
      </div>
      <div className="@container">
        <div
          aria-hidden="true"
          className={cn("hidden gap-x-3 border-b border-line pb-2 font-mono text-meta uppercase text-muted @md:grid", ONE_LINE)}
        >
          <span>Row</span>
          <span>Seats</span>
          <span>Tier</span>
          <span>Price</span>
          <span />
        </div>
        {rows.length === 0 ? (
          <p className="border-b border-line py-6 text-small text-muted">No rows yet. Add the front row first.</p>
        ) : (
          <ol>
            {rows.map((row, index) => (
              <RowLine
                key={row.key}
                row={row}
                index={index}
                errors={errors?.[row.key]}
                tiersId={tiersId}
                onChange={onChange}
                onRemove={onRemove}
              />
            ))}
          </ol>
        )}
      </div>
      {rowsError ? (
        <p id={noteId} className="flex items-baseline gap-2 text-small">
          <span className="font-mono text-meta uppercase text-fg">Error</span>
          <span className="text-fg">{rowsError}</span>
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <Button id={ADD_ROW_ID} variant="secondary" onClick={onAdd} disabled={rows.length >= MAX_ROWS}>
          Add row
        </Button>
        <p className="font-mono text-meta text-muted">
          {rows.length} of {MAX_ROWS} rows
        </p>
      </div>
      <datalist id={tiersId}>
        {tiers.map((tier) => (
          <option key={tier} value={tier} />
        ))}
      </datalist>
    </div>
  );
}

function RowLine({
  row,
  index,
  errors,
  tiersId,
  onChange,
  onRemove,
}: {
  row: DraftRow;
  index: number;
  errors: RowErrors | undefined;
  tiersId: string;
  onChange: Props["onChange"];
  onRemove: Props["onRemove"];
}) {
  const id = (field: RowField | "remove") => rowFieldId(row.key, field);
  const messageId = (field: RowField) => `${id(field)}-error`;
  const problem = (field: RowField) => ({
    "aria-invalid": errors?.[field] ? true : undefined,
    "aria-describedby": errors?.[field] ? messageId(field) : undefined,
  });
  const fields = (Object.keys(FIELD_NAMES) as RowField[]).filter((field) => errors?.[field]);

  // On two lines the remove button sits top right (order) while the tab
  // order stays letter, seats, tier, price, remove: the one-line order.
  return (
    <li className="border-b border-line py-4 @md:py-2">
      <div
        role="group"
        aria-label={`Row ${index + 1}`}
        className={cn("grid grid-cols-[4rem_4.5rem_minmax(0,1fr)] items-end gap-x-3 gap-y-3", ONE_LINE)}
      >
        <Cell htmlFor={id("label")} label={<>Row<span className="sr-only"> letter</span></>}>
          <input
            id={id("label")}
            value={row.label}
            // Letters only, capitalised as they are typed: the API takes A to ZZZ.
            onChange={(event) => onChange(row.key, "label", event.target.value.toUpperCase().replace(/[^A-Z]/g, ""))}
            maxLength={3}
            autoCapitalize="characters"
            autoComplete="off"
            spellCheck={false}
            className={cn(INPUT, "font-mono")}
            {...problem("label")}
          />
        </Cell>
        <Cell htmlFor={id("count")} label="Seats">
          <input
            id={id("count")}
            inputMode="numeric"
            value={row.count}
            onChange={(event) => onChange(row.key, "count", event.target.value.replace(/\D/g, ""))}
            maxLength={2}
            autoComplete="off"
            className={cn(INPUT, "font-mono")}
            {...problem("count")}
          />
        </Cell>
        <Cell htmlFor={id("tier")} label="Tier" className="order-4 col-span-2 @md:order-none @md:col-span-1">
          <input
            id={id("tier")}
            list={tiersId}
            value={row.tier}
            onChange={(event) => onChange(row.key, "tier", event.target.value)}
            maxLength={40}
            autoComplete="off"
            // Chrome keeps room for a suggestions arrow inside the box, which
            // clips a tier name in a narrow column; suggestions still show
            // as the admin types.
            className={cn(INPUT, "[&::-webkit-calendar-picker-indicator]:hidden")}
            {...problem("tier")}
          />
        </Cell>
        <Cell htmlFor={id("price")} label={<>Price<span className="sr-only"> in rupees</span></>} className="order-5 @md:order-none">
          <div className="relative">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 left-3 flex items-center font-mono text-small text-muted"
            >
              ₹
            </span>
            <input
              id={id("price")}
              inputMode="numeric"
              value={row.price}
              onChange={(event) => onChange(row.key, "price", event.target.value.replace(/[^\d,]/g, ""))}
              maxLength={9}
              autoComplete="off"
              className={cn(INPUT, "pl-7 font-mono")}
              {...problem("price")}
            />
          </div>
        </Cell>
        <button
          type="button"
          id={id("remove")}
          onClick={() => onRemove(row.key)}
          aria-label={`Remove row ${row.label.trim() || index + 1}`}
          className={cn(
            "order-3 h-11 justify-self-end rounded-full px-3 font-mono text-meta uppercase text-muted ring-1 ring-inset ring-line",
            "transition-[color,box-shadow] duration-200 hover:text-fg hover:ring-line-strong @md:order-none",
          )}
        >
          Remove
        </button>
        {fields.length > 0 ? (
          <ul className="order-6 col-span-full flex flex-col gap-1 text-small">
            {fields.map((field) => (
              <li key={field} id={messageId(field)} className="flex items-baseline gap-2">
                <span className="shrink-0 font-mono text-meta uppercase text-fg">{FIELD_NAMES[field]}</span>
                <span className="text-fg">{errors?.[field]}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </li>
  );
}

function Cell({
  htmlFor,
  label,
  className,
  children,
}: {
  htmlFor: string;
  label: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      {/* Column headers name the fields on one line; the labels stay for screen readers. */}
      <label htmlFor={htmlFor} className="font-mono text-meta uppercase text-muted @md:sr-only">
        {label}
      </label>
      {children}
    </div>
  );
}
