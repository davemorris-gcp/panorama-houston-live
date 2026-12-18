/**
 * Pure Finite State Machine for Three-Mode Camera & Sheet Coupling (`1891` | `sanborn` | `split`).
 *
 * Three-Driver Anti-Echo & Precondition Contract (`DF-5`, `SIMP-3`, `ANL-1`, `UT-6`):
 * 1. Three Active Gesture Drivers (`idle | osd | sanborn | map | programmatic | disabled`):
 *    OpenSeadragon spring animations fire asynchronous `animation` ticks every ~16 ms on BOTH the
 *    left 1891 lithograph viewer (`osd`) and the right Sanborn Fire Insurance Atlas viewer
 *    (`sanborn`). Forwarding `sanborn -> osd.panAndZoomToPx()` schedules async 1891 OSD ticks;
 *    without dedicated `state === "sanborn"` ownership and inertia hold (`inertiaHoldMs`), those
 *    ticks would echo back into `sanbornPort` and fight the user's drag or trigger cross-sheet
 *    reloads. Likewise, `state === "map"` guards MapLibre's `DragPanHandler` in `view=split`.
 * 2. Canonical Three-Mode View State (`viewMode` in `singleModeTag | "sanborn" | "split"`):
 *    `isSanbornActive()` is true exclusively when `viewMode === "sanborn"` and `sanbornPort` is
 *    mounted; `isSkylineActive()` is true exclusively when `viewMode === "split"` and `skylinePort`
 *    is mounted. Switching back to single-pane `1891` strips `view=`, `syr=`, `srot=`, `b=`, and
 *    `p=` from the URL hash without driving hidden right-pane viewers.
 * 3. Touch/Pen/Window Release Safety & Monotonic Flight Tokens:
 *    `releasePointer()` clears held drivers across `pointerup`, `pointercancel`, `blur`, and
 *    `lostpointercapture`, while monotonic `flightToken` cancels stale flight callbacks cleanly.
 * 4. Zero-DOM Guarantee: Uses injected `{ now, setTimer, clearTimer }` clock and narrow ports with
 *    zero references to `window`, `document`, `localStorage`, `OpenSeadragon`, or `maplibregl`.
 */

import { normalizeSanbornYear } from "../math/sanbornIndex.js";

export const DEFAULT_BASE_MAP_ZOOM = 15.65;
export const DEFAULT_BASE_OSD_ZOOM = 2.9;

const DEFAULT_CLOCK = {
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (id) => clearTimeout(id),
};

export function extractHashFromChangeEvent(ev, fallbackReadHash) {
  if (typeof ev?.newURL === "string" && ev.newURL.length > 0) {
    const idx = ev.newURL.indexOf("#");
    return idx >= 0 ? ev.newURL.slice(idx) : "";
  }
  return typeof fallbackReadHash === "function" ? fallbackReadHash() : "";
}

