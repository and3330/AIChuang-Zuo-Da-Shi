// Some phones enlarge every piece of text on a web page (Android's font-size setting, applied by in-app
// browsers such as LINE's) without enlarging the boxes around it, so at the largest setting (2×) buttons,
// tabs and the bottom bar overflow. CSS cannot switch that off. We measure the enlargement and, above
// TEXT_ZOOM_CAP, shrink the root font size so that text ends up TEXT_ZOOM_CAP× its designed size: still
// clearly larger for people who asked for large text, but within what the layout can hold.

/** Text is never shown larger than this multiple of its designed size. */
export const TEXT_ZOOM_CAP = 1.4;

/** Root font-size (in %) that keeps text at the cap for a measured enlargement. 100 = leave alone. */
export function rootPercentForTextZoom(zoom: number, cap = TEXT_ZOOM_CAP): number {
  if (!Number.isFinite(zoom) || zoom <= cap + 0.02) return 100;
  return Math.round((cap / zoom) * 1000) / 10;
}

/** How much the browser enlarges text: 1 = not at all. */
export function measureTextZoom(doc: Document = document): number {
  const probe = doc.createElement("div");
  // Unitless line-height follows the font size the browser really uses, so the box height shows it.
  probe.style.cssText = "position:absolute;left:-9999px;top:0;visibility:hidden;font-size:100px;line-height:1;padding:0;border:0;white-space:nowrap";
  probe.textContent = "M";
  doc.body.appendChild(probe);
  const h = probe.getBoundingClientRect().height;
  probe.remove();
  return h > 0 ? h / 100 : 1;
}

export function applyTextZoomGuard(doc: Document = document): number {
  const root = doc.documentElement;
  root.style.fontSize = ""; // the probe is in px, so this only resets the previous adjustment
  const zoom = measureTextZoom(doc);
  const pct = rootPercentForTextZoom(zoom);
  if (pct < 100) {
    root.style.fontSize = `${pct}%`;
    root.style.setProperty("--text-zoom-fix", String(pct / 100));
    root.dataset.textZoom = zoom.toFixed(2);
  } else {
    root.style.removeProperty("--text-zoom-fix");
    delete root.dataset.textZoom;
  }
  return zoom;
}

/** Applies the guard now and again when the user comes back (they may have changed the phone setting). */
export function watchTextZoom(): void {
  const run = () => { try { applyTextZoomGuard(); } catch { /* never block the app */ } };
  run();
  document.addEventListener("visibilitychange", () => { if (!document.hidden) run(); });
  window.addEventListener("orientationchange", run);
}
