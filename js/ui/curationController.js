/**
 * In-Browser Building & Street Curation Controller.
 *
 * Architectural Boundary:
 * - Persistence and clipboard export route exclusively through `shim/sandboxAdapter.js`
 *   (`safeStorageGet`, `safeStorageSet`, `safeClipboardWrite`) so opaque-origin sandboxes
 *   (`Content-Security-Policy: sandbox allow-scripts`) never throw `SecurityError`.
 * - Pure override state helpers (`loadCurationOverrides`, `saveCurationOverrides`,
 *   `upsertBuildingOverride`, `addCuratedBuilding`, `projectCuratedPolygonMetadata`,
 *   `deriveStreetFromAddress`, `exportCurationJson`) contain zero DOM globals so cross-module
 *   integration tests exercise the full persistence -> `buildingIndex` -> `searchCatalog`
 *   pipeline in bare Node.js.
 * - `addedBuildings` entries strictly conform to `allowedDrawnBuildingFields` in
 *   `scripts/privacy_schema_contract.json` (zero runtime-only `curated*` or `notes` fields).
 * - Uses `document.createElement` + `textContent` exclusively (zero `innerHTML`).
 */

import {
  ALLOWED_DRAWN_BUILDING_KEYS,
  DRAWN_BUILDING_RADIUS_PX_RANGE,
  HISTORIC_ADDR_PREFIX_PATTERN,
  MIN_POLYGON_VERTICES,
  NULLABLE_BUILDING_PATCH_KEYS,
  SCHEMA_VERSION,
} from "../math/schemaCatalogs.js";
import {
  computePolygonBounds,
  inferBlockFaceForPoint,
  isValidRadiusPx,
  mergeStoredBuildingOverridePatch,
  normalizeSanbornPointTuple,
  orientClockwiseValidPolygon,
  pruneOrphanedCurationOverrides,
  reduceAddedBuildingPatch,
} from "../math/buildingIndex.js";

export const CURATION_STORAGE_KEY_PREFIX = "panorama_houston_curation_v2_";
export const MIN_CURATED_POLYGON_AREA_PX2 = 8;
export const DEFAULT_CURATED_CIRCLE_RADIUS_PX = 18;

/**
 * Generate a browser-curated building ID inside the `b<eraId>_curated_` namespace, kept strictly
 * disjoint from committed numeric showcase pins (`b<eraId>_NNNN`) and provenance-keyed production
 * IDs (`b<eraId>_p<10-hex>`). See `docs/ARCHITECTURE_AND_CURATION.md` for namespace semantics.
 */
export function makeCuratedBuildingId(eraId, nowMs = Date.now()) {
  const numMs = Number(nowMs);
  const ts = (Number.isFinite(numMs) ? Math.max(0, Math.floor(numMs)) : 0).toString(36);
  const cleanEra = String(eraId ?? "").trim() || "1891";
  return `b${cleanEra}_curated_${ts}`;
}

const MIN_RADIUS_PX = DRAWN_BUILDING_RADIUS_PX_RANGE[0];
const MAX_RADIUS_PX = DRAWN_BUILDING_RADIUS_PX_RANGE[1];

export const ALLOWED_ADDED_BUILDING_KEYS = ALLOWED_DRAWN_BUILDING_KEYS;
const NULLABLE_PATCH_KEY_SET = new Set(NULLABLE_BUILDING_PATCH_KEYS);
const HISTORIC_ADDR_STRIP_RE = new RegExp(
  `^(?:${HISTORIC_ADDR_PREFIX_PATTERN})?\\d+(?:-\\d+)?(?:\\s*1\\/2|[A-Za-z])?\\s+`,
  "i"
);

const ALLOWED_BUILDING_PATCH_KEYS = Object.freeze(
  ALLOWED_ADDED_BUILDING_KEYS.filter((k) => k !== "id")
);
const ALLOWED_STREET_PATCH_KEYS = Object.freeze(["name1891", "nameModern", "pxPolyline"]);

export function clampCuratedRadiusPx(rPx) {
  const num = Math.round(Number(rPx));
  if (!Number.isFinite(num)) return DEFAULT_CURATED_CIRCLE_RADIUS_PX;
  return Math.max(MIN_RADIUS_PX, Math.min(MAX_RADIUS_PX, num));
}

export function deriveStreetFromAddress(addr) {
  const cleaned = String(addr || "")
    .split("(")[0]
    .replace(HISTORIC_ADDR_STRIP_RE, "")
    .trim();
  return cleaned || "Historic Houston";
}

function hasValidCircleGeometry(raw) {
  return Boolean(
    Array.isArray(raw?.px) &&
      raw.px.length >= 2 &&
      Number.isFinite(Number(raw.px[0])) &&
      Number.isFinite(Number(raw.px[1])) &&
      isValidRadiusPx(Math.round(Number(raw.rPx)))
  );
}

function sanitizeOptionalGeometryField(key, value) {
  if (key === "sPt") return normalizeSanbornPointTuple(value);
  if (key === "rPx") {
    const rRounded = Math.round(Number(value));
    return isValidRadiusPx(rRounded) ? rRounded : null;
  }
  if (key === "px") {
    return Array.isArray(value) &&
      value.length >= 2 &&
      Number.isFinite(Number(value[0])) &&
      Number.isFinite(Number(value[1]))
      ? [Math.round(Number(value[0])), Math.round(Number(value[1]))]
      : null;
  }
  return undefined;
}

