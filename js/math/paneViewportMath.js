/**
 * Domain-Neutral Zero-DOM Pane Viewport & Rotated OpenSeadragon Focal-Offset Math.
 *
 * Keeps generic unobstructed pane box geometry (`computeUnobstructedPaneViewport`,
 * `computeOriginFromPadding`, `isScreenPointInVisibleBox`), analytical OpenSeadragon rotated
 * center/fit math (`computeOffsetOsdCenterVp`, `computeVisibleFitZoom`), viewport-clipped
 * polyline label anchoring (`computeVisiblePolylineLabelAnchor`), and physical-scale
 * container resizing (`resizeViewportPreservingPhysicalScale`) decoupled from subsystem-specific
 * Sanborn or Skyline data indexes, with zero references to `window`, `document`, `localStorage`,
 * `OpenSeadragon`, or `maplibregl`.
 */

export const ZERO_PADDING = Object.freeze({ top: 0, bottom: 0, left: 0, right: 0 });
export const FOCAL_OFFSET_EPSILON_PX = 2;
const HEADER_CLEARANCE_PX = 8;
const HEADER_MAX_TOP_FRAC = 0.35;
const HEADER_MAX_CLIP_FRAC = 0.42;
const OVERLAY_CLEARANCE_PX = 12;
const EDGE_ANCHOR_TOL_PX = 48;
const SIDE_DOCK_MIN_HEIGHT_FRAC = 0.42;
const MIN_TOP_BAND_PX = 36;
const MIN_OVERLAP_PX = 8;

/**
 * Pure zero-DOM computation of the unobstructed visible box `[visLeft, visTop, visRight, visBottom]`
 * and focal center `(fx, fy)` inside a map pane (`paneRect`) when floating UI chrome (`headerRect`
 * and open `overlayRects`) covers part of the pane.
 *
 * Uses geometric edge-remnant area maximization rather than aspect-ratio guesses: for each overlay
 * anchored within `EDGE_ANCHOR_TOL_PX` of the bottom, right, or left pane boundary, compares the
 * candidate unobstructed sub-rectangles (above, left-of, right-of) and applies the clip that leaves
 * the largest unobstructed viewing area while honoring `minVisibleFraction`.
 */
