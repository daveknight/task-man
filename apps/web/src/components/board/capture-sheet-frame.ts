/**
 * Where the phone capture modal sits, in layout-viewport pixels, while the keyboard is open.
 * It fills the visible viewport. iOS leaves `dvh` at the full layout height and pans
 * `visualViewport`, so a bottom-fixed sheet would slide under the status bar.
 * `pad` is the extra top inset when that viewport still overlaps the status bar.
 * Returns null when the visible viewport already matches the layout viewport and the
 * CSS safe-area inset is enough.
 */
export function captureSheetFrame(layout: number, visible: number, offsetTop: number, safeTop: number): { top: number; height: number; pad: number } | null {
  const visibleBottom = offsetTop + visible;
  if (offsetTop <= 1 && visibleBottom >= layout - 1) return null;
  const top = Math.round(offsetTop);
  const height = Math.round(Math.max(0, visibleBottom - top));
  const pad = Math.max(0, Math.round(safeTop - top));
  return { top, height, pad };
}
