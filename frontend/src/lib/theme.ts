export type Theme = "dark" | "light";

export const THEME_STORAGE_KEY = "seatlock-theme";

/*
 * Runs inline in <head> before first paint. A stored choice wins; otherwise
 * the first visit follows prefers-color-scheme, and dark is the fallback when
 * storage or matchMedia are unavailable. Nothing is stored until the user
 * actually toggles, so a first-time visitor keeps tracking their OS setting.
 */
export const themeBootScript = `(function(){var d=document.documentElement;try{var t=localStorage.getItem("${THEME_STORAGE_KEY}");if(t!=="light"&&t!=="dark"){t=window.matchMedia("(prefers-color-scheme: light)").matches?"light":"dark"}d.dataset.theme=t}catch(e){d.dataset.theme="dark"}})();`;
