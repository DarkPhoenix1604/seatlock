import { encode } from "uqr";

/** The standard quiet zone: four light modules on every side. */
const QUIET_ZONE = 4;

/**
 * A QR code as one SVG path: each run of dark modules along a row becomes a
 * single rectangle command, so a ticket's code is a few hundred bytes of
 * markup rather than hundreds of <rect>s. Error correction M survives a
 * scuffed phone screen without making the code dense.
 */
export function qrPath(text: string): { size: number; d: string } {
  const { size, data } = encode(text, { ecc: "M", border: QUIET_ZONE });
  let d = "";
  data.forEach((row, y) => {
    let x = 0;
    while (x < size) {
      if (!row[x]) {
        x += 1;
        continue;
      }
      let run = 1;
      while (x + run < size && row[x + run]) run += 1;
      d += `M${x} ${y}h${run}v1h-${run}z`;
      x += run;
    }
  });
  return { size, d };
}
