/**
 * Pure Zero-DOM Multi-Era Transition Planner & Outer Era Lifecycle Coordinator.
 *
 * Architectural Contracts:
 * 1. Zero-DOM Purity (`schemaAndHygiene.test.js` `sync/` layer): Never references browser DOM,
 *    storage, or WebGL globals; all side effects flow through narrow injected ports.
 * 2. Prefetch-Before-Destroy: `switchEra()` fetches the target era's 4 JSON packs behind an
 *    `AbortController` and verifies monotonic `bootToken` BEFORE invoking `currentApp.destroy()`,
 *    eliminating dead-SPA failure windows on network errors or rapid double-clicks.
 * 3. Opaque-Origin Echo Suppression: Arms echo suppression strictly when `sandboxAdapter` falls
 *    back to `location.hash = ...` (under opaque-origin CSP where `history.replaceState` throws),
 *    never suppressing normal-origin `hashchange` navigations.
 * 4. Geographic & Auto-Sanborn Continuity: Preserves explicit `preferredYear` (`null` stays Auto
 *    so 1912 defaults to 1907 instead of pinning 1890), transfers clamped `[lng, lat, zoom]` only
 *    when the active viewport center sits inside the source neatline AND maps inside the target
 *    era's non-inset geometry, and resets cleanly to target default Downtown framing otherwise.
 */

import {
  DEFAULT_BASE_MAP_ZOOM,
  DEFAULT_BASE_OSD_ZOOM,
  formatDeepLinkHash,
  parseDeepLinkHash,
} from "./cameraSync.js";
import { normalizeSanbornYear } from "../math/sanbornIndex.js";
import { computePolygonBounds, hitTestVignette } from "../math/buildingIndex.js";

export const DEFAULT_ERA_ID = "1891";
// Physical proximity padding (~1.2 Downtown Borden blocks) so centers near street gutters or
// edge blocks preserve geographic continuity across panoramas without retaining far outer wards.
const TARGET_BLOCK_PROXIMITY_PAD_PX = 180;
const TARGET_BLOCK_PROXIMITY_PAD_DEG = 0.0012;
// Relative OSD zoom clamping keeps target framing readable when switching between different
// canvas resolutions (e.g., 12,941x8,272 on 1891 vs 6,744x5,248 on 1912).
const MIN_OSD_ZOOM_SCALE_RATIO = 0.35;
const TARGET_OSD_ZOOM_MIN = 1.0;
const TARGET_OSD_ZOOM_MAX = 32.0;
const MAX_PENDING_OPAQUE_HASHES = 8;

function parseHashWithEra(rawHash, registry, defaultEraId) {
  const parsed = parseDeepLinkHash(rawHash);
  const targetEraId = normalizeEraId(parsed?.era, registry, defaultEraId);
  const hadUnknownEra = Boolean(parsed?.era && targetEraId !== parsed.era);
  return { parsed, targetEraId, hadUnknownEra };
}

function normalizeHashValue(rawHash) {
  if (typeof rawHash !== "string") return "";
  const trimmed = rawHash.trim();
  if (!trimmed || trimmed === "#") return "";
  return trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
}

export function normalizeEraId(rawEraId, registry, fallbackEraId = DEFAULT_ERA_ID) {
  if (!registry || typeof registry !== "object") {
    throw new TypeError("normalizeEraId requires a non-null era registry object");
  }
  const cleanFallback = Object.prototype.hasOwnProperty.call(registry, fallbackEraId)
    ? fallbackEraId
    : Object.keys(registry)[0] || DEFAULT_ERA_ID;
  if (typeof rawEraId !== "string") return cleanFallback;
  const trimmed = rawEraId.trim();
  if (!trimmed) return cleanFallback;
  if (Object.prototype.hasOwnProperty.call(registry, trimmed)) {
    return trimmed;
  }
  return cleanFallback;
}

function isPxInsideNeatline(px, py, neatline) {
  if (!Number.isFinite(px) || !Number.isFinite(py)) return false;
  if (!Array.isArray(neatline) || neatline.length < 4) return false;
  const [nx0, ny0, nx1, ny1] = neatline;
  return px >= nx0 && px <= nx1 && py >= ny0 && py <= ny1;
}