export function computeUnobstructedPaneViewport(
  paneRect,
  {
    headerRect = null,
    overlayRects = [],
    minVisibleFraction = 0.22,
  } = {}
) {
  const w = Math.max(1, Number(paneRect?.width) || 0);
  const h = Math.max(1, Number(paneRect?.height) || 0);
  const pLeft = Number(paneRect?.left) || 0;
  const pTop = Number(paneRect?.top) || 0;

  let visLeft = 0;
  let visTop = 0;
  let visRight = w;
  let visBottom = h;

  if (headerRect && Number(headerRect.height) > 4) {
    const hTop = Number(headerRect.top) - pTop;
    const hBottom = Number(headerRect.bottom) - pTop;
    if (hBottom > 0 && hTop < HEADER_MAX_TOP_FRAC * h) {
      visTop = Math.max(visTop, Math.min(HEADER_MAX_CLIP_FRAC * h, hBottom + HEADER_CLEARANCE_PX));
    }
  }

  const normalizedOverlays = [];
  for (let idx = 0; idx < (overlayRects?.length || 0); idx++) {
    const ov = overlayRects[idx];
    if (!ov || !(Number(ov.width) > MIN_OVERLAP_PX && Number(ov.height) > MIN_OVERLAP_PX)) continue;
    const ix0 = Math.max(0, Number(ov.left) - pLeft);
    const ix1 = Math.min(w, Number(ov.right) - pLeft);
    const iy0 = Math.max(0, Number(ov.top) - pTop);
    const iy1 = Math.min(h, Number(ov.bottom) - pTop);
    const area = Math.max(0, ix1 - ix0) * Math.max(0, iy1 - iy0);
    if (area > 0) {
      normalizedOverlays.push({ ix0, ix1, iy0, iy1, area, idx });
    }
  }
  // Sort by descending pane-clamped overlap area so full-height side drawers claim their margin
  // before smaller corner cards are evaluated, keeping clipping permutation-invariant.
  normalizedOverlays.sort((a, b) => b.area - a.area || a.idx - b.idx);

  for (const { ix0, ix1, iy0, iy1 } of normalizedOverlays) {
    const ox0 = Math.max(visLeft, ix0);
    const ox1 = Math.min(visRight, ix1);
    const oy0 = Math.max(visTop, iy0);
    const oy1 = Math.min(visBottom, iy1);
    if (ox1 - ox0 <= MIN_OVERLAP_PX || oy1 - oy0 <= MIN_OVERLAP_PX) continue;

    const curW = Math.max(1, visRight - visLeft);
    const curH = Math.max(1, visBottom - visTop);
    const spansBothHorizontalEdges =
      ix0 <= EDGE_ANCHOR_TOL_PX && ix1 >= w - EDGE_ANCHOR_TOL_PX;
    const candidates = [];

    if (iy1 >= h - EDGE_ANCHOR_TOL_PX && iy0 > visTop + MIN_TOP_BAND_PX) {
      const rawTopH = Math.max(0, iy0 - OVERLAY_CLEARANCE_PX - visTop);
      const nextBottom = Math.min(
        visBottom,
        Math.max(visTop + minVisibleFraction * h, iy0 - OVERLAY_CLEARANCE_PX)
      );
      candidates.push({ edge: "bottom", val: nextBottom, area: curW * rawTopH });
    }
    if (
      !spansBothHorizontalEdges &&
      ix1 >= w - EDGE_ANCHOR_TOL_PX &&
      iy1 - iy0 >= SIDE_DOCK_MIN_HEIGHT_FRAC * h
    ) {
      const rawLeftW = Math.max(0, ix0 - OVERLAY_CLEARANCE_PX - visLeft);
      const nextRight = Math.min(
        visRight,
        Math.max(visLeft + minVisibleFraction * w, ix0 - OVERLAY_CLEARANCE_PX)
      );
      candidates.push({ edge: "right", val: nextRight, area: rawLeftW * curH });
    }
    if (
      !spansBothHorizontalEdges &&
      ix0 <= EDGE_ANCHOR_TOL_PX &&
      iy1 - iy0 >= SIDE_DOCK_MIN_HEIGHT_FRAC * h
    ) {
      const rawRightW = Math.max(0, visRight - (ix1 + OVERLAY_CLEARANCE_PX));
      const nextLeft = Math.max(
        visLeft,
        Math.min(visRight - minVisibleFraction * w, ix1 + OVERLAY_CLEARANCE_PX)
      );
      candidates.push({ edge: "left", val: nextLeft, area: rawRightW * curH });
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => b.area - a.area);
      const best = candidates[0];
      if (best.edge === "bottom") visBottom = best.val;
      else if (best.edge === "right") visRight = best.val;
      else if (best.edge === "left") visLeft = best.val;
    }
  }

  const fx = 0.5 * (visLeft + visRight);
  const fy = 0.5 * (visTop + visBottom);
  const hasHorizontalOffset = Math.abs(fx - 0.5 * w) > FOCAL_OFFSET_EPSILON_PX;
  const hasVerticalOffset = Math.abs(fy - 0.5 * h) > FOCAL_OFFSET_EPSILON_PX;
  return {
    fx,
    fy,
    visLeft,
    visTop,
    visRight,
    visBottom,
    visWidth: Math.max(1, visRight - visLeft),
    visHeight: Math.max(1, visBottom - visTop),
    padTop: Math.max(0, Math.round(visTop)),
    padBottom: Math.max(0, Math.round(h - visBottom)),
    padLeft: Math.max(0, Math.round(visLeft)),
    padRight: Math.max(0, Math.round(w - visRight)),
    hasHorizontalOffset,
    hasVerticalOffset,
    hasOffset: hasHorizontalOffset || hasVerticalOffset,
  };
}

/**
 * Compute focal origin `(fx, fy)` inside a `[w, h]` pane given `{ top, bottom, left, right }`
 * padding, preserving `defaultFyFactor * h` when vertical padding is symmetric (`<= FOCAL_OFFSET_EPSILON_PX`).
 */