function sanitizeAddedBuildingRecord(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.id !== "string") {
    return null;
  }
  const hasPoly = Array.isArray(raw.poly) && raw.poly.length >= MIN_POLYGON_VERTICES;
  const hasCircle = hasValidCircleGeometry(raw);
  if (!hasPoly && !hasCircle) {
    return null;
  }
  const clean = {};
  for (const key of ALLOWED_ADDED_BUILDING_KEYS) {
    if (Object.prototype.hasOwnProperty.call(raw, key) && raw[key] !== undefined && raw[key] !== null) {
      const geoVal = sanitizeOptionalGeometryField(key, raw[key]);
      if (geoVal !== undefined) {
        if (geoVal !== null) clean[key] = geoVal;
        continue;
      }
      clean[key] = raw[key];
    }
  }
  if (!clean.street && typeof clean.addr === "string") {
    clean.street = deriveStreetFromAddress(clean.addr);
  }
  if (!clean.id) return null;
  if (!Array.isArray(clean.poly) && !(Array.isArray(clean.px) && isValidRadiusPx(clean.rPx))) {
    return null;
  }
  return clean;
}

function sanitizeBuildingPatch(patch, { allowNullDeletes = false } = {}) {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) return null;
  const nextPatch = {};
  for (const key of ALLOWED_BUILDING_PATCH_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(patch, key) || patch[key] === undefined) continue;
    if (patch[key] === null) {
      if (allowNullDeletes || NULLABLE_PATCH_KEY_SET.has(key)) nextPatch[key] = null;
      continue;
    }
    const geoVal = sanitizeOptionalGeometryField(key, patch[key]);
    if (geoVal !== undefined) {
      if (geoVal !== null) nextPatch[key] = geoVal;
      continue;
    }
    nextPatch[key] = patch[key];
  }
  if (typeof nextPatch.addr === "string" && typeof nextPatch.street !== "string") {
    nextPatch.street = deriveStreetFromAddress(nextPatch.addr);
  } else if (nextPatch.addr === null && allowNullDeletes && nextPatch.street === undefined) {
    nextPatch.street = null;
  }
  return nextPatch;
}

function sanitizeStreetPatch(spatch) {
  if (!spatch || typeof spatch !== "object" || Array.isArray(spatch)) return null;
  const nextStreet = {};
  for (const key of ALLOWED_STREET_PATCH_KEYS) {
    if (Object.prototype.hasOwnProperty.call(spatch, key) && spatch[key] !== undefined) {
      nextStreet[key] = spatch[key];
    }
  }
  return nextStreet;
}

export function createEmptyCurationOverrides() {
  return {
    schemaVersion: SCHEMA_VERSION,
    buildings: {},
    addedBuildings: [],
    deletedBuildingIds: [],
    streets: {},
  };
}

export function normalizeCurationOverrides(raw) {
  const base = createEmptyCurationOverrides();
  if (!raw || typeof raw !== "object") return base;
  if (raw.buildings && typeof raw.buildings === "object" && !Array.isArray(raw.buildings)) {
    for (const [id, patch] of Object.entries(raw.buildings)) {
      const cleanPatch = id ? sanitizeBuildingPatch(patch) : null;
      if (cleanPatch && Object.keys(cleanPatch).length > 0) {
        base.buildings[id] = cleanPatch;
      }
    }
  }
  if (Array.isArray(raw.addedBuildings)) {
    base.addedBuildings = raw.addedBuildings
      .map(sanitizeAddedBuildingRecord)
      .filter(Boolean);
  }
  if (Array.isArray(raw.deletedBuildingIds)) {
    base.deletedBuildingIds = raw.deletedBuildingIds.filter((id) => typeof id === "string");
  }
  if (raw.streets && typeof raw.streets === "object" && !Array.isArray(raw.streets)) {
    for (const [sid, spatch] of Object.entries(raw.streets)) {
      const cleanStreet = sid ? sanitizeStreetPatch(spatch) : null;
      if (cleanStreet && Object.keys(cleanStreet).length > 0) {
        base.streets[sid] = cleanStreet;
      }
    }
  }
  return base;
}

export function loadCurationOverrides(sandboxAdapter, eraId = "1891") {
  const rawStr = sandboxAdapter?.safeStorageGet?.(`${CURATION_STORAGE_KEY_PREFIX}${eraId}`);
  if (!rawStr) return createEmptyCurationOverrides();
  try {
    return normalizeCurationOverrides(JSON.parse(rawStr));
  } catch (_err) {
    return createEmptyCurationOverrides();
  }
}

export function saveCurationOverrides(sandboxAdapter, eraId = "1891", overrides = null) {
  const clean = normalizeCurationOverrides(overrides);
  const serialized = JSON.stringify(clean);
  const persisted = Boolean(
    sandboxAdapter?.safeStorageSet?.(`${CURATION_STORAGE_KEY_PREFIX}${eraId}`, serialized)
  );
  return { overrides: clean, serialized, persisted };
}

/**
 * Validate non-collinear polygon area (`>= 8 px^2`) and project its master-pixel centroid `[cx, cy]`
 * through `getTransform` + `buildingIndex` + `spatialIndex` to consistent `lngLat`, `ward`,
 * `blockId`, and `bordenBlock` metadata. Returns `null` if the polygon is degenerate/collinear.
 */
function normalizeCuratedPolygon(poly) {
  return orientClockwiseValidPolygon(poly, {
    minVertices: MIN_POLYGON_VERTICES,
    minArea: MIN_CURATED_POLYGON_AREA_PX2,
    roundInt: true,
  });
}

/**
 * Project a single master-pixel point `(px, py)` and bounded circle radius `rPx` through
 * `getTransform` + `buildingIndex` + `spatialIndex` into canonical `lngLat`, `ward`, `blockId`,
 * `bordenBlock`, and `face` metadata for V4.0 1-click circular pinning (`DF-2`).
 */