function isPointInsideGeoBounds(lng, lat, geoBounds) {
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return false;
  if (!Array.isArray(geoBounds) || geoBounds.length < 4) return true;
  const [minLng, minLat, maxLng, maxLat] = geoBounds;
  return lng >= minLng && lng <= maxLng && lat >= minLat && lat <= maxLat;
}

function isPxNearAnyTargetBlock(px, py, targetBlocks, padPx = TARGET_BLOCK_PROXIMITY_PAD_PX) {
  if (!Array.isArray(targetBlocks) || targetBlocks.length === 0) return true;
  for (let i = 0; i < targetBlocks.length; i++) {
    const blk = targetBlocks[i];
    const poly =
      Array.isArray(blk?.polygonPx) && blk.polygonPx.length >= 3
        ? blk.polygonPx
        : Array.isArray(blk?.quadPx) && blk.quadPx.length >= 4
          ? blk.quadPx
          : null;
    if (!poly) continue;
    const [bx0, by0, bx1, by1] = computePolygonBounds(poly);
    if (px >= bx0 - padPx && px <= bx1 + padPx && py >= by0 - padPx && py <= by1 + padPx) {
      return true;
    }
  }
  return false;
}

function isLngLatNearAnyTargetBlock(lng, lat, targetBlocks, padDeg = TARGET_BLOCK_PROXIMITY_PAD_DEG) {
  if (!Array.isArray(targetBlocks) || targetBlocks.length === 0) return true;
  for (let i = 0; i < targetBlocks.length; i++) {
    const q = targetBlocks[i]?.quadLngLat;
    if (!Array.isArray(q) || q.length < 4) continue;
    const [x0, y0, x1, y1] = computePolygonBounds(q);
    if (lng >= x0 - padDeg && lng <= x1 + padDeg && lat >= y0 - padDeg && lat <= y1 + padDeg) {
      return true;
    }
  }
  return false;
}

function projectIntoTargetEra({
  osdReady,
  osdCenterPx,
  sourceNeatline,
  sourceTransform,
  targetManifest,
  targetTransform,
  targetBlocks,
}) {
  if (
    !osdReady ||
    !Array.isArray(osdCenterPx) ||
    osdCenterPx.length < 2 ||
    !isPxInsideNeatline(osdCenterPx[0], osdCenterPx[1], sourceNeatline) ||
    typeof sourceTransform?.imagePxToLngLat !== "function"
  ) {
    return null;
  }
  const ll = sourceTransform.imagePxToLngLat(osdCenterPx[0], osdCenterPx[1]);
  if (!Array.isArray(ll) || ll.length < 2 || !Number.isFinite(ll[0]) || !Number.isFinite(ll[1])) {
    return null;
  }
  const candLng = Number(ll[0]);
  const candLat = Number(ll[1]);
  if (!isPointInsideGeoBounds(candLng, candLat, targetManifest?.geoBounds)) {
    return null;
  }
  const hasBlocks = Array.isArray(targetBlocks) && targetBlocks.length > 0;
  if (hasBlocks && !isLngLatNearAnyTargetBlock(candLng, candLat, targetBlocks)) {
    return null;
  }
  if (
    typeof targetTransform?.lngLatToImagePx === "function" &&
    Array.isArray(targetManifest?.panoramaNeatline)
  ) {
    const targetPx = targetTransform.lngLatToImagePx(candLng, candLat);
    if (
      !Array.isArray(targetPx) ||
      targetPx.length < 2 ||
      !isPxInsideNeatline(targetPx[0], targetPx[1], targetManifest.panoramaNeatline)
    ) {
      return null;
    }
    if (
      Array.isArray(targetManifest?.vignettes) &&
      hitTestVignette(targetManifest.vignettes, targetPx[0], targetPx[1])
    ) {
      return null;
    }
    if (hasBlocks && !isPxNearAnyTargetBlock(targetPx[0], targetPx[1], targetBlocks)) {
      return null;
    }
  }
  return {
    lng: Number(candLng.toFixed(5)),
    lat: Number(candLat.toFixed(5)),
  };
}