export function computeOriginFromPadding(padding, w, h, defaultFyFactor = 0.54) {
  const visLeft = Number(padding?.left) || 0;
  const visRight = Math.max(visLeft + 1, w - (Number(padding?.right) || 0));
  const visTop = Number(padding?.top) || 0;
  const visBottom = Math.max(visTop + 1, h - (Number(padding?.bottom) || 0));
  const fx = 0.5 * (visLeft + visRight);
  const fy = 0.5 * (visTop + visBottom);
  const hasVerticalOffset = Math.abs(fy - 0.5 * h) > FOCAL_OFFSET_EPSILON_PX;
  return {
    fx,
    fy: hasVerticalOffset ? fy : h * defaultFyFactor,
  };
}

export function isScreenPointInVisibleBox(sx, sy, vis, marginPx = 18) {
  if (!Number.isFinite(sx) || !Number.isFinite(sy) || !vis) return true;
  const mx = Math.min(marginPx, 0.35 * vis.visWidth);
  const my = Math.min(marginPx, 0.35 * vis.visHeight);
  return (
    sx >= vis.visLeft + mx &&
    sx <= vis.visRight - mx &&
    sy >= vis.visTop + my &&
    sy <= vis.visBottom - my
  );
}

/**
 * Compute the exact OpenSeadragon viewport geometric center `[centerVpX, centerVpY]` so that
 * world viewport point `[targetVpX, targetVpY]` renders at screen pixel `(focalX, focalY)` inside
 * a `[containerW, containerH]` viewer at `zoom` and clockwise `rotationDeg`.
 *
 * Analytically inverts OpenSeadragon's `_pixelFromPoint`:
 *   `scr - 0.5 * [W, H] = R(+rad) * (targetVp - centerVp) * (W * zoom)`
 *   `=> centerVp = targetVp - R(-rad) * (focal - 0.5 * [W, H]) / (W * zoom)`
 */