export function projectCuratedPointMetadata(
  px,
  py,
  rPx = DEFAULT_CURATED_CIRCLE_RADIUS_PX,
  { getTransform = null, getBuildingIndex = null, spatialIndex = null, fallbackWard = "Houston" } = {}
) {
  if (!Number.isFinite(Number(px)) || !Number.isFinite(Number(py))) return null;
  const cx = Math.round(Number(px));
  const cy = Math.round(Number(py));
  const cleanRadius = clampCuratedRadiusPx(rPx);

  const xform = typeof getTransform === "function" ? getTransform() : getTransform;
  const rawLngLat =
    xform && typeof xform.imagePxToLngLat === "function"
      ? xform.imagePxToLngLat(cx, cy)
      : [-95.36108, 29.76108];
  const lng = Number(Number(rawLngLat[0]).toFixed(6));
  const lat = Number(Number(rawLngLat[1]).toFixed(6));

  const bIdx = typeof getBuildingIndex === "function" ? getBuildingIndex() : getBuildingIndex;
  const blkHit = bIdx?.findBlockAtPx?.(cx, cy) || null;
  const wardHit = spatialIndex?.findWardAt?.(lng, lat) || null;

  return {
    px: [cx, cy],
    rPx: cleanRadius,
    lngLat: [lng, lat],
    ward: blkHit?.block?.ward || wardHit?.name || fallbackWard,
    blockId: blkHit?.block?.id || "",
    bordenBlock: blkHit?.block?.bordenBlock ?? null,
    face: blkHit?.block ? inferBlockFaceForPoint(blkHit.block, cx, cy) : "",
  };
}

export function projectCuratedPolygonMetadata(
  poly,
  { getTransform = null, getBuildingIndex = null, spatialIndex = null, fallbackWard = "Houston" } = {}
) {
  const cleanPoly = normalizeCuratedPolygon(poly);
  if (!cleanPoly) return null;
  const [bx0, by0, bx1, by1] = computePolygonBounds(cleanPoly);
  const cx = Math.round(0.5 * (bx0 + bx1));
  const cy = Math.round(0.5 * (by0 + by1));

  const xform = typeof getTransform === "function" ? getTransform() : getTransform;
  const rawLngLat =
    xform && typeof xform.imagePxToLngLat === "function"
      ? xform.imagePxToLngLat(cx, cy)
      : [-95.36108, 29.76108];
  const lng = Number(Number(rawLngLat[0]).toFixed(6));
  const lat = Number(Number(rawLngLat[1]).toFixed(6));

  const bIdx = typeof getBuildingIndex === "function" ? getBuildingIndex() : getBuildingIndex;
  const blkHit = bIdx?.findBlockAtPx?.(cx, cy) || null;
  const wardHit = spatialIndex?.findWardAt?.(lng, lat) || null;

  return {
    poly: cleanPoly,
    px: [cx, cy],
    lngLat: [lng, lat],
    ward: blkHit?.block?.ward || wardHit?.name || fallbackWard,
    blockId: blkHit?.block?.id || "",
    bordenBlock: blkHit?.block?.bordenBlock ?? null,
    face: blkHit?.block ? inferBlockFaceForPoint(blkHit.block, cx, cy) : "",
  };
}

export function upsertBuildingOverride(
  overrides,
  buildingId,
  patch,
  { baseBlockId = null, blockById = null } = {}
) {
  const next = normalizeCurationOverrides(overrides);
  const cleanPatch =
    buildingId && typeof buildingId === "string"
      ? sanitizeBuildingPatch(patch, { allowNullDeletes: true })
      : null;
  if (!cleanPatch || Object.keys(cleanPatch).length === 0) {
    return next;
  }
  if (cleanPatch.poly !== undefined && cleanPatch.poly !== null) {
    const orientedPoly = normalizeCuratedPolygon(cleanPatch.poly);
    if (!orientedPoly) return next;
    cleanPatch.poly = orientedPoly;
    if (!Array.isArray(cleanPatch.px) || cleanPatch.px.length < 2) {
      const [bx0, by0, bx1, by1] = computePolygonBounds(orientedPoly);
      cleanPatch.px = [Math.round(0.5 * (bx0 + bx1)), Math.round(0.5 * (by0 + by1))];
    }
  }

  const addedIdx = next.addedBuildings.findIndex((b) => b.id === buildingId);
  if (addedIdx >= 0) {
    const updatedAdded = [...next.addedBuildings];
    const mergedAdded = reduceAddedBuildingPatch(updatedAdded[addedIdx], cleanPatch, { blockById });
    const sanitized = sanitizeAddedBuildingRecord(mergedAdded);
    if (sanitized) {
      updatedAdded[addedIdx] = sanitized;
      next.addedBuildings = updatedAdded;
    }
    return next;
  }
  const mergedEntry = mergeStoredBuildingOverridePatch(
    next.buildings[buildingId],
    cleanPatch,
    baseBlockId
  );
  const nextBuildings = { ...next.buildings };
  if (Object.keys(mergedEntry).length > 0) {
    nextBuildings[buildingId] = mergedEntry;
  } else {
    delete nextBuildings[buildingId];
  }
  next.buildings = nextBuildings;
  return next;
}

