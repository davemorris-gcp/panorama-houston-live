/**
 * DOM Measurement Adapter for Unobstructed Map Pane Viewports (`#left-pane` & `#right-pane`).
 *
 * Bridges live browser `getBoundingClientRect()` geometry (unified `.pane-header` bars with
 * legacy `.pane-badge`/`.pane-subcontrols` fallback, `#context-card.open`, and `#curate-drawer.open`)
 * into the pure zero-DOM `computeUnobstructedPaneViewport` math helper so focused 1891 buildings,
 * Sanborn insurance lots, and 2026 3D parcels always center inside the visible unobstructed portion
 * of each pane rather than hiding behind overlays.
 */

import {
  computeCursorSafeTooltipPosition,
  computeUnobstructedPaneViewport,
} from "../math/paneViewportMath.js";

function getVisibleElementRect(el) {
  if (!el || typeof el.getBoundingClientRect !== "function") return null;
  if (el.closest?.("[hidden]")) return null;
  if (typeof window !== "undefined" && typeof window.getComputedStyle === "function") {
    const st = window.getComputedStyle(el);
    if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) === 0) {
      return null;
    }
  }
  const r = el.getBoundingClientRect();
  if (!(r.width > 4 && r.height > 4)) return null;
  return r;
}

const DEFAULT_OPEN_OVERLAY_IDS = Object.freeze([
  "context-card",
  "curate-drawer",
  "calib-drawer",
]);

export const PANE_UI_CHROME_SELECTOR = [
  ...DEFAULT_OPEN_OVERLAY_IDS.map((id) => `#${id}`),
  ".pane-header",
  ".pane-badge",
  ".pane-subcontrols",
  ".skyline-legend",
  ".sanborn-load-status",
].join(", ");

const DEFAULT_HEADER_SELECTOR = ".pane-header";
const LEGACY_HEADER_FALLBACK_SELECTOR = ".pane-badge, .pane-subcontrols";

export function measurePaneUnobstructedViewport(
  paneEl,
  {
    headerSelector = DEFAULT_HEADER_SELECTOR,
    overlayIds = DEFAULT_OPEN_OVERLAY_IDS,
  } = {}
) {
  if (!paneEl || typeof paneEl.getBoundingClientRect !== "function") return null;
  const paneRect = paneEl.getBoundingClientRect();
  if (!(paneRect.width > 0 && paneRect.height > 0)) return null;

  let headerRect = null;
  if (headerSelector && typeof paneEl.querySelectorAll === "function") {
    let candidates = paneEl.querySelectorAll(headerSelector);
    if (candidates.length === 0 && headerSelector === DEFAULT_HEADER_SELECTOR) {
      candidates = paneEl.querySelectorAll(LEGACY_HEADER_FALLBACK_SELECTOR);
    }
    for (const cand of candidates) {
      const rect = getVisibleElementRect(cand);
      if (!rect) continue;
      headerRect = headerRect
        ? {
            top: Math.min(headerRect.top, rect.top),
            bottom: Math.max(headerRect.bottom, rect.bottom),
            height: Math.max(headerRect.bottom, rect.bottom) - Math.min(headerRect.top, rect.top),
          }
        : rect;
    }
  } else if (headerSelector && typeof paneEl.querySelector === "function") {
    headerRect = getVisibleElementRect(paneEl.querySelector(headerSelector));
  }

  const doc = paneEl.ownerDocument || (typeof document !== "undefined" ? document : null);
  const overlayRects = [];
  if (doc && typeof doc.getElementById === "function") {
    for (const id of overlayIds) {
      const el = doc.getElementById(id);
      if (el?.classList?.contains?.("open")) {
        const rect = getVisibleElementRect(el);
        if (rect) overlayRects.push(rect);
      }
    }
  }

  return computeUnobstructedPaneViewport(paneRect, {
    headerRect,
    overlayRects,
  });
}

/**
 * Create a cached, cursor-safe DOM micro-tooltip controller (`#osd-corridor-tip` / `#map-corridor-tip`).
 *
 * Commits `cachedTipW` / `cachedTipH` only when live `offsetWidth > 0 && offsetHeight > 0` so a
 * transient `0` measurement never poisons subsequent hover frames, and invalidates cached box
 * dimensions when web fonts finish loading (`fontSet.loadingdone`) or when `paneW` changes.
 */
export function createCursorSafeTooltipController({
  tipEl,
  titleEl,
  subEl,
  paneEl,
  fontSet = globalThis.document?.fonts,
  signal = null,
}) {
  let lastMeasureKey = "";
  let cachedTipW = 0;
  let cachedTipH = 0;

  fontSet?.addEventListener?.(
    "loadingdone",
    () => {
      lastMeasureKey = "";
    },
    signal ? { signal } : undefined
  );

  return function showMicroTooltip(title, sub, sx, sy) {
    if (!tipEl) return;
    if (!title) {
      tipEl.style.display = "none";
      lastMeasureKey = "";
      return;
    }
    const nextSub = sub || "";
    const paneW = paneEl?.clientWidth || 640;
    const paneH = paneEl?.clientHeight || 480;
    if (tipEl.style.display !== "block") {
      tipEl.style.display = "block";
    }
    const measureKey = `${title}\n${nextSub}\n${paneW}`;
    if (measureKey !== lastMeasureKey || !(cachedTipW > 0 && cachedTipH > 0)) {
      if (titleEl) titleEl.textContent = title;
      if (subEl) subEl.textContent = nextSub;
      const rawW = tipEl.offsetWidth;
      const rawH = tipEl.offsetHeight;
      if (rawW > 0 && rawH > 0) {
        cachedTipW = rawW;
        cachedTipH = rawH;
        lastMeasureKey = measureKey;
      } else {
        cachedTipW = 0;
        cachedTipH = 0;
        lastMeasureKey = "";
      }
    }
    const pos = computeCursorSafeTooltipPosition({
      cursorX: sx,
      cursorY: sy,
      tipW: cachedTipW || 260,
      tipH: cachedTipH || 58,
      paneW,
      paneH,
    });
    tipEl.style.transform = `translate3d(${pos.left}px, ${pos.top}px, 0)`;
  };
}
