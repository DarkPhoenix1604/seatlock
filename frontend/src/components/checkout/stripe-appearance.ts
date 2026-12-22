import type { Appearance, CustomFontSource } from "@stripe/stripe-js";

import type { Theme } from "@/lib/theme";

/*
 * The Payment Element lives in Stripe's iframe, so it cannot see this page's
 * CSS. Its look is passed in through the Appearance API, built here from the
 * same design tokens the page uses, read live from the document so the two
 * cannot drift apart.
 */

let canvas: CanvasRenderingContext2D | null = null;

/**
 * A token as sRGB. The tokens are oklch(), which Stripe does not accept, so
 * the browser resolves the colour and a one-pixel canvas converts it.
 */
function token(name: string): string {
  const probe = document.createElement("span");
  probe.style.color = `var(${name})`;
  document.body.appendChild(probe);
  const resolved = getComputedStyle(probe).color;
  probe.remove();
  canvas ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!canvas) return resolved;
  canvas.clearRect(0, 0, 1, 1);
  canvas.fillStyle = resolved;
  canvas.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
  return a === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(3)})`;
}

const SANS = "Geist, ui-sans-serif, system-ui, sans-serif";
const MONO = '"Geist Mono", ui-monospace, monospace';

export function stripeAppearance(theme: Theme): Appearance {
  const bg = token("--bg");
  const fg = token("--fg");
  const muted = token("--fg-muted");
  const line = token("--line-strong");
  const ring = token("--ring");
  return {
    theme: theme === "dark" ? "night" : "stripe",
    labels: "above",
    disableAnimations: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    variables: {
      fontFamily: SANS,
      fontSizeBase: "16px",
      fontWeightNormal: "400",
      fontWeightMedium: "500",
      spacingUnit: "4px",
      borderRadius: "6px",
      colorPrimary: ring,
      colorBackground: bg,
      colorText: fg,
      colorTextSecondary: muted,
      colorTextPlaceholder: muted,
      colorIcon: muted,
      // No red for form errors anywhere in the product: red means a seat was
      // just lost. Errors read as ink, with a heavier edge on the field.
      colorDanger: fg,
      focusBoxShadow: `0 0 0 2px ${ring}`,
      focusOutline: "none",
    },
    rules: {
      // Hairlines, never drop shadows.
      ".Input": { border: `1px solid ${line}`, boxShadow: "none" },
      ".Input:focus": { border: `1px solid ${ring}`, boxShadow: `0 0 0 1px ${ring}` },
      ".Input--invalid": { border: `2px solid ${fg}`, boxShadow: "none" },
      ".Label": {
        fontFamily: MONO,
        fontSize: "13px",
        letterSpacing: "0.06em",
        textTransform: "uppercase",
        color: muted,
      },
      ".Tab": { border: `1px solid ${line}`, boxShadow: "none" },
      ".Tab:hover": { border: `1px solid ${fg}` },
      ".Tab--selected": { border: `1px solid ${ring}`, boxShadow: `0 0 0 1px ${ring}` },
      ".Error": { color: fg },
    },
  };
}

/**
 * Geist for the iframe, from the very files this page loaded: next/font
 * serves them from this origin, and next.config sends the CORS header the
 * iframe needs to read them. Found through this document's own @font-face
 * rules, because the file names carry build hashes. If none is found the
 * iframe falls back to the system font, which is all a missing font costs.
 */
export function stripeFonts(): CustomFontSource[] {
  const wanted = new Map<string, CustomFontSource>();
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue; // A cross-origin sheet; ours are all same-origin.
    }
    for (const rule of Array.from(rules)) {
      if (!(rule instanceof CSSFontFaceRule)) continue;
      const family = rule.style.getPropertyValue("font-family").replace(/["']/g, "").trim();
      if (family !== "Geist" && family !== "Geist Mono") continue;
      // The latin subset is the one that starts at U+0000.
      const range = rule.style.getPropertyValue("unicode-range");
      if (range && !/U\+0+-0*FF\b|U\+\?\?/i.test(range)) continue;
      const url = /url\(["']?([^"')]+)["']?\)/.exec(rule.style.getPropertyValue("src"))?.[1];
      if (!url) continue;
      wanted.set(family, {
        family,
        src: `url(${new URL(url, sheet.href ?? document.baseURI).href})`,
        weight: "100 900",
        display: "swap",
      });
    }
  }
  return [...wanted.values()];
}
