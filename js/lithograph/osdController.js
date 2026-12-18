/**
 * Multi-Era OpenSeadragon Panorama Controller (Offline DZI, LOC IIIF & Direct-Image Prints),
 * Frustum Transform & Vignette Gallery.
 *
 * Coordinate-Space Preconditions:
 * 1. Isotropic `IMG_W` Viewport Space: OpenSeadragon mounts the master image with `width: 1` at
 *    `(x: 0, y: 0)` and `degrees: 0`. Therefore BOTH `x` and `y` normalize by `IMG_W`
 *    (`vpX = px / IMG_W`, `vpY = py / IMG_W`), meaning `vpY` spans `[0 .. IMG_H / IMG_W]`
 *    (e.g., `0 .. 0.7773` on 1873 Koch `9,255 x 7,194`, `0 .. 0.6392` on 1891 Westyard
 *    `12,941 x 8,272`, `0 .. 0.7782` on 1912 Hopkins & Motter `6,744 x 5,248`), NOT `[0 .. 1]`.
 * 2. Zero-Allocation Linear Frustum Projection (`getViewportTransform()`): Because OSD's unrotated
 *    viewport projection is affine-isotropic, sampling `pixelFromPoint((0, 0))` and
 *    `pixelFromPoint((1, 1))` once per frame yields exact screen transform parameters
 *    `screenX = offsetX + px * scale`, `screenY = offsetY + py * scale` and visible master-pixel
 *    bounds `[minPx, minPy, maxPx, maxPy]` without allocating 25,000+ `OSD.Point` wrappers.
 * 3. Pre-Neatline Vignette Routing: Lower-border architectural engravings and corner insets can sit
 *    outside `panoramaNeatline`; `canvas-click` routes vignette hits via `hitTestVignette` BEFORE
 *    applying the neatline guard, and `showVignetteGallery()` falls back to the padded union bbox
 *    of `vignettes[*].cropRect` whenever `vignetteBandY` is `null` (such as 1873 City Hall oval).
 * 4. Mode-Tagged Fail-Closed Fallback & Unpainted Canvas Guard: `resolvePanoramaOsdPlan` enforces
 *    strictly separated `offline`, `iiif`, and `direct_image` source plans with one-shot `open-failed`
 *    recovery (suppressing external fallback URLs in `offlineMode`) and gates `captureCanvasCropDataUrl`
 *    on `hasLoadedTile` so unpainted inline-IIIF or direct-image canvases never export blank frames.
 * 5. Unoccluded Default Artwork & Declarative Curate Gesture Policy (`CURATE_LOCK_POLICY`):
 *    `.osd-pin` circular key markers start hidden (`pinsVisible = false`) so the historic artwork
 *    is completely clear on boot, and `setCurateInteractionLock(mode)` applies centralized gesture
 *    capabilities (`none`, `nodblclick`, `geometry_edit`, `vertex_drag`) to disable double-click
 *    zoom, freeze OSD mouse drag-panning during active vertex drags, and suppress `.osd-pin`
 *    button hijacking during polygon reshape/draw modes while preserving `.osd-vignette-frame`
 *    and `.gcp-handle` isolation.
 */

import { getVignettePresentation, hitTestVignette } from "../math/buildingIndex.js";
import {
  buildFullWidthTiledLayer,
  extractOsdFailedTileSource,
  LOC_OSD_RESILIENCE_OPTIONS,
  resolvePanoramaOsdPlan,
} from "../math/iiifTileSource.js";
import {
  isScreenPointInVisibleBox,
  panViewportToFocalPoint,
  resizeViewportPreservingPhysicalScale,
} from "../math/paneViewportMath.js";

const CROP_FALLBACK = Object.freeze({
  minCssDimPx: 24, // Avoid blurry upscaling when target is tiny at overview zoom
  viewportEdgePadPx: 8, // Allow minor border overlap while rejecting off-screen crops
  minSrcPx: 16,
  minOutW: 64,
  minOutH: 48,
  jpegQuality: 0.86,
});

export const CURATE_LOCK_POLICY = Object.freeze({
  none: Object.freeze({ allowDblClick: true, mouseNav: true, suppressPins: false }),
  nodblclick: Object.freeze({ allowDblClick: false, mouseNav: true, suppressPins: false }),
  geometry_edit: Object.freeze({ allowDblClick: false, mouseNav: true, suppressPins: true }),
  vertex_drag: Object.freeze({ allowDblClick: false, mouseNav: false, suppressPins: true }),
});

