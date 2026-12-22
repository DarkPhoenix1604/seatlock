"use client";

import { motion, useReducedMotion } from "motion/react";
import { useMemo } from "react";

import { SpecList } from "@/components/ui/spec-list";
import type { HeldSeat, Order, Ticket } from "@/lib/api/types";
import { formatRupees, formatShowDate, formatShowTime, formatTicketCode } from "@/lib/format";
import { qrPath } from "@/lib/qr";

const EASE = [0.22, 1, 0.36, 1] as const;

/**
 * A ticket, drawn as a stub: the show on the left, the QR code on a tear-off
 * part on the right (below, on a phone), behind a perforated edge with a
 * notch cut at each end. The code sits on a paper-coloured plate in both
 * themes (a light-theme subtree), because scanners want dark modules on a
 * light ground. Stubs rise in one after another and each code prints in
 * top to bottom; with reduced motion they simply appear.
 */
export function TicketStub({
  ticket,
  seat,
  show,
  index,
}: {
  ticket: Ticket;
  seat: HeldSeat;
  show: Order["show"];
  index: number;
}) {
  const reduceMotion = useReducedMotion();
  const qr = useMemo(() => qrPath(ticket.qr_payload), [ticket.qr_payload]);
  const code = formatTicketCode(ticket.id);
  const delay = index * 0.07;

  return (
    <motion.article
      aria-label={`Ticket ${code}: ${show.title}, row ${seat.row_label}, seat ${seat.seat_number}`}
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.42, delay, ease: EASE }}
      className="relative grid overflow-hidden rounded-card bg-raised ring-1 ring-inset ring-line md:grid-cols-[minmax(0,1fr)_15rem]"
    >
      <div className="flex min-w-0 flex-col gap-6 p-6 md:p-8">
        <div className="flex items-baseline justify-between gap-4">
          <p className="font-mono text-meta uppercase text-muted">Admit one · {seat.tier}</p>
          <p className="font-mono text-small text-fg">{formatRupees(seat.price_paise)}</p>
        </div>
        <div className="flex flex-col gap-1">
          <p className="text-title font-medium text-balance">{show.title}</p>
          <p className="text-small text-muted">{show.venue}</p>
        </div>
        <SpecList
          layout="inline"
          columns={4}
          specs={[
            { label: "Date", value: formatShowDate(show.starts_at), mono: true },
            { label: "Time", value: formatShowTime(show.starts_at), mono: true },
            { label: "Row", value: seat.row_label, mono: true, emphasis: true },
            { label: "Seat", value: String(seat.seat_number), mono: true, emphasis: true },
          ]}
        />
      </div>

      <div className="relative flex flex-col items-center justify-center gap-3 border-t border-dashed border-line-strong p-6 md:border-t-0 md:border-l">
        {/* Notches at both ends of the perforation, cut from the page colour. */}
        <span aria-hidden="true" className="absolute -top-2.5 -left-2.5 size-5 rounded-full bg-bg ring-1 ring-line" />
        <span
          aria-hidden="true"
          className="absolute -top-2.5 -right-2.5 size-5 rounded-full bg-bg ring-1 ring-line md:top-auto md:right-auto md:-bottom-2.5 md:-left-2.5"
        />
        <motion.div
          data-theme="light"
          className="rounded-sm p-2.5"
          initial={reduceMotion ? false : { clipPath: "inset(0 0 100% 0)" }}
          animate={{ clipPath: "inset(0 0 0% 0)" }}
          transition={{ duration: 0.45, delay: delay + 0.2, ease: EASE }}
        >
          <svg
            viewBox={`0 0 ${qr.size} ${qr.size}`}
            role="img"
            aria-label={`QR code for ticket ${code}`}
            className="block size-36"
            shapeRendering="crispEdges"
          >
            <path d={qr.d} className="fill-fg" />
          </svg>
        </motion.div>
        <p className="font-mono text-meta text-fg">{code}</p>
      </div>
    </motion.article>
  );
}