function computeClampedTargetZoom({
  currentOsdZoom,
  sourceBaseOsdZoom,
  sourceBaseMapZoom,
  targetManifest,
  minMapZoom,
  maxMapZoom,
}) {
  if (!Number.isFinite(currentOsdZoom) || currentOsdZoom <= 0) return undefined;
  const safeSrcOsdBase =
    Number.isFinite(sourceBaseOsdZoom) && sourceBaseOsdZoom > 0
      ? sourceBaseOsdZoom
      : DEFAULT_BASE_OSD_ZOOM;
  const safeSrcMapBase = Number.isFinite(sourceBaseMapZoom)
    ? sourceBaseMapZoom
    : DEFAULT_BASE_MAP_ZOOM;
  const targetBaseMapZoom = Number.isFinite(targetManifest?.artistCamera?.zoom)
    ? Number(targetManifest.artistCamera.zoom)
    : DEFAULT_BASE_MAP_ZOOM;
  const targetBaseOsdZoom = Number.isFinite(targetManifest?.artistCamera?.baseOsdZoom)
    ? Number(targetManifest.artistCamera.baseOsdZoom)
    : DEFAULT_BASE_OSD_ZOOM;
  const approxMapZoom =
    safeSrcMapBase + Math.log2(Math.max(MIN_OSD_ZOOM_SCALE_RATIO, currentOsdZoom / safeSrcOsdBase));
  const minOsdMapZ =
    targetBaseMapZoom + Math.log2(TARGET_OSD_ZOOM_MIN / Math.max(0.5, targetBaseOsdZoom));
  const maxOsdMapZ =
    targetBaseMapZoom + Math.log2(TARGET_OSD_ZOOM_MAX / Math.max(0.5, targetBaseOsdZoom));
  const effMinZ = Math.max(minMapZoom, minOsdMapZ);
  const effMaxZ = Math.min(maxMapZoom, maxOsdMapZ);
  return Number(Math.max(effMinZ, Math.min(effMaxZ, approxMapZoom)).toFixed(2));
}

/**
 * Plan a cross-era viewport and split-pane transition.
 * Preserves geographic coordinates only when the source center projects inside the target era's
 * `geoBounds`, neatline, and mapped block footprint (outside corner insets), and filters
 * `preferredYear` against `targetEditionYears` (emitting `allowedSanbornYears` into `hash`).
 */
export function planEraTransition({
  sourceEraId = DEFAULT_ERA_ID,
  targetEraId = DEFAULT_ERA_ID,
  osdCenterPx = null,
  osdReady = false,
  sourceNeatline = null,
  sourceTransform = null,
  targetManifest = null,
  targetTransform = null,
  targetBlocks = null,
  targetEditionYears = null,
  rightPaneMode = "none",
  preferredYear = null,
  matchAngle = false,
  currentOsdZoom = null,
  sourceBaseOsdZoom = DEFAULT_BASE_OSD_ZOOM,
  sourceBaseMapZoom = DEFAULT_BASE_MAP_ZOOM,
  minMapZoom = 14.2,
  maxMapZoom = 20.0,
} = {}) {
  const targetView =
    rightPaneMode === "sanborn"
      ? "sanborn"
      : rightPaneMode === "skyline" || rightPaneMode === "split"
        ? "split"
        : null;

  // Preserve the user's explicit Sanborn preference (`null` = Auto so the target era applies its
  // own default edition priority, e.g., 1907 primary on 1912 vs 1890 primary on 1891).
  const preservedSyr = normalizeSanbornYear(preferredYear, targetEditionYears);
  const preservedSrot = targetView === "sanborn" ? Boolean(matchAngle) : false;

  const projected = projectIntoTargetEra({
    osdReady,
    osdCenterPx,
    sourceNeatline,
    sourceTransform,
    targetManifest,
    targetTransform,
    targetBlocks,
  });
  const preservedLocation = projected !== null;
  const lat = projected ? projected.lat : undefined;
  const lng = projected ? projected.lng : undefined;
  const zoom = preservedLocation
    ? computeClampedTargetZoom({
        currentOsdZoom,
        sourceBaseOsdZoom,
        sourceBaseMapZoom,
        targetManifest,
        minMapZoom,
        maxMapZoom,
      })
    : undefined;

  const parsedHash = {
    era: targetEraId,
    ...(targetView ? { view: targetView } : {}),
    ...(preservedSyr !== null ? { syr: preservedSyr } : {}),
    ...(preservedSrot ? { srot: true } : {}),
    ...(preservedLocation ? { lat, lng, ...(zoom !== undefined ? { zoom } : {}) } : {}),
  };

  const hash = formatDeepLinkHash({
    era: targetEraId,
    view: targetView,
    syr: preservedSyr,
    srot: preservedSrot,
    allowedSanbornYears: targetEditionYears,
    lat: preservedLocation ? lat : undefined,
    lng: preservedLocation ? lng : undefined,
    zoom: preservedLocation ? zoom : undefined,
  });

  return {
    sourceEraId,
    targetEraId,
    view: targetView,
    syr: preservedSyr,
    srot: preservedSrot,
    lat,
    lng,
    zoom,
    preservedLocation,
    parsedHash,
    hash,
  };
}