export function parseDeepLinkHash(hashString) {
  if (!hashString || typeof hashString !== "string") return null;
  const raw = hashString.startsWith("#") ? hashString.slice(1) : hashString;
  if (!raw.trim()) return null;
  const params = new URLSearchParams(raw);
  const out = {};
  if (params.has("era")) out.era = params.get("era");
  const viewParam = params.get("view");
  if (viewParam === "split" || viewParam === "sanborn") {
    out.view = viewParam;
  }
  if (params.has("syr")) {
    const syr = normalizeSanbornYear(params.get("syr"));
    if (syr !== null) out.syr = syr;
  }
  if (params.has("srot")) {
    const srotRaw = params.get("srot");
    out.srot = srotRaw === "1" || srotRaw === "true";
  }
  if (params.has("bld") && params.get("bld")) out.bld = params.get("bld");
  if (params.has("spot") && params.get("spot")) out.spot = params.get("spot");
  if (params.has("corridor") && params.get("corridor")) out.corridor = params.get("corridor");
  if (params.has("vignette") && params.get("vignette")) out.vignette = params.get("vignette");
  if (params.has("calib")) out.calib = params.get("calib") === "1" || params.get("calib") === "true";

  for (const [key, prop] of [
    ["lat", "lat"],
    ["lng", "lng"],
    ["z", "zoom"],
    ["b", "bearing"],
    ["p", "pitch"],
  ]) {
    if (params.has(key)) {
      const val = Number(params.get(key));
      if (Number.isFinite(val)) out[prop] = val;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function formatDeepLinkHash({
  era = "1891",
  view = null,
  syr = null,
  srot = false,
  allowedSanbornYears = null,
  bld = null,
  lat,
  lng,
  zoom,
  bearing,
  pitch,
  spot,
  corridor,
  vignette,
  calib,
}) {
  const parts = [`era=${encodeURIComponent(era)}`];
  if (view === "sanborn") {
    parts.push("view=sanborn");
    const normSyr = normalizeSanbornYear(syr, allowedSanbornYears);
    if (normSyr !== null) {
      parts.push(`syr=${normSyr}`);
    }
    if (srot) {
      parts.push("srot=1");
    }
  } else if (view === "split") {
    parts.push("view=split");
  }
  if (Number.isFinite(lat)) parts.push(`lat=${lat.toFixed(5)}`);
  if (Number.isFinite(lng)) parts.push(`lng=${lng.toFixed(5)}`);
  if (Number.isFinite(zoom)) parts.push(`z=${zoom.toFixed(2)}`);
  if (view === "split" || view === null) {
    if (Number.isFinite(bearing)) parts.push(`b=${Math.round(((bearing % 360) + 360) % 360)}`);
    if (Number.isFinite(pitch)) parts.push(`p=${Math.round(pitch)}`);
  }
  if (bld) parts.push(`bld=${encodeURIComponent(bld)}`);
  if (spot) parts.push(`spot=${encodeURIComponent(spot)}`);
  if (corridor) parts.push(`corridor=${encodeURIComponent(corridor)}`);
  if (vignette) parts.push(`vignette=${encodeURIComponent(vignette)}`);
  if (calib) parts.push("calib=1");
  return `#${parts.join("&")}`;
}

export function createCameraSyncController({
  eraId = "1891",
  osdPort,
  skylinePort = null,
  sanbornPort = null,
  hashPort,
  getTransform,
  neatline = [120, 135, 12820, 5970],
  baseMapZoom = DEFAULT_BASE_MAP_ZOOM,
  baseOsdZoom = DEFAULT_BASE_OSD_ZOOM,
  defaultBearing = 175,
  defaultPitch = 53,
  initialViewMode,
  initialSanbornYear = null,
  initialSanbornMatchAngle = false,
  sanbornEditionYears = null,
  minMapZoom = 13.6,
  maxMapZoom = 21.5,
  minOsdZoom = 0.8,
  maxOsdZoom = 190.0,
  inertiaHoldMs = 420,
  hashThrottleMs = 250,
  clock = DEFAULT_CLOCK,
}) {
  const clamp = (val, lo, hi) => Math.max(lo, Math.min(hi, val));
  const mapZoomToOsdZoom = (z) =>
    clamp(baseOsdZoom * Math.pow(2, z - baseMapZoom), minOsdZoom, maxOsdZoom);
  const osdZoomToMapZoom = (oz) =>
    clamp(baseMapZoom + Math.log2(Math.max(0.35, oz / baseOsdZoom)), minMapZoom, maxMapZoom);

  const singleModeTag = eraId || "single";
  const hasEagerDirectSkyline =
    skylinePort &&
    (typeof skylinePort.isMounted !== "function" || Boolean(skylinePort.isMounted()));

  const effSanbornEditionYears =
    Array.isArray(sanbornEditionYears) && sanbornEditionYears.length > 0
      ? sanbornEditionYears
      : null;
  let currentSkylinePort = skylinePort;
  let currentSanbornPort = sanbornPort;
  let sanbornYear = normalizeSanbornYear(initialSanbornYear, effSanbornEditionYears);
  let sanbornMatchAngle = Boolean(initialSanbornMatchAngle);

  let viewMode =
    initialViewMode === "split" || initialViewMode === "sanborn"
      ? initialViewMode
      : initialViewMode !== undefined
        ? singleModeTag
        : hasEagerDirectSkyline
          ? "split"
          : singleModeTag;

  let state = "idle"; // "idle" | "osd" | "sanborn" | "map" | "programmatic" | "disabled"
  let syncEnabled = true;
  let pointerHeldDriver = null; // "osd" | "sanborn" | "map" | null
  let releaseTimerId = null;
  let flightTimerId = null;
  let hashTimerId = null;
  let flightToken = 0;
  let activeFlight = null;
  let reentrantGuard = false;
  let lastHashWriteTime = -Infinity;
  let lastWrittenHash = "";
  let expectedLocationHash =
    typeof hashPort?.readHash === "function" ? normalizeHashString(hashPort.readHash()) : "";
  let activeSelection = {
    bld: null,
    spot: null,
    special: null,
    blockId: null,
    corridor: null,
    vignette: null,
    calib: false,
  };
  let activeSelectionPx = null;
  let activeSelectionLngLat = null;
  let selectionPannedAway = false;
  let initialDeepLinkLocked = false;
  let pendingOsdHydration = null;
  let layoutShiftSanbornOffset = null;
  let layoutShiftSkylineOffset = null;

  const [nx0, ny0, nx1, ny1] = neatline;

  function clearLayoutShiftOffsets() {
    layoutShiftSanbornOffset = null;
    layoutShiftSkylineOffset = null;
  }

  // Opening/closing floating drawers (#context-card, #curate-drawer) or dragging #split-divider
  // shifts each pane's unobstructed focal center (fx, fy) while keeping rendered map pixels
  // stationary on screen. Capture the resulting panorama-px delta between osdPort.getCenterPx()
  // and the active right-pane focal center so subsequent user drags translate smoothly (C^0
  // continuity) instead of snapping to close the overlay-induced focal offset.
  function noteOverlayLayoutShift() {
    if (isSanbornActive()) {
      currentSanbornPort.noteOverlayLayoutShift?.();
    }
    const osdPt = osdPort?.isReady?.() ? osdPort.getCenterPx?.() : null;
    if (!Array.isArray(osdPt) || osdPt.length < 2) {
      clearLayoutShiftOffsets();
      return;
    }
    if (isSanbornActive()) {
      const sbPt = currentSanbornPort.getCenterPanoramaPx?.();
      layoutShiftSanbornOffset =
        Array.isArray(sbPt) && sbPt.length >= 2
          ? [sbPt[0] - osdPt[0], sbPt[1] - osdPt[1]]
          : null;
    } else {
      layoutShiftSanbornOffset = null;
    }
    if (isSkylineActive()) {
      const cam = currentSkylinePort.getCamera?.();
      const xform = getTransform?.();
      const skyPt =
        cam && xform && Number.isFinite(cam.lng) && Number.isFinite(cam.lat)
          ? xform.lngLatToImagePx(cam.lng, cam.lat)
          : null;
      layoutShiftSkylineOffset =
        Array.isArray(skyPt) && skyPt.length >= 2
          ? [skyPt[0] - osdPt[0], skyPt[1] - osdPt[1]]
          : null;
    } else {
      layoutShiftSkylineOffset = null;
    }
  }

  function isSkylineActive() {
    if (viewMode !== "split") return false;
    if (!currentSkylinePort) return false;
    if (typeof currentSkylinePort.isMounted === "function") {
      return Boolean(currentSkylinePort.isMounted());
    }
    return true;
  }

  function isSanbornActive() {
    if (viewMode !== "sanborn") return false;
    if (!currentSanbornPort) return false;
    if (typeof currentSanbornPort.isMounted === "function") {
      return Boolean(currentSanbornPort.isMounted());
    }
    return true;
  }

  function clearReleaseTimer() {
    if (releaseTimerId !== null) {
      clock.clearTimer(releaseTimerId);
      releaseTimerId = null;
    }
  }

  function clearFlightTimer() {
    if (flightTimerId !== null) {
      clock.clearTimer(flightTimerId);
      flightTimerId = null;
    }
  }

  function clearHashTimer() {
    if (hashTimerId !== null) {
      clock.clearTimer(hashTimerId);
      hashTimerId = null;
    }
  }

  function normalizeHashString(raw) {
    if (!raw) return "";
    return raw.startsWith("#") ? raw : `#${raw}`;
  }

  function clampToNeatline(px, py) {
    return [
      Math.max(nx0, Math.min(nx1, px)),
      Math.max(ny0, Math.min(ny1, py)),
    ];
  }

  function isInsideNeatline(px, py) {
    return px >= nx0 && px <= nx1 && py >= ny0 && py <= ny1;
  }

  function deriveCameraForHash() {
    if (isSkylineActive()) {
      const cam = currentSkylinePort.getCamera?.();
      if (cam && Number.isFinite(cam.lat) && Number.isFinite(cam.lng)) {
        return cam;
      }
    }
    if (osdPort?.isReady?.()) {
      const vpCenter = osdPort.getCenterPx?.();
      const xform = getTransform?.();
      if (Array.isArray(vpCenter) && vpCenter[1] <= ny1 + 40 && xform) {
        const [cpx, cpy] = clampToNeatline(vpCenter[0], vpCenter[1]);
        const [lng, lat] = xform.imagePxToLngLat(cpx, cpy);
        const oz = osdPort.getZoom?.() ?? baseOsdZoom;
        return {
          lat,
          lng,
          zoom: osdZoomToMapZoom(oz),
          bearing: viewMode === "split" ? defaultBearing : undefined,
          pitch: viewMode === "split" ? defaultPitch : undefined,
        };
      }
    }
    if (
      activeSelection.bld ||
      activeSelection.spot ||
      activeSelection.corridor ||
      activeSelection.vignette ||
      activeSelection.calib ||
      viewMode === "split" ||
      viewMode === "sanborn"
    ) {
      return {};
    }
    return null;
  }

  function isLazyToggleableSkyline() {
    return !currentSkylinePort || typeof currentSkylinePort.isMounted === "function";
  }

  function scheduleHashUpdate(immediate = false) {
    if (!hashPort || typeof hashPort.writeHash !== "function") return;

    const flush = () => {
      hashTimerId = null;
      lastHashWriteTime = clock.now();
      const cam = deriveCameraForHash();
      if (!cam) return;
      const hashView =
        viewMode === "sanborn"
          ? "sanborn"
          : viewMode === "split" && isLazyToggleableSkyline()
            ? "split"
            : null;
      const liveSyr =
        viewMode === "sanborn"
          ? typeof currentSanbornPort?.getPreferredYear === "function"
            ? currentSanbornPort.getPreferredYear()
            : sanbornYear
          : null;
      const liveSrot =
        viewMode === "sanborn"
          ? Boolean(currentSanbornPort?.isMatchedAngle?.() ?? sanbornMatchAngle)
          : false;
      const hash = formatDeepLinkHash({
        era: eraId,
        view: hashView,
        syr: liveSyr,
        srot: liveSrot,
        allowedSanbornYears: effSanbornEditionYears,
        bld: activeSelection.bld,
        lat: cam.lat,
        lng: cam.lng,
        zoom: cam.zoom,
        bearing: hashView === "split" ? cam.bearing : undefined,
        pitch: hashView === "split" ? cam.pitch : undefined,
        spot: activeSelection.spot,
        corridor: activeSelection.corridor,
        vignette: activeSelection.vignette,
        calib: activeSelection.calib,
      });
      lastWrittenHash = hash;
      expectedLocationHash = hash;
      hashPort.writeHash(hash);
    };

    const elapsed = clock.now() - lastHashWriteTime;
    // Guard non-immediate flushes (`!immediate`) when `location.hash` was already mutated
    // synchronously by an external navigation or Browser Back/Forward before the browser's
    // queued `hashchange` macrotask invokes `hydrateFromDeepLink()` -> `clearHashTimer()`.
    if (
      !immediate &&
      typeof hashPort.readHash === "function" &&
      normalizeHashString(hashPort.readHash()) !== expectedLocationHash
    ) {
      return;
    }
    if (immediate || elapsed >= hashThrottleMs) {
      clearHashTimer();
      flush();
    } else if (hashTimerId === null) {
      const scheduledAtHash =
        typeof hashPort.readHash === "function"
          ? normalizeHashString(hashPort.readHash())
          : lastWrittenHash;
      hashTimerId = clock.setTimer(() => {
        if (
          typeof hashPort.readHash === "function" &&
          normalizeHashString(hashPort.readHash()) !== scheduledAtHash
        ) {
          hashTimerId = null;
          return;
        }
        flush();
      }, hashThrottleMs - elapsed);
    }
  }

  function beginUserGesture(driver, holdMs = inertiaHoldMs) {
    flightToken += 1;
    activeFlight = null;
    clearFlightTimer();
    clearReleaseTimer();
    initialDeepLinkLocked = false;
    pendingOsdHydration = null;
    if (!syncEnabled) {
      state = "disabled";
      return;
    }
    state = driver;
    if (!pointerHeldDriver) {
      releaseTimerId = clock.setTimer(() => {
        releaseTimerId = null;
        if (!pointerHeldDriver && state === driver) {
          state = syncEnabled ? "idle" : "disabled";
        }
      }, holdMs);
    }
  }

  function onPointerDown(driver) {
    pointerHeldDriver = driver;
    beginUserGesture(driver, 600);
  }

  function onWheel(driver) {
    beginUserGesture(driver, 450);
  }

  function releasePointer() {
    if (!pointerHeldDriver) return;
    const lastDriver = pointerHeldDriver;
    pointerHeldDriver = null;
    clearReleaseTimer();
    if (!syncEnabled) {
      state = "disabled";
      return;
    }
    state = lastDriver;
    releaseTimerId = clock.setTimer(() => {
      releaseTimerId = null;
      if (!pointerHeldDriver && state === lastDriver) {
        state = syncEnabled ? "idle" : "disabled";
      }
    }, inertiaHoldMs);
  }

  function noteUserPanAtPx(px, py) {
    if (
      activeSelectionPx &&
      Math.hypot(activeSelectionPx[0] - px, activeSelectionPx[1] - py) > 320
    ) {
      selectionPannedAway = true;
    }
  }

  function onOsdViewportTick() {
    if (reentrantGuard || !osdPort.isReady()) return;
    if (
      state === "map" ||
      state === "sanborn" ||
      state === "programmatic" ||
      initialDeepLinkLocked
    ) {
      return;
    }

    const vpCenter = osdPort.getCenterPx();
    if (!vpCenter) return;
    const rawPx = vpCenter[0];
    const rawPy = vpCenter[1];

    if (rawPx < nx0 - 800 || rawPx > nx1 + 800 || rawPy < ny0 - 400) return;
    const [clampedPx, clampedPy] = clampToNeatline(rawPx, rawPy);
    if (rawPy > ny1 + 40) {
      return;
    }
    if (pointerHeldDriver === "osd" || state === "osd") {
      noteUserPanAtPx(clampedPx, clampedPy);
    }

    if (syncEnabled && isSanbornActive()) {
      const [sbTargetPx, sbTargetPy] = layoutShiftSanbornOffset
        ? clampToNeatline(
            clampedPx + layoutShiftSanbornOffset[0],
            clampedPy + layoutShiftSanbornOffset[1]
          )
        : [clampedPx, clampedPy];
      reentrantGuard = true;
      try {
        currentSanbornPort.syncFromPanoramaPx?.(sbTargetPx, sbTargetPy, {
          fromDrag: pointerHeldDriver === "osd" || state === "osd",
        });
      } finally {
        reentrantGuard = false;
      }
    } else if (syncEnabled && isSkylineActive()) {
      const xform = getTransform();
      if (xform) {
        const [skyTargetPx, skyTargetPy] = layoutShiftSkylineOffset
          ? clampToNeatline(
              clampedPx + layoutShiftSkylineOffset[0],
              clampedPy + layoutShiftSkylineOffset[1]
            )
          : [clampedPx, clampedPy];
        const [lng, lat] = xform.imagePxToLngLat(skyTargetPx, skyTargetPy);
        const osdZoom = osdPort.getZoom();
        const targetMapZoom = osdZoomToMapZoom(osdZoom);
        reentrantGuard = true;
        try {
          currentSkylinePort.jumpTo({ center: [lng, lat], zoom: targetMapZoom });
        } finally {
          reentrantGuard = false;
        }
      }
    }
    scheduleHashUpdate();
  }

  function onSanbornViewportTick() {
    if (!isSanbornActive()) return;
    if (!syncEnabled || reentrantGuard || !osdPort.isReady()) {
      if (state !== "programmatic") scheduleHashUpdate();
      return;
    }
    if (state !== "sanborn" || initialDeepLinkLocked) {
      if (state !== "programmatic" && !initialDeepLinkLocked) scheduleHashUpdate();
      return;
    }

    if (!pointerHeldDriver) {
      beginUserGesture("sanborn", inertiaHoldMs);
    }

    const panoPt = currentSanbornPort.getCenterPanoramaPx?.();
    if (!Array.isArray(panoPt) || panoPt.length < 2) {
      scheduleHashUpdate();
      return;
    }
    const [px, py] = panoPt;
    if (!Number.isFinite(px) || !Number.isFinite(py) || !isInsideNeatline(px, py)) {
      scheduleHashUpdate();
      return;
    }
    const [osdTargetPx, osdTargetPy] = layoutShiftSanbornOffset
      ? clampToNeatline(
          px - layoutShiftSanbornOffset[0],
          py - layoutShiftSanbornOffset[1]
        )
      : [px, py];
    noteUserPanAtPx(osdTargetPx, osdTargetPy);

    reentrantGuard = true;
    try {
      osdPort.panAndZoomToPx(osdTargetPx, osdTargetPy, null, true);
    } finally {
      reentrantGuard = false;
    }
    scheduleHashUpdate();
  }

  function onSkylineMove() {
    if (!isSkylineActive()) return;
    if (!syncEnabled || reentrantGuard || !osdPort.isReady()) {
      if (state !== "programmatic") scheduleHashUpdate();
      return;
    }
    if (state === "osd" || state === "sanborn" || state === "programmatic") return;

    if (state === "idle") {
      beginUserGesture("map", inertiaHoldMs);
    } else if (state === "map" && !pointerHeldDriver) {
      beginUserGesture("map", inertiaHoldMs);
    }

    const cam = currentSkylinePort.getCamera();
    if (!cam) return;
    const xform = getTransform();
    if (!xform) return;
    const [px, py] = xform.lngLatToImagePx(cam.lng, cam.lat);
    if (!isInsideNeatline(px, py)) {
      scheduleHashUpdate();
      return;
    }
    const [osdTargetPx, osdTargetPy] = layoutShiftSkylineOffset
      ? clampToNeatline(
          px - layoutShiftSkylineOffset[0],
          py - layoutShiftSkylineOffset[1]
        )
      : [px, py];
    noteUserPanAtPx(osdTargetPx, osdTargetPy);

    const targetOsdZoom = mapZoomToOsdZoom(cam.zoom);

    reentrantGuard = true;
    try {
      osdPort.panAndZoomToPx(osdTargetPx, osdTargetPy, targetOsdZoom, true);
    } finally {
      reentrantGuard = false;
    }
    scheduleHashUpdate();
  }

  function flyToTarget({
    px,
    py,
    lngLat,
    osdZoom = null,
    mapZoom = null,
    bearing,
    pitch,
    durationMs = 650,
    bldId = null,
    spotId = null,
    specialId = null,
    blockId = null,
    isSpotSelection = false,
    corridorId = null,
    vignetteId = null,
    skipOsdPan = false,
    skipSanbornFocus = false,
  }) {
    flightToken += 1;
    const myToken = flightToken;
    clearReleaseTimer();
    clearFlightTimer();
    pointerHeldDriver = null;
    initialDeepLinkLocked = false;
    pendingOsdHydration = null;
    clearLayoutShiftOffsets();
    state = "programmatic";
    activeSelection = {
      ...activeSelection,
      bld: bldId,
      spot: spotId,
      special: specialId ?? null,
      blockId: blockId ?? null,
      corridor: corridorId,
      vignette: vignetteId,
    };

    const xform = getTransform();
    let targetPx = px;
    let targetPy = py;
    let targetLngLat = lngLat;
    if ((!Number.isFinite(targetPx) || !Number.isFinite(targetPy)) && targetLngLat && xform) {
      const [rawPx, rawPy] = xform.lngLatToImagePx(targetLngLat[0], targetLngLat[1]);
      if (isInsideNeatline(rawPx, rawPy)) {
        targetPx = rawPx;
        targetPy = rawPy;
      }
    }
    if (!targetLngLat && Number.isFinite(targetPx) && Number.isFinite(targetPy) && xform) {
      const [cx, cy] = clampToNeatline(targetPx, targetPy);
      targetLngLat = xform.imagePxToLngLat(cx, cy);
    }
    activeSelectionPx =
      Number.isFinite(targetPx) && Number.isFinite(targetPy) ? [targetPx, targetPy] : null;
    activeSelectionLngLat =
      Array.isArray(targetLngLat) &&
      Number.isFinite(targetLngLat[0]) &&
      Number.isFinite(targetLngLat[1])
        ? [targetLngLat[0], targetLngLat[1]]
        : null;
    selectionPannedAway = false;

    const osdTargetInBounds =
      Number.isFinite(targetPx) && Number.isFinite(targetPy) && isInsideNeatline(targetPx, targetPy);
    const willPanOsd = !skipOsdPan && osdTargetInBounds && osdPort.isReady();
    const willFlyMap = Boolean(targetLngLat && isSkylineActive());
    const willFlySanborn = Boolean(
      !skipSanbornFocus &&
        isSanbornActive() &&
        typeof currentSanbornPort.focusPanoramaTarget === "function" &&
        (bldId || spotId || specialId || blockId || osdTargetInBounds)
    );
    let mapDone = !willFlyMap;
    let osdDone = !willPanOsd;
    let sanbornDone = !willFlySanborn;
    const preservePartialOffset = Boolean(skipOsdPan || skipSanbornFocus);

    const finalizeFlight = () => {
      activeFlight = null;
      clearFlightTimer();
      state = syncEnabled ? "idle" : "disabled";
      if (preservePartialOffset) {
        noteOverlayLayoutShift();
      }
      scheduleHashUpdate(true);
    };

    const maybeComplete = () => {
      if (flightToken !== myToken) return;
      if (mapDone && osdDone && sanbornDone) {
        finalizeFlight();
      }
    };

    flightTimerId = clock.setTimer(() => {
      if (flightToken !== myToken) return;
      if (!osdDone && handle.osdTarget && osdPort.isReady()) {
        const [tPx, tPy, tZoom] = handle.osdTarget;
        reentrantGuard = true;
        try {
          osdPort.panAndZoomToPx(tPx, tPy, tZoom, true);
        } finally {
          reentrantGuard = false;
        }
        osdDone = true;
      }
      finalizeFlight();
    }, durationMs + 350);

    const handle = {
      token: myToken,
      osdTarget: willPanOsd ? [targetPx, targetPy, osdZoom] : null,
      notifyMapMoveEnd() {
        mapDone = true;
        maybeComplete();
      },
      notifyOsdAnimationFinish() {
        osdDone = true;
        maybeComplete();
      },
      notifySanbornAnimationFinish() {
        sanbornDone = true;
        maybeComplete();
      },
    };
    activeFlight = handle;

    reentrantGuard = true;
    try {
      if (willPanOsd) {
        osdPort.panAndZoomToPx(targetPx, targetPy, osdZoom, false);
      }
      if (willFlySanborn) {
        currentSanbornPort.focusPanoramaTarget({
          bldId,
          spotId,
          specialId,
          blockId,
          isSpotSelection,
          px: targetPx,
          py: targetPy,
          immediate: false,
        });
      }
      if (willFlyMap) {
        const flyOpts = {
          center: targetLngLat,
          duration: durationMs,
        };
        if (Number.isFinite(mapZoom)) flyOpts.zoom = mapZoom;
        if (Number.isFinite(bearing)) flyOpts.bearing = bearing;
        if (Number.isFinite(pitch)) flyOpts.pitch = pitch;
        currentSkylinePort.flyTo(flyOpts);
      }
    } finally {
      reentrantGuard = false;
    }

    maybeComplete();
    return handle;
  }

  function syncRightPaneToLiveOsd() {
    if (!osdPort?.isReady?.()) return false;
    const vpCenter = osdPort.getCenterPx?.();
    if (!Array.isArray(vpCenter) || vpCenter.length < 2) return false;
    const [cpx, cpy] = clampToNeatline(vpCenter[0], vpCenter[1]);
    if (isSanbornActive()) {
      reentrantGuard = true;
      try {
        const hasEntitySelection = Boolean(
          activeSelection.bld || activeSelection.spot || activeSelection.special
        );
        const hasActiveSpotPx =
          Array.isArray(activeSelectionPx) &&
          activeSelectionPx.length >= 2 &&
          Number.isFinite(activeSelectionPx[0]) &&
          Number.isFinite(activeSelectionPx[1]);
        const useActiveSpot =
          !selectionPannedAway &&
          (hasEntitySelection ||
            (!activeSelection.corridor &&
              !activeSelection.vignette &&
              (Boolean(activeSelection.blockId) || hasActiveSpotPx)));
        if (useActiveSpot) {
          const clampedSel = hasActiveSpotPx
            ? clampToNeatline(activeSelectionPx[0], activeSelectionPx[1])
            : null;
          currentSanbornPort?.focusPanoramaTarget?.({
            bldId: activeSelection.bld,
            spotId: activeSelection.spot,
            specialId: activeSelection.special,
            blockId: activeSelection.blockId || null,
            isSpotSelection: Boolean(!hasEntitySelection),
            px: clampedSel ? clampedSel[0] : null,
            py: clampedSel ? clampedSel[1] : null,
            immediate: true,
          });
          if (clampedSel) {
            layoutShiftSanbornOffset = [clampedSel[0] - cpx, clampedSel[1] - cpy];
          }
        } else {
          currentSanbornPort?.focusPanoramaTarget?.({ px: cpx, py: cpy, immediate: true });
        }
      } finally {
        reentrantGuard = false;
      }
      return true;
    }
    if (isSkylineActive()) {
      const xform = getTransform?.();
      if (vpCenter[1] <= ny1 + 40 && xform) {
        const [lng, lat] = xform.imagePxToLngLat(cpx, cpy);
        reentrantGuard = true;
        try {
          currentSkylinePort.jumpTo({
            center: [lng, lat],
            zoom: osdZoomToMapZoom(osdPort.getZoom()),
          });
        } finally {
          reentrantGuard = false;
        }
        return true;
      }
    }
    return false;
  }

  function applyPendingDeepLinkToOsd(
    parsedHash,
    { fallbackPx = null, fallbackOsdZoom = null, targetCenter = null, syncModeOnly = false } = {}
  ) {
    if (!parsedHash || !osdPort.isReady()) {
      initialDeepLinkLocked = false;
      return false;
    }
    clearLayoutShiftOffsets();
    const storedHints =
      pendingOsdHydration && pendingOsdHydration.parsedHash === parsedHash
        ? pendingOsdHydration
        : null;
    const effSyncModeOnly = Boolean(syncModeOnly || storedHints?.syncModeOnly);
    const effPx = fallbackPx ?? storedHints?.fallbackPx ?? null;
    const effOsdZoom = fallbackOsdZoom ?? storedHints?.fallbackOsdZoom ?? null;
    const effCenter = targetCenter ?? storedHints?.targetCenter ?? null;
    pendingOsdHydration = null;

    if (effSyncModeOnly) {
      initialDeepLinkLocked = false;
      return syncRightPaneToLiveOsd();
    }

    const xform = getTransform();
    const hasExplicitCenter = Number.isFinite(parsedHash.lat) && Number.isFinite(parsedHash.lng);
    let targetPx = null;
    if (Array.isArray(effPx) && effPx.length === 2 && (parsedHash.bld || parsedHash.spot)) {
      targetPx = clampToNeatline(effPx[0], effPx[1]);
    } else if (hasExplicitCenter && xform) {
      targetPx = clampToNeatline(...xform.lngLatToImagePx(parsedHash.lng, parsedHash.lat));
    } else if (Array.isArray(effPx) && effPx.length === 2) {
      targetPx = clampToNeatline(effPx[0], effPx[1]);
    } else if (Array.isArray(effCenter) && xform) {
      targetPx = clampToNeatline(...xform.lngLatToImagePx(effCenter[0], effCenter[1]));
    }

    if (targetPx) {
      const z = Number.isFinite(parsedHash.zoom) ? parsedHash.zoom : null;
      const targetOsdZoom =
        z !== null ? mapZoomToOsdZoom(z) : effOsdZoom || mapZoomToOsdZoom(16.2);
      reentrantGuard = true;
      try {
        osdPort.panAndZoomToPx(targetPx[0], targetPx[1], targetOsdZoom, true);
        if (isSanbornActive()) {
          currentSanbornPort.focusPanoramaTarget?.({
            bldId: activeSelection.bld,
            spotId: activeSelection.spot,
            px: targetPx[0],
            py: targetPx[1],
            immediate: true,
          });
        }
      } finally {
        reentrantGuard = false;
      }
      initialDeepLinkLocked = false;
      return true;
    }
    initialDeepLinkLocked = false;
    return false;
  }

  function flushPendingDeepLinkToOsd() {
    if (!pendingOsdHydration || !osdPort.isReady()) return false;
    const { parsedHash: savedHash, ...hints } = pendingOsdHydration;
    pendingOsdHydration = null;
    return applyPendingDeepLinkToOsd(savedHash, hints);
  }

  function hydrateFromDeepLink(
    parsedHash,
    { resolveBuilding, resolveSpot, resolveCorridor, resolveVignette } = {}
  ) {
    if (!parsedHash) return false;
    clearHashTimer();
    flightToken += 1;
    activeFlight = null;
    clearFlightTimer();
    clearReleaseTimer();
    pointerHeldDriver = null;
    clearLayoutShiftOffsets();
    lastWrittenHash = "";
    expectedLocationHash =
      typeof hashPort?.readHash === "function" ? normalizeHashString(hashPort.readHash()) : "";
    state = syncEnabled ? "idle" : "disabled";
    initialDeepLinkLocked = true;
    activeSelection = {
      bld: null,
      spot: null,
      special: null,
      blockId: null,
      corridor: null,
      vignette: null,
      calib: Boolean(parsedHash.calib),
    };
    activeSelectionLngLat = null;
    sanbornYear = normalizeSanbornYear(parsedHash.syr, effSanbornEditionYears);
    sanbornMatchAngle = Boolean(parsedHash.srot);

    if (parsedHash.view === "sanborn") {
      viewMode = "sanborn";
    } else if (parsedHash.view === "split") {
      viewMode = "split";
    } else if (isLazyToggleableSkyline()) {
      viewMode = singleModeTag;
    }

    let fallbackCenter = null;
    let fallbackZoom = 16.4;
    let fallbackBearing = undefined;
    let fallbackPitch = undefined;
    let fallbackPx = null;
    let fallbackOsdZoom = null;

    if (parsedHash.vignette && typeof resolveVignette === "function") {
      const vig = resolveVignette(parsedHash.vignette, false);
      if (vig) {
        activeSelection.vignette = vig.id;
        activeSelection.bld = vig.linkedBldId || parsedHash.bld || null;
        fallbackCenter = vig.resolvedLngLat || vig.lngLat;
        fallbackZoom = 16.65;
        fallbackPx = vig.resolvedPx || null;
        fallbackOsdZoom = 5.8;
      }
    } else if (parsedHash.bld && typeof resolveBuilding === "function") {
      const bld = resolveBuilding(parsedHash.bld, false);
      if (bld) {
        activeSelection.bld = bld.id;
        activeSelection.spot = bld.spotId || null;
        fallbackCenter = bld.lngLat;
        fallbackZoom = 16.85;
        fallbackPx = bld.px;
        fallbackOsdZoom = 6.2;
      }
    } else if (parsedHash.spot && typeof resolveSpot === "function") {
      const spot = resolveSpot(parsedHash.spot, false);
      if (spot) {
        activeSelection.bld = spot.linkedBldId || null;
        activeSelection.spot = spot.id;
        fallbackCenter = spot.lngLat;
        fallbackZoom = 16.6;
        fallbackPx = spot.px;
        fallbackOsdZoom = spot.linkedBldId ? 6.0 : 5.8;
      }
    } else if (parsedHash.corridor && typeof resolveCorridor === "function") {
      const corr = resolveCorridor(parsedHash.corridor, false);
      if (corr) {
        activeSelection.corridor = corr.id;
        fallbackCenter = corr.midLngLat || null;
        fallbackZoom = 15.85;
        fallbackPx = corr.midPx || null;
        fallbackOsdZoom = 4.1;
      }
    }

    const hasExplicitCenter = Number.isFinite(parsedHash.lat) && Number.isFinite(parsedHash.lng);
    const targetCenter = hasExplicitCenter ? [parsedHash.lng, parsedHash.lat] : fallbackCenter;
    activeSelectionPx =
      (activeSelection.bld || activeSelection.spot) && Array.isArray(fallbackPx)
        ? [fallbackPx[0], fallbackPx[1]]
        : null;
    selectionPannedAway = false;

    if (isSanbornActive()) {
      currentSanbornPort.setPreferredYear?.(sanbornYear, { reload: false });
      currentSanbornPort.setMatchedAngle?.(sanbornMatchAngle);
    }

    if (targetCenter) {
      if (isSkylineActive()) {
        const camOpts = {
          center: targetCenter,
          zoom: Number.isFinite(parsedHash.zoom) ? parsedHash.zoom : fallbackZoom,
        };
        if (Number.isFinite(parsedHash.bearing)) camOpts.bearing = parsedHash.bearing;
        else if (Number.isFinite(fallbackBearing)) camOpts.bearing = fallbackBearing;
        if (Number.isFinite(parsedHash.pitch)) camOpts.pitch = parsedHash.pitch;
        else if (Number.isFinite(fallbackPitch)) camOpts.pitch = fallbackPitch;

        reentrantGuard = true;
        try {
          currentSkylinePort.jumpTo(camOpts);
        } finally {
          reentrantGuard = false;
        }
      }

      if (osdPort.isReady()) {
        pendingOsdHydration = null;
        applyPendingDeepLinkToOsd(parsedHash, { fallbackPx, fallbackOsdZoom, targetCenter });
      } else {
        pendingOsdHydration = { parsedHash, fallbackPx, fallbackOsdZoom, targetCenter };
      }
      return true;
    }

    if ((viewMode === "sanborn" || isSkylineActive()) && osdPort.isReady()) {
      syncRightPaneToLiveOsd();
    } else if ((viewMode === "sanborn" || isSkylineActive()) && !osdPort.isReady()) {
      pendingOsdHydration = { parsedHash, syncModeOnly: true };
      initialDeepLinkLocked = false;
      return false;
    }

    pendingOsdHydration = null;
    initialDeepLinkLocked = false;
    return false;
  }

  function preparePortAttachment(nextMode) {
    viewMode = nextMode;
    pointerHeldDriver = null;
    clearReleaseTimer();
    clearLayoutShiftOffsets();
    const pendingOsdTarget = activeFlight?.osdTarget || null;
    if (pendingOsdTarget) {
      activeFlight = null;
      clearFlightTimer();
    }
    if (!activeFlight) {
      state = syncEnabled ? "idle" : "disabled";
    }
    if (pendingOsdTarget && osdPort?.isReady?.()) {
      reentrantGuard = true;
      try {
        osdPort.panAndZoomToPx(pendingOsdTarget[0], pendingOsdTarget[1], pendingOsdTarget[2], true);
      } finally {
        reentrantGuard = false;
      }
    }
    return pendingOsdTarget;
  }

  function attachSkylinePort(
    nextSkylinePort,
    { syncToCurrentOsd = true, updateHash = true } = {}
  ) {
    currentSkylinePort = nextSkylinePort;
    preparePortAttachment("split");
    if (syncToCurrentOsd && isSkylineActive()) {
      if (osdPort?.isReady?.()) {
        syncRightPaneToLiveOsd();
      } else if (!pendingOsdHydration) {
        pendingOsdHydration = { parsedHash: { era: eraId, view: "split" }, syncModeOnly: true };
      }
    }
    if (updateHash) {
      scheduleHashUpdate(true);
    }
  }

  function attachSanbornPort(
    nextSanbornPort,
    { syncToCurrentOsd = true, updateHash = true, preferredYear = undefined, matchAngle = null } = {}
  ) {
    currentSanbornPort = nextSanbornPort;
    if (preferredYear !== undefined) {
      sanbornYear = normalizeSanbornYear(preferredYear, effSanbornEditionYears);
    }
    currentSanbornPort?.setPreferredYear?.(sanbornYear, { reload: false });
    if (typeof matchAngle === "boolean") {
      sanbornMatchAngle = matchAngle;
    }
    currentSanbornPort?.setMatchedAngle?.(sanbornMatchAngle);
    const snappedTarget = preparePortAttachment("sanborn");
    if (syncToCurrentOsd && isSanbornActive()) {
      const vpCenter = snappedTarget
        ? [snappedTarget[0], snappedTarget[1]]
        : osdPort?.isReady?.()
          ? osdPort.getCenterPx()
          : null;
      const hasLiveCenter = Array.isArray(vpCenter);
      const hasActiveSpotPx =
        !activeSelection.corridor &&
        !activeSelection.vignette &&
        Array.isArray(activeSelectionPx) &&
        activeSelectionPx.length >= 2 &&
        Number.isFinite(activeSelectionPx[0]) &&
        Number.isFinite(activeSelectionPx[1]);
      const keepSelFocus =
        !selectionPannedAway &&
        Boolean(
          activeSelection.bld ||
            activeSelection.spot ||
            activeSelection.special ||
            activeSelection.blockId ||
            hasActiveSpotPx
        );
      if (!hasLiveCenter && !keepSelFocus && !pendingOsdHydration) {
        pendingOsdHydration = { parsedHash: { era: eraId, view: "sanborn" }, syncModeOnly: true };
      }
      const [cpx, cpy] = hasLiveCenter
        ? clampToNeatline(vpCenter[0], vpCenter[1])
        : [Math.round(0.5 * (nx0 + nx1)), Math.round(0.5 * (ny0 + ny1))];
      const clampedSelPx =
        keepSelFocus && Array.isArray(activeSelectionPx) && activeSelectionPx.length >= 2
          ? clampToNeatline(activeSelectionPx[0], activeSelectionPx[1])
          : null;
      reentrantGuard = true;
      try {
        currentSanbornPort.focusPanoramaTarget?.({
          bldId: keepSelFocus ? activeSelection.bld : null,
          spotId: keepSelFocus ? activeSelection.spot : null,
          specialId: keepSelFocus ? activeSelection.special : null,
          blockId: keepSelFocus ? activeSelection.blockId || null : null,
          isSpotSelection: Boolean(
            keepSelFocus &&
              !activeSelection.bld &&
              !activeSelection.spot &&
              !activeSelection.special
          ),
          px: keepSelFocus ? (clampedSelPx ? clampedSelPx[0] : null) : cpx,
          py: keepSelFocus ? (clampedSelPx ? clampedSelPx[1] : null) : cpy,
          immediate: true,
        });
        if (keepSelFocus && hasLiveCenter && clampedSelPx) {
          layoutShiftSanbornOffset = [clampedSelPx[0] - cpx, clampedSelPx[1] - cpy];
        }
      } finally {
        reentrantGuard = false;
      }
    }
    if (updateHash) {
      scheduleHashUpdate(true);
    }
  }

  function setSanbornPrefs({ year, matchAngle } = {}, { updateHash = true } = {}) {
    if (year !== undefined) {
      sanbornYear = normalizeSanbornYear(year, effSanbornEditionYears);
      if (isSanbornActive()) {
        currentSanbornPort.setPreferredYear?.(sanbornYear, { reload: true });
      }
    }
    if (typeof matchAngle === "boolean") {
      sanbornMatchAngle = matchAngle;
      if (isSanbornActive()) {
        currentSanbornPort.setMatchedAngle?.(sanbornMatchAngle);
        noteOverlayLayoutShift();
      }
    }
    if (updateHash) {
      scheduleHashUpdate(true);
    }
  }

  function setViewMode(nextMode, { updateHash = true } = {}) {
    viewMode =
      nextMode === "split" || nextMode === "sanborn" ? nextMode : singleModeTag;
    if (updateHash) {
      scheduleHashUpdate(true);
    }
  }

  function isSelfWrittenHash(hashString) {
    if (!hashString || !lastWrittenHash) return false;
    return normalizeHashString(hashString) === lastWrittenHash;
  }

  function setSyncEnabled(enabled) {
    syncEnabled = Boolean(enabled);
    clearReleaseTimer();
    clearLayoutShiftOffsets();
    if (!syncEnabled) {
      state = "disabled";
    } else if (state === "disabled") {
      state = "idle";
    }
  }

  function setActiveSelection(
    patch,
    { px = undefined, py = undefined, lngLat = undefined, immediateHash = false } = {}
  ) {
    activeSelection = { ...activeSelection, ...patch };
    if (Array.isArray(lngLat) && Number.isFinite(lngLat[0]) && Number.isFinite(lngLat[1])) {
      activeSelectionLngLat = [lngLat[0], lngLat[1]];
    } else if (lngLat === null) {
      activeSelectionLngLat = null;
    }
    if (Number.isFinite(px) && Number.isFinite(py)) {
      activeSelectionPx = [px, py];
      selectionPannedAway = false;
    } else if (
      !activeSelection.bld &&
      !activeSelection.spot &&
      !activeSelection.special &&
      !activeSelection.blockId &&
      !activeSelection.corridor &&
      !activeSelection.vignette
    ) {
      activeSelectionPx = null;
      activeSelectionLngLat = null;
      selectionPannedAway = false;
    } else if (
      patch &&
      (patch.bld !== undefined ||
        patch.spot !== undefined ||
        patch.special !== undefined ||
        patch.blockId !== undefined)
    ) {
      const vpCenter = osdPort?.isReady?.() ? osdPort.getCenterPx?.() : null;
      activeSelectionPx = Array.isArray(vpCenter) ? [vpCenter[0], vpCenter[1]] : null;
      selectionPannedAway = false;
    }
    scheduleHashUpdate(immediateHash);
  }

  function getActiveSelectionTarget() {
    return {
      ...activeSelection,
      px: activeSelectionPx ? [activeSelectionPx[0], activeSelectionPx[1]] : null,
      lngLat: activeSelectionLngLat ? [activeSelectionLngLat[0], activeSelectionLngLat[1]] : null,
    };
  }

  function destroy() {
    flightToken += 1;
    activeFlight = null;
    pointerHeldDriver = null;
    pendingOsdHydration = null;
    clearReleaseTimer();
    clearFlightTimer();
    clearHashTimer();
    state = "disabled";
  }

  return {
    getState: () => state,
    getViewMode: () => viewMode,
    getSanbornPrefs: () => ({ year: sanbornYear, matchAngle: sanbornMatchAngle }),
    isSkylineActive,
    isSanbornActive,
    isSyncEnabled: () => syncEnabled,
    getFlightToken: () => flightToken,
    getActiveSelection: () => ({ ...activeSelection }),
    getActiveSelectionTarget,
    isSelectionPannedAway: () => selectionPannedAway,
    hasInitialDeepLinkLock: () => initialDeepLinkLocked,
    noteOverlayLayoutShift,
    setSyncEnabled,
    setViewMode,
    attachSkylinePort,
    attachSanbornPort,
    setSanbornPrefs,
    setActiveSelection,
    onPointerDown,
    onWheel,
    releasePointer,
    onOsdViewportTick,
    onSanbornViewportTick,
    onSkylineMove,
    osdZoomToMapZoom,
    mapZoomToOsdZoom,
    notifyMapMoveEnd: () => activeFlight?.notifyMapMoveEnd(),
    notifyOsdAnimationFinish: () => activeFlight?.notifyOsdAnimationFinish(),
    notifySanbornAnimationFinish: () => activeFlight?.notifySanbornAnimationFinish(),
    flyToTarget,
    hydrateFromDeepLink,
    applyPendingDeepLinkToOsd,
    flushPendingDeepLinkToOsd,
    isSelfWrittenHash,
    destroy,
  };
}