export function addCuratedBuilding(overrides, buildingRecord) {
  const next = normalizeCurationOverrides(overrides);
  if (!buildingRecord || typeof buildingRecord.id !== "string") {
    return next;
  }
  let candidate = { ...buildingRecord };
  if (Array.isArray(buildingRecord.poly) && buildingRecord.poly.length > 0) {
    const oriented = normalizeCuratedPolygon(buildingRecord.poly);
    if (!oriented) return next;
    candidate.poly = oriented;
  } else if (hasValidCircleGeometry(buildingRecord)) {
    delete candidate.poly;
    candidate.px = [Math.round(Number(buildingRecord.px[0])), Math.round(Number(buildingRecord.px[1]))];
    candidate.rPx = clampCuratedRadiusPx(buildingRecord.rPx);
  } else {
    return next;
  }
  const sanitized = sanitizeAddedBuildingRecord(candidate);
  if (!sanitized) return next;
  next.addedBuildings = [
    ...next.addedBuildings.filter((b) => b.id !== sanitized.id),
    sanitized,
  ];
  return next;
}

export function countCurationOverrides(overrides) {
  if (!overrides || typeof overrides !== "object") return 0;
  return (
    Object.keys(overrides.buildings || {}).length +
    (Array.isArray(overrides.addedBuildings) ? overrides.addedBuildings.length : 0) +
    (Array.isArray(overrides.deletedBuildingIds) ? overrides.deletedBuildingIds.length : 0) +
    Object.keys(overrides.streets || {}).length
  );
}

export async function exportCurationJson(sandboxAdapter, eraId = "1891", overrides = null) {
  const clean = normalizeCurationOverrides(overrides);
  const jsonText = JSON.stringify({ eraId, ...clean }, null, 2);
  const clipboardResult = sandboxAdapter?.safeClipboardWrite
    ? await sandboxAdapter.safeClipboardWrite(jsonText)
    : { ok: false, method: "unavailable" };
  return { jsonText, clipboardResult };
}