/**
 * Coordinate multi-era prefetch, teardown, mounting, and hashchange synchronization.
 *
 * Contract: `mountEra` MUST route active-session `cameraSync` hash writes through the injected
 * `writeHash` callback (rather than writing `sandbox.safeHistoryReplaceHash` directly) so
 * opaque-origin `location.hash` echoes written right before era teardown survive `prevApp.destroy()`.
 * `switchEra()` rethrows on `isInitialBoot: true` and returns `null` (invoking `onSwitchError`)
 * on runtime switch failures or cancellations. In `handleHashChange()`, `camera_self_written`
 * returns early without clearing `pendingOpaqueHashes` so interleaved transitions stay suppressed.
 */
export function createEraLifecycleManager({
  registry,
  defaultEraId = DEFAULT_ERA_ID,
  sandbox,
  fetchEraPacks,
  fetchBridgeData,
  createSharedCropResolver = null,
  mountEra,
  buildTargetTransform = null,
  onBeforeEraSwitch = null,
  onEraMounted = null,
  onSwitchError = null,
  onSwitchCanceled = null,
}) {
  let bootToken = 0;
  let inflightAbort = null;
  let currentEraId = null;
  let currentApp = null;
  let bridgePromise = null;
  let sharedCropResolver = null;
  // Bounded FIFO of tracked opaque-origin `location.hash` writes (both coordinator transitions
  // and active-session `writeHash` writes) so delayed echoes survive `prevApp.destroy()`.
  const pendingOpaqueHashes = [];

  function getSharedCropResolver() {
    if (!sharedCropResolver && typeof createSharedCropResolver === "function") {
      sharedCropResolver = createSharedCropResolver() || null;
    }
    return sharedCropResolver;
  }

  function getBridgeData() {
    if (!bridgePromise) {
      bridgePromise = Promise.resolve(fetchBridgeData()).catch((err) => {
        bridgePromise = null;
        throw err;
      });
    }
    return bridgePromise;
  }

  function writeTrackedHash(hashStr) {
    const norm = normalizeHashValue(hashStr);
    const prevNorm = normalizeHashValue(sandbox?.readLocationHash?.());
    // Assigning location.hash to its current value never dispatches hashchange; skipping avoids
    // arming an unconsumed ghost entry in pendingOpaqueHashes on opaque origins.
    if (norm && prevNorm === norm) {
      return true;
    }
    const wrote = sandbox?.safeHistoryReplaceHash?.(norm);
    const writeMode =
      typeof sandbox?.getLastHashWriteMode === "function"
        ? sandbox.getLastHashWriteMode()
        : null;
    // Only queue echo suppression when location.hash fallback actually fired (opaque origins);
    // history.replaceState never dispatches hashchange, so queuing it would swallow real navigations.
    if (wrote && writeMode === "locationHash" && norm) {
      pendingOpaqueHashes.push(norm);
      if (pendingOpaqueHashes.length > MAX_PENDING_OPAQUE_HASHES) {
        pendingOpaqueHashes.shift();
      }
    }
    return Boolean(wrote);
  }

  function cancelInflightSwitch() {
    if (!inflightAbort) return false;
    bootToken += 1;
    inflightAbort.abort();
    inflightAbort = null;
    onSwitchCanceled?.({ activeEraId: currentEraId });
    return true;
  }

  function handleSwitchError(err, { targetEraId, activeEraId, myToken, isInitialBoot, ctrl = null }) {
    if (ctrl?.signal?.aborted || myToken !== bootToken || err?.name === "AbortError") {
      return null;
    }
    onSwitchError?.(err, { targetEraId, activeEraId, isInitialBoot });
    if (isInitialBoot) {
      throw err;
    }
    return null;
  }

  function resolveTransitionHash(targetEraId, eraPacks, { parsedHash, skipHistoryWrite, isInitialBoot }) {
    const targetEditionYears = Array.isArray(eraPacks?.sanbornAtlas?.editions)
      ? eraPacks.sanbornAtlas.editions.map((e) => Number(e?.year)).filter(Number.isFinite)
      : null;
    if (parsedHash) {
      const effectiveParsedHash = { ...parsedHash, era: targetEraId };
      const normSyr = normalizeSanbornYear(parsedHash.syr, targetEditionYears);
      if (normSyr !== null) {
        effectiveParsedHash.syr = normSyr;
      } else {
        delete effectiveParsedHash.syr;
      }
      return {
        effectiveParsedHash,
        hashToWrite: skipHistoryWrite
          ? null
          : formatDeepLinkHash({ ...effectiveParsedHash, allowedSanbornYears: targetEditionYears }),
      };
    }
    if (!isInitialBoot && currentApp) {
      const srcSnap =
        typeof currentApp.getTransitionSnapshot === "function"
          ? currentApp.getTransitionSnapshot()
          : null;
      const targetTransform =
        typeof buildTargetTransform === "function" ? buildTargetTransform(eraPacks) : null;
      const plan = planEraTransition({
        sourceEraId: currentEraId || defaultEraId,
        targetEraId,
        osdCenterPx: srcSnap?.osdCenterPx || null,
        osdReady: Boolean(srcSnap?.osdReady),
        sourceNeatline: srcSnap?.sourceNeatline || null,
        sourceTransform: srcSnap?.sourceTransform || null,
        targetManifest: eraPacks.eraManifest,
        targetTransform,
        targetBlocks: eraPacks.streetLattice?.blocks || null,
        targetEditionYears,
        rightPaneMode: srcSnap?.rightPaneMode || "none",
        preferredYear: srcSnap?.preferredYear ?? null,
        matchAngle: Boolean(srcSnap?.matchAngle),
        currentOsdZoom: srcSnap?.currentOsdZoom ?? null,
        sourceBaseOsdZoom: srcSnap?.sourceBaseOsdZoom ?? DEFAULT_BASE_OSD_ZOOM,
        sourceBaseMapZoom: srcSnap?.sourceBaseMapZoom ?? DEFAULT_BASE_MAP_ZOOM,
      });
      return {
        effectiveParsedHash: plan.parsedHash,
        hashToWrite: skipHistoryWrite ? null : plan.hash,
      };
    }
    return {
      effectiveParsedHash: null,
      hashToWrite: skipHistoryWrite ? null : formatDeepLinkHash({ era: targetEraId }),
    };
  }

  async function switchEra(
    rawTargetEraId,
    { parsedHash = null, skipHistoryWrite = false, isInitialBoot = false } = {}
  ) {
    const targetEraId = normalizeEraId(rawTargetEraId, registry, defaultEraId);
    const entry = registry?.[targetEraId];
    if (!entry) {
      throw new Error(`Unknown panorama era '${targetEraId}'`);
    }
    if (!isInitialBoot && currentApp && targetEraId === currentEraId && !parsedHash) {
      cancelInflightSwitch();
      return currentApp;
    }

    bootToken += 1;
    const myToken = bootToken;
    if (inflightAbort) {
      inflightAbort.abort();
      inflightAbort = null;
    }
    const ctrl = new AbortController();
    inflightAbort = ctrl;

    onBeforeEraSwitch?.({ targetEraId, activeEraId: currentEraId, isInitialBoot });

    let eraPacks;
    let bridgeData;
    try {
      [eraPacks, bridgeData] = await Promise.all([
        fetchEraPacks(targetEraId, entry, { signal: ctrl.signal }),
        getBridgeData(),
      ]);
    } catch (err) {
      if (inflightAbort === ctrl) {
        inflightAbort = null;
      }
      return handleSwitchError(err, {
        targetEraId,
        activeEraId: currentEraId,
        myToken,
        isInitialBoot,
        ctrl,
      });
    }

    if (myToken !== bootToken || ctrl.signal.aborted) {
      return null;
    }
    if (inflightAbort === ctrl) {
      inflightAbort = null;
    }

    let effectiveParsedHash = null;
    let hashToWrite = null;
    try {
      ({ effectiveParsedHash, hashToWrite } = resolveTransitionHash(targetEraId, eraPacks, {
        parsedHash,
        skipHistoryWrite,
        isInitialBoot,
      }));
    } catch (err) {
      return handleSwitchError(err, {
        targetEraId,
        activeEraId: currentEraId,
        myToken,
        isInitialBoot,
      });
    }

    if (hashToWrite) {
      writeTrackedHash(hashToWrite);
    }

    const prevApp = currentApp;
    currentApp = null;
    currentEraId = null;
    if (prevApp && typeof prevApp.destroy === "function") {
      prevApp.destroy();
    }

    let nextApp;
    try {
      nextApp = await mountEra({
        eraId: targetEraId,
        eraPacks,
        bridgeData,
        sandbox,
        writeHash: writeTrackedHash,
        offlineCropResolver: getSharedCropResolver(),
        initialParsedHash: effectiveParsedHash,
      });
    } catch (err) {
      return handleSwitchError(err, {
        targetEraId,
        activeEraId: null,
        myToken,
        isInitialBoot,
      });
    }

    if (myToken !== bootToken) {
      nextApp?.destroy?.();
      return null;
    }

    currentEraId = targetEraId;
    currentApp = nextApp;
    onEraMounted?.(targetEraId, nextApp);
    return nextApp;
  }

  async function bootInitial(rawHashOverride = null) {
    const rawHash =
      typeof rawHashOverride === "string" ? rawHashOverride : sandbox?.readLocationHash?.() || "";
    const { parsed, targetEraId, hadUnknownEra } = parseHashWithEra(rawHash, registry, defaultEraId);
    const nextParsed = parsed ? { ...parsed, era: targetEraId } : null;
    return switchEra(targetEraId, {
      parsedHash: nextParsed,
      skipHistoryWrite: !hadUnknownEra,
      isInitialBoot: true,
    });
  }

  function handleHashChange(rawHash) {
    const normHash = normalizeHashValue(rawHash);
    // Suppress async location.hash echoes fired after our own opaque-origin hash writes.
    const echoIdx = normHash ? pendingOpaqueHashes.indexOf(normHash) : -1;
    if (echoIdx !== -1) {
      pendingOpaqueHashes.splice(0, echoIdx + 1);
      return Promise.resolve({ handled: false, reason: "coordinator_echo" });
    }
    if (currentApp?.cameraSync?.isSelfWrittenHash?.(rawHash)) {
      return Promise.resolve({ handled: false, reason: "camera_self_written" });
    }
    pendingOpaqueHashes.length = 0;
    const { parsed, targetEraId, hadUnknownEra } = parseHashWithEra(rawHash, registry, defaultEraId);
    const normalizedParsed = parsed ? { ...parsed, era: targetEraId } : { era: targetEraId };

    if (targetEraId !== currentEraId) {
      return switchEra(targetEraId, {
        parsedHash: normalizedParsed,
        skipHistoryWrite: !hadUnknownEra,
      }).then((app) => ({ handled: Boolean(app), reason: "era_switch", eraId: targetEraId }));
    }

    cancelInflightSwitch();

    if (hadUnknownEra) {
      writeTrackedHash(formatDeepLinkHash(normalizedParsed));
    }
    if (typeof currentApp?.applyHashChange === "function") {
      currentApp.applyHashChange(normalizedParsed);
    }
    return Promise.resolve({ handled: true, reason: "same_era", eraId: targetEraId });
  }

  function destroy() {
    bootToken += 1;
    if (inflightAbort) {
      inflightAbort.abort();
      inflightAbort = null;
    }
    const prevApp = currentApp;
    currentApp = null;
    currentEraId = null;
    pendingOpaqueHashes.length = 0;
    prevApp?.destroy?.();
  }

  return {
    bootInitial,
    switchEra,
    handleHashChange,
    getCurrentEraId: () => currentEraId,
    getCurrentApp: () => currentApp,
    getBootToken: () => bootToken,
    getSandbox: () => sandbox,
    destroy,
  };
}