export function computeOffsetOsdCenterVp({
  targetVpX,
  targetVpY,
  containerW,
  containerH,
  focalX,
  focalY,
  zoom,
  rotationDeg = 0,
}) {
  const tx = Number(targetVpX);
  const ty = Number(targetVpY);
  if (
    !(containerW > 0 && containerH > 0 && zoom > 0) ||
    !Number.isFinite(focalX) ||
    !Number.isFinite(focalY)
  ) {
    return [tx, ty];
  }
  const dxScr = focalX - 0.5 * containerW;
  const dyScr = focalY - 0.5 * containerH;
  if (Math.abs(dxScr) < 0.5 && Math.abs(dyScr) < 0.5) {
    return [tx, ty];
  }
  const rad = ((Number(rotationDeg) || 0) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const denom = containerW * zoom;
  const vx = (cos * dxScr + sin * dyScr) / denom;
  const vy = (-sin * dxScr + cos * dyScr) / denom;
  return [tx - vx, ty - vy];
}

/**
 * Compute OpenSeadragon zoom (`viewport-widths` per `containerW`) that fits a world span `spanVp`
 * cleanly inside the unobstructed visible box `[visWidth, visHeight]`.
 */
export function computeVisibleFitZoom({
  spanVp,
  containerW,
  visWidth,
  visHeight,
  minZoom = 0.35,
  maxZoom = 28,
}) {
  const w = Math.max(1, Number(containerW) || 640);
  const fitPx = Math.max(96, Math.min(Number(visWidth) || w, Number(visHeight) || w));
  const rawZoom = fitPx / Math.max(1e-6, Number(spanVp) * w);
  return Math.max(minZoom, Math.min(maxZoom, rawZoom));
}

/**
 * Resize an OpenSeadragon-compatible `viewport` while conserving physical CSS pixel scale.
 *
 * Why `prevZoom * (prevW / nextW)` is required:
 * OpenSeadragon defines zoom in `viewport-widths` per `containerWidth` (`pxScale = containerW * zoom`),
 * and OpenSeadragon 4.1.1's `Viewport.resize(newSize, maintain)` overwrites `containerSize.x` before
 * computing its internal delta factor. Scaling `zoom` by `prevW / nextW` after `resize(newSize, false)`
 * keeps physical magnification (`containerW * zoom`) invariant when toggling split view or dragging
 * `#split-divider`.
 */
export function resizeViewportPreservingPhysicalScale(
  viewport,
  createPoint,
  nextW,
  nextH,
  forceRedraw = null
) {
  if (!viewport || !(nextW > 0 && nextH > 0)) return;
  const prevSize = viewport.getContainerSize?.();
  const prevW = prevSize?.x || nextW;
  const prevCenter = viewport.getCenter(true);
  const prevZoom = viewport.getZoom(true);
  viewport.resize(createPoint(nextW, nextH), false);
  if (Number.isFinite(prevZoom) && prevZoom > 0 && prevW > 0) {
    viewport.zoomTo(prevZoom * (prevW / nextW), null, true);
  }
  if (prevCenter) {
    viewport.panTo(prevCenter, true);
  }
  forceRedraw?.();
}

/**
 * Pan (and optionally zoom) an OpenSeadragon-compatible `viewport` so world coordinate
 * `[targetVpX, targetVpY]` lands directly at unobstructed screen focal point `(focalX, focalY)`.
 */
export function panViewportToFocalPoint(
  viewport,
  createPoint,
  {
    targetVpX,
    targetVpY,
    containerW,
    containerH,
    focalX,
    focalY,
    targetZoom = null,
    rotationDeg = 0,
    immediately = false,
  }
) {
  if (!viewport) return;
  const hasExplicitZoom = Number.isFinite(targetZoom) && targetZoom > 0;
  const effZoom = hasExplicitZoom ? targetZoom : viewport.getZoom(true);
  const [cxVp, cyVp] = computeOffsetOsdCenterVp({
    targetVpX,
    targetVpY,
    containerW,
    containerH,
    focalX,
    focalY,
    zoom: effZoom,
    rotationDeg,
  });
  if (hasExplicitZoom) {
    viewport.zoomTo(targetZoom, null, immediately);
  }
  viewport.panTo(createPoint(cxVp, cyVp), immediately);
}

export const CURSOR_TOOLTIP_DEFAULTS = Object.freeze({
  gapX: 18,
  // OS arrow cursors extend ~18-20px downward below `(cursorX, cursorY)` but 0px above it,
  // requiring larger downward clearance when flipping below top pane chrome.
  gapAbove: 14,
  gapBelow: 22,
  edgePad: 12,
  // Clears desktop `.pane-badge` / `.pane-subcontrols` (`12px` top + `~44px` height + `2px` margin).
  headerSafeTop: 58,
});

/**
 * Compute pane-clamped `{ left, top }` coordinates for a floating hover tooltip (`[tipW, tipH]`)
 * inside `[paneW, paneH]` so the tooltip box never overlaps the cursor `(cursorX, cursorY)` or its
 * pointer clearance (`gapX`, `gapAbove`, `gapBelow`).
 *
 * Placement priority:
 * 1. Horizontal: place to the right (`cursorX + gapX`) when it fits inside `paneW - edgePad`;
 *    otherwise flip to the left (`cursorX - gapX - tipW`) when `>= edgePad`; otherwise (narrow
 *    panes where neither side fits beside `cursorX`) clamp horizontally inside `[edgePad .. maxLeft]`
 *    and rely on vertical separation (`above` or `below` `cursorY`) to keep the cursor clear.
 * 2. Vertical: place above (`cursorY - gapAbove - tipH`) when `>= headerSafeTop`; otherwise flip
 *    below (`cursorY + gapBelow`) when `>= headerSafeTop` and `<= maxTop`; otherwise relax
 *    `headerSafeTop` to `edgePad` (`below` first, then `above`), and on tight minimum-height mobile
 *    splits (`paneH < 2 * (edgePad + tipH)`) relax `edgePad` toward `0` so cursor non-obstruction
 *    always takes precedence over outer edge margin.
 */
export function computeCursorSafeTooltipPosition({
  cursorX,
  cursorY,
  tipW,
  tipH,
  paneW,
  paneH,
  gapX = CURSOR_TOOLTIP_DEFAULTS.gapX,
  gapAbove = CURSOR_TOOLTIP_DEFAULTS.gapAbove,
  gapBelow = CURSOR_TOOLTIP_DEFAULTS.gapBelow,
  edgePad = CURSOR_TOOLTIP_DEFAULTS.edgePad,
  headerSafeTop = CURSOR_TOOLTIP_DEFAULTS.headerSafeTop,
}) {
  const w = Number(paneW) > 0 ? Number(paneW) : 640;
  const h = Number(paneH) > 0 ? Number(paneH) : 480;
  const gx = Math.max(0, Number(gapX) || 0);
  const gAbove = Math.max(0, Number(gapAbove) || 0);
  const gBelow = Math.max(0, Number(gapBelow) || 0);
  const pad = Math.max(0, Number(edgePad) || 0);

  const tw = Math.max(0, Math.min(Number(tipW) || 0, Math.max(0, w - 2 * pad)));
  const th = Math.max(0, Math.min(Number(tipH) || 0, Math.max(0, h - 2 * pad)));
  const cx = Math.max(0, Math.min(w, Number(cursorX) || 0));
  const cy = Math.max(0, Math.min(h, Number(cursorY) || 0));

  const maxLeft = Math.max(pad, w - pad - tw);
  const maxTop = Math.max(pad, h - pad - th);

  const rightCand = cx + gx;
  const leftCand = cx - gx - tw;
  let left;
  let clearsHorizontally = false;
  if (rightCand <= maxLeft) {
    left = Math.max(pad, rightCand);
    clearsHorizontally = true;
  } else if (leftCand >= pad) {
    left = Math.min(maxLeft, leftCand);
    clearsHorizontally = true;
  } else {
    left = Math.max(pad, Math.min(maxLeft, cx - 0.5 * tw));
  }

  const aboveCand = cy - gAbove - th;
  const belowCand = cy + gBelow;
  const effSafeTop = Math.max(pad, Math.min(Number(headerSafeTop) || 0, maxTop));
  const fitsTop = (cand, minTop) => cand >= minTop && cand <= maxTop;

  let top;
  if (fitsTop(aboveCand, effSafeTop)) {
    top = aboveCand;
  } else if (fitsTop(belowCand, effSafeTop)) {
    top = belowCand;
  } else if (fitsTop(belowCand, pad)) {
    top = belowCand;
  } else if (fitsTop(aboveCand, pad)) {
    top = aboveCand;
  } else if (clearsHorizontally) {
    top = Math.max(pad, Math.min(maxTop, cy - 0.5 * th));
  } else if (cy >= 0.5 * h) {
    top = Math.max(0, Math.min(pad, cy - th - Math.min(gAbove || 4, 4)));
  } else {
    top = Math.min(Math.max(0, h - th), Math.max(maxTop, cy + Math.min(gBelow || 4, 4)));
  }

  return { left: Math.round(left), top: Math.round(top) };
}

// Street-label interior slab clearances (clears side margins, top `.pane-badge` / `.pane-subcontrols`,
// and bottom zoom hint while skipping sub-110px clipped stubs so labels stay legible).
export const STREET_LABEL_DEFAULTS = Object.freeze({
  padX: 85,
  padTop: 75,
  padBottom: 55,
  minVisibleLenPx: 110,
});

function clipSegmentToBox(sx0, sy0, sx1, sy1, xLo, yLo, xHi, yHi) {
  let tLo = 0.0;
  let tHi = 1.0;
  for (const [p0, d, lo, hi] of [
    [sx0, sx1 - sx0, xLo, xHi],
    [sy0, sy1 - sy0, yLo, yHi],
  ]) {
    if (Math.abs(d) > 1e-6) {
      const a = (lo - p0) / d;
      const b = (hi - p0) / d;
      tLo = Math.max(tLo, Math.min(a, b));
      tHi = Math.min(tHi, Math.max(a, b));
    } else if (p0 < lo || p0 > hi) {
      return null;
    }
  }
  if (!(tHi > tLo)) return null;
  const ax = sx0 + (sx1 - sx0) * tLo;
  const ay = sy0 + (sy1 - sy0) * tLo;
  const bx = sx0 + (sx1 - sx0) * tHi;
  const by = sy0 + (sy1 - sy0) * tHi;
  const len = Math.hypot(bx - ax, by - ay);
  return len > 1 ? { ax, ay, bx, by, len } : null;
}

/**
 * Clip a multi-vertex master-pixel street polyline against the padded viewport interior box
 * `[padX, width - padX] x [padTop, height - padBottom]` and return the `{ x, y, angle }`
 * anchor at 50% visible arc length (with upright local tangent `angle` in `[-PI/2, PI/2]`),
 * or `null` when the interior box is empty or total visible arc length does not exceed
 * `minVisibleLenPx`.
 */
export function computeVisiblePolylineLabelAnchor(
  pts,
  {
    scale,
    offsetX,
    offsetY,
    width,
    height,
    padX = STREET_LABEL_DEFAULTS.padX,
    padTop = STREET_LABEL_DEFAULTS.padTop,
    padBottom = STREET_LABEL_DEFAULTS.padBottom,
    minVisibleLenPx = STREET_LABEL_DEFAULTS.minVisibleLenPx,
  } = {}
) {
  if (!Array.isArray(pts) || pts.length < 2) return null;
  const xLo = Number(padX);
  const xHi = Number(width) - xLo;
  const yLo = Number(padTop);
  const yHi = Number(height) - Number(padBottom);
  if (!(xHi > xLo && yHi > yLo)) return null;

  const visSegs = [];
  let totalVisLen = 0;
  for (let k = 0; k < pts.length - 1; k++) {
    const seg = clipSegmentToBox(
      offsetX + pts[k][0] * scale,
      offsetY + pts[k][1] * scale,
      offsetX + pts[k + 1][0] * scale,
      offsetY + pts[k + 1][1] * scale,
      xLo,
      yLo,
      xHi,
      yHi
    );
    if (seg) {
      visSegs.push(seg);
      totalVisLen += seg.len;
    }
  }
  if (!(totalVisLen > minVisibleLenPx) || visSegs.length === 0) return null;

  let target = totalVisLen * 0.5;
  let chosen = visSegs[visSegs.length - 1];
  let frac = 1.0;
  for (const seg of visSegs) {
    if (target <= seg.len) {
      chosen = seg;
      frac = target / seg.len;
      break;
    }
    target -= seg.len;
  }
  let angle = Math.atan2(chosen.by - chosen.ay, chosen.bx - chosen.ax);
  if (angle > Math.PI / 2) angle -= Math.PI;
  if (angle < -Math.PI / 2) angle += Math.PI;
  return {
    x: chosen.ax + (chosen.bx - chosen.ax) * frac,
    y: chosen.ay + (chosen.by - chosen.ay) * frac,
    angle,
  };
}

// Reverse Sanborn -> Bird's-Eye framing thresholds (evaluated post-dock so edge targets
// shifted off-screen by the newly opened split rail pan cleanly without zooming out).
export const REVERSE_SANBORN_FRAMING = Object.freeze({
  visibleMarginPx: 36,
  keepInPlaceMinZoom: 3.0,
  keepZoomMinZoom: 4.2,
  buildingFallbackZoom: 4.8,
  spotFallbackZoom: 4.6,
});

export function planReverseSanbornFraming({ curOsdZoom, alreadyVisible, hasBuilding }) {
  const keepFramingInPlace = Boolean(
    alreadyVisible && curOsdZoom >= REVERSE_SANBORN_FRAMING.keepInPlaceMinZoom
  );
  const preserveZoom = Boolean(
    keepFramingInPlace || curOsdZoom >= REVERSE_SANBORN_FRAMING.keepZoomMinZoom
  );
  const targetOsdZoom = preserveZoom
    ? null
    : hasBuilding
      ? REVERSE_SANBORN_FRAMING.buildingFallbackZoom
      : REVERSE_SANBORN_FRAMING.spotFallbackZoom;
  return {
    fly: !keepFramingInPlace,
    preserveZoom,
    targetOsdZoom,
  };
}
