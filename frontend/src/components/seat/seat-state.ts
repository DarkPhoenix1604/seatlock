/**
 * What a seat looks like to *this* viewer. The API reports available / held /
 * booked; the client refines "held" into mine vs others and adds the
 * transient selected and lost-on-409 states.
 */
export type SeatVisualState = "available" | "selected" | "held-mine" | "held-other" | "booked" | "lost";

export const SEAT_STATE_LABEL: Record<SeatVisualState, string> = {
  available: "Available",
  selected: "Your pick",
  "held-mine": "Held for you",
  "held-other": "Held by someone",
  booked: "Sold",
  lost: "Just taken",
};

/** Seats a viewer can act on (select or deselect). Booked and others' holds are inert. */
export function isSelectable(state: SeatVisualState): boolean {
  return state === "available" || state === "selected";
}
