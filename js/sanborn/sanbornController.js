/**
 * Library of Congress IIIF Sanborn Fire Insurance Atlas Viewer, Rotated 2D Lot Overlay &
 * Bidirectional Click/Hover Hit-Tester (`DF-3`, `DF-5`, `DF-7`, `MOD-1`, `ANL-1`).
 *
 * Coordinate-Space, Rotation & Opaque-Origin Contract:
 * 1. Sheet Pixel Space vs OpenSeadragon `sheetW`-Normalized Viewport Space:
 *    Each Sanborn sheet has master dimensions `[sheetW, sheetH]` (`[6450, 7650]` on Oct 1890;
 *    `[6744, 7913]` on 1896) mounted at `width: 1` in OpenSeadragon, so BOTH axes normalize by
 *    `sheetW` (`vpX = sx / sheetW`, `vpY = sy / sheetW`).
 * 2. Live Rotated Overlay & Reverse Hit-Testing (`Upright 0 deg` vs `Match 1891 Angle`):
 *    By default (`isMatchedAngle = false`), sheets render at `0 deg` so printed street names,
 *    pre-1895 house numbers, story counts, and occupancy labels read right-side-up. Toggling
 *    `Match 1891 Angle` calls `osd.viewport.setRotation(alignRotationDeg)` to align the active
 *    Sanborn block's edges with Westyard's oblique 1891 drawing. `#sanborn-overlay-canvas` queries
 *    `osd.viewport.pixelFromPoint(vpPt, true)` (`current = true`) on every animation tick, and
 *    click/hover hit-testing uses `osd.viewport.pointFromPixel(webPt, true)`, keeping overlays and
 *    reverse lot selection exact at any rotation angle.
 * 3. Opaque-Origin (`Content-Security-Policy: sandbox allow-scripts`) Safety (`DF-7`):
 *    Mounts OpenSeadragon with `drawer: "canvas"` and zero cross-origin pixel scraping, drawing all
 *    vector block outlines and lot rings onto the separate sibling `#sanborn-overlay-canvas` (2D
 *    canvas only; zero WebGL contexts or Web Workers).
 * 4. Monotonic Sheet Token & Cross-Sheet Drag Hysteresis (`DF-5`):
 *    Every `openSheet` increments `loadToken` so stale `open` events are ignored, and continuous
 *    1891 drag across Sanborn sheet cutlines debounces automatic sheet reloads by `180 ms` while
 *    panning immediately whenever the target block sits on the already-open sheet.
 */

import {
  computePolygonBounds,
  getBlockCenterPx,
  getBlockDisplayLabel,
  resolveBuildingTargetFromIndex,
} from "../math/buildingIndex.js";
import {
  computeVisibleFitZoom,
  isScreenPointInVisibleBox,
  panViewportToFocalPoint,
  resizeViewportPreservingPhysicalScale,
} from "../math/paneViewportMath.js";
import {
  buildFullWidthTiledLayer,
  buildInlineIiifTileSource,
  extractOsdFailedTileSource,
  getOsdTileSourceKey,
  LOC_OSD_RESILIENCE_OPTIONS,
} from "../math/iiifTileSource.js";
import {
  computeSanbornMatchAngleDeg,
  DEFAULT_SANBORN_YEAR_PRIORITY,
  getSheetBlockNorthBearingDeg,
  normalizeSanbornYear,
  normalizeSignedAngleDeg,
  sheetPxToViewportPoint,
  viewportPointToClampedSheetPx,
} from "../math/sanbornIndex.js";

const SANBORN_CURATE_LOCK_POLICY = Object.freeze({
  none: Object.freeze({ allowDblClick: true, mouseNav: true }),
  nodblclick: Object.freeze({ allowDblClick: false, mouseNav: true }),
  geometry_edit: Object.freeze({ allowDblClick: false, mouseNav: true }),
  vertex_drag: Object.freeze({ allowDblClick: false, mouseNav: false }),
});

const DEFAULT_CLOCK = Object.freeze({
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (id) => clearTimeout(id),
});

// Wider context zoom cap for uncalibrated ("estimated") outer-ward block quads so surrounding
// street labels stay readable instead of zooming tightly into an approximate rectangle.
const ESTIMATED_QUAD_MAX_CONTEXT_ZOOM = 1.35;

// Declarative retry strategy for transient Library of Congress HTTP 429 sheet-open failures.
const SANBORN_RETRY_PLAN = Object.freeze([
  Object.freeze({ delayMs: 900, preferKind: "inline_iiif" }),
  Object.freeze({ delayMs: 2200, preferKind: "thumb" }),
]);
// Delay Sanborn deep-zoom inline fallback slightly (850 ms) so rapid sheet drags do not burst LOC.
const SANBORN_INLINE_FALLBACK_DELAY_MS = 850;

function createLoadAttempt(
  token,
  sheet,
  { focus = null, immediate = true, useProgressiveThumb = false } = {}
) {
  return {
    token,
    sheet,
    focus,
    immediate,
    useProgressiveThumb,
    pendingOpen: Boolean(sheet),
    retryCount: 0,
    deepZoomStage: "none", // "none" | "iiif_info" | "inline_iiif"
    loadedTile: false,
    openedViaInlineBase: false,
    pendingOpenSource: null,
  };
}

function planSanbornOpenRetry(sheet, step, canAddLayer) {
  const inlineSpec = buildInlineIiifTileSource(sheet?.iiifBaseUrl, sheet?.imageSize);
  if (step?.preferKind === "inline_iiif" && inlineSpec) {
    return {
      deepZoomStage: "inline_iiif",
      useProgressiveThumb: false,
      openedViaInlineBase: true,
      source: inlineSpec,
      kind: "inline_iiif",
    };
  }
  if (sheet?.thumbUrl) {
    return {
      deepZoomStage: "none",
      useProgressiveThumb: Boolean(canAddLayer),
      openedViaInlineBase: false,
      source: sheet.thumbUrl,
      kind: "thumb",
    };
  }
  if (sheet?.iiifInfoUrl) {
    return {
      deepZoomStage: "iiif_info",
      useProgressiveThumb: false,
      openedViaInlineBase: false,
      source: sheet.iiifInfoUrl,
      kind: "iiif_info",
    };
  }
  return null;
}