export function createHotspotPinElement(
  h,
  onSelect,
  { doc = globalThis.document, stopPointerDown = false } = {}
) {
  const el = doc.createElement("button");
  el.type = "button";
  el.className = `osd-pin ${h.status}`;
  el.dataset.spotId = h.id;
  el.textContent = h.legendKey;
  const hsTitle = h.title1891 || h.title || "";
  el.title = `${hsTitle} (${h.statusLabel})`;
  el.setAttribute("aria-label", `${hsTitle} (${h.statusLabel})`);
  if (stopPointerDown) {
    el.addEventListener("pointerdown", (ev) => ev.stopPropagation());
    el.addEventListener("mousedown", (ev) => ev.stopPropagation());
  }
  el.addEventListener("click", (ev) => {
    ev.stopPropagation();
    if (typeof onSelect === "function") {
      onSelect(h);
    }
  });
  return el;
}

// Physical motion floor: at `maxZoomPixelRatio = 16`, `0.02` master px equals `0.32` CSS px
// (well above IEEE-754 spring rounding noise ~1e-12, below visible 0.5 CSS px motion).
export const MIN_OSD_MOTION_MASTER_PX = 0.02;
export const MIN_OSD_MOTION_ZOOM = 1e-6;

export function createOsdController({
  containerId = "osd-viewer",
  eraManifest,
  offlineMode = false,
  initialPinsVisible = false,
  onViewportTick,
  onAnimationFinish,
  onSelectHotspot,
  onSelectVignette,
  onNeatlineClick,
  onNeatlineHover,
  onHoverLeave,
  onGcpDrag,
  onCuratePointerEvent = null,
  getFocalViewport = null,
  doc = globalThis.document,
  win = globalThis.window,
  OSD = globalThis.OpenSeadragon,
}) {
  const [IMG_W, IMG_H] = eraManifest.imageSize;
  const [NX0, NY0, NX1, NY1] = eraManifest.panoramaNeatline;
  const containerEl = doc.getElementById(containerId);
  const osdPlan = resolvePanoramaOsdPlan(eraManifest, { offlineMode });

  const osd = OSD({
    element: containerEl,
    id: containerId,
    drawer: "canvas",
    // Stage layout coordinates resizes via resizeViewportPreservingPhysicalScale so
    // docked-rail transitions conserve physical scale without OSD double-scaling zoom.
    autoResize: false,
    ...LOC_OSD_RESILIENCE_OPTIONS,
    showNavigationControl: false,
    gestureSettingsMouse: { clickToZoom: false, dblClickToZoom: true },
    animationTime: 0.45,
    blendTime: 0.2,
    maxZoomPixelRatio: 16,
    visibilityRatio: 0.72,
    tileSources: osdPlan.initialLayer ? [osdPlan.initialLayer] : [],
  });
  // Suppress OpenSeadragon 4.1.1's built-in open-failed overlay ("Unable to open [object Object]: ...")
  // before registering our deterministic mode-tagged fallback recovery handler.
  osd.removeAllHandlers?.("open-failed");

  const pinElements = [];
  const vignetteElements = [];
  const gcpOverlayElements = [];
  const gcpMouseTrackers = [];
  const listenerAbort = new AbortController();
  const { signal } = listenerAbort;
  let isOpen = false;
  let triedInlineIiifFallback = false;
  let openedViaInlineIiif = false;
  let directFallbackAttempted = false;
  let openedViaDirectFallback = false;
  let hasLoadedTile = false;
  let pinsVisible = Boolean(initialPinsVisible);
  let curateLockMode = "none"; // "none" | "nodblclick" | "geometry_edit" | "vertex_drag"
  let deepLinkApplied = false;

  osd.addHandler?.("tile-loaded", () => {
    hasLoadedTile = true;
  });

  // Panorama fires inline IIIF fallback immediately (single primary map, zero sheet switching).
  osd.addHandler?.("add-item-failed", (ev) => {
    if (
      !isOpen ||
      signal.aborted ||
      osdPlan.mode !== "iiif" ||
      triedInlineIiifFallback ||
      !osdPlan.inlineIiifFallback
    ) {
      return;
    }
    const failedSrc = extractOsdFailedTileSource(ev);
    if (!failedSrc || failedSrc !== eraManifest.iiifInfoUrl) return;
    if (typeof osd.addTiledImage !== "function") return;
    triedInlineIiifFallback = true;
    osd.addTiledImage(buildFullWidthTiledLayer(osdPlan.inlineIiifFallback));
  });

  // Deterministic one-shot `open-failed` recovery by source mode:
  // - Offline mode: recover from failed `localThumbUrl` to valid `localDziTileSource`; never call external URLs.
  // - Online IIIF mode: fall back directly to inline IIIF v2 descriptor under LOC HTTP 429 throttling.
  // - Online Direct-Image mode: fall back once from failed `thumbImageUrl` to `masterImageUrl`.
  osd.addHandler?.("open-failed", () => {
    if (signal.aborted || isOpen || typeof osd.open !== "function") return;
    if (osdPlan.mode === "offline") {
      if (directFallbackAttempted || !osdPlan.directFallbackLayer) return;
      directFallbackAttempted = true;
      openedViaDirectFallback = true;
      osd.open(osdPlan.directFallbackLayer);
      return;
    }
    if (osdPlan.mode === "iiif") {
      if (triedInlineIiifFallback || !osdPlan.inlineIiifFallback) return;
      triedInlineIiifFallback = true;
      openedViaInlineIiif = true;
      osd.open(buildFullWidthTiledLayer(osdPlan.inlineIiifFallback));
      return;
    }
    if (osdPlan.mode === "direct_image") {
      if (directFallbackAttempted || !osdPlan.directFallbackLayer) return;
      directFallbackAttempted = true;
      openedViaDirectFallback = true;
      osd.open(osdPlan.directFallbackLayer);
    }
  });

  // Enforce default unoccluded artwork state immediately before OSD `open` completes
  containerEl.parentElement?.classList.toggle("pins-hidden", !pinsVisible);

  function pxToViewportPoint(px, py) {
    return new OSD.Point(px / IMG_W, py / IMG_W);
  }

  function viewportPointToPx(vpPt) {
    return [vpPt.x * IMG_W, vpPt.y * IMG_W];
  }

  function pixelToScreen(px, py) {
    if (!isOpen || !osd.world?.getItemCount()) return null;
    const pt = osd.viewport.pixelFromPoint(pxToViewportPoint(px, py), true);
    return { x: pt.x, y: pt.y };
  }

  /**
   * Compute exact linear master-pixel -> CSS-pixel transform and visible master-pixel bounding box
   * once per render frame so `ribbonCanvas.js` projects thousands of building vertices in O(1)
   * without per-vertex `OSD.Point` allocations.
   */
  function getViewportTransform() {
    if (!isOpen || !osd.world?.getItemCount()) return null;
    const p0 = osd.viewport.pixelFromPoint(new OSD.Point(0, 0), true);
    const p1 = osd.viewport.pixelFromPoint(new OSD.Point(1, 1), true);
    const scale = (p1.x - p0.x) / IMG_W;
    if (!Number.isFinite(scale) || scale <= 1e-9) return null;
    const offsetX = p0.x;
    const offsetY = p0.y;
    const cw = containerEl.clientWidth || 1280;
    const ch = containerEl.clientHeight || 800;
    const padPx = 32 / scale;
    const minPx = Math.max(0, (0 - offsetX) / scale - padPx);
    const minPy = Math.max(0, (0 - offsetY) / scale - padPx);
    const maxPx = Math.min(IMG_W, (cw - offsetX) / scale + padPx);
    const maxPy = Math.min(IMG_H, (ch - offsetY) / scale + padPx);
    return {
      scale,
      offsetX,
      offsetY,
      boundsPx: [minPx, minPy, maxPx, maxPy],
      osdZoom: osd.viewport.getZoom(true),
    };
  }

  function screenToMasterPx(sx, sy) {
    if (!isOpen || !osd.world?.getItemCount()) return null;
    const vpPt = osd.viewport.pointFromPixel(new OSD.Point(sx, sy), true);
    return viewportPointToPx(vpPt);
  }

  function mountHotspotPins(hotspots) {
    pinElements.forEach((el) => osd.removeOverlay(el));
    pinElements.length = 0;

    for (const h of hotspots || []) {
      const el = createHotspotPinElement(
        h,
        (spot) => {
          if (typeof onSelectHotspot === "function") {
            onSelectHotspot(spot, true, { preserveZoom: true });
          }
        },
        { doc, stopPointerDown: true }
      );
      osd.addOverlay({
        element: el,
        location: pxToViewportPoint(h.px[0], h.px[1]),
      });
      pinElements.push(el);
    }
    containerEl.parentElement?.classList.toggle("pins-hidden", !pinsVisible);
  }

  function mountVignetteFrames(vignettes) {
    vignetteElements.forEach((el) => osd.removeOverlay(el));
    vignetteElements.length = 0;

    for (const vig of vignettes || []) {
      const [vx, vy, vw, vh] = vig.cropRect;
      const el = doc.createElement("button");
      el.type = "button";
      el.className = "osd-vignette-frame";
      el.dataset.vignetteId = vig.id;
      el.title = `Click to inspect & locate ${vig.title}`;
      el.setAttribute("aria-label", `Border engraving ${vig.index}: ${vig.title}`);

      const badge = doc.createElement("span");
      badge.className = "osd-vignette-badge";
      badge.textContent = `#${vig.index} ${vig.title}`;
      el.appendChild(badge);

      el.addEventListener("pointerdown", (ev) => ev.stopPropagation());
      el.addEventListener("mousedown", (ev) => ev.stopPropagation());
      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (typeof onSelectVignette === "function") {
          onSelectVignette(vig, true, { fromBorder: true });
        }
      });

      const rect = new OSD.Rect(vx / IMG_W, vy / IMG_W, vw / IMG_W, vh / IMG_W);
      osd.addOverlay({ element: el, location: rect });
      vignetteElements.push(el);
    }
  }

  function destroyGcpMouseTrackers() {
    for (const tracker of gcpMouseTrackers) {
      try {
        tracker?.destroy?.();
      } catch (_err) {
        // Ignore teardown errors on already-detached trackers.
      }
    }
    gcpMouseTrackers.length = 0;
  }

  function setGcpOverlays(gcps) {
    destroyGcpMouseTrackers();
    gcpOverlayElements.forEach((el) => osd.removeOverlay(el));
    gcpOverlayElements.length = 0;
    if (!isOpen) return;

    (gcps || []).forEach((g, idx) => {
      const el = doc.createElement("div");
      el.className = "gcp-handle";
      el.dataset.gcpIndex = String(idx);
      el.textContent = String(idx + 1);
      el.title = `GCP #${idx + 1}: ${g.label} (drag to calibrate on ${eraManifest.year || 1891} drawing)`;

      const tracker = new OSD.MouseTracker({
        element: el,
        pressHandler: () => {
          el.classList.add("active-gcp");
        },
        dragHandler: (ev) => {
          const osdRect = containerEl.getBoundingClientRect();
          const orig = ev.originalEvent;
          const webPt = new OSD.Point(orig.clientX - osdRect.left, orig.clientY - osdRect.top);
          const vpPt = osd.viewport.pointFromPixel(webPt, true);
          const nx = Math.round(Math.max(NX0, Math.min(NX1, vpPt.x * IMG_W)));
          const ny = Math.round(Math.max(NY0, Math.min(NY1, vpPt.y * IMG_W)));
          osd.updateOverlay(el, pxToViewportPoint(nx, ny));
          if (typeof onGcpDrag === "function") {
            onGcpDrag(idx, [nx, ny]);
          }
        },
        releaseHandler: () => {
          el.classList.remove("active-gcp");
        },
      });
      gcpMouseTrackers.push(tracker);

      osd.addOverlay({
        element: el,
        location: pxToViewportPoint(g.px[0], g.px[1]),
      });
      gcpOverlayElements.push(el);
    });
  }

  let onOpenReadyCallbacks = [];
  // Explicit 3-mode viewport tick gate:
  // - "suppressed_immediate": blocks async rAF `animation` / `animation-finish` echoes after `open`,
  //   `panAndZoomToPx(..., true)`, and idle `resize()` mutations, as well as background `blendTime` fades.
  // - "user_gesture": armed by real user input; emits `animation` only when master-px or zoom delta
  //   exceeds `MIN_OSD_MOTION_*` and emits `animation-finish` only if `movedInCycle` became true.
  // - "programmatic_flight": armed by animated flights (`panAndZoomToPx(..., false)`, `showFullDrawing`,
  //   `showVignetteGallery`); survives concurrent mid-flight `resize()` calls and always delivers `animation-finish`.
  let tickGateMode = "suppressed_immediate";
  let movedInCycle = false;
  let lastViewportSnapshot = null;

  const captureViewportSnapshot = () => {
    if (!isOpen || !osd.viewport || !osd.world?.getItemCount()) return null;
    const c = osd.viewport.getCenter(true);
    const z = osd.viewport.getZoom(true);
    if (!c || !Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(z)) {
      return null;
    }
    return { x: c.x, y: c.y, z };
  };

  const hasViewportMovedSinceLastSnapshot = (cur) => {
    if (!cur) return false;
    if (!lastViewportSnapshot) return true;
    const deltaMasterPx = Math.hypot(
      (cur.x - lastViewportSnapshot.x) * IMG_W,
      (cur.y - lastViewportSnapshot.y) * IMG_W
    );
    const deltaZoom = Math.abs(cur.z - lastViewportSnapshot.z);
    return deltaMasterPx >= MIN_OSD_MOTION_MASTER_PX || deltaZoom >= MIN_OSD_MOTION_ZOOM;
  };

  // Immediate mutations (`open`, `panAndZoomToPx(..., true)`, idle `resize()`) intentionally leave
  // `tickGateMode = "suppressed_immediate"` armed after returning so OpenSeadragon 4.1.1's queued rAF
  // echo ticks and `blendTime: 0.2` (`200 ms`) tile-opacity fades cannot masquerade as user drags.
  // When `preserveActiveFlight` is true (`resize()`), an in-flight `"programmatic_flight"` is restored
  // so its terminal `animation-finish` callback is never swallowed.
  const applySuppressedImmediateViewportOp = (
    fn,
    { redraw = true, preserveActiveFlight = false } = {}
  ) => {
    const prevMode = tickGateMode;
    tickGateMode = "suppressed_immediate";
    movedInCycle = false;
    try {
      return fn();
    } finally {
      lastViewportSnapshot = captureViewportSnapshot();
      if (preserveActiveFlight && prevMode === "programmatic_flight") {
        tickGateMode = "programmatic_flight";
      }
      if (redraw) {
        osd.forceRedraw?.();
      }
    }
  };

  const beginUserGestureTicks = () => {
    if (tickGateMode === "programmatic_flight") return;
    tickGateMode = "user_gesture";
    movedInCycle = false;
    lastViewportSnapshot = captureViewportSnapshot();
  };

  const beginProgrammaticFlightTicks = () => {
    tickGateMode = "programmatic_flight";
    movedInCycle = false;
    lastViewportSnapshot = captureViewportSnapshot();
  };

  osd.addHandler("open", () => {
    if (signal.aborted || !osd.viewport) return;
    isOpen = true;
    // Cold `#view=split` / `#view=sanborn` deep links shrink `#left-pane` from 100% -> 50% while
    // `isOpen` is still false (`resize()` no-ops prior to `open`), so synchronize `osd.viewport`
    // container dimensions with `maintain = false` BEFORE `fitBounds` and `onOpenReadyCallbacks`
    // (`flushPendingDeepLinkToOsd`) compute focal projections.
    applySuppressedImmediateViewportOp(
      () => {
        const openW = containerEl.clientWidth;
        const openH = containerEl.clientHeight;
        if (openW > 0 && openH > 0 && osd.viewport) {
          osd.viewport.resize(new OSD.Point(openW, openH), false);
        }
        if (osdPlan.deepZoomLayer && !openedViaInlineIiif && !openedViaDirectFallback) {
          osd.addTiledImage(osdPlan.deepZoomLayer);
        }
        if (!deepLinkApplied) {
          const [ix, iy, iw, ih] = eraManifest.initialOsdBoundsPx || [5200, 2250, 4400, 2600];
          const initRect = new OSD.Rect(ix / IMG_W, iy / IMG_W, iw / IMG_W, ih / IMG_W);
          osd.viewport.fitBounds(initRect, true);
        }
        mountHotspotPins(eraManifest.hotspots);
        mountVignetteFrames(eraManifest.vignettes);
      },
      { redraw: false }
    );

    const queuedCallbacks = onOpenReadyCallbacks.splice(0, onOpenReadyCallbacks.length);
    queuedCallbacks.forEach((cb) => cb());
  });

  osd.addHandler("animation", () => {
    if (tickGateMode === "suppressed_immediate") return;
    const cur = captureViewportSnapshot();
    if (!hasViewportMovedSinceLastSnapshot(cur)) return;
    movedInCycle = true;
    lastViewportSnapshot = cur;
    if (typeof onViewportTick === "function") onViewportTick("animation");
  });

  osd.addHandler("update-viewport", () => {
    if (typeof onViewportTick === "function") onViewportTick("redraw");
  });

  osd.addHandler("animation-finish", () => {
    if (tickGateMode === "suppressed_immediate") return;
    const shouldNotify = tickGateMode === "programmatic_flight" || movedInCycle;
    lastViewportSnapshot = captureViewportSnapshot();
    movedInCycle = false;
    if (tickGateMode === "programmatic_flight") {
      tickGateMode = "user_gesture";
    }
    if (shouldNotify && typeof onAnimationFinish === "function") {
      onAnimationFinish();
    }
  });

  osd.addHandler("canvas-double-click", (ev) => {
    if (curateLockMode !== "none") {
      ev.preventDefaultAction = true;
    }
  });

  osd.addHandler("canvas-click", (ev) => {
    if (!isOpen || !ev.quick || !osd.world?.getItemCount()) return;
    if (ev.originalEvent?.target?.closest?.(".osd-pin, .osd-vignette-frame, .gcp-handle")) {
      return;
    }
    const vpPt = osd.viewport.pointFromPixel(ev.position);
    const [rawPx, rawPy] = viewportPointToPx(vpPt);
    const px = Math.round(rawPx);
    const py = Math.round(rawPy);

    // 1. Pre-neatline hit-test for border vignettes & corner insets outside `panoramaNeatline`
    const hitVig = hitTestVignette(eraManifest.vignettes, px, py);
    if (hitVig) {
      ev.preventDefaultAction = true;
      if (typeof onSelectVignette === "function") {
        onSelectVignette(hitVig, true, { fromBorder: true });
      }
      return;
    }

    // 2. Neatline guard for main panorama view
    if (px < NX0 || px > NX1 || py < NY0 || py > NY1) return;

    if (typeof onNeatlineClick === "function") {
      onNeatlineClick({ px, py, screenX: ev.position.x, screenY: ev.position.y });
    }
  });

  let suppressNextCurateClick = false;

  const onPointerDownCapture = (e) => {
    beginUserGestureTicks();
    suppressNextCurateClick = false;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (typeof onCuratePointerEvent !== "function" || curateLockMode === "none") return;
    const policy = CURATE_LOCK_POLICY[curateLockMode] || CURATE_LOCK_POLICY.none;
    const blockedSelector = policy.suppressPins
      ? ".osd-vignette-frame, .gcp-handle"
      : ".osd-pin, .osd-vignette-frame, .gcp-handle";
    if (e.target?.closest?.(blockedSelector)) return;
    const rect = containerEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const mpt = screenToMasterPx(sx, sy);
    if (!mpt) return;
    const consumed = onCuratePointerEvent("pointerdown", {
      px: Math.round(mpt[0]),
      py: Math.round(mpt[1]),
      screenX: sx,
      screenY: sy,
      originalEvent: e,
    });
    if (consumed) {
      suppressNextCurateClick = true;
      e.stopPropagation();
      e.preventDefault();
    }
  };

  const onClickCapture = (e) => {
    if (suppressNextCurateClick) {
      suppressNextCurateClick = false;
      e.stopPropagation();
      e.preventDefault();
      return;
    }
    const policy = CURATE_LOCK_POLICY[curateLockMode] || CURATE_LOCK_POLICY.none;
    if (policy.suppressPins && e.target?.closest?.(".osd-pin")) {
      e.stopPropagation();
      e.preventDefault();
    }
  };

  const onPointerMove = (e) => {
    if (!isOpen || !osd.world?.getItemCount()) return;
    const rect = containerEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const vpPt = osd.viewport.pointFromPixel(new OSD.Point(sx, sy));
    const [px, py] = viewportPointToPx(vpPt);

    if (typeof onCuratePointerEvent === "function" && curateLockMode !== "none") {
      const consumed = onCuratePointerEvent("pointermove", {
        px: Math.round(px),
        py: Math.round(py),
        screenX: sx,
        screenY: sy,
        originalEvent: e,
      });
      if (consumed) return;
    }

    if (hitTestVignette(eraManifest.vignettes, px, py)) {
      if (typeof onHoverLeave === "function") onHoverLeave();
      return;
    }

    if (px < NX0 || px > NX1 || py < NY0 || py > NY1) {
      if (typeof onHoverLeave === "function") onHoverLeave();
      return;
    }
    if (typeof onNeatlineHover === "function") {
      onNeatlineHover({ px, py, screenX: sx, screenY: sy, width: rect.width, height: rect.height });
    }
  };

  const onWindowPointerMove = (e) => {
    if (
      !isOpen ||
      typeof onCuratePointerEvent !== "function" ||
      curateLockMode !== "vertex_drag" ||
      !osd.world?.getItemCount()
    ) {
      return;
    }
    if (e.target && containerEl.contains(e.target)) return;
    const rect = containerEl.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const mpt = screenToMasterPx(sx, sy);
    if (!mpt) return;
    onCuratePointerEvent("pointermove", {
      px: Math.round(mpt[0]),
      py: Math.round(mpt[1]),
      screenX: sx,
      screenY: sy,
      originalEvent: e,
    });
  };

  const onPointerReleaseWindow = (e) => {
    if (typeof onCuratePointerEvent !== "function" || curateLockMode === "none") {
      suppressNextCurateClick = false;
      return;
    }
    const rect = containerEl.getBoundingClientRect();
    const hasCoords = Number.isFinite(e?.clientX) && Number.isFinite(e?.clientY);
    const sx = hasCoords ? e.clientX - rect.left : 0;
    const sy = hasCoords ? e.clientY - rect.top : 0;
    const mpt = (hasCoords ? screenToMasterPx(sx, sy) : null) || [0, 0];
    onCuratePointerEvent("pointerup", {
      px: Math.round(mpt[0]),
      py: Math.round(mpt[1]),
      screenX: sx,
      screenY: sy,
      originalEvent: e,
    });
    if (suppressNextCurateClick) {
      const schedule = win?.setTimeout ? win.setTimeout.bind(win) : setTimeout;
      schedule(() => {
        if (!signal.aborted) {
          suppressNextCurateClick = false;
        }
      }, 0);
    }
  };

  const onPointerLeave = () => {
    if (typeof onHoverLeave === "function") onHoverLeave();
  };

  const captureSignal = { capture: true, signal };
  const passiveCaptureSignal = { capture: true, passive: true, signal };

  containerEl.addEventListener("pointerdown", onPointerDownCapture, captureSignal);
  containerEl.addEventListener("touchstart", beginUserGestureTicks, passiveCaptureSignal);
  containerEl.addEventListener("wheel", beginUserGestureTicks, passiveCaptureSignal);
  containerEl.addEventListener("keydown", beginUserGestureTicks, captureSignal);
  containerEl.addEventListener("dblclick", beginUserGestureTicks, captureSignal);
  containerEl.addEventListener("click", onClickCapture, captureSignal);
  containerEl.addEventListener("pointermove", onPointerMove, { signal });
  containerEl.addEventListener("pointerleave", onPointerLeave, { signal });
  win.addEventListener("pointermove", onWindowPointerMove, { signal });
  win.addEventListener("pointerup", onPointerReleaseWindow, { signal });
  win.addEventListener("pointercancel", onPointerReleaseWindow, { signal });
  win.addEventListener("blur", onPointerReleaseWindow, { signal });

  function setCurateInteractionLock(mode = "none") {
    const resolvedMode = Object.prototype.hasOwnProperty.call(CURATE_LOCK_POLICY, mode)
      ? mode
      : "none";
    curateLockMode = resolvedMode;
    suppressNextCurateClick = false;
    const policy = CURATE_LOCK_POLICY[resolvedMode];
    if (osd.gestureSettingsMouse) {
      osd.gestureSettingsMouse.dblClickToZoom = policy.allowDblClick;
    }
    if (osd.gestureSettingsTouch) {
      osd.gestureSettingsTouch.dblClickToZoom = policy.allowDblClick;
    }
    osd.setMouseNavEnabled?.(policy.mouseNav);
  }

  function getPaneFocalViewport() {
    return typeof getFocalViewport === "function" ? getFocalViewport() : null;
  }

  function isMasterPxVisibleUnobstructed(px, py, marginPx = 22) {
    const scr = pixelToScreen(px, py);
    if (!scr) return true;
    const vis = getPaneFocalViewport();
    if (!vis) return true;
    return isScreenPointInVisibleBox(scr.x, scr.y, vis, marginPx);
  }

  function captureCanvasCropDataUrl(cropRect, outW = 360, outH = 240) {
    if (!isOpen || !Array.isArray(cropRect) || cropRect.length < 4) return null;
    // Inline IIIF, direct-image, and DZI-first layers can fire `open` before pixels paint; avoid exporting blank frames.
    if (
      (openedViaInlineIiif ||
        openedViaDirectFallback ||
        osdPlan.mode === "direct_image" ||
        Boolean(osdPlan.initialLayer?.tileSource?.Image)) &&
      !hasLoadedTile
    ) {
      return null;
    }
    const [cx, cy, rw, rh] = cropRect;
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || !(rw > 0) || !(rh > 0)) return null;
    const srcCanvas = osd?.drawer?.canvas;
    if (!srcCanvas || !(srcCanvas.width > 0 && srcCanvas.height > 0)) return null;
    const vp = getViewportTransform();
    if (!vp || !(vp.scale > 0)) return null;
    const cw = containerEl?.clientWidth || 0;
    const ch = containerEl?.clientHeight || 0;
    if (!(cw > 0 && ch > 0)) return null;
    const sx0 = vp.offsetX + cx * vp.scale;
    const sy0 = vp.offsetY + cy * vp.scale;
    const swCss = rw * vp.scale;
    const shCss = rh * vp.scale;
    if (swCss < CROP_FALLBACK.minCssDimPx || shCss < CROP_FALLBACK.minCssDimPx) return null;
    const pad = CROP_FALLBACK.viewportEdgePadPx;
    if (sx0 < -pad || sy0 < -pad || sx0 + swCss > cw + pad || sy0 + shCss > ch + pad) return null;
    const dprX = srcCanvas.width / cw;
    const dprY = srcCanvas.height / ch;
    const srcX = Math.max(0, Math.round(sx0 * dprX));
    const srcY = Math.max(0, Math.round(sy0 * dprY));
    const srcX1 = Math.min(srcCanvas.width, Math.round((sx0 + swCss) * dprX));
    const srcY1 = Math.min(srcCanvas.height, Math.round((sy0 + shCss) * dprY));
    const srcW = srcX1 - srcX;
    const srcH = srcY1 - srcY;
    if (srcW < CROP_FALLBACK.minSrcPx || srcH < CROP_FALLBACK.minSrcPx) return null;
    try {
      const tmp = doc.createElement("canvas");
      tmp.width = Math.max(CROP_FALLBACK.minOutW, Math.round(outW));
      tmp.height = Math.max(CROP_FALLBACK.minOutH, Math.round(outH));
      const tCtx = tmp.getContext("2d");
      if (!tCtx) return null;
      tCtx.drawImage(srcCanvas, srcX, srcY, srcW, srcH, 0, 0, tmp.width, tmp.height);
      return tmp.toDataURL("image/jpeg", CROP_FALLBACK.jpegQuality);
    } catch (_err) {
      // CORS-tainted canvas throws SecurityError on toDataURL(); fall back to IIIF retry UI.
      return null;
    }
  }

  const osdPort = {
    isReady: () => isOpen && Boolean(osd.world?.getItemCount() > 0),
    getCenterPx() {
      if (!isOpen || !osd.world?.getItemCount()) return null;
      const vis = getPaneFocalViewport();
      if (vis && vis.hasOffset) {
        const focalVp = osd.viewport.pointFromPixel(new OSD.Point(vis.fx, vis.fy), true);
        return [focalVp.x * IMG_W, focalVp.y * IMG_W];
      }
      const c = osd.viewport.getCenter(true);
      return [c.x * IMG_W, c.y * IMG_W];
    },
    getZoom() {
      if (!isOpen || !osd.world?.getItemCount()) return eraManifest.artistCamera.baseOsdZoom || 2.9;
      return osd.viewport.getZoom(true);
    },
    panAndZoomToPx(px, py, targetZoom, immediately = false) {
      if (!isOpen || !osd.world?.getItemCount()) return;
      const w = containerEl.clientWidth || 0;
      const h = containerEl.clientHeight || 0;
      const vis = getPaneFocalViewport();
      const applyPanZoom = () => {
        panViewportToFocalPoint(osd.viewport, (x, y) => new OSD.Point(x, y), {
          targetVpX: px / IMG_W,
          targetVpY: py / IMG_W,
          containerW: w,
          containerH: h,
          focalX: vis ? vis.fx : 0.5 * w,
          focalY: vis ? vis.fy : 0.5 * h,
          targetZoom,
          rotationDeg: osd.viewport.getRotation ? osd.viewport.getRotation(true) : 0,
          immediately,
        });
      };
      if (immediately) {
        applySuppressedImmediateViewportOp(applyPanZoom, { redraw: true });
      } else {
        beginProgrammaticFlightTicks();
        applyPanZoom();
      }
    },
  };

  return {
    osd,
    osdPort,
    pixelToScreen,
    screenToMasterPx,
    isMasterPxVisibleUnobstructed,
    captureCanvasCropDataUrl,
    getViewportTransform,
    setGcpOverlays,
    setCurateInteractionLock,
    isPinsVisible: () => pinsVisible,
    markDeepLinkApplied(v = true) {
      deepLinkApplied = Boolean(v);
    },
    whenReady(cb) {
      if (signal.aborted) return;
      if (isOpen) cb();
      else onOpenReadyCallbacks.push(cb);
    },
    setPinsVisible(visible) {
      pinsVisible = Boolean(visible);
      containerEl.parentElement?.classList.toggle("pins-hidden", !pinsVisible);
    },
    resize() {
      if (!isOpen || !osd.viewport) return;
      const w = containerEl.clientWidth;
      const h = containerEl.clientHeight;
      if (w > 0 && h > 0) {
        applySuppressedImmediateViewportOp(
          () => {
            resizeViewportPreservingPhysicalScale(
              osd.viewport,
              (nx, ny) => new OSD.Point(nx, ny),
              w,
              h,
              () => osd.forceRedraw?.()
            );
          },
          { redraw: false, preserveActiveFlight: true }
        );
      }
    },
    showFullDrawing() {
      if (!isOpen || !osd.viewport) return;
      beginProgrammaticFlightTicks();
      osd.viewport.goHome();
    },
    showVignetteGallery() {
      if (!isOpen || !osd.viewport) return;
      const { hasLowerBand } = getVignettePresentation(eraManifest);
      if (hasLowerBand) {
        beginProgrammaticFlightTicks();
        const [vy0, vy1] = eraManifest.vignetteBandY;
        const padY = 85;
        const bandRect = new OSD.Rect(
          80 / IMG_W,
          (vy0 - padY) / IMG_W,
          (IMG_W - 160) / IMG_W,
          (vy1 - vy0 + padY * 2) / IMG_W
        );
        osd.viewport.fitBounds(bandRect, false);
        return;
      }
      const validRects = (eraManifest.vignettes || [])
        .map((v) => v?.cropRect)
        .filter((r) => Array.isArray(r) && r.length >= 4 && r[2] > 0 && r[3] > 0);
      if (validRects.length > 0) {
        beginProgrammaticFlightTicks();
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const [vx, vy, vw, vh] of validRects) {
          minX = Math.min(minX, vx);
          minY = Math.min(minY, vy);
          maxX = Math.max(maxX, vx + vw);
          maxY = Math.max(maxY, vy + vh);
        }
        const pad = Math.round(Math.min(IMG_W, IMG_H) * 0.025);
        const rx = Math.max(0, minX - pad);
        const ry = Math.max(0, minY - pad);
        const rw = Math.min(IMG_W - rx, maxX - minX + pad * 2);
        const rh = Math.min(IMG_H - ry, maxY - minY + pad * 2);
        osd.viewport.fitBounds(new OSD.Rect(rx / IMG_W, ry / IMG_W, rw / IMG_W, rh / IMG_W), false);
      }
    },
    destroy() {
      isOpen = false;
      tickGateMode = "suppressed_immediate";
      movedInCycle = false;
      lastViewportSnapshot = null;
      onOpenReadyCallbacks.length = 0;
      destroyGcpMouseTrackers();
      listenerAbort.abort();
      osd.destroy();
    },
  };
}