export function createCurationController({
  drawerEl,
  eraId = "1891",
  eraYear = Number(eraId) || 1891,
  neatline = [120, 135, 12820, 5970],
  sandboxAdapter,
  initialOverrides = null,
  getBuildingIndex,
  getTransform = null,
  spatialIndex = null,
  getViewportTransform,
  setCurateInteractionLock,
  onOverridesChanged,
  onRequestCanvasRender,
  onSelectBuilding,
  onClearSelection = null,
  onOpenStateChanged = null,
}) {
  const doc = drawerEl?.ownerDocument || globalThis.document;
  const byId = (id) => doc?.getElementById?.(id) || null;

  let overrides;
  if (initialOverrides) {
    overrides = normalizeCurationOverrides(initialOverrides);
  } else {
    overrides = loadCurationOverrides(sandboxAdapter, eraId);
    const initialIndex = getBuildingIndex?.() || null;
    if (initialIndex) {
      const { cleaned, prunedCount } = pruneOrphanedCurationOverrides(overrides, (id) =>
        Boolean(initialIndex.getBaseBuildingById(id))
      );
      if (prunedCount > 0) {
        overrides = cleaned;
        saveCurationOverrides(sandboxAdapter, eraId, overrides);
      }
    }
  }
  let isOpen = false;
  let activeBuildingId = null;
  let mode = "inspect"; // "inspect" | "pin_circle" | "reshape_poly" | "draw_new"
  let draftPoly = null;
  let draftCircle = null;
  let draggingVertexIdx = -1;
  let exportResetTimer = null;
  const controllerAbort = new AbortController();
  const { signal } = controllerAbort;

  const [NX0, NY0, NX1, NY1] = neatline;
  const clampPx = (x, y) => [
    Math.round(Math.max(NX0 + 2, Math.min(NX1 - 2, x))),
    Math.round(Math.max(NY0 + 2, Math.min(NY1 - 2, y))),
  ];

  const statsEl = byId("curate-stats-readout");
  const targetLabelEl = byId("curate-target-id");
  const titleInput = byId("curate-input-title");
  const addrInput = byId("curate-input-addr");
  const natureInput = byId("curate-input-nature");
  const radiusInput = byId("curate-input-radius");
  const radiusReadoutEl = byId("curate-radius-readout");
  const tierSelect = byId("curate-select-tier");
  const statusSelect = byId("curate-select-status");
  const saveBtn = byId("btn-curate-save");
  const pinCircleBtn = byId("btn-curate-pin-circle");
  const reshapeBtn = byId("btn-curate-reshape");
  const drawNewBtn = byId("btn-curate-draw-new");
  const exportBtn = byId("btn-curate-export");
  const resetBtn = byId("btn-curate-reset");
  const closeBtn = byId("btn-close-curate");
  const statusMsgEl = byId("curate-feedback-msg");

  function syncRadiusControls(rVal) {
    const cleanR = clampCuratedRadiusPx(rVal);
    if (radiusInput) radiusInput.value = String(cleanR);
    if (radiusReadoutEl) radiusReadoutEl.textContent = `${cleanR} px`;
    return cleanR;
  }

  function setFeedback(msg) {
    if (statusMsgEl) statusMsgEl.textContent = msg;
  }

  function updateStatsBadge() {
    const cnt = countCurationOverrides(overrides);
    if (statsEl) {
      statsEl.textContent = `${cnt} Curated Override${cnt === 1 ? "" : "s"} Saved`;
    }
    const topBadge = byId("curate-count-badge");
    if (topBadge) {
      topBadge.textContent = String(cnt);
    }
  }

  function syncLockMode() {
    if (!isOpen) {
      setCurateInteractionLock?.("none");
    } else if (draggingVertexIdx >= 0) {
      setCurateInteractionLock?.("vertex_drag");
    } else if (mode === "reshape_poly" || mode === "draw_new" || mode === "pin_circle") {
      setCurateInteractionLock?.("geometry_edit");
    } else {
      setCurateInteractionLock?.("nodblclick");
    }
  }

  function setEditMode(nextMode) {
    mode = nextMode;
    pinCircleBtn?.classList.toggle("active", mode === "pin_circle");
    reshapeBtn?.classList.toggle("active", mode === "reshape_poly");
    drawNewBtn?.classList.toggle("active", mode === "draw_new");
    syncLockMode();
  }

  function restoreDraftGeometryFromBuilding(bld, fallbackRadius = null) {
    const curR = syncRadiusControls(
      fallbackRadius !== null
        ? fallbackRadius
        : isValidRadiusPx(bld?.rPx)
          ? bld.rPx
          : DEFAULT_CURATED_CIRCLE_RADIUS_PX
    );
    draftPoly =
      Array.isArray(bld?.poly) && bld.poly.length >= MIN_POLYGON_VERTICES
        ? bld.poly.map((p) => [p[0], p[1]])
        : null;
    draftCircle =
      !draftPoly && Array.isArray(bld?.px) && bld.px.length >= 2
        ? { px: [bld.px[0], bld.px[1]], rPx: curR }
        : null;
  }

  function populateFormFromBuilding(bld) {
    if (!bld) {
      activeBuildingId = null;
      if (targetLabelEl) {
        targetLabelEl.textContent = `Click any verified place on the ${eraYear} print to edit, or click + Pin Circle`;
      }
      if (titleInput) titleInput.value = "";
      if (addrInput) addrInput.value = "";
      if (natureInput) natureInput.value = "";
      syncRadiusControls(DEFAULT_CURATED_CIRCLE_RADIUS_PX);
      if (tierSelect) tierSelect.value = "1";
      if (statusSelect) statusSelect.value = "survivor";
      draftPoly = null;
      draftCircle = null;
      setEditMode("inspect");
      onRequestCanvasRender?.();
      return;
    }

    activeBuildingId = bld.id;
    if (targetLabelEl) {
      targetLabelEl.textContent = `Editing ${bld.id} (${bld.px[0]}, ${bld.px[1]} px)`;
    }
    if (titleInput) titleInput.value = bld.title || "";
    if (addrInput) addrInput.value = bld.addr || "";
    if (natureInput) natureInput.value = bld.nature || "";
    if (tierSelect) tierSelect.value = String(bld.tier || 1);
    if (statusSelect) statusSelect.value = bld.status || "vanished";
    restoreDraftGeometryFromBuilding(bld);
    if (
      mode === "draw_new" ||
      mode === "pin_circle" ||
      (mode === "reshape_poly" && !draftPoly)
    ) {
      setEditMode("inspect");
    } else {
      syncLockMode();
    }
    onRequestCanvasRender?.();
  }

  function openForBuilding(bld = null) {
    isOpen = true;
    drawerEl?.classList.add("open");
    if (bld) {
      populateFormFromBuilding(bld);
    } else if (activeBuildingId) {
      const cur = getBuildingIndex?.()?.getBuildingById(activeBuildingId);
      populateFormFromBuilding(cur);
    } else {
      populateFormFromBuilding(null);
    }
    syncLockMode();
    updateStatsBadge();
    onOpenStateChanged?.(true);
  }

  function close() {
    isOpen = false;
    draftPoly = null;
    draftCircle = null;
    draggingVertexIdx = -1;
    drawerEl?.classList.remove("open");
    setEditMode("inspect");
    onRequestCanvasRender?.();
    onOpenStateChanged?.(false);
  }

  function toggle(bld = null) {
    if (isOpen) close();
    else openForBuilding(bld);
  }

  function handleSaveCurrent() {
    if (mode === "pin_circle") {
      if (!draftCircle || !Array.isArray(draftCircle.px)) {
        setFeedback(`Click the center of the building on the ${eraYear} print first.`);
        return;
      }
      const cleanR = clampCuratedRadiusPx(radiusInput?.value ?? draftCircle.rPx);
      const projected = projectCuratedPointMetadata(draftCircle.px[0], draftCircle.px[1], cleanR, {
        getTransform,
        getBuildingIndex,
        spatialIndex,
      });
      if (!projected) {
        setFeedback("Invalid target center; click inside the lithograph.");
        return;
      }
      const newId = makeCuratedBuildingId(eraId);
      const cleanAddr = (addrInput?.value || `Curated ${eraYear} Address`).trim();
      const newRec = {
        id: newId,
        tier: Number(tierSelect?.value || 1),
        px: projected.px,
        rPx: projected.rPx,
        blockId: projected.blockId,
        bordenBlock: projected.bordenBlock,
        ...(projected.face ? { face: projected.face } : {}),
        addr: cleanAddr,
        street: deriveStreetFromAddress(cleanAddr),
        ward: projected.ward,
        title: (titleInput?.value || `Curated ${eraYear} Building`).trim(),
        nature: (natureInput?.value || "Curated Historic Structure").trim(),
        storiesEst: 2,
        status: statusSelect?.value || "vanished",
        lngLat: projected.lngLat,
      };
      overrides = addCuratedBuilding(overrides, newRec);
      saveCurationOverrides(sandboxAdapter, eraId, overrides);
      setEditMode("inspect");
      updateStatsBadge();
      onOverridesChanged?.(overrides);
      const added = getBuildingIndex?.()?.getBuildingById(newId);
      if (added) {
        populateFormFromBuilding(added);
        onSelectBuilding?.(added, false);
      }
      setFeedback(`Pinned circular place ${newId} (r=${projected.rPx} px).`);
      return;
    }

    if (mode === "draw_new") {
      if (!Array.isArray(draftPoly) || draftPoly.length < MIN_POLYGON_VERTICES) {
        setFeedback(`Click at least ${MIN_POLYGON_VERTICES} corners on the ${eraYear} map to finish a new building.`);
        return;
      }
      const projected = projectCuratedPolygonMetadata(draftPoly, {
        getTransform,
        getBuildingIndex,
        spatialIndex,
      });
      if (!projected) {
        setFeedback(`Polygon corners are self-intersecting, collinear, or too small; click ${MIN_POLYGON_VERTICES}+ corners.`);
        return;
      }
      const newId = makeCuratedBuildingId(eraId);
      const cleanAddr = (addrInput?.value || `Curated ${eraYear} Address`).trim();
      const newRec = {
        id: newId,
        tier: Number(tierSelect?.value || 1),
        px: projected.px,
        poly: projected.poly,
        blockId: projected.blockId,
        bordenBlock: projected.bordenBlock,
        ...(projected.face ? { face: projected.face } : {}),
        addr: cleanAddr,
        street: deriveStreetFromAddress(cleanAddr),
        ward: projected.ward,
        title: (titleInput?.value || `Curated ${eraYear} Building`).trim(),
        nature: (natureInput?.value || "Curated Historic Structure").trim(),
        storiesEst: 2,
        status: statusSelect?.value || "vanished",
        lngLat: projected.lngLat,
      };
      overrides = addCuratedBuilding(overrides, newRec);
      saveCurationOverrides(sandboxAdapter, eraId, overrides);
      setEditMode("inspect");
      updateStatsBadge();
      onOverridesChanged?.(overrides);
      const added = getBuildingIndex?.()?.getBuildingById(newId);
      if (added) {
        populateFormFromBuilding(added);
        onSelectBuilding?.(added, false);
      }
      setFeedback(`Added building ${newId}.`);
      return;
    }

    if (!activeBuildingId) {
      setFeedback(`Select a building on the ${eraYear} drawing first.`);
      return;
    }

    const existingBld = getBuildingIndex?.()?.getBuildingById(activeBuildingId) || null;
    const addedTarget = overrides.addedBuildings.find((b) => b.id === activeBuildingId) || null;
    const prevPatch = addedTarget || overrides.buildings[activeBuildingId] || {};
    const nextTitle = (titleInput?.value || "").trim();
    const nextAddr = (addrInput?.value || "").trim();
    const nextNature = (natureInput?.value || "").trim();

    const patch = {
      tier: Number(tierSelect?.value || 1),
      status: statusSelect?.value || "vanished",
    };
    if (nextTitle.length > 0) {
      if (!existingBld || nextTitle !== (existingBld.title || "") || prevPatch.title !== undefined) {
        patch.title = nextTitle;
      }
    } else if (prevPatch.title !== undefined) {
      patch.title = null;
    }
    if (nextAddr.length > 0) {
      if (!existingBld || nextAddr !== (existingBld.addr || "") || prevPatch.addr !== undefined) {
        patch.addr = nextAddr;
        patch.street = deriveStreetFromAddress(nextAddr);
      }
    } else if (prevPatch.addr !== undefined) {
      patch.addr = null;
      patch.street = null;
    }
    if (nextNature.length > 0) {
      if (!existingBld || nextNature !== (existingBld.nature || "") || prevPatch.nature !== undefined) {
        patch.nature = nextNature;
      }
    } else if (prevPatch.nature !== undefined) {
      patch.nature = null;
    }

    if (Array.isArray(draftPoly) && draftPoly.length >= MIN_POLYGON_VERTICES) {
      const polyChanged =
        !existingBld || JSON.stringify(existingBld.poly) !== JSON.stringify(draftPoly);
      if (polyChanged || mode === "reshape_poly") {
        const projected = projectCuratedPolygonMetadata(draftPoly, {
          getTransform,
          getBuildingIndex,
          spatialIndex,
          fallbackWard: existingBld?.ward || "Houston",
        });
        if (!projected) {
          setFeedback(
            "Reshaped corners are self-intersecting, collinear, or too small; keep non-zero polygon area."
          );
          return;
        }
        patch.poly = projected.poly;
        patch.px = projected.px;
        patch.lngLat = projected.lngLat;
        patch.ward = projected.ward;
        patch.blockId = projected.blockId;
        if (projected.bordenBlock !== null) {
          patch.bordenBlock = projected.bordenBlock;
        } else if (!projected.blockId) {
          patch.bordenBlock = null;
        }
        if (projected.blockId !== (existingBld?.blockId || "") || !existingBld?.face) {
          if (projected.face) {
            patch.face = projected.face;
          } else if (!projected.blockId) {
            patch.face = null;
          }
        }
      }
    } else if (draftCircle && Array.isArray(draftCircle.px)) {
      const nextR = clampCuratedRadiusPx(radiusInput?.value ?? draftCircle.rPx);
      const centerChanged =
        !existingBld ||
        !Array.isArray(existingBld.px) ||
        existingBld.px[0] !== draftCircle.px[0] ||
        existingBld.px[1] !== draftCircle.px[1];
      const radiusChanged = !existingBld || existingBld.rPx !== nextR;
      if (centerChanged || radiusChanged) {
        patch.rPx = nextR;
      }
      if (centerChanged) {
        const projected = projectCuratedPointMetadata(draftCircle.px[0], draftCircle.px[1], nextR, {
          getTransform,
          getBuildingIndex,
          spatialIndex,
          fallbackWard: existingBld?.ward || "Houston",
        });
        if (projected) {
          patch.px = projected.px;
          patch.lngLat = projected.lngLat;
          patch.ward = projected.ward;
          patch.blockId = projected.blockId;
          if (projected.bordenBlock !== null) {
            patch.bordenBlock = projected.bordenBlock;
          } else if (!projected.blockId) {
            patch.bordenBlock = null;
          }
          if (projected.blockId !== (existingBld?.blockId || "") || !existingBld?.face) {
            if (projected.face) {
              patch.face = projected.face;
            } else if (!projected.blockId) {
              patch.face = null;
            }
          }
        }
      }
    }

    const bIdxNow = getBuildingIndex?.() || null;
    const baseBld = bIdxNow?.getBaseBuildingById?.(activeBuildingId) || null;
    overrides = upsertBuildingOverride(overrides, activeBuildingId, patch, {
      baseBlockId: baseBld
        ? baseBld.blockId || ""
        : existingBld
          ? existingBld.blockId || ""
          : null,
      blockById: bIdxNow,
    });
    saveCurationOverrides(sandboxAdapter, eraId, overrides);
    updateStatsBadge();
    onOverridesChanged?.(overrides);
    const updated = getBuildingIndex?.()?.getBuildingById(activeBuildingId);
    if (updated) {
      populateFormFromBuilding(updated);
      onSelectBuilding?.(updated, false);
    }
    setFeedback(`Saved override for ${activeBuildingId}.`);
  }

  saveBtn?.addEventListener("click", handleSaveCurrent, { signal });

  radiusInput?.addEventListener(
    "input",
    () => {
      const cleanR = syncRadiusControls(radiusInput.value);
      if (draftCircle) {
        draftCircle = { ...draftCircle, rPx: cleanR };
        onRequestCanvasRender?.();
      }
    },
    { signal }
  );

  pinCircleBtn?.addEventListener(
    "click",
    () => {
      if (mode === "pin_circle") {
        draftCircle = null;
        setEditMode("inspect");
        setFeedback("Canceled circle pinning.");
      } else {
        activeBuildingId = null;
        draftPoly = null;
        draftCircle = null;
        setEditMode("pin_circle");
        const cleanR = syncRadiusControls(radiusInput?.value ?? DEFAULT_CURATED_CIRCLE_RADIUS_PX);
        if (targetLabelEl) {
          targetLabelEl.textContent = `Click building center on ${eraYear} print (radius ${cleanR} px)`;
        }
        if (titleInput && !titleInput.value) titleInput.value = `Identified ${eraYear} Building`;
        if (addrInput && !addrInput.value) addrInput.value = `Historic ${eraYear} Block`;
        if (natureInput && !natureInput.value) natureInput.value = "Historic Structure";
        setFeedback("Click once on the building center, adjust the radius slider, then click Save Override.");
      }
      onRequestCanvasRender?.();
    },
    { signal }
  );

  reshapeBtn?.addEventListener(
    "click",
    () => {
      if (!activeBuildingId) {
        setFeedback("Select a building first to drag its polygon corners.");
        return;
      }
      const existingBld = getBuildingIndex?.()?.getBuildingById(activeBuildingId) || null;
      const nextMode = mode === "reshape_poly" ? "inspect" : "reshape_poly";
      if (
        nextMode === "reshape_poly" &&
        (!Array.isArray(draftPoly) || draftPoly.length < MIN_POLYGON_VERTICES) &&
        existingBld?.px
      ) {
        const [cx, cy] = existingBld.px;
        const r = isValidRadiusPx(existingBld.rPx) ? existingBld.rPx : DEFAULT_CURATED_CIRCLE_RADIUS_PX;
        draftPoly = [
          clampPx(cx - r, cy - r),
          clampPx(cx + r, cy - r),
          clampPx(cx + r, cy + r),
          clampPx(cx - r, cy + r),
        ];
        draftCircle = null;
      } else if (nextMode === "inspect" && existingBld) {
        // Restore native circle (or original polygon) draft state cleanly so canceling reshape never
        // silently converts a circle-native place into a synthesized 4-corner square polygon on Save.
        const desiredR =
          radiusInput && radiusInput.value !== "" ? radiusInput.value : existingBld.rPx;
        restoreDraftGeometryFromBuilding(existingBld, desiredR);
      }
      setEditMode(nextMode);
      setFeedback(
        mode === "reshape_poly"
          ? `Drag any green corner handle on the ${eraYear} map, then click Save Override.`
          : "Vertex reshape off."
      );
      onRequestCanvasRender?.();
    },
    { signal }
  );

  drawNewBtn?.addEventListener(
    "click",
    () => {
      if (mode === "draw_new") {
        draftPoly = null;
        setEditMode("inspect");
        setFeedback("Canceled new polygon drawing.");
      } else {
        activeBuildingId = null;
        draftPoly = [];
        draftCircle = null;
        setEditMode("draw_new");
        if (targetLabelEl) targetLabelEl.textContent = `Click ${MIN_POLYGON_VERTICES}+ building corners on the ${eraYear} drawing`;
        if (titleInput && !titleInput.value) titleInput.value = `Identified ${eraYear} Building`;
        if (addrInput && !addrInput.value) addrInput.value = `Historic ${eraYear} Block`;
        if (natureInput && !natureInput.value) natureInput.value = "Historic Structure";
        setFeedback("Click corners around the drawn building, then click Save Override.");
      }
      onRequestCanvasRender?.();
    },
    { signal }
  );

  exportBtn?.addEventListener(
    "click",
    async () => {
      const { clipboardResult } = await exportCurationJson(sandboxAdapter, eraId, overrides);
      if (signal.aborted) return;
      if (exportBtn) {
        const orig = exportBtn.dataset?.defaultLabel || exportBtn.textContent;
        if (exportBtn.dataset && !exportBtn.dataset.defaultLabel) {
          exportBtn.dataset.defaultLabel = orig;
        }
        exportBtn.textContent = clipboardResult.ok ? "\u2713 Copied!" : "JSON Ready";
        if (exportResetTimer !== null) clearTimeout(exportResetTimer);
        exportResetTimer = setTimeout(() => {
          exportResetTimer = null;
          if (!signal.aborted) {
            exportBtn.textContent = orig;
          }
        }, 1600);
      }
      setFeedback(
        clipboardResult.ok
          ? "Copied curation overrides JSON to clipboard."
          : "Prepared curation JSON in memory."
      );
    },
    { signal }
  );

  resetBtn?.addEventListener(
    "click",
    () => {
      const prevId = activeBuildingId;
      overrides = createEmptyCurationOverrides();
      saveCurationOverrides(sandboxAdapter, eraId, overrides);
      updateStatsBadge();
      onOverridesChanged?.(overrides);
      if (prevId) {
        const resetBld = getBuildingIndex?.()?.getBuildingById(prevId);
        populateFormFromBuilding(resetBld);
        if (resetBld) {
          onSelectBuilding?.(resetBld, false);
        } else {
          onClearSelection?.();
        }
      } else {
        draftPoly = null;
        draftCircle = null;
        setEditMode("inspect");
        onRequestCanvasRender?.();
      }
      setFeedback("Cleared local curation overrides.");
    },
    { signal }
  );

  closeBtn?.addEventListener("click", close, { signal });

  function handlePointerEvent(type, { px, py, screenX, screenY }) {
    if (!isOpen) return false;

    if (type === "pointerdown") {
      if (mode === "reshape_poly" && Array.isArray(draftPoly) && draftPoly.length >= MIN_POLYGON_VERTICES) {
        const vp = getViewportTransform?.();
        if (vp) {
          for (let i = 0; i < draftPoly.length; i++) {
            const vx = vp.offsetX + draftPoly[i][0] * vp.scale;
            const vy = vp.offsetY + draftPoly[i][1] * vp.scale;
            if (Math.hypot(vx - screenX, vy - screenY) <= 13) {
              draggingVertexIdx = i;
              syncLockMode();
              onRequestCanvasRender?.();
              return true;
            }
          }
        }
      } else if (mode === "pin_circle") {
        const cleanR = clampCuratedRadiusPx(radiusInput?.value ?? DEFAULT_CURATED_CIRCLE_RADIUS_PX);
        draftCircle = { px: clampPx(px, py), rPx: cleanR };
        if (targetLabelEl) {
          targetLabelEl.textContent = `Pinning center (${draftCircle.px[0]}, ${draftCircle.px[1]} px, r=${cleanR} px)`;
        }
        setFeedback(`Center placed at (${draftCircle.px[0]}, ${draftCircle.px[1]} px). Click Save Override.`);
        onRequestCanvasRender?.();
        return true;
      } else if (mode === "draw_new") {
        draftPoly = [...(draftPoly || []), clampPx(px, py)];
        setFeedback(`${draftPoly.length} corner${draftPoly.length === 1 ? "" : "s"} placed.`);
        onRequestCanvasRender?.();
        return true;
      }
      return false;
    }

    if (type === "pointermove") {
      if (draggingVertexIdx >= 0 && Array.isArray(draftPoly)) {
        draftPoly[draggingVertexIdx] = clampPx(px, py);
        onRequestCanvasRender?.();
        return true;
      }
      return false;
    }

    if (type === "pointerup") {
      if (draggingVertexIdx >= 0) {
        draggingVertexIdx = -1;
        syncLockMode();
        onRequestCanvasRender?.();
        return true;
      }
    }
    return false;
  }

  function destroy() {
    controllerAbort.abort();
    if (exportResetTimer !== null) {
      clearTimeout(exportResetTimer);
      exportResetTimer = null;
    }
    isOpen = false;
    activeBuildingId = null;
    draftPoly = null;
    draftCircle = null;
    draggingVertexIdx = -1;
    mode = "inspect";
    drawerEl?.classList.remove("open");
    byId("btn-curate")?.classList.remove("calib-active");
    pinCircleBtn?.classList.remove("active");
    reshapeBtn?.classList.remove("active");
    drawNewBtn?.classList.remove("active");
    if (exportBtn?.dataset?.defaultLabel) {
      exportBtn.textContent = exportBtn.dataset.defaultLabel;
    }
    if (titleInput) titleInput.value = "";
    if (addrInput) addrInput.value = "";
    if (natureInput) natureInput.value = "";
    if (tierSelect) tierSelect.value = "1";
    if (statusSelect) statusSelect.value = "survivor";
    syncRadiusControls(DEFAULT_CURATED_CIRCLE_RADIUS_PX);
    setFeedback("");
    setCurateInteractionLock?.("none");
  }

  updateStatsBadge();

  return {
    isOpen: () => isOpen,
    getMode: () => mode,
    getOverrides: () => overrides,
    getOverlayState: () =>
      isOpen && (mode === "reshape_poly" || mode === "draw_new" || mode === "pin_circle" || draftCircle)
        ? { draftPoly, draftCircle, activeVertexIndex: draggingVertexIdx }
        : null,
    openForBuilding,
    populateFormFromBuilding,
    handleSaveCurrent,
    close,
    toggle,
    handlePointerEvent,
    destroy,
  };
}