export function createSanbornController({
  containerId = "sanborn-osd-viewer",
  overlayCanvasId = "sanborn-overlay-canvas",
  badgeEl = null,
  statusEl = null,
  quadQualityEl = null,
  sanbornIndex = null,
  getSanbornIndex = null,
  buildingIndex = null,
  getBuildingIndex = null,
  eraYear = 1891,
  artistBearingDeg = 168,
  initialPreferredYear = null,
  initialMatchAngle = false,
  onViewportTick,
  onAnimationFinish,
  onSelectFromSanborn,
  onHoverFromSanborn,
  onHoverLeave,
  onSheetMetaChange,
  getFocalViewport = null,
  doc = globalThis.document,
  OSD = globalThis.OpenSeadragon,
  clock = DEFAULT_CLOCK,
}) {
  const resolveSbIdx = () =>
    typeof getSanbornIndex === "function" ? getSanbornIndex() : sanbornIndex;
  const resolveBldIdx = () =>
    typeof getBuildingIndex === "function" ? getBuildingIndex() : buildingIndex;
  const resolveDefaultYear = () =>
    resolveSbIdx()?.getDefaultYear?.() || DEFAULT_SANBORN_YEAR_PRIORITY[0];
  const effEraYear = Number.isFinite(Number(eraYear)) ? Number(eraYear) : 1891;
  const effArtistBearingDeg = Number.isFinite(artistBearingDeg) ? Number(artistBearingDeg) : 168;
  const containerEl = doc?.getElementById?.(containerId) || null;
  const overlayCanvas = doc?.getElementById?.(overlayCanvasId) || null;
  const ctx = overlayCanvas ? overlayCanvas.getContext("2d") : null;

  const osd = OSD({
    id: containerId,
    drawer: "canvas",
    // Stage layout coordinates resizes via resizeViewportPreservingPhysicalScale so
    // docked-rail transitions conserve physical scale without OSD double-scaling zoom.
    autoResize: false,
    ...LOC_OSD_RESILIENCE_OPTIONS,
    showNavigationControl: false,
    gestureSettingsMouse: { clickToZoom: false, dblClickToZoom: true },
    animationTime: 0.38,
    blendTime: 0.16,
    maxZoomPixelRatio: 12,
    visibilityRatio: 0.65,
  });
  // Suppress OpenSeadragon 4.1.1's built-in open-failed overlay ("Unable to open [object Object]: ...")
  // so our structured #sanborn-load-status pill and Retry Sheet control own failure messaging.
  osd.removeAllHandlers?.("open-failed");

  let isOpen = false;
  let loadToken = 0;
  let loadCount = 0;
  let preferredYear = normalizeSanbornYear(initialPreferredYear, resolveSbIdx()?.getEditionYears?.());
  let isMatchedAngle = Boolean(initialMatchAngle);
  let curateLockMode = "none";
  // Tenth-degree bearings differ by >= 0.1 deg across distinct sheet panels; gating on 0.05 deg
  // prevents jarring micro-rotations across trapezoidal blocks on the same compass panel while
  // immediately re-aligning across independently oriented boxed insets (e.g., Sheet 26 -90 vs 0).
  const PANEL_BEARING_CHANGE_EPS_DEG = 0.05;

  let currentSheet = null;
  let activeAlignRotationDeg = 0;
  let activePanelNorthBearingDeg = 0;
  let selectedTarget = null; // { sheetId, isExact, buildingId, spotId, specialId, sx, sy, panoPx, panelNorthBearingDeg, alignRotationDeg }
  let viewportContext = null; // { sx, sy, sanbornQuad, bordenBlock, cornerHint, alignRotationDeg }
  let lastPanoramaPx = null; // [px, py] preserved across Key Map <-> detail edition switches
  let pinnedFocalScreenPt = null; // [scrX, scrY] pinned across overlay open/close so edge-of-sheet lots preserve C^0 drag continuity
  let lastDraggedSheetPt = null; // [sx, sy] live focal sheet pixel during user Sanborn drags for off-screen viewportContext fallback
  let hoverReticle = null; // { sx, sy }
  let crossSheetTimer = null;
  let pendingCrossSheetPt = null;
  let openRetryTimer = null;
  let deepZoomFallbackTimer = null;
  let attempt = createLoadAttempt(0, null);
  let suppressViewportTicks = false;
  let pendingProgrammaticFlight = false;

  function openThumbTileSource(thumbUrl) {
    attempt.pendingOpenSource = thumbUrl;
    attempt.openedViaInlineBase = false;
    osd.open(
      buildFullWidthTiledLayer({
        type: "image",
        url: thumbUrl,
        crossOriginPolicy: LOC_OSD_RESILIENCE_OPTIONS.crossOriginPolicy,
      })
    );
  }

  function clearOpenRetryTimer() {
    if (openRetryTimer !== null) {
      clock.clearTimer(openRetryTimer);
      openRetryTimer = null;
    }
  }

  function clearDeepZoomFallbackTimer() {
    if (deepZoomFallbackTimer !== null) {
      clock.clearTimer(deepZoomFallbackTimer);
      deepZoomFallbackTimer = null;
    }
  }

  function clearAllLoadTimers() {
    clearOpenRetryTimer();
    clearDeepZoomFallbackTimer();
  }

  function setLoadStatus(message = "", { showRetry = false } = {}) {
    if (!statusEl) return;
    if (!message) {
      statusEl.hidden = true;
      statusEl.replaceChildren?.();
      return;
    }
    statusEl.hidden = false;
    if (typeof statusEl.replaceChildren === "function" && typeof doc?.createElement === "function") {
      const span = doc.createElement("span");
      span.textContent = message;
      if (showRetry) {
        const btn = doc.createElement("button");
        btn.type = "button";
        btn.className = "sanborn-retry-btn";
        btn.textContent = "Retry Sheet";
        btn.addEventListener("click", () => {
          if (currentSheet) {
            const retryFocus = viewportContext ? { ...viewportContext } : null;
            openSheet(currentSheet, retryFocus, true, { forceReload: true });
          }
        });
        statusEl.replaceChildren(span, btn);
      } else {
        statusEl.replaceChildren(span);
      }
    } else {
      statusEl.textContent = message;
    }
  }

  function runProgrammaticViewportOp(fn) {
    suppressViewportTicks = true;
    try {
      return fn();
    } finally {
      suppressViewportTicks = false;
    }
  }

  function clearCrossSheetTimer() {
    pendingCrossSheetPt = null;
    if (crossSheetTimer !== null) {
      clock.clearTimer(crossSheetTimer);
      crossSheetTimer = null;
    }
  }

  function resizeOverlayCanvas() {
    if (!overlayCanvas || !containerEl) return;
    const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
    const w = Math.max(1, containerEl.clientWidth || 640);
    const h = Math.max(1, containerEl.clientHeight || 480);
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (overlayCanvas.width !== targetW || overlayCanvas.height !== targetH) {
      overlayCanvas.width = targetW;
      overlayCanvas.height = targetH;
    }
    if (ctx) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  function getSheetDimensions() {
    return currentSheet?.imageSize || [6450, 7650];
  }

  function sheetPxToScreen(sx, sy) {
    if (!isOpen || !osd.world.getItemCount()) return null;
    const [vpX, vpY] = sheetPxToViewportPoint(sx, sy, getSheetDimensions());
    const pt = osd.viewport.pixelFromPoint(new OSD.Point(vpX, vpY), true);
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return null;
    return [pt.x, pt.y];
  }

  function screenToSheetPx(localX, localY) {
    if (!isOpen || !osd.world.getItemCount()) return null;
    const vpPt = osd.viewport.pointFromPixel(new OSD.Point(localX, localY), true);
    return viewportPointToClampedSheetPx(vpPt.x, vpPt.y, getSheetDimensions(), 120);
  }

  function angularDeltaDeg(a, b) {
    return Math.abs(normalizeSignedAngleDeg(a - b));
  }

  function emitSheetMetaChange() {
    onSheetMetaChange?.({
      sheet: currentSheet,
      year: currentSheet?.year || preferredYear || resolveDefaultYear(),
      preferredYear,
      isMatchedAngle,
      alignRotationDeg: activeAlignRotationDeg,
      focus: viewportContext,
    });
  }

  function setPanelOrientation(nextNb, nextAlignDeg, { gateByPanelEps = false } = {}) {
    const prevNb = activePanelNorthBearingDeg;
    const prevAlign = activeAlignRotationDeg;
    const panelChanged = angularDeltaDeg(nextNb, prevNb) > PANEL_BEARING_CHANGE_EPS_DEG;
    if (gateByPanelEps && !panelChanged) {
      return { panelChanged: false, rotationChanged: false };
    }
    activePanelNorthBearingDeg = nextNb;
    activeAlignRotationDeg = Number.isFinite(nextAlignDeg)
      ? nextAlignDeg
      : computeSanbornMatchAngleDeg(nextNb, effArtistBearingDeg);
    return {
      panelChanged,
      rotationChanged: angularDeltaDeg(activeAlignRotationDeg, prevAlign) > PANEL_BEARING_CHANGE_EPS_DEG,
    };
  }

  function resolveFocusNorthBearingDeg(sheet, src, fallbackBlockId = "") {
    return Number.isFinite(src?.northBearingDeg)
      ? Number(src.northBearingDeg)
      : getSheetBlockNorthBearingDeg(sheet, src?.blockId || fallbackBlockId);
  }

  function syncPanelBearingForHit(sbIdx, hit) {
    if (!currentSheet || !hit) return { panelChanged: false, rotationChanged: false };
    const nextEffNb = getSheetBlockNorthBearingDeg(currentSheet, hit.blockId || "");
    if (angularDeltaDeg(nextEffNb, activePanelNorthBearingDeg) <= PANEL_BEARING_CHANGE_EPS_DEG) {
      return { panelChanged: false, rotationChanged: false };
    }
    const hasFinitePano = Number.isFinite(hit.px) && Number.isFinite(hit.py);
    const resolved =
      hasFinitePano && !hit.isCustomSanbornBlock
        ? sbIdx?.resolveSanbornContext?.({
            px: hit.px,
            py: hit.py,
            bld: hit.building || null,
            specialId: hit.special?.id || null,
            blockId: hit.blockId || null,
            preferredYear: currentSheet.year,
          })
        : null;
    const resolvedMatchesPanel =
      resolved?.sheetId === currentSheet.id &&
      Number.isFinite(resolved.alignRotationDeg) &&
      (!Number.isFinite(resolved.northBearingDeg) ||
        angularDeltaDeg(resolved.northBearingDeg, nextEffNb) <= PANEL_BEARING_CHANGE_EPS_DEG);
    return setPanelOrientation(nextEffNb, resolvedMatchesPanel ? resolved.alignRotationDeg : null);
  }

  function applyRotationToViewport(immediate = true) {
    if (!osd.viewport) return;
    const targetDeg = isMatchedAngle ? activeAlignRotationDeg : 0;
    if (immediate) {
      runProgrammaticViewportOp(() => {
        osd.viewport.setRotation(targetDeg, true);
      });
    } else {
      pendingProgrammaticFlight = true;
      osd.viewport.setRotation(targetDeg, false);
    }
  }

  function getLocalFocalViewport() {
    return typeof getFocalViewport === "function" ? getFocalViewport() : null;
  }

  function getEffectiveFocalScreenPt(w, h) {
    if (
      Array.isArray(pinnedFocalScreenPt) &&
      Number.isFinite(pinnedFocalScreenPt[0]) &&
      Number.isFinite(pinnedFocalScreenPt[1])
    ) {
      return { fx: pinnedFocalScreenPt[0], fy: pinnedFocalScreenPt[1], hasOffset: true };
    }
    const vis = getLocalFocalViewport();
    if (vis) {
      return { fx: vis.fx, fy: vis.fy, hasOffset: Boolean(vis.hasOffset) };
    }
    return { fx: 0.5 * w, fy: 0.5 * h, hasOffset: false };
  }

  function noteOverlayLayoutShift() {
    if (!isOpen || !currentSheet || !osd.viewport) return;
    const w = containerEl?.clientWidth || 640;
    const h = containerEl?.clientHeight || 480;
    const candidates = [
      viewportContext &&
      Number.isFinite(viewportContext.sx) &&
      Number.isFinite(viewportContext.sy)
        ? [viewportContext.sx, viewportContext.sy]
        : null,
      lastDraggedSheetPt,
    ];
    for (const cand of candidates) {
      if (!cand) continue;
      const sp = sheetPxToScreen(cand[0], cand[1]);
      if (sp && sp[0] >= 4 && sp[0] <= w - 4 && sp[1] >= 4 && sp[1] <= h - 4) {
        pinnedFocalScreenPt = [sp[0], sp[1]];
        return;
      }
    }
    pinnedFocalScreenPt = null;
  }

  function panSheetPxToFocalPoint(sx, sy, immediate = false, targetZoom = null) {
    if (!isOpen || !osd.viewport || !currentSheet) return;
    const [sheetW] = getSheetDimensions();
    const w = containerEl?.clientWidth || 640;
    const h = containerEl?.clientHeight || 480;
    const effFocal = getEffectiveFocalScreenPt(w, h);
    const rotDeg = isMatchedAngle ? activeAlignRotationDeg : 0;
    const applyOp = () => {
      panViewportToFocalPoint(osd.viewport, (x, y) => new OSD.Point(x, y), {
        targetVpX: sx / sheetW,
        targetVpY: sy / sheetW,
        containerW: w,
        containerH: h,
        focalX: effFocal.fx,
        focalY: effFocal.fy,
        targetZoom,
        rotationDeg: rotDeg,
        immediately: immediate,
      });
    };
    if (immediate) {
      pendingProgrammaticFlight = false;
      runProgrammaticViewportOp(applyOp);
    } else {
      pendingProgrammaticFlight = true;
      applyOp();
    }
  }

  function frameFocusOnCurrentSheet(focus, immediate = false) {
    if (!isOpen || !osd.viewport || !currentSheet || !focus) return;
    const [sheetW] = getSheetDimensions();
    applyRotationToViewport(true);

    let cx = null;
    let cy = null;
    let qSpan = null;
    const focusOutline =
      Array.isArray(focus.sanbornPolygon) && focus.sanbornPolygon.length >= 3
        ? focus.sanbornPolygon
        : Array.isArray(focus.sanbornQuad) && focus.sanbornQuad.length >= 4
          ? focus.sanbornQuad
          : null;
    if (focusOutline) {
      const [minX, minY, maxX, maxY] = computePolygonBounds(focusOutline);
      qSpan = Math.max(920, Math.max(maxX - minX, maxY - minY) * 1.18);
      cx = Number.isFinite(focus.sx) ? focus.sx : 0.5 * (minX + maxX);
      cy = Number.isFinite(focus.sy) ? focus.sy : 0.5 * (minY + maxY);
    } else if (Number.isFinite(focus.sx) && Number.isFinite(focus.sy)) {
      qSpan = currentSheet.isKeyMap ? sheetW * 0.78 : 1350;
      cx = focus.sx;
      cy = focus.sy;
    }

    if (cx !== null && cy !== null && qSpan !== null) {
      const w = containerEl?.clientWidth || 640;
      const h = containerEl?.clientHeight || 480;
      const vis = getLocalFocalViewport();
      const rawZoom = computeVisibleFitZoom({
        spanVp: qSpan / sheetW,
        containerW: w,
        visWidth: vis ? vis.visWidth : w,
        visHeight: vis ? vis.visHeight : h,
        minZoom: 0.35,
        maxZoom: 28,
      });
      const targetZoom = isEstimatedNonPinpoint(focus)
        ? Math.max(0.35, Math.min(rawZoom, ESTIMATED_QUAD_MAX_CONTEXT_ZOOM))
        : rawZoom;
      panSheetPxToFocalPoint(cx, cy, immediate, targetZoom);
    }
    renderOverlay();
  }

  function syncQuadQualityBadge() {
    if (!quadQualityEl) return;
    const hasPoly = Boolean(
      Array.isArray(viewportContext?.sanbornPolygon) && viewportContext.sanbornPolygon.length >= 3
    );
    const hasQuad = Boolean(currentSheet && (hasPoly || Array.isArray(viewportContext?.sanbornQuad)));
    const qual = hasQuad ? viewportContext.quadQuality : null;
    const isCustom = Boolean(viewportContext?.isCustomSanbornBlock);
    if (qual === "estimated") {
      quadQualityEl.hidden = false;
      quadQualityEl.textContent = "Approx. area · outline hidden";
      quadQualityEl.title =
        "Outer-ward sheet coordinates are approximate; yellow outline is hidden until calibrated";
      quadQualityEl.classList?.toggle?.("is-estimated", true);
      quadQualityEl.classList?.toggle?.("is-verified", false);
    } else if (hasQuad && isCustom) {
      quadQualityEl.hidden = false;
      quadQualityEl.textContent = "Calibrated polygon · Sanborn-only";
      quadQualityEl.title =
        `Human-verified Sanborn-only block polygon (not yet paired with a ${effEraYear} bird's-eye polygon)`;
      quadQualityEl.classList?.toggle?.("is-estimated", false);
      quadQualityEl.classList?.toggle?.("is-verified", true);
    } else if (qual === "verified" && hasPoly && viewportContext.sanbornPolygon.length !== 4) {
      quadQualityEl.hidden = false;
      quadQualityEl.textContent = "Calibrated polygon";
      quadQualityEl.title = `Human-verified ${viewportContext.sanbornPolygon.length}-vertex Sanborn block polygon`;
      quadQualityEl.classList?.toggle?.("is-estimated", false);
      quadQualityEl.classList?.toggle?.("is-verified", true);
    } else if (qual === "verified") {
      quadQualityEl.hidden = false;
      quadQualityEl.textContent = "Calibrated quad";
      quadQualityEl.title = "Human-verified 4-corner Sanborn block quad";
      quadQualityEl.classList?.toggle?.("is-estimated", false);
      quadQualityEl.classList?.toggle?.("is-verified", true);
    } else {
      quadQualityEl.hidden = true;
      quadQualityEl.textContent = "";
      quadQualityEl.title = "";
      quadQualityEl.classList?.toggle?.("is-estimated", false);
      quadQualityEl.classList?.toggle?.("is-verified", false);
    }
  }

  function updateBadgeText() {
    syncQuadQualityBadge();
    if (!badgeEl) return;
    if (!currentSheet) {
      badgeEl.textContent = "Sanborn Fire Insurance Atlas";
      badgeEl.title = "Sanborn Fire Insurance Atlas";
      return;
    }
    const blkLabel = getBlockDisplayLabel(viewportContext);
    const blkPart = blkLabel ? ` · ${blkLabel}` : "";
    const anglePart = isMatchedAngle
      ? ` · Matched Angle (${Math.round(activeAlignRotationDeg)} deg)`
      : " · Upright Text (0 deg)";
    const fullText = `${currentSheet.title}${blkPart}${anglePart}`;
    badgeEl.textContent = fullText;
    badgeEl.title = fullText;
    const badgeWrap = badgeEl.closest?.(".pane-badge");
    if (badgeWrap) {
      badgeWrap.title = fullText;
    }
  }

  function renderOverlay() {
    if (!ctx || !overlayCanvas || !containerEl) return;
    resizeOverlayCanvas();
    const w = containerEl.clientWidth || 640;
    const h = containerEl.clientHeight || 480;
    ctx.clearRect(0, 0, w, h);
    if (!isOpen || !currentSheet) return;

    // 1. Active block outline (dashed amber insurance-block boundary; hidden for uncalibrated "estimated" quads)
    const outline =
      Array.isArray(viewportContext?.sanbornPolygon) && viewportContext.sanbornPolygon.length >= 3
        ? viewportContext.sanbornPolygon
        : viewportContext?.sanbornQuad;
    if (
      Array.isArray(outline) &&
      outline.length >= 3 &&
      viewportContext.quadQuality !== "estimated"
    ) {
      const pts = outline
        .map(([sx, sy]) => sheetPxToScreen(sx, sy))
        .filter(Boolean);
      if (pts.length === outline.length && pts.length >= 3) {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.closePath();
        ctx.fillStyle = "rgba(245, 158, 11, 0.08)";
        ctx.fill();
        ctx.lineWidth = 2.2;
        ctx.setLineDash([7, 5]);
        ctx.strokeStyle = "rgba(251, 191, 36, 0.92)";
        ctx.stroke();
        ctx.restore();
      }
    }

    // 2. Selected building / lot highlight ring + crosshair (explicit pinpoint selection on matching exact sheet only)
    if (
      selectedTarget &&
      selectedTarget.sheetId === currentSheet.id &&
      selectedTarget.isExact !== false &&
      selectedTarget.isPinpointCrop !== false &&
      Number.isFinite(selectedTarget.sx) &&
      Number.isFinite(selectedTarget.sy)
    ) {
      const sp = sheetPxToScreen(selectedTarget.sx, selectedTarget.sy);
      if (sp) {
        const [x, y] = sp;
        ctx.save();
        ctx.beginPath();
        ctx.arc(x, y, 22, 0, Math.PI * 2);
        ctx.fillStyle = "rgba(16, 185, 129, 0.16)";
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = "#10b981";
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(x, y, 5, 0, Math.PI * 2);
        ctx.fillStyle = "#ecfdf5";
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = "#047857";
        ctx.stroke();
        ctx.restore();
      }
    }

    // 3. Synchronized hover reticle (from 1891 panorama hover or Sanborn cursor hover)
    if (hoverReticle && Number.isFinite(hoverReticle.sx) && Number.isFinite(hoverReticle.sy)) {
      const hp = sheetPxToScreen(hoverReticle.sx, hoverReticle.sy);
      if (hp) {
        const [hx, hy] = hp;
        ctx.save();
        ctx.beginPath();
        ctx.arc(hx, hy, 15, 0, Math.PI * 2);
        ctx.lineWidth = 2.2;
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = "#38bdf8";
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  function resolveIsPinpointCrop(src, hasExactSpecial = false) {
    if (typeof src?.isPinpointCrop === "boolean") return src.isPinpointCrop;
    return Boolean(hasExactSpecial || src?.quadQuality !== "estimated");
  }

  function isEstimatedNonPinpoint(src, hasExactSpecial = false) {
    return src?.quadQuality === "estimated" && !resolveIsPinpointCrop(src, hasExactSpecial);
  }

  function makeViewportContext(src) {
    if (!src) return null;
    const quadQuality = src.quadQuality === undefined ? null : src.quadQuality;
    const sanbornPolygon =
      Array.isArray(src.sanbornPolygon) && src.sanbornPolygon.length >= 3
        ? src.sanbornPolygon
        : null;
    return {
      blockId: src.blockId || "",
      sx: src.sx,
      sy: src.sy,
      sanbornQuad: src.sanbornQuad || null,
      sanbornPolygon,
      isCustomSanbornBlock: Boolean(src.isCustomSanbornBlock),
      quadQuality,
      isPinpointCrop: resolveIsPinpointCrop(src, Boolean(src.isSpecialExact)),
      bordenBlock: src.bordenBlock ?? null,
      sanbornBlockLabel: src.sanbornBlockLabel || "",
      cornerHint: src.cornerHint || "",
      alignRotationDeg: src.alignRotationDeg,
    };
  }

  function setViewportContext(src, { syncBadge = true } = {}) {
    viewportContext = makeViewportContext(src);
    if (syncBadge) syncQuadQualityBadge();
  }

  function openSheet(sheet, focus = null, immediate = true, { forceReload = false } = {}) {
    if (!sheet) return;
    clearCrossSheetTimer();
    pinnedFocalScreenPt = null;
    lastDraggedSheetPt = null;
    const sameSheet = !forceReload && currentSheet && currentSheet.id === sheet.id && isOpen;
    currentSheet = sheet;
    setPanelOrientation(resolveFocusNorthBearingDeg(sheet, focus), focus?.alignRotationDeg);
    setViewportContext(focus, { syncBadge: false });
    if (focus?.isExplicitSelection) {
      selectedTarget = {
        sheetId: sheet.id,
        isExplicitSelection: true,
        isExact: focus.isExact !== false,
        isPinpointCrop: viewportContext ? viewportContext.isPinpointCrop : resolveIsPinpointCrop(focus),
        buildingId: focus.buildingId || null,
        spotId: focus.spotId || null,
        specialId: focus.specialId || null,
        blockId: focus.blockId || null,
        sx: focus.sx,
        sy: focus.sy,
        panoPx: Array.isArray(focus.panoPx) ? focus.panoPx : null,
        panelNorthBearingDeg: activePanelNorthBearingDeg,
        alignRotationDeg: activeAlignRotationDeg,
      };
    }

    updateBadgeText();
    emitSheetMetaChange();

    if (sameSheet) {
      frameFocusOnCurrentSheet(focus, immediate);
      if (immediate) {
        onAnimationFinish?.();
      }
      return;
    }

    isOpen = false;
    pendingProgrammaticFlight = false;
    clearAllLoadTimers();
    loadToken += 1;
    loadCount += 1;
    const myToken = loadToken;
    if (sheet.localImageUrl) {
      attempt = createLoadAttempt(myToken, sheet, { focus, immediate, useProgressiveThumb: false });
      setLoadStatus("Loading Sanborn sheet...");
      openThumbTileSource(sheet.localImageUrl);
      return;
    }
    const useProgressiveThumb = Boolean(sheet.thumbUrl && typeof osd.addTiledImage === "function");
    attempt = createLoadAttempt(myToken, sheet, { focus, immediate, useProgressiveThumb });
    setLoadStatus("Loading Sanborn sheet...");
    if (useProgressiveThumb) {
      openThumbTileSource(sheet.thumbUrl);
    } else {
      attempt.deepZoomStage = "iiif_info";
      attempt.pendingOpenSource = sheet.iiifInfoUrl;
      osd.open(sheet.iiifInfoUrl);
    }
  }

  function layerDeepZoomOnOpenSheet(sheet, myToken) {
    if (!sheet || myToken !== attempt.token || typeof osd.addTiledImage !== "function") return;
    if (attempt.deepZoomStage !== "none") return;
    if (sheet.iiifInfoUrl) {
      attempt.deepZoomStage = "iiif_info";
      osd.addTiledImage(buildFullWidthTiledLayer(sheet.iiifInfoUrl));
    } else {
      const inlineSpec = buildInlineIiifTileSource(sheet.iiifBaseUrl, sheet.imageSize);
      if (inlineSpec) {
        attempt.deepZoomStage = "inline_iiif";
        osd.addTiledImage(buildFullWidthTiledLayer(inlineSpec));
      }
    }
  }

  function scheduleOpenFailureRetry() {
    if (!currentSheet) return;
    const myToken = attempt.token;
    const sheetForRetry = attempt.sheet || currentSheet;
    if (sheetForRetry?.localImageUrl) {
      attempt.pendingOpenSource = null;
      setLoadStatus("Local Sanborn scan failed to load", { showRetry: true });
      return;
    }
    const step = SANBORN_RETRY_PLAN[attempt.retryCount] || null;
    if (!step) {
      attempt.pendingOpenSource = null;
      setLoadStatus("Library of Congress scan temporarily throttled", { showRetry: true });
      return;
    }
    attempt.retryCount += 1;
    attempt.pendingOpenSource = null;
    setLoadStatus("Retrying Library of Congress scan...");
    clearOpenRetryTimer();
    openRetryTimer = clock.setTimer(() => {
      openRetryTimer = null;
      if (myToken !== attempt.token || attempt.sheet?.id !== sheetForRetry.id) return;
      const plan = planSanbornOpenRetry(
        sheetForRetry,
        step,
        Boolean(typeof osd.addTiledImage === "function")
      );
      if (!plan) {
        attempt.pendingOpenSource = null;
        setLoadStatus("Library of Congress scan temporarily throttled", { showRetry: true });
        return;
      }
      attempt.loadedTile = false;
      attempt.deepZoomStage = plan.deepZoomStage;
      attempt.openedViaInlineBase = plan.openedViaInlineBase;
      attempt.pendingOpen = true;
      attempt.focus = attempt.focus || (viewportContext ? { ...viewportContext } : null);
      attempt.useProgressiveThumb = plan.useProgressiveThumb;
      if (plan.kind === "thumb") {
        openThumbTileSource(plan.source);
      } else {
        attempt.pendingOpenSource = plan.source;
        osd.open(plan.source);
      }
    }, step.delayMs);
  }

  osd.addHandler("open", () => {
    if (!attempt.pendingOpen || attempt.token !== loadToken) return;
    clearOpenRetryTimer();
    attempt.pendingOpen = false;
    attempt.pendingOpenSource = null;
    isOpen = true;
    // Inline IIIF opens synchronously before any tile paints; keep the status pill visible
    // until the first real tile arrives via "tile-loaded".
    if (!attempt.openedViaInlineBase || attempt.loadedTile) {
      setLoadStatus("");
    }
    resizeOverlayCanvas();
    if (typeof osd.viewport?.resize === "function" && containerEl) {
      const openW = containerEl.clientWidth;
      const openH = containerEl.clientHeight;
      if (openW > 0 && openH > 0) {
        runProgrammaticViewportOp(() => {
          osd.viewport.resize(new OSD.Point(openW, openH), false);
        });
      }
    }
    const openFocus = attempt.focus;
    const openImmediate = Boolean(attempt.immediate);
    const openedSheet = attempt.sheet || currentSheet;
    const shouldLayerDeepZoom = Boolean(attempt.useProgressiveThumb);
    const openToken = attempt.token;
    attempt.focus = null;
    const finishedImmediately = !openFocus || openImmediate;
    if (openFocus) {
      frameFocusOnCurrentSheet(openFocus, openImmediate);
    } else {
      applyRotationToViewport(true);
      renderOverlay();
    }
    if (shouldLayerDeepZoom && openedSheet) {
      layerDeepZoomOnOpenSheet(openedSheet, openToken);
    }
    if (finishedImmediately) {
      onAnimationFinish?.();
    }
  });

  osd.addHandler("add-item-failed", (ev) => {
    if (!currentSheet || typeof osd.addTiledImage !== "function") return;
    const failedSrc = extractOsdFailedTileSource(ev);
    if (attempt.deepZoomStage === "iiif_info" && failedSrc === currentSheet.iiifInfoUrl) {
      const inlineSpec = buildInlineIiifTileSource(
        currentSheet.iiifBaseUrl,
        currentSheet.imageSize
      );
      if (!inlineSpec) return;
      const myToken = attempt.token;
      attempt.deepZoomStage = "inline_iiif";
      clearDeepZoomFallbackTimer();
      deepZoomFallbackTimer = clock.setTimer(() => {
        deepZoomFallbackTimer = null;
        if (myToken !== attempt.token || !isOpen) return;
        osd.addTiledImage(buildFullWidthTiledLayer(inlineSpec));
      }, SANBORN_INLINE_FALLBACK_DELAY_MS);
    }
  });

  osd.addHandler("open-failed", (ev) => {
    if (!currentSheet || isOpen || openRetryTimer !== null) return;
    const failedSrc = extractOsdFailedTileSource(ev);
    const expectedSrc = getOsdTileSourceKey(attempt.pendingOpenSource);
    if (expectedSrc && failedSrc && failedSrc !== expectedSrc) return;
    scheduleOpenFailureRetry();
  });

  osd.addHandler("tile-loaded", () => {
    const canRecoverInline = Boolean(attempt.openedViaInlineBase && openRetryTimer !== null);
    if (!isOpen && !canRecoverInline) return;
    if (canRecoverInline) {
      clearOpenRetryTimer();
      isOpen = true;
    }
    attempt.loadedTile = true;
    if (statusEl && !statusEl.hidden) {
      setLoadStatus("");
    }
  });

  osd.addHandler("tile-load-failed", () => {
    // Inline IIIF descriptors emit "open" synchronously with zero network I/O; if every
    // tile fails before a single tile renders on an inline-only base, advance retry state
    // so Retry #2 and the manual "Retry Sheet" pill remain reachable under sustained 429s.
    if (!isOpen || attempt.loadedTile || !attempt.openedViaInlineBase) return;
    isOpen = false;
    scheduleOpenFailureRetry();
  });

  osd.addHandler("canvas-press", () => {
    pendingProgrammaticFlight = false;
  });

  osd.addHandler("canvas-scroll", () => {
    pendingProgrammaticFlight = false;
  });

  osd.addHandler("animation", () => {
    renderOverlay();
    if (suppressViewportTicks || pendingProgrammaticFlight) return;
    const w = containerEl?.clientWidth || 640;
    const h = containerEl?.clientHeight || 480;
    const effFocal = getEffectiveFocalScreenPt(w, h);
    lastDraggedSheetPt = screenToSheetPx(effFocal.fx, effFocal.fy);
    onViewportTick?.();
  });

  osd.addHandler("animation-finish", () => {
    renderOverlay();
    if (suppressViewportTicks) return;
    const wasProgrammaticFlight = pendingProgrammaticFlight;
    pendingProgrammaticFlight = false;
    if (!wasProgrammaticFlight) {
      onViewportTick?.();
    }
    onAnimationFinish?.();
  });

  osd.addHandler("rotate", () => {
    renderOverlay();
  });

  osd.addHandler("canvas-click", (ev) => {
    const policy = SANBORN_CURATE_LOCK_POLICY[curateLockMode] || SANBORN_CURATE_LOCK_POLICY.none;
    if (!policy.allowDblClick) {
      ev.preventDefaultAction = true;
    }
    const sbIdx = resolveSbIdx();
    if (!ev.quick || !isOpen || !currentSheet || !sbIdx) return;
    const hitPt = screenToSheetPx(ev.position.x, ev.position.y);
    if (!hitPt) return;
    const [sx, sy] = hitPt;
    const panoHit = sbIdx.sanbornPointToPanoramaPx(currentSheet.id, sx, sy, { maxEdgeDistPx: 90 });
    if (panoHit) {
      const blkQuad =
        currentSheet.blockQuads && Object.hasOwn(currentSheet.blockQuads, panoHit.blockId)
          ? currentSheet.blockQuads[panoHit.blockId]
          : Array.isArray(panoHit.sanbornQuad)
            ? panoHit.sanbornQuad
            : null;
      const blkPolygon =
        Array.isArray(panoHit.sanbornPolygon) && panoHit.sanbornPolygon.length >= 3
          ? panoHit.sanbornPolygon
          : currentSheet.blockPolygons &&
              Object.hasOwn(currentSheet.blockPolygons, panoHit.blockId) &&
              Array.isArray(currentSheet.blockPolygons[panoHit.blockId])
            ? currentSheet.blockPolygons[panoHit.blockId]
            : null;
      const hasFinitePano = Number.isFinite(panoHit.px) && Number.isFinite(panoHit.py);
      const hasFiniteBldPx =
        Array.isArray(panoHit.building?.px) &&
        Number.isFinite(panoHit.building.px[0]) &&
        Number.isFinite(panoHit.building.px[1]);
      const rx = Math.round(sx);
      const ry = Math.round(sy);
      const hitQuadQuality =
        panoHit.quadQuality !== undefined
          ? panoHit.quadQuality
          : sbIdx.getBlockQuadQuality?.(currentSheet.id, panoHit.blockId) ?? null;
      const hitIsPinpoint =
        typeof panoHit.isPinpointCrop === "boolean"
          ? panoHit.isPinpointCrop
          : Boolean(panoHit.special) || hitQuadQuality !== "estimated";
      const { rotationChanged } = syncPanelBearingForHit(sbIdx, panoHit);
      selectedTarget = {
        sheetId: currentSheet.id,
        isExplicitSelection: true,
        isExact: !currentSheet.isKeyMap,
        isPinpointCrop: hitIsPinpoint,
        buildingId: panoHit.building?.id || null,
        spotId: panoHit.building?.spotId || null,
        specialId: panoHit.building?.specialId || panoHit.special?.id || null,
        blockId: panoHit.blockId || null,
        sx: rx,
        sy: ry,
        panoPx: hasFinitePano ? [panoHit.px, panoHit.py] : null,
        panelNorthBearingDeg: activePanelNorthBearingDeg,
        alignRotationDeg: activeAlignRotationDeg,
      };
      setViewportContext({
        blockId: panoHit.blockId || "",
        sx: rx,
        sy: ry,
        sanbornQuad: blkQuad,
        sanbornPolygon: blkPolygon,
        isCustomSanbornBlock: Boolean(panoHit.isCustomSanbornBlock),
        quadQuality: hitQuadQuality,
        isPinpointCrop: hitIsPinpoint,
        bordenBlock: panoHit.bordenBlock,
        sanbornBlockLabel: panoHit.sanbornBlockLabel || "",
        alignRotationDeg: activeAlignRotationDeg,
      });
      if (isMatchedAngle && rotationChanged) {
        applyRotationToViewport(true);
        panSheetPxToFocalPoint(rx, ry, true);
      }
      updateBadgeText();
      renderOverlay();
      if (hasFinitePano || hasFiniteBldPx) {
        onSelectFromSanborn?.({
          sheet: currentSheet,
          sheetId: currentSheet.id,
          sx: rx,
          sy: ry,
          ...panoHit,
        });
      }
      if (rotationChanged) {
        emitSheetMetaChange();
      }
      const visAfter = getLocalFocalViewport();
      const curScr = sheetPxToScreen(rx, ry);
      if (visAfter && curScr && !isScreenPointInVisibleBox(curScr[0], curScr[1], visAfter, 22)) {
        pinnedFocalScreenPt = null;
        panSheetPxToFocalPoint(rx, ry, false);
        renderOverlay();
      }
    }
  });

  osd.addHandler("canvas-double-click", (ev) => {
    const policy = SANBORN_CURATE_LOCK_POLICY[curateLockMode] || SANBORN_CURATE_LOCK_POLICY.none;
    if (!policy.allowDblClick) {
      ev.preventDefaultAction = true;
    }
  });

  const hoverTracker = new OSD.MouseTracker({
    element: containerEl,
    moveHandler: (ev) => {
      const sbIdx = resolveSbIdx();
      if (!isOpen || !currentSheet || !sbIdx) return;
      const hitPt = screenToSheetPx(ev.position.x, ev.position.y);
      if (!hitPt) {
        hoverReticle = null;
        renderOverlay();
        onHoverLeave?.();
        return;
      }
      const [sx, sy] = hitPt;
      hoverReticle = { sx, sy };
      renderOverlay();
      const panoHit = sbIdx.sanbornPointToPanoramaPx(currentSheet.id, sx, sy, { maxEdgeDistPx: 90 });
      if (panoHit && Number.isFinite(panoHit.px) && Number.isFinite(panoHit.py)) {
        onHoverFromSanborn?.({
          sheetId: currentSheet.id,
          sx,
          sy,
          ...panoHit,
        });
      } else if (panoHit && panoHit.isCustomSanbornBlock) {
        onHoverLeave?.();
      }
    },
    leaveHandler: () => {
      hoverReticle = null;
      renderOverlay();
      onHoverLeave?.();
    },
  });

  function resolveSelectedTargetPanoPx(target) {
    if (!target) return null;
    if (Array.isArray(target.panoPx) && Number.isFinite(target.panoPx[0]) && Number.isFinite(target.panoPx[1])) {
      return target.panoPx;
    }
    const bldIdx = resolveBldIdx();
    const sbIdx = resolveSbIdx();
    const bld = resolveBuildingTargetFromIndex(bldIdx, {
      bldId: target.buildingId,
      spotId: target.spotId,
      specialId: target.specialId,
    });
    if (bld && Array.isArray(bld.px)) return bld.px;
    if (target.specialId && typeof sbIdx?.getSpecialPanoramaPx === "function") {
      return sbIdx.getSpecialPanoramaPx(target.specialId);
    }
    if (target.blockId && typeof bldIdx?.getBlockById === "function") {
      const blk = bldIdx.getBlockById(target.blockId);
      const blkCenter = blk ? getBlockCenterPx(blk) : null;
      if (Array.isArray(blkCenter) && Number.isFinite(blkCenter[0]) && Number.isFinite(blkCenter[1])) {
        return blkCenter;
      }
    }
    return null;
  }

  function resolveTargetToSanborn({
    bldId = null,
    spotId = null,
    specialId = null,
    blockId = null,
    px = null,
    py = null,
  }) {
    const sbIdx = resolveSbIdx();
    const bldIdx = resolveBldIdx();
    if (!sbIdx) return null;
    const bld = resolveBuildingTargetFromIndex(bldIdx, { bldId, spotId, specialId });
    const specialPanoPx =
      !bld && specialId && typeof sbIdx.getSpecialPanoramaPx === "function"
        ? sbIdx.getSpecialPanoramaPx(specialId)
        : null;
    const blkObj =
      blockId && typeof bldIdx?.getBlockById === "function" ? bldIdx.getBlockById(blockId) : null;
    const blkCenterPx =
      !bld && !specialPanoPx && (!Number.isFinite(px) || !Number.isFinite(py)) && blkObj
        ? getBlockCenterPx(blkObj)
        : null;
    const effPx = bld
      ? bld.px[0]
      : specialPanoPx
        ? specialPanoPx[0]
        : Number.isFinite(px)
          ? px
          : blkCenterPx
            ? blkCenterPx[0]
            : null;
    const effPy = bld
      ? bld.px[1]
      : specialPanoPx
        ? specialPanoPx[1]
        : Number.isFinite(py)
          ? py
          : blkCenterPx
            ? blkCenterPx[1]
            : null;
    if (Number.isFinite(effPx) && Number.isFinite(effPy)) {
      lastPanoramaPx = [effPx, effPy];
    }
    const res = sbIdx.resolveSanbornContext({
      bld,
      blockId: blockId || null,
      spotId,
      specialId,
      px: effPx,
      py: effPy,
      preferredYear,
    });
    return res
      ? {
          ...res,
          resolvedPanoPx:
            Number.isFinite(effPx) && Number.isFinite(effPy) ? [effPx, effPy] : null,
        }
      : null;
  }

  function buildFocusFromResolution(resolved, selectionFields = {}) {
    return {
      blockId: resolved.blockId || "",
      isExplicitSelection: false,
      buildingId: null,
      spotId: null,
      sx: resolved.sx,
      sy: resolved.sy,
      sanbornQuad: resolved.sanbornQuad,
      sanbornPolygon: resolved.sanbornPolygon || null,
      isCustomSanbornBlock: Boolean(resolved.isCustomSanbornBlock),
      quadQuality: resolved.quadQuality ?? null,
      isPinpointCrop: resolveIsPinpointCrop(resolved, Boolean(resolved.isSpecialExact)),
      bordenBlock: resolved.bordenBlock,
      sanbornBlockLabel: resolved.sanbornBlockLabel || "",
      cornerHint: resolved.cornerHint,
      northBearingDeg: resolved.northBearingDeg,
      alignRotationDeg: resolved.alignRotationDeg,
      ...selectionFields,
    };
  }

  function focusPanoramaTarget({
    bldId = null,
    spotId = null,
    specialId = null,
    blockId = null,
    isSpotSelection = false,
    px = null,
    py = null,
    immediate = false,
  } = {}) {
    pinnedFocalScreenPt = null;
    const resolved = resolveTargetToSanborn({ bldId, spotId, specialId, blockId, px, py });
    if (!resolved || !resolved.sheet) return null;
    const isExplicitSelection = Boolean(bldId || spotId || specialId || blockId || isSpotSelection);
    const focus = buildFocusFromResolution(resolved, {
      isExplicitSelection,
      isExact: Boolean(resolved.isBlockExact || resolved.isSpecialExact),
      buildingId: isExplicitSelection ? bldId || null : null,
      spotId: isExplicitSelection ? spotId || null : null,
      specialId: isExplicitSelection ? specialId || null : null,
      blockId: resolved.blockId || blockId || "",
      panoPx: resolved.resolvedPanoPx,
    });
    if (!isExplicitSelection) {
      selectedTarget = null;
    }
    openSheet(resolved.sheet, focus, immediate);
    return resolved;
  }

  function syncFromPanoramaPx(px, py, { fromDrag = false } = {}) {
    const sbIdx = resolveSbIdx();
    const bldIdx = resolveBldIdx();
    if (!sbIdx || !Number.isFinite(px) || !Number.isFinite(py)) return;
    lastPanoramaPx = [px, py];
    const selPanoPx = resolveSelectedTargetPanoPx(selectedTarget);
    if (selPanoPx) {
      const selDist = Math.hypot(selPanoPx[0] - px, selPanoPx[1] - py);
      if (selDist <= 6 || (!fromDrag && selDist <= 24)) {
        return;
      }
      if (selDist > 320) {
        selectedTarget = null;
      }
    }
    const blkHit = bldIdx?.findBlockAtPx?.(px, py) || null;
    const blkId = blkHit?.block?.id || "";

    // Fast path: if the open sheet already contains `blkId`, pan smoothly on the SAME sheet!
    if (
      isOpen &&
      currentSheet &&
      blkId &&
      currentSheet.blockQuads &&
      Object.hasOwn(currentSheet.blockQuads, blkId)
    ) {
      clearCrossSheetTimer();
      const resolvedSame = sbIdx.resolveSanbornContext({
        block: blkHit.block,
        px,
        py,
        preferredYear: currentSheet.year,
      });
      if (resolvedSame && resolvedSame.sheetId === currentSheet.id) {
        const { rotationChanged } = setPanelOrientation(
          resolveFocusNorthBearingDeg(currentSheet, resolvedSame, blkId),
          resolvedSame.alignRotationDeg
        );
        setViewportContext(resolvedSame, { syncBadge: false });
        updateBadgeText();
        if (isMatchedAngle) applyRotationToViewport(true);
        panSheetPxToFocalPoint(resolvedSame.sx, resolvedSame.sy, true);
        renderOverlay();
        if (rotationChanged) {
          emitSheetMetaChange();
        }
        return;
      }
    }

    const applyCrossSheet = () => {
      crossSheetTimer = null;
      const targetPt = pendingCrossSheetPt;
      pendingCrossSheetPt = null;
      const curSbIdx = resolveSbIdx();
      if (!curSbIdx || !targetPt) return;
      const resolved = curSbIdx.resolveSanbornContext({
        px: targetPt[0],
        py: targetPt[1],
        preferredYear,
      });
      if (!resolved?.sheet) return;
      openSheet(resolved.sheet, buildFocusFromResolution(resolved), true);
    };

    if (fromDrag && currentSheet) {
      pendingCrossSheetPt = [px, py];
      if (crossSheetTimer === null) {
        crossSheetTimer = clock.setTimer(applyCrossSheet, 180);
      }
    } else {
      clearCrossSheetTimer();
      pendingCrossSheetPt = [px, py];
      applyCrossSheet();
    }
  }

  function getCenterPanoramaPx() {
    const sbIdx = resolveSbIdx();
    if (!isOpen || !currentSheet || !sbIdx || !osd.viewport) return null;
    const [sheetW] = getSheetDimensions();
    const w = containerEl?.clientWidth || 640;
    const h = containerEl?.clientHeight || 480;
    const effFocal = getEffectiveFocalScreenPt(w, h);
    const vpFocal = effFocal.hasOffset
      ? osd.viewport.pointFromPixel(new OSD.Point(effFocal.fx, effFocal.fy), true)
      : osd.viewport.getCenter(true);
    const sx = vpFocal.x * sheetW;
    const sy = vpFocal.y * sheetW;
    const panoHit = sbIdx.sanbornPointToPanoramaPx(currentSheet.id, sx, sy);
    return panoHit && Number.isFinite(panoHit.px) && Number.isFinite(panoHit.py)
      ? [panoHit.px, panoHit.py]
      : null;
  }

  function setHoverFromPanoramaPx(px, py) {
    const sbIdx = resolveSbIdx();
    if (!isOpen || !currentSheet || !sbIdx) return;
    if (!Number.isFinite(px) || !Number.isFinite(py)) {
      hoverReticle = null;
      renderOverlay();
      return;
    }
    const resolved = sbIdx.resolveSanbornContext({
      px,
      py,
      preferredYear: currentSheet.year,
    });
    const suppressEstimatedHover = isEstimatedNonPinpoint(resolved, Boolean(resolved?.isSpecialExact));
    if (resolved && resolved.sheetId === currentSheet.id && !suppressEstimatedHover) {
      hoverReticle = { sx: resolved.sx, sy: resolved.sy };
    } else {
      hoverReticle = null;
    }
    renderOverlay();
  }

  function setPreferredYear(year, { reload = true, focusTarget = null } = {}) {
    preferredYear = normalizeSanbornYear(year, resolveSbIdx()?.getEditionYears?.());
    if (reload) {
      const sbIdx = resolveSbIdx();
      const rawCenterPano = getCenterPanoramaPx() || lastPanoramaPx;
      const centerPano =
        Array.isArray(rawCenterPano) &&
        Number.isFinite(rawCenterPano[0]) &&
        Number.isFinite(rawCenterPano[1])
          ? rawCenterPano
          : null;
      const selPanoPx = resolveSelectedTargetPanoPx(selectedTarget);
      const selStillNearCenter =
        !centerPano ||
        (selPanoPx && Math.hypot(selPanoPx[0] - centerPano[0], selPanoPx[1] - centerPano[1]) <= 320);

      if (focusTarget) {
        focusPanoramaTarget({ ...focusTarget, immediate: true });
      } else if (
        selStillNearCenter &&
        (selectedTarget?.buildingId ||
          selectedTarget?.spotId ||
          selectedTarget?.specialId ||
          selectedTarget?.blockId ||
          (selectedTarget?.isExplicitSelection && Array.isArray(selPanoPx)))
      ) {
        focusPanoramaTarget({
          bldId: selectedTarget.buildingId,
          spotId: selectedTarget.spotId,
          specialId: selectedTarget.specialId,
          blockId: selectedTarget.blockId || null,
          isSpotSelection: Boolean(
            selectedTarget.isExplicitSelection &&
              !selectedTarget.buildingId &&
              !selectedTarget.spotId &&
              !selectedTarget.specialId
          ),
          px: Array.isArray(selPanoPx) ? selPanoPx[0] : null,
          py: Array.isArray(selPanoPx) ? selPanoPx[1] : null,
          immediate: true,
        });
      } else if (currentSheet && sbIdx) {
        selectedTarget = null;
        if (centerPano) {
          focusPanoramaTarget({ px: centerPano[0], py: centerPano[1], immediate: true });
        } else {
          const keySheets = sbIdx.getSheetsForYear(preferredYear || resolveDefaultYear());
          if (keySheets.length > 0) {
            openSheet(keySheets[0], null, true);
          }
        }
      }
    }
  }

  function setMatchedAngle(matched) {
    isMatchedAngle = Boolean(matched);
    const w = containerEl?.clientWidth || 640;
    const h = containerEl?.clientHeight || 480;
    const visNow = getLocalFocalViewport();
    if (!visNow?.hasHorizontalOffset && !(visNow && visNow.padBottom > 8)) {
      pinnedFocalScreenPt = null;
    }
    const effFocal = getEffectiveFocalScreenPt(w, h);
    const preRotFocal = screenToSheetPx(effFocal.fx, effFocal.fy);
    const useSelected =
      selectedTarget &&
      selectedTarget.isExact !== false &&
      selectedTarget.sheetId === currentSheet?.id &&
      Number.isFinite(selectedTarget.sx) &&
      Number.isFinite(selectedTarget.sy) &&
      (!preRotFocal ||
        Math.hypot(selectedTarget.sx - preRotFocal[0], selectedTarget.sy - preRotFocal[1]) <= 220);
    if (useSelected && currentSheet && Number.isFinite(selectedTarget.panelNorthBearingDeg)) {
      setPanelOrientation(selectedTarget.panelNorthBearingDeg, selectedTarget.alignRotationDeg, {
        gateByPanelEps: true,
      });
    } else if (currentSheet) {
      const probePt = useSelected ? [selectedTarget.sx, selectedTarget.sy] : preRotFocal;
      if (probePt) {
        const sbIdx = resolveSbIdx();
        const panoAtFocal = sbIdx?.sanbornPointToPanoramaPx?.(
          currentSheet.id,
          probePt[0],
          probePt[1]
        );
        if (panoAtFocal?.blockId) {
          syncPanelBearingForHit(sbIdx, panoAtFocal);
        }
      }
    }
    applyRotationToViewport(true);
    const anchorSx = useSelected ? selectedTarget.sx : (preRotFocal?.[0] ?? viewportContext?.sx ?? null);
    const anchorSy = useSelected ? selectedTarget.sy : (preRotFocal?.[1] ?? viewportContext?.sy ?? null);
    if (Number.isFinite(anchorSx) && Number.isFinite(anchorSy)) {
      panSheetPxToFocalPoint(anchorSx, anchorSy, true);
    }
    updateBadgeText();
    renderOverlay();
    emitSheetMetaChange();
  }

  function clearSelection() {
    selectedTarget = null;
    renderOverlay();
  }

  function syncViewportAndOverlaySize() {
    resizeOverlayCanvas();
    if (isOpen && osd.viewport && containerEl) {
      const w = containerEl.clientWidth;
      const h = containerEl.clientHeight;
      if (w > 0 && h > 0) {
        runProgrammaticViewportOp(() => {
          resizeViewportPreservingPhysicalScale(
            osd.viewport,
            (nx, ny) => new OSD.Point(nx, ny),
            w,
            h,
            () => osd.forceRedraw?.()
          );
        });
      }
    }
    renderOverlay();
  }

  function setCurateInteractionLock(mode = "none") {
    const nextMode = Object.prototype.hasOwnProperty.call(SANBORN_CURATE_LOCK_POLICY, mode) ? mode : "none";
    curateLockMode = nextMode;
    const policy = SANBORN_CURATE_LOCK_POLICY[nextMode];
    if (osd.gestureSettingsMouse) {
      osd.gestureSettingsMouse.dblClickToZoom = policy.allowDblClick;
    }
    if (osd.gestureSettingsTouch) {
      osd.gestureSettingsTouch.dblClickToZoom = policy.allowDblClick;
    }
    osd.setMouseNavEnabled(policy.mouseNav);
  }

  return {
    isReady: () => isOpen,
    isMounted: () => true,
    getCurrentSheet: () => currentSheet,
    getPreferredYear: () => preferredYear,
    isMatchedAngle: () => isMatchedAngle,
    getRotationDeg: () => (osd.viewport ? osd.viewport.getRotation(true) : 0),
    getAlignRotationDeg: () => activeAlignRotationDeg,
    getDebugState: () => ({
      mounted: true,
      isOpen,
      sheetId: currentSheet?.id || "",
      sheetNumber: currentSheet?.sheet ?? 0,
      year: currentSheet?.year || preferredYear || resolveDefaultYear(),
      preferredYear,
      zoom: osd.viewport ? Number(osd.viewport.getZoom(true).toFixed(4)) : 0,
      rotationDeg: osd.viewport ? Number(osd.viewport.getRotation(true).toFixed(2)) : 0,
      alignRotationDeg: activeAlignRotationDeg,
      isMatchedAngle,
      loadCount,
      activeBuildingId: selectedTarget?.buildingId || null,
      activeSpotId: selectedTarget?.spotId || null,
      activeSpecialId: selectedTarget?.specialId || null,
      activeSx: selectedTarget?.sx ?? viewportContext?.sx ?? null,
      activeSy: selectedTarget?.sy ?? viewportContext?.sy ?? null,
      quadQuality: viewportContext?.quadQuality ?? null,
      isPinpointCrop: Boolean(viewportContext?.isPinpointCrop),
    }),
    projectSheetPxToScreen: (sx, sy) => {
      const sp = sheetPxToScreen(sx, sy);
      return sp ? { x: sp[0], y: sp[1] } : null;
    },
    openSheet,
    focusPanoramaTarget,
    clearSelection,
    syncFromPanoramaPx,
    getCenterPanoramaPx,
    setHoverFromPanoramaPx,
    clearHover: () => {
      hoverReticle = null;
      renderOverlay();
    },
    setPreferredYear,
    setMatchedAngle,
    setCurateInteractionLock,
    noteOverlayLayoutShift,
    resize: syncViewportAndOverlaySize,
    destroy: () => {
      clearCrossSheetTimer();
      clearAllLoadTimers();
      setLoadStatus("");
      setViewportContext(null);
      hoverTracker.destroy();
      osd.destroy();
    },
  };
}
