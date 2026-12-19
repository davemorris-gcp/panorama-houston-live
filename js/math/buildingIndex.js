/**
 * Zero-DOM 2D Uniform Spatial Hash, Street-First Planar Block Polygons & Singularity-Free
 * Bilinear Quad Projection, Discriminated Circle-vs-Polygon Geometry, Deterministic Compact
 * Hydration & Curation Index (V5.0).
 *
 * Coordinate-Space, Hydration & Algebraic Preconditions:
 * 1. Master Pixel Space (`px`, `py`): Unscaled integer/float coordinates on the `IMG_W x IMG_H`
 *    archival master (`[12941, 8272]` on 1891 Westyard; perspective neatline `[120, 135, 12820, 5970]`).
 *    Note that OpenSeadragon viewport space normalizes BOTH X and Y by `IMG_W` (`vpX = px / IMG_W`,
 *    `vpY = py / IMG_W`), so callers must convert viewport points to master pixels before querying.
 * 2. Dual Block Geometry (`polygonPx` + `quadPx`/`quadLngLat`) & Numbering: Each block in
 *    `<era>_street_lattice.json` defines `quadPx` and `quadLngLat` as 4 strictly convex clockwise
 *    corners `[P00, P10, P11, P01]` for singularity-free bilinear UV projection, plus an optional
 *    exact planar arrangement boundary `polygonPx` (`>= 3` vertices, `MIN_BLOCK_POLYGON_VERTICES`,
 *    covering triangular gore blocks and 3..8-sided curved or multi-segment polygons of 3..9+
 *    vertices). When `polygonPx` is present and valid, pixel-space hit-testing, outline rendering,
 *    and shoelace centroiding treat `polygonPx` as authoritative while retaining `quadPx` ->
 *    `quadLngLat` for bilinear projection.
 * 3. Discriminated Circle vs. Custom-Polygon Geometry: Pack-generated verified places emit
 *    circle-native `px: [cx, cy]` + bounded integer `rPx` (omitting `poly`), while legacy or
 *    user-reshaped custom footprints carry an explicit `poly` (`>= 4` vertices, `MIN_POLYGON_VERTICES`).
 *    Precedence: render and hit-test as a polygon only when a valid `poly` is present; otherwise
 *    execute circle-native `(px, rPx)` paths with unified `[cx - rPx, cy - rPx, cx + rPx, cy + rPx]`
 *    bounds inserted into every overlapping `128 px` spatial-hash cell (`SPATIAL_CELL_PX`).
 * 4. Overlap-Safe Circle Hit-Testing: Strict interior hits (`dist <= rPx`) always outrank padded
 *    outer-halo hits (`rPx < dist <= rPx + padPx`). Among overlapping strict interior circle hits,
 *    tight core clicks (`dist <= min(rPx, 12)`) and smallest normalized center distance (`dist / rPx`)
 *    outrank Tier tie-breaks so large Tier-1 circles never swallow adjacent storefronts.
 * 5. Compact Tier-3 & Sanborn Lot Hydration: Verified Sanborn lot records carry `tCode`, optional
 *    `oCode`, optional `specialId`, optional `sNum`, optional `sPt: [year, sheet, sx, sy]`, optional
 *    `sanbornDetails` (folded interior-room labels on whole- or partial-block landmarks), `blockId`,
 *    and `face`. `hydrateCompactBuildingRecord` reconstructs defaults identically to Python BEFORE
 *    applying curation overrides, and `indexResolvedBuildings` rebuilds `spatialGrid`, `byId`, and
 *    `buildingsByBlockId` atomically on every load or `applyBuildingCurationOverrides` call.
 * 6. Pure Zero-DOM Contract: Contains zero references to `window`, `document`, `localStorage`,
 *    `OpenSeadragon`, or `maplibregl`. Browser persistence lives in `ui/curationController.js` via
 *    `shim/sandboxAdapter.js`.
 */

import {
  BLOCK_NEAR_EDGE_PAD_PX,
  DEFAULT_STREET_WIDTH_PX,
  DRAWN_BUILDING_RADIUS_PX_RANGE,
  HYDRATION_SEED_KEYS as SCHEMA_HYDRATION_SEED_KEYS,
  MAX_SANBORN_DETAILS_ITEMS,
  MIN_BLOCK_POLYGON_AREA_PX2,
  MIN_BLOCK_POLYGON_VERTICES,
  MIN_POLYGON_VERTICES,
  NULLABLE_BUILDING_PATCH_KEYS as SCHEMA_NULLABLE_BUILDING_PATCH_KEYS,
  QUAD_NEAR_OVERFLOW_TOL,
  SCHEMA_OCCUPANCY_CATALOG,
  SCHEMA_TYPOLOGY_CATALOG,
  UNNAMED_STREET_FALLBACK,
} from "./schemaCatalogs.js";
import { pointInRing } from "./spatialIndex.js";

const VALIDATED_OUTLINE_CACHE = new WeakMap();
const UNNAMED_STREET_FALLBACK_LOWER = UNNAMED_STREET_FALLBACK.toLowerCase();

export const SPATIAL_CELL_PX = 128;
const GEO_GRID_DIM = 32;
const EMPTY_COMPLEX_CATALOG = Object.freeze({});
const MIN_RADIUS_PX = DRAWN_BUILDING_RADIUS_PX_RANGE[0];
const MAX_RADIUS_PX = DRAWN_BUILDING_RADIUS_PX_RANGE[1];
const TARGET_CARDINAL_ANGLES = Object.freeze([
  0.75 * Math.PI, // NW (+135 deg in East=+x, North=+y)
  0.25 * Math.PI, // NE (+45 deg)
  -0.25 * Math.PI, // SE (-45 deg)
  -0.75 * Math.PI, // SW (-135 deg)
]);
const CARDINAL_EDGE_CODES = Object.freeze(["N", "E", "S", "W"]);

export const DEFAULT_TYPOLOGY_CATALOG = SCHEMA_TYPOLOGY_CATALOG;
const BLOCK_CLEARED_LOT_KEYS = Object.freeze([
  "sPt",
  "specialId",
  "sNum",
  "oCode",
  "sanbornDetails",
  "wholeBlock",
]);
const BLOCK_REDERIVED_KEYS = Object.freeze(["bordenBlock", "face", "ward"]);
const BLOCK_SCOPED_RESET_KEYS = Object.freeze([
  ...BLOCK_CLEARED_LOT_KEYS,
  ...BLOCK_REDERIVED_KEYS,
]);
const SEED_REDUCER_MANAGED_KEY_SET = new Set([
  ...SCHEMA_HYDRATION_SEED_KEYS,
  "blockId",
  "bordenBlock",
  "sPt",
]);
const NULLABLE_PATCH_KEY_SET = new Set(SCHEMA_NULLABLE_BUILDING_PATCH_KEYS);

function lookupBlock(blockSource, blockId) {
  if (!blockSource || !blockId) return null;
  if (typeof blockSource.getBlockById === "function") return blockSource.getBlockById(blockId) || null;
  if (blockSource instanceof Map) return blockSource.get(blockId) || null;
  return blockSource[blockId] || null;
}

/**
 * Compute the arithmetic centroid `[cx, cy]` of a 4-vertex quad (`quadPx` or `quadLngLat`).
 * Returns `null` when fewer than 4 finite coordinate pairs are provided.
 */
export function getQuadCenter(quad) {
  if (!Array.isArray(quad) || quad.length < 4) return null;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < 4; i++) {
    const pt = quad[i];
    if (!Array.isArray(pt) || pt.length < 2) return null;
    const x = Number(pt[0]);
    const y = Number(pt[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    sx += x;
    sy += y;
  }
  return [0.25 * sx, 0.25 * sy];
}

function isValidBlockPolygonPx(poly) {
  return (
    isValidPolygon(poly, MIN_BLOCK_POLYGON_VERTICES) &&
    !hasSelfIntersectingPolygonEdges(poly) &&
    polygonSignedArea(poly) > MIN_BLOCK_POLYGON_AREA_PX2
  );
}

/**
 * Return the authoritative display/hit-testing polygon for a lattice block: valid `polygonPx`
 * (`>= 3` simple vertices with area > `MIN_BLOCK_POLYGON_AREA_PX2`) when present, else `quadPx`.
 * Uses `O(1)` cached outlines on indexed blocks while validating ad-hoc unindexed objects.
 */
export function getBlockOutlinePx(blk) {
  if (!blk || typeof blk !== "object") return null;
  const cached = VALIDATED_OUTLINE_CACHE.get(blk);
  if (cached) return cached;
  if (isValidBlockPolygonPx(blk.polygonPx)) {
    return blk.polygonPx;
  }
  if (isValidPolygon(blk.quadPx, 4)) {
    return blk.quadPx;
  }
  return null;
}

/**
 * Return the authoritative display center `[cx, cy]` of a lattice block using its validated outline
 * (`polygonPx` when present, else `quadPx`).
 */
export function getBlockCenterPx(blk) {
  return blk ? getPolygonCenter(getBlockOutlinePx(blk), blk.quadPx) : null;
}

/**
 * Compute the area-weighted shoelace centroid `[cx, cy]` of an N-vertex polygon (`N >= 3`).
 * If the polygon is non-convex and its shoelace centroid falls outside `poly`, falls back to the
 * inscribed `fallbackQuad` center (when inside `poly`) before vertex mean.
 */
export function getPolygonCenter(poly, fallbackQuad = null) {
  if (isValidPolygon(poly, MIN_BLOCK_POLYGON_VERTICES)) {
    let area2 = 0;
    let cxAcc = 0;
    let cyAcc = 0;
    const n = poly.length;
    for (let i = 0; i < n; i++) {
      const x0 = Number(poly[i][0]);
      const y0 = Number(poly[i][1]);
      const x1 = Number(poly[(i + 1) % n][0]);
      const y1 = Number(poly[(i + 1) % n][1]);
      const cross = x0 * y1 - x1 * y0;
      area2 += cross;
      cxAcc += (x0 + x1) * cross;
      cyAcc += (y0 + y1) * cross;
    }
    if (Math.abs(area2) > 1e-6) {
      const cx = cxAcc / (3 * area2);
      const cy = cyAcc / (3 * area2);
      if (Number.isFinite(cx) && Number.isFinite(cy) && pointInPolygon2D(cx, cy, poly)) {
        return [cx, cy];
      }
    }
    if (fallbackQuad) {
      const qCenter = getQuadCenter(fallbackQuad);
      if (qCenter && pointInPolygon2D(qCenter[0], qCenter[1], poly)) {
        return qCenter;
      }
    }
    let sx = 0;
    let sy = 0;
    for (let i = 0; i < n; i++) {
      sx += Number(poly[i][0]);
      sy += Number(poly[i][1]);
    }
    return [sx / n, sy / n];
  }
  return fallbackQuad ? getQuadCenter(fallbackQuad) : null;
}

/**
 * Return `true` only when a block carries an actual surveyed Borden or Sanborn block number
 * (`bordenBlock != null` or non-empty `sanbornBlock`), gating canvas badges against unnumbered blocks.
 */
export function hasSurveyedBlockNumber(blk) {
  if (!blk || typeof blk !== "object") return false;
  if (Number.isInteger(blk.bordenBlock)) return true;
  return typeof blk.sanbornBlock === "string" && blk.sanbornBlock.trim().length > 0;
}

/**
 * Resolve normalized historic and modern street names plus semantic boolean flags.
 */
export function resolveStreetNames(st) {
  const historic = typeof st?.name1891 === "string" ? st.name1891.trim() : "";
  const modern = typeof st?.nameModern === "string" ? st.nameModern.trim() : "";
  const isUnnamed = !historic && !modern;
  return {
    historic,
    modern,
    isUnnamed,
    isRenamed: Boolean(historic && modern && historic !== modern),
  };
}

/**
 * Format a traced street label safely across empty unnamed streets and one-sided blank names.
 * Modes:
 * - `"short"` (default): `name1891 || nameModern || fallback`
 * - `"arrow"`: `${name1891} -> ${nameModern}` when `showModern && both non-empty && distinct`, else short
 * - `"paren"`: `${name1891} (Modern ${nameModern})` when both non-empty && distinct, else short
 */
export function formatStreetDisplayLabel(
  st,
  { mode = "short", showModern = false, fallback = "" } = {}
) {
  const { historic: n1891, modern: nMod, isUnnamed } = resolveStreetNames(st);
  if (isUnnamed) return fallback;
  if (!n1891) return nMod;
  if (!nMod || n1891 === nMod) return n1891;
  if (mode === "paren") return `${n1891} (Modern ${nMod})`;
  if (mode === "arrow" && showModern) return `${n1891} -> ${nMod}`;
  return n1891;
}

/**
 * Permute a 4-vertex quad cyclically/reflectively so `[0, 1, 2, 3]` corresponds 1:1 to
 * geographic `[NW, NE, SE, SW]` corners according to `quadLngLat` (`[lng, lat]`).
 */
const TARGET_EDGE_ANGLES = Object.freeze([
  0, // NW->NE: East
  -0.5 * Math.PI, // NE->SE: South
  Math.PI, // SE->SW: West
  0.5 * Math.PI, // SW->NW: North
]);

export function getBlockGridAzimuthDeg(blk) {
  return blk && blk.district === "borden_south" ? 35 : 0;
}

export function alignQuadToGeographicCardinalOrder(quad, quadLngLat, { gridAzimuthDeg = 0 } = {}) {
  if (!Array.isArray(quad) || quad.length < 4 || !Array.isArray(quadLngLat) || quadLngLat.length < 4) {
    return Array.isArray(quad) ? quad.slice(0, 4) : [];
  }
  const clng = 0.25 * (quadLngLat[0][0] + quadLngLat[1][0] + quadLngLat[2][0] + quadLngLat[3][0]);
  const clat = 0.25 * (quadLngLat[0][1] + quadLngLat[1][1] + quadLngLat[2][1] + quadLngLat[3][1]);
  const cosLat = Math.abs(clat) <= 89 ? Math.cos((clat * Math.PI) / 180) : 1;

  const ptsEn = [0, 1, 2, 3].map((i) => [
    (quadLngLat[i][0] - clng) * cosLat,
    quadLngLat[i][1] - clat,
  ]);
  let geoArea2 = 0;
  for (let i = 0; i < 4; i++) {
    const nxt = (i + 1) % 4;
    geoArea2 += ptsEn[i][0] * ptsEn[nxt][1] - ptsEn[nxt][0] * ptsEn[i][1];
  }
  const order = geoArea2 <= 0 ? [0, 1, 2, 3] : [0, 3, 2, 1];
  const azDeg = Number.isFinite(Number(gridAzimuthDeg)) ? Number(gridAzimuthDeg) : 0;

  let bestShift = 0;
  let bestScore = -Infinity;
  if (Math.abs(azDeg) > 1e-6) {
    // Aspect-ratio-invariant edge-direction scoring rotated clockwise by gridAzimuthDeg
    // (eliminates 90-degree corner-azimuth flips on elongated/bayou-trimmed Borden blocks).
    const rotRad = (azDeg * Math.PI) / 180;
    const edgeAngles = [0, 1, 2, 3].map((k) => {
      const p0 = ptsEn[order[k]];
      const p1 = ptsEn[order[(k + 1) % 4]];
      return Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
    });
    for (let shift = 0; shift < 4; shift++) {
      let score = 0;
      for (let m = 0; m < 4; m++) {
        score += Math.cos(edgeAngles[(shift + m) % 4] - (TARGET_EDGE_ANGLES[m] - rotRad));
      }
      if (score > bestScore) {
        bestScore = score;
        bestShift = shift;
      }
    }
  } else {
    const angles = order.map((idx) => Math.atan2(ptsEn[idx][1], ptsEn[idx][0]));
    for (let shift = 0; shift < 4; shift++) {
      let score = 0;
      for (let m = 0; m < 4; m++) {
        score += Math.cos(angles[(shift + m) % 4] - TARGET_CARDINAL_ANGLES[m]);
      }
      if (score > bestScore) {
        bestScore = score;
        bestShift = shift;
      }
    }
  }
  return [0, 1, 2, 3].map((m) => {
    const p = quad[order[(bestShift + m) % 4]];
    return [Number(p[0]), Number(p[1])];
  });
}

/**
 * Infer nearest cardinal street face (`"N" | "E" | "S" | "W"`) of a lattice block for `(px, py)`
 * in geographic `[NW, NE, SE, SW]` order (mirroring `infer_face_code_for_block` in Python).
 */
export function inferBlockFaceForPoint(blk, px, py, hintFace = "") {
  if (!blk || !Array.isArray(blk.quadPx) || blk.quadPx.length < 4) return "";
  const facesObj = blk.faces && typeof blk.faces === "object" ? blk.faces : null;
  const faceKeys = facesObj ? Object.keys(facesObj) : [];
  const hf = typeof hintFace === "string" ? hintFace.trim().toUpperCase() : "";
  if (
    (hf === "N" || hf === "E" || hf === "S" || hf === "W") &&
    (faceKeys.length === 0 || Object.prototype.hasOwnProperty.call(facesObj, hf.toLowerCase()))
  ) {
    return hf;
  }
  if (!Number.isFinite(px) || !Number.isFinite(py)) {
    return faceKeys.length > 0 ? faceKeys[0].toUpperCase() : "N";
  }
  const canonQuad = alignQuadToGeographicCardinalOrder(blk.quadPx, blk.quadLngLat, {
    gridAzimuthDeg: getBlockGridAzimuthDeg(blk),
  });
  let bestAllowedFace = "";
  let bestAllowedDistSq = Infinity;
  let bestAnyFace = "";
  let bestAnyDistSq = Infinity;
  for (let k = 0; k < 4; k++) {
    const code = CARDINAL_EDGE_CODES[k];
    const a = canonQuad[k];
    const b = canonQuad[(k + 1) % 4];
    const dSq = distSqToSegment2D(px, py, a[0], a[1], b[0], b[1]);
    if (dSq < bestAnyDistSq) {
      bestAnyDistSq = dSq;
      bestAnyFace = code;
    }
    if (
      (faceKeys.length === 0 || Object.prototype.hasOwnProperty.call(facesObj, code.toLowerCase())) &&
      dSq < bestAllowedDistSq
    ) {
      bestAllowedDistSq = dSq;
      bestAllowedFace = code;
    }
  }
  return bestAllowedFace || bestAnyFace;
}

function applyCrossBlockPatchResets(patchTarget, patch, prevBlockId, nextBlockId) {
  if (prevBlockId === null || prevBlockId === undefined || nextBlockId === prevBlockId) {
    return false;
  }
  for (const key of BLOCK_CLEARED_LOT_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) {
      patchTarget[key] = null;
    }
  }
  for (const key of BLOCK_REDERIVED_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) {
      delete patchTarget[key];
    }
  }
  return true;
}

/**
 * Pure persistence reducer for `overrides.buildings[id]`: clears intermediate-block keys when
 * returning to `baseBlockId` (including `""` corridor base buildings), emits explicit cross-block
 * null tombstones for lot-scoped keys while clearing re-derived block keys when leaving `prevBid`,
 * and preserves explicit null clears across both same-block and cross-block states.
 */
export function mergeStoredBuildingOverridePatch(prevEntry, cleanPatch, baseBlockId = null) {
  const merged = { ...(prevEntry || {}) };
  if (Object.prototype.hasOwnProperty.call(cleanPatch, "blockId")) {
    const prevBid =
      merged.blockId === null
        ? ""
        : typeof merged.blockId === "string"
          ? merged.blockId
          : typeof baseBlockId === "string"
            ? baseBlockId
            : null;
    const nextBid = typeof cleanPatch.blockId === "string" ? cleanPatch.blockId : "";
    if (typeof baseBlockId === "string" && prevBid !== nextBid && nextBid === baseBlockId) {
      for (const k of BLOCK_SCOPED_RESET_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(cleanPatch, k)) {
          delete merged[k];
        }
      }
    } else {
      applyCrossBlockPatchResets(merged, cleanPatch, prevBid, nextBid);
    }
  }
  for (const [k, v] of Object.entries(cleanPatch)) {
    if (v === null && !NULLABLE_PATCH_KEY_SET.has(k)) {
      delete merged[k];
    } else {
      merged[k] = v;
    }
  }
  return merged;
}

export function isValidSanbornPointTuple(sPt) {
  return (
    Array.isArray(sPt) &&
    sPt.length === 4 &&
    Number.isInteger(sPt[0]) &&
    sPt[0] >= 1800 &&
    sPt[0] <= 1999 &&
    Number.isInteger(sPt[1]) &&
    sPt[1] >= 1 &&
    typeof sPt[2] === "number" &&
    Number.isFinite(sPt[2]) &&
    sPt[2] >= 0 &&
    typeof sPt[3] === "number" &&
    Number.isFinite(sPt[3]) &&
    sPt[3] >= 0
  );
}

export function normalizeSanbornPointTuple(sPt) {
  return isValidSanbornPointTuple(sPt)
    ? [Math.round(sPt[0]), Math.round(sPt[1]), Number(sPt[2]), Number(sPt[3])]
    : null;
}

export function isSanbornOccupancyMatched(bld) {
  if (!bld || typeof bld !== "object") return false;
  return Boolean(
    (typeof bld.oCode === "string" && bld.oCode.length > 0) ||
      (typeof bld.specialId === "string" && bld.specialId.length > 0) ||
      (typeof bld.sNum === "string" && bld.sNum.length > 0) ||
      isValidSanbornPointTuple(bld.sPt)
  );
}

const FACE_LABELS = {
  n: "North Face",
  e: "East Face",
  s: "South Face",
  w: "West Face",
};

function cross2(ax, ay, bx, by) {
  return ax * by - ay * bx;
}

export function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function isValidCoordPair(pt) {
  return (
    Array.isArray(pt) &&
    pt.length >= 2 &&
    typeof pt[0] === "number" &&
    typeof pt[1] === "number" &&
    Number.isFinite(pt[0]) &&
    Number.isFinite(pt[1])
  );
}

function isValidPolygon(poly, minVertices = 3) {
  return Array.isArray(poly) && poly.length >= minVertices && poly.every(isValidCoordPair);
}

export function polygonSignedArea(poly) {
  if (!isValidPolygon(poly, 3)) return 0;
  let sum = 0;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const [x0, y0] = poly[i];
    const [x1, y1] = poly[(i + 1) % n];
    sum += x0 * y1 - x1 * y0;
  }
  return 0.5 * sum;
}

export function computePolygonBounds(poly) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < poly.length; i++) {
    const x = poly[i][0];
    const y = poly[i][1];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

export function pointInPolygon2D(x, y, poly) {
  return pointInRing(x, y, poly);
}

export function hitTestVignette(vignettes, px, py) {
  if (!Array.isArray(vignettes)) return null;
  for (const vig of vignettes) {
    if (!Array.isArray(vig.cropRect) || vig.cropRect.length < 4) continue;
    const [vx, vy, vw, vh] = vig.cropRect;
    if (px >= vx && px <= vx + vw && py >= vy && py <= vy + vh) {
      return vig;
    }
  }
  return null;
}

export function distSqToSegment2D(px, py, x0, y0, x1, y1) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-9) {
    const ex = px - x0;
    const ey = py - y0;
    return ex * ex + ey * ey;
  }
  const t = clamp01(((px - x0) * dx + (py - y0) * dy) / lenSq);
  const projX = x0 + t * dx;
  const projY = y0 + t * dy;
  const rx = px - projX;
  const ry = py - projY;
  return rx * rx + ry * ry;
}

export function orientClockwiseValidPolygon(
  poly,
  { minVertices = MIN_POLYGON_VERTICES, minArea = 0, roundInt = false } = {}
) {
  if (!isValidPolygon(poly, minVertices)) return null;
  let oriented = roundInt
    ? poly.map((p) => [Math.round(Number(p[0])), Math.round(Number(p[1]))])
    : poly.map((p) => [Number(p[0]), Number(p[1])]);
  if (hasSelfIntersectingPolygonEdges(oriented)) return null;
  const signed = polygonSignedArea(oriented);
  if (!Number.isFinite(signed)) return null;
  const absArea = Math.abs(signed);
  if (minArea > 0 ? absArea < minArea : !(absArea > 0)) return null;
  if (signed < 0) {
    oriented = [oriented[0], ...oriented.slice(1).reverse()];
    const flipped = polygonSignedArea(oriented);
    if (!Number.isFinite(flipped) || (minArea > 0 ? flipped < minArea : !(flipped > 0))) {
      return null;
    }
  }
  return oriented;
}

export function minDistSqToPolygonEdges(px, py, poly) {
  if (!Array.isArray(poly) || !Number.isFinite(px) || !Number.isFinite(py)) {
    throw new TypeError("minDistSqToPolygonEdges expects (px: number, py: number, poly: Array)");
  }
  let best = Infinity;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const dSq = distSqToSegment2D(px, py, a[0], a[1], b[0], b[1]);
    if (dSq < best) best = dSq;
  }
  return best;
}

/**
 * Evaluate bilinear interpolation `B(u, v)` on `[P00, P10, P11, P01]`.
 */
export function evalBilinearQuad(quad, u, v) {
  const [p00, p10, p11, p01] = quad;
  const w00 = (1 - u) * (1 - v);
  const w10 = u * (1 - v);
  const w11 = u * v;
  const w01 = (1 - u) * v;
  return [
    w00 * p00[0] + w10 * p10[0] + w11 * p11[0] + w01 * p01[0],
    w00 * p00[1] + w10 * p10[1] + w11 * p11[1] + w01 * p01[1],
  ];
}

/**
 * Invert `B(u, v) = [qx, qy]` on a convex quad `[P00, P10, P11, P01]` without parallel-edge
 * or trapezoid vanishing-point apex singularities. Returns `[u, v]` or `null` if unverified.
 */
export function invertBilinearQuad(quad, qx, qy) {
  if (!isValidPolygon(quad, 4)) return null;
  const [p00, p10, p11, p01] = quad;

  const ex = p10[0] - p00[0];
  const ey = p10[1] - p00[1];
  const fx = p01[0] - p00[0];
  const fy = p01[1] - p00[1];
  const gx = p00[0] - p10[0] + p11[0] - p01[0];
  const gy = p00[1] - p10[1] + p11[1] - p01[1];
  const hx = qx - p00[0];
  const hy = qy - p00[1];

  const scaleSq = Math.max(1e-24, ex * ex + ey * ey + fx * fx + fy * fy);
  const scale = Math.sqrt(scaleSq);
  const epsLen = Math.max(1e-14, 1e-9 * scale);

  const k2 = cross2(gx, gy, fx, fy);
  const k1 = cross2(ex, ey, fx, fy) + cross2(hx, hy, gx, gy);
  const k0 = cross2(hx, hy, ex, ey);

  let u = Infinity;
  let v = Infinity;

  const solveUFromV = (vCand) => {
    const dux = ex + vCand * gx;
    const duy = ey + vCand * gy;
    if (Math.abs(dux) >= Math.abs(duy)) {
      if (Math.abs(dux) > epsLen) return (hx - vCand * fx) / dux;
      return Math.abs(hx - vCand * fx) <= epsLen ? 0 : Infinity;
    }
    if (Math.abs(duy) > epsLen) return (hy - vCand * fy) / duy;
    return Math.abs(hy - vCand * fy) <= epsLen ? 0 : Infinity;
  };

  if (Math.abs(k2) < 1e-8 * scaleSq) {
    if (Math.abs(k1) < 1e-11 * scaleSq) return null;
    v = -k0 / k1;
    u = solveUFromV(v);
  } else {
    const disc = k1 * k1 - 4 * k2 * k0;
    if (disc < -1e-7 * scaleSq * scaleSq) return null;
    const sqrtDisc = Math.sqrt(Math.max(0, disc));
    const v1 = (-k1 - sqrtDisc) / (2 * k2);
    const v2 = (-k1 + sqrtDisc) / (2 * k2);
    const u1 = solveUFromV(v1);
    const u2 = solveUFromV(v2);
    const err1 = Number.isFinite(u1) ? Math.max(0, -u1, u1 - 1, -v1, v1 - 1) : Infinity;
    const err2 = Number.isFinite(u2) ? Math.max(0, -u2, u2 - 1, -v2, v2 - 1) : Infinity;
    if (err1 <= err2) {
      u = u1;
      v = v1;
    } else {
      u = u2;
      v = v2;
    }
  }

  if (!Number.isFinite(u) || !Number.isFinite(v)) return null;

  for (let step = 0; step < 2; step++) {
    const [bx, by] = evalBilinearQuad(quad, u, v);
    const rx = bx - qx;
    const ry = by - qy;
    if (rx * rx + ry * ry < 1e-18 * scaleSq) break;
    const jux = ex + v * gx;
    const juy = ey + v * gy;
    const jvx = fx + u * gx;
    const jvy = fy + u * gy;
    const det = jux * jvy - juy * jvx;
    if (Math.abs(det) < 1e-12 * scaleSq) break;
    u -= (jvy * rx - jvx * ry) / det;
    v -= (-juy * rx + jux * ry) / det;
  }

  if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
  const [chkX, chkY] = evalBilinearQuad(quad, u, v);
  if ((chkX - qx) * (chkX - qx) + (chkY - qy) * (chkY - qy) > 1e-6 * scaleSq) return null;
  return [u, v];
}

function projectNearestQuadEdgeUv(quad, qx, qy) {
  let bestDistSq = Infinity;
  let bestU = 0.5;
  let bestV = 0.5;
  for (let k = 0; k < 4; k++) {
    const a = quad[k];
    const b = quad[(k + 1) % 4];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 1e-12 ? clamp01(((qx - a[0]) * dx + (qy - a[1]) * dy) / lenSq) : 0;
    const ex = qx - (a[0] + t * dx);
    const ey = qy - (a[1] + t * dy);
    const dSq = ex * ex + ey * ey;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      if (k === 0) {
        bestU = t;
        bestV = 0;
      } else if (k === 1) {
        bestU = 1;
        bestV = t;
      } else if (k === 2) {
        bestU = 1 - t;
        bestV = 1;
      } else {
        bestU = 0;
        bestV = 1 - t;
      }
    }
  }
  return [bestU, bestV];
}

export function projectQuadUvClamped(quad, qx, qy) {
  const uv = invertBilinearQuad(quad, qx, qy);
  if (uv && uv[0] >= -1e-4 && uv[0] <= 1 + 1e-4 && uv[1] >= -1e-4 && uv[1] <= 1 + 1e-4) {
    return [clamp01(uv[0]), clamp01(uv[1])];
  }
  return projectNearestQuadEdgeUv(quad, qx, qy);
}

function applyQuadJacobianDelta(srcQuad, dstQuad, u, v, dsx, dsy, epsDet) {
  const [s00, s10, s11, s01] = srcQuad;
  const [d00, d10, d11, d01] = dstQuad;
  const jux = (1 - v) * (s10[0] - s00[0]) + v * (s11[0] - s01[0]);
  const juy = (1 - v) * (s10[1] - s00[1]) + v * (s11[1] - s01[1]);
  const jvx = (1 - u) * (s01[0] - s00[0]) + u * (s11[0] - s10[0]);
  const jvy = (1 - u) * (s01[1] - s00[1]) + u * (s11[1] - s10[1]);
  const det = jux * jvy - juy * jvx;
  if (!Number.isFinite(det) || Math.abs(det) < epsDet) {
    return null;
  }
  const du = (jvy * dsx - jvx * dsy) / det;
  const dv = (-juy * dsx + jux * dsy) / det;
  const gUx = (1 - v) * (d10[0] - d00[0]) + v * (d11[0] - d01[0]);
  const gUy = (1 - v) * (d10[1] - d00[1]) + v * (d11[1] - d01[1]);
  const gVx = (1 - u) * (d01[0] - d00[0]) + u * (d11[0] - d10[0]);
  const gVy = (1 - u) * (d01[1] - d00[1]) + u * (d11[1] - d10[1]);
  return [gUx * du + gVx * dv, gUy * du + gVy * dv];
}

function extrapolateBlockQuad(srcQuad, dstQuad, sx, sy, u, v, epsDistSq, epsDet) {
  const dst0 = evalBilinearQuad(dstQuad, u, v);
  const src0 = evalBilinearQuad(srcQuad, u, v);
  const dsx = sx - src0[0];
  const dsy = sy - src0[1];
  if (dsx * dsx + dsy * dsy <= epsDistSq) {
    return dst0;
  }
  const delta = applyQuadJacobianDelta(srcQuad, dstQuad, u, v, dsx, dsy, epsDet);
  return delta ? [dst0[0] + delta[0], dst0[1] + delta[1]] : dst0;
}

function extrapolateBlockQuadLngLat(block, px, py, u, v) {
  return extrapolateBlockQuad(block.quadPx, block.quadLngLat, px, py, u, v, 1e-6, 1e-9);
}

export function extrapolateBlockQuadPx(block, lng, lat, u, v) {
  const src0 = evalBilinearQuad(block.quadLngLat, u, v);
  const dl0 = lng - src0[0];
  const da0 = lat - src0[1];
  if (dl0 * dl0 + da0 * da0 <= 1e-16) {
    return evalBilinearQuad(block.quadPx, u, v);
  }
  let [px, py] = extrapolateBlockQuad(block.quadLngLat, block.quadPx, lng, lat, u, v, 1e-16, 1e-18);
  // Refine against the exact forward map so non-affine trapezoids and chamfered tips invert to sub-pixel symmetry.
  for (let step = 0; step < 3; step++) {
    const [uF, vF] = projectQuadUvClamped(block.quadPx, px, py);
    const [llX, llY] = extrapolateBlockQuadLngLat(block, px, py, uF, vF);
    const errLng = lng - llX;
    const errLat = lat - llY;
    if (errLng * errLng + errLat * errLat <= 1e-18) break;
    const delta = applyQuadJacobianDelta(block.quadLngLat, block.quadPx, uF, vF, errLng, errLat, 1e-18);
    if (!delta) break;
    px += delta[0];
    py += delta[1];
  }
  return [px, py];
}

/**
 * Deterministically hydrate omitted compact fields across drawn buildings identically to
 * `hydrate_compact_building_record` in `scripts/check_era_packs.py`.
 */
export function hydrateCompactBuildingRecord(
  raw,
  blockById,
  typologyCatalog = SCHEMA_TYPOLOGY_CATALOG,
  eraYear = 1891,
  defaultWard = "Third Ward",
  occupancyCatalog = SCHEMA_OCCUPANCY_CATALOG,
  complexCatalog = EMPTY_COMPLEX_CATALOG
) {
  if (!raw || typeof raw !== "object") return raw;
  if (
    (raw.tier === 1 || raw.tier === 2) &&
    Boolean(raw.title || raw.curatedTitle) &&
    Boolean(raw.addr || raw.curatedAddr) &&
    Boolean(raw.nature || raw.curatedNature) &&
    Boolean(raw.street && raw.ward && raw.storiesEst && raw.status) &&
    ((raw.bordenBlock !== undefined && raw.bordenBlock !== null) || !raw.blockId)
  ) {
    return raw;
  }

  const blockId = typeof raw.blockId === "string" ? raw.blockId : "";
  const blk = lookupBlock(blockById, blockId);
  const tCode = typeof raw.tCode === "string" && raw.tCode ? raw.tCode : blk ? "c1" : "ind2";
  const catalog =
    typologyCatalog && typeof typologyCatalog === "object"
      ? typologyCatalog
      : DEFAULT_TYPOLOGY_CATALOG;
  const tMeta = catalog[tCode] || DEFAULT_TYPOLOGY_CATALOG.c1;

  const occCat =
    occupancyCatalog && typeof occupancyCatalog === "object"
      ? occupancyCatalog
      : SCHEMA_OCCUPANCY_CATALOG;
  const cpxCat =
    complexCatalog && typeof complexCatalog === "object" && Object.keys(complexCatalog).length > 0
      ? complexCatalog
      : EMPTY_COMPLEX_CATALOG;
  const oCode = typeof raw.oCode === "string" && raw.oCode ? raw.oCode : "";
  const oMeta = oCode ? occCat[oCode] || null : null;

  const specialId = typeof raw.specialId === "string" && raw.specialId ? raw.specialId : "";
  const complexTitle =
    specialId && typeof cpxCat[specialId] === "string" ? cpxCat[specialId] : "";
  const sNum = typeof raw.sNum === "string" ? raw.sNum.trim() : "";

  const bordenBlock =
    raw.bordenBlock !== undefined && raw.bordenBlock !== null
      ? raw.bordenBlock
      : blk && blk.bordenBlock !== undefined && blk.bordenBlock !== null
        ? blk.bordenBlock
        : null;
  const ward =
    typeof raw.ward === "string" && raw.ward
      ? raw.ward
      : blk && typeof blk.ward === "string" && blk.ward
        ? blk.ward
        : defaultWard;
  const faceCode = typeof raw.face === "string" ? raw.face.toUpperCase() : "";
  const faceKey = faceCode.toLowerCase();

  let defaultAddr = `Historic ${ward} Bayou / Rail Corridor`;
  let defaultTitle = String(tMeta.nature);
  let defaultStreet = `${ward} Corridor`;
  const hasFaceMeta = Boolean(blk && blk.faces && typeof blk.faces === "object" && blk.faces[faceKey]);

  if (hasFaceMeta) {
    const fMeta = blk.faces[faceKey];
    const hund = Number(fMeta.hundred) || 0;
    const loEven = hund === 0 ? 2 : hund;
    const rngPost = fMeta.parity === "odd" ? `${hund + 1}-${hund + 99}` : `${loEven}-${hund + 98}`;
    const stMod = String(fMeta.street || "");
    const stHist = String(fMeta.street1891 || stMod);
    const sanbornBlkLbl =
      typeof blk.sanbornBlockLabel === "string" ? blk.sanbornBlockLabel.trim() : "";
    const blkTag = bordenBlock
      ? `${eraYear} Block ${bordenBlock}`
      : sanbornBlkLbl || `${ward} Block`;
    const rng1890 = typeof fMeta.addr1890Range === "string" ? fMeta.addr1890Range : "";
    if (sNum) {
      const sptYr = isValidSanbornPointTuple(raw.sPt) ? raw.sPt[0] : 1890;
      const noLabel = sNum.includes("-") && !sNum.startsWith("-") ? `${sptYr} Nos.` : `${sptYr} No.`;
      defaultAddr = `${noLabel} ${sNum} ${stHist} (Post-1895 Approx. ${rngPost} ${stMod}, ${blkTag})`;
    } else if (rng1890) {
      defaultAddr = `1890 Nos. ${rng1890} ${stHist} (Post-1895 Approx. ${rngPost} ${stMod}, ${blkTag})`;
    } else if (stHist !== stMod) {
      defaultAddr = `Approx. ${rngPost} ${stMod} (${eraYear} ${stHist}, ${blkTag})`;
    } else {
      defaultAddr = `Approx. ${rngPost} ${stMod} (${blkTag}, ${FACE_LABELS[faceKey] || "Street Face"})`;
    }
    defaultStreet = stMod;

    if (complexTitle && oMeta) {
      defaultTitle = `${complexTitle}: ${oMeta.shortTitle}`;
    } else if (complexTitle) {
      defaultTitle = complexTitle;
    } else if (oMeta) {
      defaultTitle = sNum ? `${sNum} ${stHist} \u00b7 ${oMeta.shortTitle}` : `${stHist} ${oMeta.shortTitle}`;
    } else {
      defaultTitle = sNum ? `${sNum} ${stHist} (${tMeta.shortTitle})` : `${stHist} ${tMeta.shortTitle}`;
    }
  } else if (complexTitle && oMeta) {
    defaultTitle = `${complexTitle}: ${oMeta.shortTitle}`;
  } else if (complexTitle) {
    defaultTitle = complexTitle;
  } else if (oMeta) {
    defaultTitle = `${ward} ${oMeta.shortTitle}`;
  }

  const defaultNature = oMeta ? `${tMeta.nature} \u00b7 ${oMeta.nature}` : String(tMeta.nature);

  const out = { ...raw };
  if (!out.title && !out.curatedTitle) out.title = defaultTitle;
  if (!out.addr && !out.curatedAddr) out.addr = defaultAddr;
  if (!out.street) out.street = defaultStreet;
  if (!out.ward) out.ward = ward;
  if (!out.nature && !out.curatedNature) out.nature = defaultNature;
  if (!out.storiesEst) out.storiesEst = Number(tMeta.stories) || 1;
  if (!out.status) out.status = "redeveloped";
  if ((out.bordenBlock === undefined || out.bordenBlock === null) && bordenBlock !== null) {
    out.bordenBlock = bordenBlock;
  }
  return out;
}

/**
 * Shared pure display-title, address-label, and search-subtitle formatter for drawn buildings
 * (`Tier 1`, `Tier 2`, and `Tier 3`), ensuring identical presentation across `inspectorCard.js`
 * and `searchController.js` (including empty curated titles on legend-keyed buildings).
 */
export function formatDrawnBuildingDisplay(bld, linkedHotspot = null, eraYear = 1891) {
  const keyPrefix =
    linkedHotspot &&
    (linkedHotspot.legendGroup === "upper" || linkedHotspot.legendGroup === "lower")
      ? `[${linkedHotspot.legendKey}] `
      : "";
  const spotTitle = linkedHotspot ? linkedHotspot.title1891 || linkedHotspot.title || "" : "";
  const fallbackTitle = bld?.title || bld?.addr || bld?.id || `Historic ${eraYear} Structure`;
  const prefixedCurated =
    keyPrefix && !fallbackTitle.startsWith(keyPrefix.trim())
      ? `${keyPrefix}${fallbackTitle}`
      : fallbackTitle;
  const title = String(
    bld?.curatedTitle
      ? prefixedCurated
      : linkedHotspot && spotTitle
        ? `${keyPrefix}${spotTitle}`
        : fallbackTitle
  );
  const addressLabel = bld?.curatedAddr
    ? bld.addr || `Historic ${eraYear} Block`
    : linkedHotspot?.verbatimLegend
      ? `${linkedHotspot.verbatimLegend} \u00b7 ${linkedHotspot.address}`
      : bld?.addr || `Historic ${eraYear} Block`;
  const searchSubtitle =
    bld?.curatedAddr || bld?.curatedNature
      ? `${bld?.addr || ""} \u00b7 ${bld?.nature || ""}`
      : linkedHotspot
        ? `${linkedHotspot.verbatimLegend || ""} \u00b7 ${linkedHotspot.address || ""}`
        : `${bld?.addr || ""} \u00b7 ${bld?.nature || ""}`;
  return { title, addressLabel, searchSubtitle };
}

function pointOnSegmentBox2D(p, a, b, eps = 1e-7) {
  return (
    p[0] >= Math.min(a[0], b[0]) - eps &&
    p[0] <= Math.max(a[0], b[0]) + eps &&
    p[1] >= Math.min(a[1], b[1]) - eps &&
    p[1] <= Math.max(a[1], b[1]) + eps
  );
}

function segmentsIntersectClosed2D(a, b, c, d, eps = 1e-7) {
  const d1 = cross2(b[0] - a[0], b[1] - a[1], c[0] - a[0], c[1] - a[1]);
  const d2 = cross2(b[0] - a[0], b[1] - a[1], d[0] - a[0], d[1] - a[1]);
  const d3 = cross2(d[0] - c[0], d[1] - c[1], a[0] - c[0], a[1] - c[1]);
  const d4 = cross2(d[0] - c[0], d[1] - c[1], b[0] - c[0], b[1] - c[1]);
  if (
    ((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) &&
    ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))
  ) {
    return true;
  }
  if (Math.abs(d1) <= eps && pointOnSegmentBox2D(c, a, b, eps)) return true;
  if (Math.abs(d2) <= eps && pointOnSegmentBox2D(d, a, b, eps)) return true;
  if (Math.abs(d3) <= eps && pointOnSegmentBox2D(a, c, d, eps)) return true;
  if (Math.abs(d4) <= eps && pointOnSegmentBox2D(b, c, d, eps)) return true;
  return false;
}

export function hasSelfIntersectingPolygonEdges(poly, eps = 1e-7) {
  if (!Array.isArray(poly) || poly.length < 3) return true;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    if (!isValidCoordPair(poly[i])) return true;
  }
  for (let i = 0; i < n; i++) {
    const a1 = poly[i];
    const a2 = poly[(i + 1) % n];
    if (Math.hypot(a2[0] - a1[0], a2[1] - a1[1]) <= eps) return true;
  }
  for (let i = 0; i < n; i++) {
    const a1 = poly[i];
    const a2 = poly[(i + 1) % n];
    const a3 = poly[(i + 2) % n];
    const v1x = a1[0] - a2[0];
    const v1y = a1[1] - a2[1];
    const v2x = a3[0] - a2[0];
    const v2y = a3[1] - a2[1];
    const l1 = Math.hypot(v1x, v1y);
    const l2 = Math.hypot(v2x, v2y);
    if (l1 > eps && l2 > eps) {
      const cosAng = (v1x * v2x + v1y * v2y) / (l1 * l2);
      if (cosAng > 1.0 - 1e-6) return true;
    }
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (segmentsIntersectClosed2D(a1, a2, poly[j], poly[(j + 1) % n], eps)) return true;
    }
  }
  return false;
}

const SEED_DEPENDENTS = Object.freeze({
  ward: Object.freeze(["title", "addr", "street"]),
  face: Object.freeze(["title", "addr", "street"]),
  sNum: Object.freeze(["title", "addr", "street"]),
  sPt: Object.freeze(["addr"]),
  tCode: Object.freeze(["title", "nature", "storiesEst"]),
  oCode: Object.freeze(["title", "nature"]),
  specialId: Object.freeze(["title"]),
});

function resolveEffectiveTier(rawTier, patch) {
  return patch && (patch.tier === 1 || patch.tier === 2 || patch.tier === 3)
    ? patch.tier
    : rawTier;
}

function inferMissingBlockFaceForSeed(seed, blockById, patch = null) {
  const effBlk = lookupBlock(blockById, seed.blockId);
  if (!effBlk || seed.face) return null;
  let refPx = patch && isValidCoordPair(patch.px) ? patch.px : null;
  const polyCand = patch?.poly ?? seed.poly;
  if (
    !refPx &&
    isValidPolygon(polyCand, MIN_POLYGON_VERTICES) &&
    !hasSelfIntersectingPolygonEdges(polyCand) &&
    Math.abs(polygonSignedArea(polyCand)) > 0
  ) {
    const [bx0, by0, bx1, by1] = computePolygonBounds(polyCand);
    refPx = [0.5 * (bx0 + bx1), 0.5 * (by0 + by1)];
  }
  if (!refPx && isValidCoordPair(seed.px)) {
    refPx = seed.px;
  }
  return refPx ? inferBlockFaceForPoint(effBlk, refPx[0], refPx[1]) : null;
}

/**
 * Pure seed-field and cross-block invalidation reducer shared internally by both
 * `mergeCuratedBuildingRecord` (pack buildings) and `reduceAddedBuildingPatch` (`addedBuildings`).
 */
function applySeedPatchToBuildingRecord(
  raw,
  patch,
  { blockById = null, defaultWard = "Third Ward", isArchivalLandmark = false } = {}
) {
  if (!patch || typeof patch !== "object") return raw;
  const seed = { ...raw };
  const invalidateDependentFields = (fieldList, preserveExplicitMerchantTitle = false) => {
    if (isArchivalLandmark) return;
    for (const dep of fieldList) {
      if (Object.prototype.hasOwnProperty.call(patch, dep)) continue;
      if (
        dep === "title" &&
        preserveExplicitMerchantTitle &&
        Boolean(raw.title || seed.oCode || seed.specialId)
      ) {
        continue;
      }
      delete seed[dep];
    }
  };

  let blockChanged = false;
  if (Object.prototype.hasOwnProperty.call(patch, "blockId")) {
    const prevBlockId = typeof raw.blockId === "string" ? raw.blockId : "";
    const nextBlockId =
      patch.blockId === null
        ? ""
        : typeof patch.blockId === "string"
          ? patch.blockId
          : prevBlockId;
    if (nextBlockId !== prevBlockId) {
      blockChanged = true;
      for (const key of BLOCK_SCOPED_RESET_KEYS) {
        if (!Object.prototype.hasOwnProperty.call(patch, key) || patch[key] === null) {
          delete seed[key];
        }
      }
      invalidateDependentFields(SEED_DEPENDENTS.ward);
      if (
        raw.oCode &&
        (!Object.prototype.hasOwnProperty.call(patch, "oCode") || patch.oCode === null || patch.oCode === "")
      ) {
        invalidateDependentFields(SEED_DEPENDENTS.oCode);
      }
    }
    if (patch.blockId === null) delete seed.blockId;
    else if (typeof patch.blockId === "string") seed.blockId = patch.blockId;
  }

  const hasExplicitBordenBlock = Object.prototype.hasOwnProperty.call(patch, "bordenBlock");
  if (hasExplicitBordenBlock) {
    if (patch.bordenBlock === null) delete seed.bordenBlock;
    else seed.bordenBlock = patch.bordenBlock;
  }

  const effBlk = lookupBlock(blockById, seed.blockId);
  if (
    !hasExplicitBordenBlock &&
    (seed.bordenBlock === undefined || seed.bordenBlock === null) &&
    effBlk &&
    effBlk.bordenBlock !== undefined &&
    effBlk.bordenBlock !== null
  ) {
    seed.bordenBlock = effBlk.bordenBlock;
  }

  if (effBlk && !seed.face && !Object.prototype.hasOwnProperty.call(patch, "face")) {
    const inferredFace = inferMissingBlockFaceForSeed(seed, blockById, patch);
    if (inferredFace) {
      seed.face = inferredFace;
      if (blockChanged) invalidateDependentFields(SEED_DEPENDENTS.face);
    }
  }

  for (const seedField of SCHEMA_HYDRATION_SEED_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(patch, seedField)) continue;
    const sv = patch[seedField];
    const prevVal =
      seedField === "ward"
        ? String(raw.ward || effBlk?.ward || defaultWard).trim()
        : String(raw[seedField] || "").trim();
    let mutatedSeed = false;
    if (sv === null || sv === "") {
      delete seed[seedField];
      mutatedSeed = prevVal !== "" || (blockChanged && seedField === "face");
    } else if (typeof sv === "string" && sv.trim()) {
      const nextVal = sv.trim();
      seed[seedField] = nextVal;
      mutatedSeed = nextVal !== prevVal;
    }
    if (mutatedSeed) {
      invalidateDependentFields(
        SEED_DEPENDENTS[seedField] || [],
        seedField === "tCode"
      );
    }
  }

  if (Object.prototype.hasOwnProperty.call(patch, "sPt")) {
    const prevSptYr = isValidSanbornPointTuple(raw.sPt) ? raw.sPt[0] : null;
    if (patch.sPt === null) {
      delete seed.sPt;
      if (prevSptYr !== null) invalidateDependentFields(SEED_DEPENDENTS.sPt);
    } else {
      const normSpt = normalizeSanbornPointTuple(patch.sPt);
      if (normSpt) {
        seed.sPt = normSpt;
        if (normSpt[0] !== prevSptYr) invalidateDependentFields(SEED_DEPENDENTS.sPt);
      }
    }
  }
  return seed;
}

/**
 * Pure update reducer for user-added buildings (`overrides.addedBuildings`), encapsulating
 * seed-dependent invalidation, effective tier semantics, and nullable deletes inside `math/`.
 */
export function reduceAddedBuildingPatch(prevAdded, cleanPatch, { blockById = null } = {}) {
  const effTier = resolveEffectiveTier(prevAdded.tier, cleanPatch);
  const mergedAdded = applySeedPatchToBuildingRecord(prevAdded, cleanPatch, {
    blockById,
    isArchivalLandmark: effTier === 1 || effTier === 2,
  });
  for (const [k, v] of Object.entries(cleanPatch)) {
    if (SEED_REDUCER_MANAGED_KEY_SET.has(k)) continue;
    if (v !== null) {
      mergedAdded[k] = v;
    } else {
      delete mergedAdded[k];
    }
  }
  return mergedAdded;
}

function mergeCuratedBuildingRecord(
  raw,
  patch,
  {
    isOverrideAdded = false,
    blockById,
    typologyCatalog,
    eraYear,
    defaultWard,
    occupancyCatalog,
    complexCatalog,
  }
) {
  const effTier = resolveEffectiveTier(raw.tier, patch);
  const isArchivalLandmark = effTier === 1 || effTier === 2;
  let hydrationSeed =
    patch && typeof patch === "object"
      ? applySeedPatchToBuildingRecord(raw, patch, {
          blockById,
          defaultWard,
          isArchivalLandmark,
        })
      : raw;

  if (isOverrideAdded && hydrationSeed.blockId && !hydrationSeed.face) {
    const inferredAddedFace = inferMissingBlockFaceForSeed(hydrationSeed, blockById, null);
    if (inferredAddedFace) {
      hydrationSeed = { ...hydrationSeed, face: inferredAddedFace };
    }
  }
  if (effTier !== hydrationSeed.tier) {
    hydrationSeed = { ...hydrationSeed, tier: effTier };
  }

  const hydratedBase = hydrateCompactBuildingRecord(
    hydrationSeed,
    blockById,
    typologyCatalog,
    eraYear,
    defaultWard,
    occupancyCatalog,
    complexCatalog
  );
  if (isOverrideAdded) {
    return {
      ...hydratedBase,
      curated: true,
      curatedTitle: typeof raw.title === "string" && raw.title.trim().length > 0,
      curatedAddr: typeof raw.addr === "string" && raw.addr.trim().length > 0,
      curatedNature: typeof raw.nature === "string" && raw.nature.trim().length > 0,
    };
  }
  if (!patch || typeof patch !== "object") return hydratedBase;

  const merged = { ...hydratedBase, curated: true };
  for (const nullKey of NULLABLE_PATCH_KEY_SET) {
    if (Object.prototype.hasOwnProperty.call(patch, nullKey) && patch[nullKey] === null) {
      delete merged[nullKey];
    }
  }
  for (const field of ["title", "addr", "street", "nature", "status", "spotId", "hcad", "lostId"]) {
    if (Object.prototype.hasOwnProperty.call(patch, field) && typeof patch[field] === "string") {
      const trimmed = patch[field].trim();
      if (trimmed.length > 0) {
        merged[field] = trimmed;
        if (field === "title") merged.curatedTitle = true;
        if (field === "addr") merged.curatedAddr = true;
        if (field === "nature") merged.curatedNature = true;
      }
    }
  }
  if (patch.tier === 1 || patch.tier === 2 || patch.tier === 3) {
    merged.tier = patch.tier;
  }
  if (typeof patch.storiesEst === "number" && Number.isFinite(patch.storiesEst) && patch.storiesEst >= 1) {
    merged.storiesEst = Math.round(patch.storiesEst);
  }
  if (Array.isArray(patch.aliases)) {
    merged.aliases = patch.aliases.filter((a) => typeof a === "string" && a.trim().length > 0);
  }
  if (Array.isArray(patch.sanbornDetails)) {
    const cleanDetails = sanitizeSanbornDetails(patch.sanbornDetails);
    if (cleanDetails) {
      merged.sanbornDetails = cleanDetails;
    } else {
      delete merged.sanbornDetails;
    }
  }
  if (typeof patch.wholeBlock === "boolean") {
    if (patch.wholeBlock) merged.wholeBlock = true;
    else delete merged.wholeBlock;
  }
  if (isValidCoordPair(patch.lngLat)) {
    merged.lngLat = [Number(patch.lngLat[0]), Number(patch.lngLat[1])];
  }
  if (isValidRadiusPx(patch.rPx)) {
    merged.rPx = Math.round(patch.rPx);
  }
  if (isValidCoordPair(patch.px)) {
    merged.px = [Math.round(Number(patch.px[0])), Math.round(Number(patch.px[1]))];
  }
  const orientedPatchPoly = orientClockwiseValidPolygon(patch.poly, {
    minVertices: MIN_POLYGON_VERTICES,
  });
  if (orientedPatchPoly) {
    merged.poly = orientedPatchPoly;
    merged.px = isValidCoordPair(patch.px)
      ? [Math.round(Number(patch.px[0])), Math.round(Number(patch.px[1]))]
      : null;
  }
  return merged;
}

function sanitizeSanbornDetails(rawDetails) {
  if (!Array.isArray(rawDetails)) return null;
  const cleanDetails = rawDetails
    .filter((d) => typeof d === "string" && d.trim().length > 0)
    .map((d) => d.trim())
    .slice(0, MAX_SANBORN_DETAILS_ITEMS);
  return cleanDetails.length > 0 ? cleanDetails : null;
}

export function resolveBlockIdentityFields(blk, fallbackBordenBlock = null) {
  const bordenBlock = blk?.bordenBlock ?? fallbackBordenBlock ?? null;
  const sanbornBlock =
    blk?.sanbornBlock ?? (bordenBlock !== null && bordenBlock !== undefined ? String(bordenBlock) : null);
  const sanbornBlockLabel =
    (typeof blk?.sanbornBlockLabel === "string" && blk.sanbornBlockLabel.trim()) ||
    (bordenBlock !== null && bordenBlock !== undefined ? `Block ${bordenBlock}` : "");
  return { bordenBlock, sanbornBlock, sanbornBlockLabel };
}

export function getBlockDisplayLabel(
  blk,
  { fallbackBordenBlock = null, includeWardFallback = false } = {}
) {
  if (!blk || typeof blk !== "object") {
    return fallbackBordenBlock !== null && fallbackBordenBlock !== undefined
      ? `Block ${fallbackBordenBlock}`
      : "";
  }
  const { sanbornBlockLabel, sanbornBlock } = resolveBlockIdentityFields(blk, fallbackBordenBlock);
  if (sanbornBlockLabel) return sanbornBlockLabel;
  if (sanbornBlock) return `${blk.ward || "Historic"} Block ${sanbornBlock}`;
  return includeWardFallback && blk.ward ? `${blk.ward} Block` : "";
}

export function formatBlockStreetsSlash(blk) {
  const faces = blk?.faces;
  if (!faces || typeof faces !== "object") return "";
  const seen = new Set();
  const names = [];
  for (const side of ["n", "e", "s", "w"]) {
    const clean = String(faces[side]?.street1891 || faces[side]?.street || "").trim();
    if (clean && !seen.has(clean.toLowerCase())) {
      seen.add(clean.toLowerCase());
      names.push(clean);
    }
  }
  const named = names.filter((n) => n.toLowerCase() !== UNNAMED_STREET_FALLBACK_LOWER);
  return (named.length > 0 ? named : names).join(" / ");
}

export function formatBlockStreetsCardinal(blk) {
  const faces = blk?.faces;
  if (!faces || typeof faces !== "object") return "";
  const collectGrouped = (skipUnnamed) => {
    const order = [];
    const byKey = new Map();
    for (const [k, dir] of [
      ["n", "N"],
      ["e", "E"],
      ["s", "S"],
      ["w", "W"],
    ]) {
      const st = String(faces[k]?.street1891 || faces[k]?.street || "").trim();
      if (!st) continue;
      const lower = st.toLowerCase();
      if (skipUnnamed && lower === UNNAMED_STREET_FALLBACK_LOWER) continue;
      let grp = byKey.get(lower);
      if (!grp) {
        grp = { name: st, dirs: [] };
        byKey.set(lower, grp);
        order.push(grp);
      }
      grp.dirs.push(dir);
    }
    return order.map((g) => `${g.name} (${g.dirs.join("/")})`);
  };
  const namedParts = collectGrouped(true);
  const parts = namedParts.length > 0 ? namedParts : collectGrouped(false);
  return parts.length ? `Bounded by ${parts.join(", ")}` : "";
}

export function isValidRadiusPx(rPx) {
  return (
    typeof rPx === "number" &&
    Number.isInteger(rPx) &&
    rPx >= MIN_RADIUS_PX &&
    rPx <= MAX_RADIUS_PX
  );
}

export function isCircleBuilding(bld) {
  return Boolean(
    bld &&
      typeof bld === "object" &&
      !isValidPolygon(bld.poly, MIN_POLYGON_VERTICES) &&
      isValidCoordPair(bld.px) &&
      isValidRadiusPx(bld.rPx)
  );
}

/**
 * Unified bounding box and area helper for both custom-polygon (`poly`) and circle-native
 * (`px` + `rPx`) building records, feeding the `128 px` spatial hash identically.
 */
export function getBuildingBounds(bld) {
  if (!bld || typeof bld !== "object") return null;
  if (isValidPolygon(bld.poly, MIN_POLYGON_VERTICES)) {
    const poly = bld.poly.map((p) => [Number(p[0]), Number(p[1])]);
    const area = Math.abs(polygonSignedArea(poly));
    if (!(area > 0) || !Number.isFinite(area)) return null;
    const bbox = computePolygonBounds(poly);
    return { bbox, area, isCircle: false };
  }
  if (isValidCoordPair(bld.px) && isValidRadiusPx(bld.rPx)) {
    const cx = Math.round(Number(bld.px[0]));
    const cy = Math.round(Number(bld.px[1]));
    const r = Math.round(bld.rPx);
    return {
      bbox: [cx - r, cy - r, cx + r, cy + r],
      area: Math.PI * r * r,
      isCircle: true,
    };
  }
  return null;
}

/**
 * Filter orphaned V3/legacy `localStorage` overrides keyed to retired base building IDs
 * without mutating the caller's object (`DF-2`).
 *
 * Accepted `baseIdLookup` shapes:
 * - `null` / `undefined`: pass-through (prunes nothing)
 * - `Set<string>`: membership via `.has(id)`
 * - `(id: string) => boolean`: predicate returning `true` for live base IDs
 * - Building index object implementing `getBaseBuildingById(id)`
 *
 * Throws `TypeError` for unrecognized lookup objects (e.g., `Map` or plain dictionary) so
 * callers cannot silently wipe all saved curation overrides through a shape mismatch.
 */
export function pruneOrphanedCurationOverrides(overrides, baseIdLookup) {
  if (!overrides || typeof overrides !== "object") {
    return { cleaned: overrides, prunedCount: 0 };
  }
  let hasBaseId;
  if (baseIdLookup == null) {
    hasBaseId = () => true;
  } else if (typeof baseIdLookup === "function") {
    hasBaseId = baseIdLookup;
  } else if (baseIdLookup instanceof Set) {
    hasBaseId = (id) => baseIdLookup.has(id);
  } else if (typeof baseIdLookup === "object" && typeof baseIdLookup.getBaseBuildingById === "function") {
    hasBaseId = (id) => Boolean(baseIdLookup.getBaseBuildingById(id));
  } else {
    throw new TypeError(
      "pruneOrphanedCurationOverrides: baseIdLookup must be null/undefined, a Set, a predicate function, or an object with getBaseBuildingById(id)"
    );
  }
  let prunedCount = 0;
  const nextBuildings = {};
  for (const [id, patch] of Object.entries(overrides.buildings || {})) {
    if (hasBaseId(id)) {
      nextBuildings[id] = patch;
    } else {
      prunedCount++;
    }
  }
  const nextDeleted = [];
  for (const id of Array.isArray(overrides.deletedBuildingIds) ? overrides.deletedBuildingIds : []) {
    if (hasBaseId(id)) {
      nextDeleted.push(id);
    } else {
      prunedCount++;
    }
  }
  return {
    cleaned: {
      ...overrides,
      buildings: nextBuildings,
      deletedBuildingIds: nextDeleted,
    },
    prunedCount,
  };
}

function normalizeBuildingEntry(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.id !== "string") return null;
  const hasPoly = isValidPolygon(raw.poly, MIN_POLYGON_VERTICES);
  const hasCircle = isValidCoordPair(raw.px) && isValidRadiusPx(raw.rPx);
  if (!hasPoly && !hasCircle) return null;

  let poly = null;
  let rPx = isValidRadiusPx(raw.rPx) ? Math.round(raw.rPx) : undefined;
  let px;
  let bbox;
  let area;

  if (hasPoly) {
    poly = raw.poly.map((p) => [Number(p[0]), Number(p[1])]);
    bbox = computePolygonBounds(poly);
    px = isValidCoordPair(raw.px)
      ? [Math.round(Number(raw.px[0])), Math.round(Number(raw.px[1]))]
      : [Math.round(0.5 * (bbox[0] + bbox[2])), Math.round(0.5 * (bbox[1] + bbox[3]))];
    area = Math.abs(polygonSignedArea(poly));
    if (!(area > 0) || !Number.isFinite(area)) return null;
  } else {
    px = [Math.round(Number(raw.px[0])), Math.round(Number(raw.px[1]))];
    rPx = Math.round(raw.rPx);
    const bounds = getBuildingBounds({ px, rPx });
    if (!bounds) return null;
    bbox = bounds.bbox;
    area = bounds.area;
  }

  const tier = raw.tier === 1 || raw.tier === 2 ? raw.tier : 3;
  const clean = { ...raw };
  if (clean.sPt !== undefined) {
    const normSpt = normalizeSanbornPointTuple(clean.sPt);
    if (normSpt) {
      clean.sPt = normSpt;
    } else {
      delete clean.sPt;
    }
  }
  const cleanDetails = sanitizeSanbornDetails(clean.sanbornDetails);
  if (cleanDetails) {
    clean.sanbornDetails = cleanDetails;
  } else {
    delete clean.sanbornDetails;
  }
  if (clean.wholeBlock === true) {
    clean.wholeBlock = true;
  } else {
    delete clean.wholeBlock;
  }

  const out = {
    ...clean,
    tier,
    isUnlabeledTier3: tier === 3 && !clean.curatedTitle && !isSanbornOccupancyMatched(clean),
    px,
    bbox,
    area,
  };
  if (poly) {
    out.poly = poly;
  } else {
    delete out.poly;
  }
  if (rPx !== undefined) {
    out.rPx = rPx;
  } else {
    delete out.rPx;
  }
  return out;
}

function normalizeStreetEntry(raw) {
  if (!raw || typeof raw !== "object" || typeof raw.id !== "string") return null;
  if (!isValidPolygon(raw.pxPolyline, 2)) return null;
  const pxPolyline = raw.pxPolyline.map((p) => [Number(p[0]), Number(p[1])]);
  const widthPx =
    typeof raw.widthPx === "number" && Number.isFinite(raw.widthPx) && raw.widthPx > 2
      ? raw.widthPx
      : DEFAULT_STREET_WIDTH_PX;
  const name1891 = typeof raw.name1891 === "string" ? raw.name1891.trim() : "";
  const nameModern = typeof raw.nameModern === "string" ? raw.nameModern.trim() : "";
  return {
    ...raw,
    name1891,
    nameModern,
    pxPolyline,
    widthPx,
    bbox: computePolygonBounds(pxPolyline),
  };
}

const FALLBACK_SPECIAL_YEARS = Object.freeze([1890, 1896, 1885, 1907]);

export function canonicalSanbornSpecialSlug(specialId) {
  return typeof specialId === "string" ? specialId.replace(/^sp\d{4}_/, "") : "";
}

export function resolveBuildingTargetFromIndex(
  buildingIndex,
  { bldId = null, spotId = null, specialId = null } = {}
) {
  if (!buildingIndex) return null;
  if (typeof buildingIndex.resolveBuildingTarget === "function") {
    return buildingIndex.resolveBuildingTarget({ bldId, spotId, specialId });
  }
  const direct =
    (bldId ? buildingIndex.getBuildingById?.(bldId) || null : null) ||
    (spotId ? buildingIndex.getBuildingBySpotId?.(spotId) || null : null) ||
    (specialId ? buildingIndex.getBuildingBySpecialId?.(specialId) || null : null);
  const slug = canonicalSanbornSpecialSlug(specialId);
  if (direct || !slug) return direct;
  for (const yr of FALLBACK_SPECIAL_YEARS) {
    const byYr = buildingIndex.getBuildingBySpecialId?.(`sp${yr}_${slug}`);
    if (byYr) return byYr;
  }
  const all = buildingIndex.getBuildings?.() || [];
  return all.find((b) => canonicalSanbornSpecialSlug(b?.specialId) === slug) || null;
}

/**
 * Create a fast, immutable spatial index over `<era>_buildings.json` and `<era>_street_lattice.json`.
 */
export function createBuildingIndex({
  buildingsPack = null,
  streetLattice = null,
  imageSize = [12941, 8272],
  cellSizePx = SPATIAL_CELL_PX,
  overrides = null,
} = {}) {
  const [imgW, imgH] = imageSize;
  const cols = Math.max(1, Math.ceil(imgW / cellSizePx));
  const rows = Math.max(1, Math.ceil(imgH / cellSizePx));
  const eraYear = Number(buildingsPack?.year || streetLattice?.year || 1891);
  const typologyCatalog =
    buildingsPack?.typologyCatalog && typeof buildingsPack.typologyCatalog === "object"
      ? buildingsPack.typologyCatalog
      : SCHEMA_TYPOLOGY_CATALOG;
  const occupancyCatalog =
    buildingsPack?.occupancyCatalog && typeof buildingsPack.occupancyCatalog === "object"
      ? buildingsPack.occupancyCatalog
      : SCHEMA_OCCUPANCY_CATALOG;
  const complexCatalog =
    buildingsPack?.complexCatalog && typeof buildingsPack.complexCatalog === "object"
      ? buildingsPack.complexCatalog
      : EMPTY_COMPLEX_CATALOG;

  const buildingOverrides =
    overrides && typeof overrides === "object" && overrides.buildings && typeof overrides.buildings === "object"
      ? overrides.buildings
      : {};
  const deletedIds =
    overrides && Array.isArray(overrides.deletedBuildingIds)
      ? new Set(overrides.deletedBuildingIds)
      : new Set();
  const streetOverrides =
    overrides && typeof overrides === "object" && overrides.streets && typeof overrides.streets === "object"
      ? overrides.streets
      : {};
  const addedBuildings =
    overrides && Array.isArray(overrides.addedBuildings) ? overrides.addedBuildings : [];

  function insertIntoGrid2D(grid, gridCols, c0, c1, r0, r1, item) {
    for (let ry = r0; ry <= r1; ry++) {
      const rowOffset = ry * gridCols;
      for (let cx = c0; cx <= c1; cx++) {
        const idx = rowOffset + cx;
        if (!grid[idx]) grid[idx] = [];
        grid[idx].push(item);
      }
    }
  }

  const cellIndex = (cx, cy) => cy * cols + cx;
  const toCellX = (x) => Math.max(0, Math.min(cols - 1, Math.floor(x / cellSizePx)));
  const toCellY = (y) => Math.max(0, Math.min(rows - 1, Math.floor(y / cellSizePx)));

  // 1. Index city block quads FIRST so compact Tier-3 buildings can hydrate `addr`/`title`/`ward`/`bordenBlock`
  const rawBlocks = Array.isArray(streetLattice?.blocks) ? streetLattice.blocks : [];
  const blocks = [];
  const blockById = new Map();
  const blockGrid = new Array(cols * rows);
  const blkPadPx = BLOCK_NEAR_EDGE_PAD_PX;

  let geoMinLng = Infinity;
  let geoMinLat = Infinity;
  let geoMaxLng = -Infinity;
  let geoMaxLat = -Infinity;

  const freezePointList = (pts) =>
    Object.freeze(pts.map((p) => Object.freeze([Number(p[0]), Number(p[1])])));
  const freezeBlockFaces = (faces) => {
    if (!faces || typeof faces !== "object") return faces;
    const out = {};
    for (const [fk, fv] of Object.entries(faces)) {
      out[fk] = fv && typeof fv === "object" ? Object.freeze({ ...fv }) : fv;
    }
    return Object.freeze(out);
  };

  for (const rb of rawBlocks) {
    if (
      !rb ||
      typeof rb !== "object" ||
      typeof rb.id !== "string" ||
      !isValidPolygon(rb.quadPx, 4) ||
      !isValidPolygon(rb.quadLngLat, 4)
    ) {
      continue;
    }
    const frozenQuadPx = freezePointList(rb.quadPx);
    const frozenQuadLngLat = freezePointList(rb.quadLngLat);
    const validPolygonPx = isValidBlockPolygonPx(rb.polygonPx)
      ? freezePointList(rb.polygonPx)
      : null;
    const quadPxBbox = computePolygonBounds(frozenQuadPx);
    let pxBbox = quadPxBbox;
    let polygonLngLat = null;
    const quadGeoBbox = computePolygonBounds(frozenQuadLngLat);
    let geoBbox = quadGeoBbox;
    if (validPolygonPx) {
      const polyPxBbox = computePolygonBounds(validPolygonPx);
      pxBbox = [
        Math.min(quadPxBbox[0], polyPxBbox[0]),
        Math.min(quadPxBbox[1], polyPxBbox[1]),
        Math.max(quadPxBbox[2], polyPxBbox[2]),
        Math.max(quadPxBbox[3], polyPxBbox[3]),
      ];
      const frozenQuadCarrier = { quadPx: frozenQuadPx, quadLngLat: frozenQuadLngLat };
      polygonLngLat = freezePointList(
        validPolygonPx.map(([px, py]) => {
          const [u, v] = projectQuadUvClamped(frozenQuadPx, px, py);
          return extrapolateBlockQuadLngLat(frozenQuadCarrier, px, py, u, v);
        })
      );
      const polyGeoBbox = computePolygonBounds(polygonLngLat);
      geoBbox = [
        Math.min(quadGeoBbox[0], polyGeoBbox[0]),
        Math.min(quadGeoBbox[1], polyGeoBbox[1]),
        Math.max(quadGeoBbox[2], polyGeoBbox[2]),
        Math.max(quadGeoBbox[3], polyGeoBbox[3]),
      ];
    }
    if (geoBbox[0] < geoMinLng) geoMinLng = geoBbox[0];
    if (geoBbox[1] < geoMinLat) geoMinLat = geoBbox[1];
    if (geoBbox[2] > geoMaxLng) geoMaxLng = geoBbox[2];
    if (geoBbox[3] > geoMaxLat) geoMaxLat = geoBbox[3];

    const normB = {
      ...rb,
      quadPx: frozenQuadPx,
      quadLngLat: frozenQuadLngLat,
      curbInsetPx: Array.isArray(rb.curbInsetPx) ? Object.freeze(rb.curbInsetPx.slice()) : rb.curbInsetPx,
      faces: freezeBlockFaces(rb.faces),
      pxBbox: Object.freeze(pxBbox),
      geoBbox: Object.freeze(geoBbox),
    };
    if (validPolygonPx) {
      normB.polygonPx = validPolygonPx;
      normB.polygonLngLat = polygonLngLat;
    } else {
      delete normB.polygonPx;
      delete normB.polygonLngLat;
    }
    Object.freeze(normB);
    VALIDATED_OUTLINE_CACHE.set(normB, validPolygonPx || frozenQuadPx);
    blocks.push(normB);
    blockById.set(normB.id, normB);

    insertIntoGrid2D(
      blockGrid,
      cols,
      toCellX(pxBbox[0] - blkPadPx),
      toCellX(pxBbox[2] + blkPadPx),
      toCellY(pxBbox[1] - blkPadPx),
      toCellY(pxBbox[3] + blkPadPx),
      normB
    );
  }

  // 2 & 3. Single immutable post-override pass indexing buildings, spatial hash, and block groupings (`DF-13`)
  const rawBuildings = Array.isArray(buildingsPack?.buildings) ? buildingsPack.buildings : [];
  const defaultWard =
    (typeof buildingsPack?.defaultWard === "string" && buildingsPack.defaultWard) ||
    (typeof streetLattice?.defaultWard === "string" && streetLattice.defaultWard) ||
    "Third Ward";
  const baseBuildingById = new Map();
  for (let i = 0; i < rawBuildings.length; i++) {
    const rb = rawBuildings[i];
    if (rb && typeof rb === "object" && typeof rb.id === "string" && rb.id && !baseBuildingById.has(rb.id)) {
      baseBuildingById.set(rb.id, rb);
    }
  }

  function appendToMapGroup(map, key, value) {
    let grp = map.get(key);
    if (!grp) {
      grp = [];
      map.set(key, grp);
    }
    grp.push(value);
  }

  function indexResolvedBuildings() {
    const outBuildings = [];
    const outById = new Map();
    const outBySpotId = new Map();
    const outBySpecialIdGroup = new Map();
    const outBySpecialSlugGroup = new Map();
    const outByBlockId = new Map();
    const outBldGrid = new Array(cols * rows);

    const ingest = (raw, isOverrideAdded = false) => {
      if (!raw || typeof raw !== "object" || !raw.id || deletedIds.has(raw.id)) return;
      const patch = !isOverrideAdded ? buildingOverrides[raw.id] : null;
      const merged = mergeCuratedBuildingRecord(raw, patch, {
        isOverrideAdded,
        blockById,
        typologyCatalog,
        eraYear,
        defaultWard,
        occupancyCatalog,
        complexCatalog,
      });
      const norm = normalizeBuildingEntry(merged);
      if (!norm || outById.has(norm.id)) return;
      outById.set(norm.id, norm);
      if (norm.spotId && !outBySpotId.has(norm.spotId)) {
        outBySpotId.set(norm.spotId, norm);
      }
      if (norm.specialId) {
        appendToMapGroup(outBySpecialIdGroup, norm.specialId, norm);
        const spSlug = canonicalSanbornSpecialSlug(norm.specialId);
        if (spSlug) {
          appendToMapGroup(outBySpecialSlugGroup, spSlug, norm);
        }
      }
      if (norm.blockId) {
        appendToMapGroup(outByBlockId, norm.blockId, norm);
      }
      outBuildings.push(norm);
      const [minX, minY, maxX, maxY] = norm.bbox;
      insertIntoGrid2D(
        outBldGrid,
        cols,
        toCellX(minX),
        toCellX(maxX),
        toCellY(minY),
        toCellY(maxY),
        norm
      );
    };

    for (const b of rawBuildings) ingest(b, false);
    for (const b of addedBuildings) ingest(b, true);

    for (const grp of outByBlockId.values()) {
      grp.sort((a, b) => {
        if (a.tier !== b.tier) return a.tier - b.tier;
        const ta = String(a.title || a.addr || a.id || "");
        const tb = String(b.title || b.addr || b.id || "");
        return ta.localeCompare(tb);
      });
    }

    return {
      buildings: outBuildings,
      byId: outById,
      bySpotId: outBySpotId,
      bySpecialIdGroup: outBySpecialIdGroup,
      bySpecialSlugGroup: outBySpecialSlugGroup,
      buildingsByBlockId: outByBlockId,
      bldGrid: outBldGrid,
    };
  }

  const {
    buildings,
    byId,
    bySpotId,
    bySpecialIdGroup,
    bySpecialSlugGroup,
    buildingsByBlockId,
    bldGrid,
  } = indexResolvedBuildings();

  function findBlockInBucket(
    bucket,
    qx,
    qy,
    pad,
    bboxKey,
    quadKey,
    polyKey,
    scaleNearTolBySpan = false
  ) {
    if (!bucket) return null;
    let bestNear = null;
    let bestOverflow = Infinity;
    const safePad = Math.max(1e-9, pad);
    for (let i = 0; i < bucket.length; i++) {
      const blk = bucket[i];
      const [b0, b1, b2, b3] = blk[bboxKey];
      if (qx < b0 - pad || qx > b2 + pad || qy < b1 - pad || qy > b3 + pad) {
        continue;
      }
      const quad = blk[quadKey];
      const poly = blk[polyKey];
      if (Array.isArray(poly) && poly.length >= MIN_BLOCK_POLYGON_VERTICES) {
        if (pointInPolygon2D(qx, qy, poly)) {
          const [u, v] = projectQuadUvClamped(quad, qx, qy);
          return { block: blk, u, v };
        }
        const blockSpan = Math.min(b2 - b0, b3 - b1);
        const edgeTol = scaleNearTolBySpan
          ? Math.max(1e-9, Math.min(pad, blockSpan * QUAD_NEAR_OVERFLOW_TOL))
          : safePad;
        const dSq = minDistSqToPolygonEdges(qx, qy, poly);
        if (dSq <= edgeTol * edgeTol) {
          const effOverflow = (Math.sqrt(dSq) / edgeTol) * QUAD_NEAR_OVERFLOW_TOL;
          if (effOverflow < bestOverflow) {
            const [u, v] = projectQuadUvClamped(quad, qx, qy);
            bestOverflow = effOverflow;
            bestNear = { block: blk, u, v };
          }
        }
        continue;
      }
      const uv = invertBilinearQuad(quad, qx, qy);
      if (!uv) continue;
      const [u, v] = uv;
      const overflow = Math.max(0, -u, u - 1, -v, v - 1);
      if (overflow <= 1e-4) {
        return { block: blk, u: clamp01(u), v: clamp01(v) };
      }
      if (overflow <= QUAD_NEAR_OVERFLOW_TOL && overflow < bestOverflow) {
        bestOverflow = overflow;
        bestNear = { block: blk, u, v };
      }
    }
    return bestNear;
  }

  // 4. Normalize streets & index into 2D grid
  const rawStreets = Array.isArray(streetLattice?.streets) ? streetLattice.streets : [];
  const streets = [];
  const streetById = new Map();
  const streetGrid = new Array(cols * rows);

  for (const rs of rawStreets) {
    if (!rs || typeof rs !== "object" || !rs.id) continue;
    const sPatch = streetOverrides[rs.id];
    let merged = rs;
    if (sPatch && typeof sPatch === "object") {
      merged = { ...rs };
      if (typeof sPatch.name1891 === "string") merged.name1891 = sPatch.name1891;
      if (typeof sPatch.nameModern === "string") merged.nameModern = sPatch.nameModern;
      if (isValidPolygon(sPatch.pxPolyline, 2)) merged.pxPolyline = sPatch.pxPolyline;
    }
    const normS = normalizeStreetEntry(merged);
    if (!normS) continue;
    streets.push(normS);
    streetById.set(normS.id, normS);

    const pad = normS.widthPx * 0.5 + 10;
    insertIntoGrid2D(
      streetGrid,
      cols,
      toCellX(normS.bbox[0] - pad),
      toCellX(normS.bbox[2] + pad),
      toCellY(normS.bbox[1] - pad),
      toCellY(normS.bbox[3] + pad),
      normS
    );
  }

  const geoBlockGrid = new Array(GEO_GRID_DIM * GEO_GRID_DIM);
  const geoPadDeg = 0.00025;
  const hasGeoBounds = blocks.length > 0 && geoMaxLng >= geoMinLng && geoMaxLat >= geoMinLat;
  const geoOriginLng = hasGeoBounds ? geoMinLng - geoPadDeg : -95.4;
  const geoOriginLat = hasGeoBounds ? geoMinLat - geoPadDeg : 29.7;
  const geoSpanLng = hasGeoBounds ? Math.max(1e-5, geoMaxLng - geoMinLng + 2 * geoPadDeg) : 0.1;
  const geoSpanLat = hasGeoBounds ? Math.max(1e-5, geoMaxLat - geoMinLat + 2 * geoPadDeg) : 0.1;

  const toGeoCellX = (lng) =>
    Math.max(0, Math.min(GEO_GRID_DIM - 1, Math.floor(((lng - geoOriginLng) / geoSpanLng) * GEO_GRID_DIM)));
  const toGeoCellY = (lat) =>
    Math.max(0, Math.min(GEO_GRID_DIM - 1, Math.floor(((lat - geoOriginLat) / geoSpanLat) * GEO_GRID_DIM)));

  for (let i = 0; i < blocks.length; i++) {
    const blk = blocks[i];
    const [gx0, gy0, gx1, gy1] = blk.geoBbox;
    insertIntoGrid2D(
      geoBlockGrid,
      GEO_GRID_DIM,
      toGeoCellX(gx0 - geoPadDeg),
      toGeoCellX(gx1 + geoPadDeg),
      toGeoCellY(gy0 - geoPadDeg),
      toGeoCellY(gy1 + geoPadDeg),
      blk
    );
  }

  // Legacy custom-polygon 2.5D Painter's Algorithm thresholds + V4.0 overlap-safe circle ranking (`DF-6`)
  const PAINTER_SOUTH_BASE_LEAD_PX = 7;
  const PAINTER_ROOF_TOP_LEAD_PX = 5;
  const NESTED_SUBFEATURE_AREA_DIFF_PX2 = 120;
  const CIRCLE_TIGHT_CORE_MAX_PX = 12;

  function isVerticallyEnclosed(innerBbox, outerBbox) {
    return innerBbox[1] >= outerBbox[1] && innerBbox[3] <= outerBbox[3];
  }

  function isBetterBuildingHit(candHit, bestHit) {
    if (!bestHit) return true;
    // Strict interior hits ALWAYS beat padded outer-halo hits (`DF-6`)
    if (candHit.interior !== bestHit.interior) return candHit.interior;
    if (!candHit.interior) {
      if (Math.abs(candHit.edgeGap - bestHit.edgeGap) > 1e-4) {
        return candHit.edgeGap < bestHit.edgeGap;
      }
      if (candHit.bld.tier !== bestHit.bld.tier) {
        return candHit.bld.tier < bestHit.bld.tier;
      }
      return candHit.centerDistSq < bestHit.centerDistSq;
    }

    const cand = candHit.bld;
    const best = bestHit.bld;
    // Circle-involved interior overlap ranking (`DF-6`): tight core -> normalized center distance -> tier -> distSq
    if (candHit.isCircle || bestHit.isCircle) {
      if (candHit.isTightCore !== bestHit.isTightCore) return candHit.isTightCore;
      if (Math.abs(candHit.normDist - bestHit.normDist) > 1e-4) {
        return candHit.normDist < bestHit.normDist;
      }
      if (cand.tier !== best.tier) return cand.tier < best.tier;
      return candHit.centerDistSq < bestHit.centerDistSq;
    }

    // Legacy custom-polygon vs. custom-polygon 2.5D Painter's Algorithm tie-break
    if (cand.tier === 1 && best.tier !== 1) return true;
    if (best.tier === 1 && cand.tier !== 1) return false;

    const candEnclosed = isVerticallyEnclosed(cand.bbox, best.bbox);
    const bestEnclosed = isVerticallyEnclosed(best.bbox, cand.bbox);
    if (
      candEnclosed !== bestEnclosed &&
      Math.abs(cand.area - best.area) > NESTED_SUBFEATURE_AREA_DIFF_PX2
    ) {
      return candEnclosed;
    }
    if (
      cand.bbox[3] > best.bbox[3] + PAINTER_SOUTH_BASE_LEAD_PX &&
      cand.bbox[1] > best.bbox[1] + PAINTER_ROOF_TOP_LEAD_PX
    ) {
      return true;
    }
    if (
      best.bbox[3] > cand.bbox[3] + PAINTER_SOUTH_BASE_LEAD_PX &&
      best.bbox[1] > cand.bbox[1] + PAINTER_ROOF_TOP_LEAD_PX
    ) {
      return false;
    }
    if (cand.bbox[3] !== best.bbox[3]) {
      return cand.bbox[3] > best.bbox[3];
    }
    return cand.area < best.area;
  }

  function hitTestBuilding(px, py, padPx = 4, optionsOrBlockId = "") {
    if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
    const onlyBlockId =
      typeof optionsOrBlockId === "string"
        ? optionsOrBlockId
        : typeof optionsOrBlockId?.onlyBlockId === "string"
          ? optionsOrBlockId.onlyBlockId
          : "";
    const maxTier =
      typeof optionsOrBlockId === "object" &&
      optionsOrBlockId !== null &&
      Number.isFinite(Number(optionsOrBlockId.maxTier))
        ? Number(optionsOrBlockId.maxTier)
        : 3;

    const pad = Math.max(0, padPx);
    const padSq = pad * pad;
    const c0 = toCellX(px - pad);
    const c1 = toCellX(px + pad);
    const r0 = toCellY(py - pad);
    const r1 = toCellY(py + pad);

    let bestHit = null;
    const visited = c0 === c1 && r0 === r1 ? null : new Set();

    for (let ry = r0; ry <= r1; ry++) {
      for (let cx = c0; cx <= c1; cx++) {
        const bucket = bldGrid[cellIndex(cx, ry)];
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const b = bucket[i];
          if (b.tier > maxTier) continue;
          if (onlyBlockId && b.blockId !== onlyBlockId) continue;
          if (visited) {
            if (visited.has(b.id)) continue;
            visited.add(b.id);
          }
          const [minX, minY, maxX, maxY] = b.bbox;
          if (px < minX - pad || px > maxX + pad || py < minY - pad || py > maxY + pad) {
            continue;
          }
          const dxC = px - b.px[0];
          const dyC = py - b.px[1];
          const centerDistSq = dxC * dxC + dyC * dyC;
          const centerDist = Math.sqrt(centerDistSq);

          if (Array.isArray(b.poly) && b.poly.length >= MIN_POLYGON_VERTICES) {
            const interior =
              px >= minX && px <= maxX && py >= minY && py <= maxY && pointInPolygon2D(px, py, b.poly);
            if (interior) {
              const effR = Math.max(8, Math.sqrt(b.area / Math.PI));
              const candHit = {
                bld: b,
                interior: true,
                isCircle: false,
                isTightCore: centerDist <= Math.min(effR, CIRCLE_TIGHT_CORE_MAX_PX),
                normDist: centerDist / effR,
                edgeGap: 0,
                centerDistSq,
              };
              if (isBetterBuildingHit(candHit, bestHit)) bestHit = candHit;
            } else if (pad > 0 && (!bestHit || !bestHit.interior)) {
              const dSq = minDistSqToPolygonEdges(px, py, b.poly);
              if (dSq <= padSq) {
                const candHit = {
                  bld: b,
                  interior: false,
                  isCircle: false,
                  isTightCore: false,
                  normDist: Infinity,
                  edgeGap: Math.sqrt(dSq),
                  centerDistSq,
                };
                if (isBetterBuildingHit(candHit, bestHit)) bestHit = candHit;
              }
            }
          } else {
            const rPx = isValidRadiusPx(b.rPx) ? b.rPx : 16;
            const interior = centerDist <= rPx;
            if (interior) {
              const candHit = {
                bld: b,
                interior: true,
                isCircle: true,
                isTightCore: centerDist <= Math.min(rPx, CIRCLE_TIGHT_CORE_MAX_PX),
                normDist: centerDist / rPx,
                edgeGap: 0,
                centerDistSq,
              };
              if (isBetterBuildingHit(candHit, bestHit)) bestHit = candHit;
            } else if (pad > 0 && (!bestHit || !bestHit.interior) && centerDist <= rPx + pad) {
              const candHit = {
                bld: b,
                interior: false,
                isCircle: true,
                isTightCore: false,
                normDist: Infinity,
                edgeGap: centerDist - rPx,
                centerDistSq,
              };
              if (isBetterBuildingHit(candHit, bestHit)) bestHit = candHit;
            }
          }
        }
      }
    }
    return bestHit ? bestHit.bld : null;
  }

  function hitTestBuildingInBlock(px, py, blockId, padPx = 40, options = {}) {
    if (!blockId || typeof blockId !== "string") return null;
    return hitTestBuilding(px, py, padPx, {
      onlyBlockId: blockId,
      maxTier: Number.isFinite(Number(options?.maxTier)) ? Number(options.maxTier) : 3,
    });
  }

  function getBuildingsInBlock(blockId) {
    if (!blockId || typeof blockId !== "string") return [];
    const list = buildingsByBlockId.get(blockId);
    return list ? list.slice() : [];
  }

  function resolveBuildingBySpecialId(specialId) {
    if (!specialId || typeof specialId !== "string") return null;
    return (
      bySpecialIdGroup.get(specialId)?.[0] ||
      bySpecialSlugGroup.get(canonicalSanbornSpecialSlug(specialId))?.[0] ||
      null
    );
  }

  function resolveBuildingsBySpecialId(specialId) {
    if (!specialId || typeof specialId !== "string") return [];
    const slugGrp = bySpecialSlugGroup.get(canonicalSanbornSpecialSlug(specialId));
    if (slugGrp && slugGrp.length > 0) return slugGrp;
    return bySpecialIdGroup.get(specialId) || [];
  }

  function resolveBuildingTarget({ bldId = null, spotId = null, specialId = null } = {}) {
    return (
      (bldId ? byId.get(bldId) || null : null) ||
      (spotId ? bySpotId.get(spotId) || null : null) ||
      (specialId ? resolveBuildingBySpecialId(specialId) : null) ||
      null
    );
  }

  function hitTestStreet(px, py, extraTolPx = 4) {
    if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
    const tol = Math.max(0, extraTolPx);
    const c0 = toCellX(px - tol);
    const c1 = toCellX(px + tol);
    const r0 = toCellY(py - tol);
    const r1 = toCellY(py + tol);
    const visited = c0 === c1 && r0 === r1 ? null : new Set();

    let bestStreet = null;
    let bestDistSq = Infinity;

    for (let ry = r0; ry <= r1; ry++) {
      for (let cx = c0; cx <= c1; cx++) {
        const bucket = streetGrid[cellIndex(cx, ry)];
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const s = bucket[i];
          if (visited) {
            if (visited.has(s.id)) continue;
            visited.add(s.id);
          }
          const maxR = s.widthPx * 0.5 + tol;
          const [minX, minY, maxX, maxY] = s.bbox;
          if (px < minX - maxR || px > maxX + maxR || py < minY - maxR || py > maxY + maxR) {
            continue;
          }
          const pts = s.pxPolyline;
          for (let j = 0; j < pts.length - 1; j++) {
            const dSq = distSqToSegment2D(px, py, pts[j][0], pts[j][1], pts[j + 1][0], pts[j + 1][1]);
            if (dSq <= maxR * maxR && dSq < bestDistSq) {
              bestDistSq = dSq;
              bestStreet = s;
            }
          }
        }
      }
    }
    return bestStreet;
  }

  function queryBuildingsInBbox(minPx, minPy, maxPx, maxPy) {
    if (maxPx < 0 || maxPy < 0 || minPx > imgW || minPy > imgH) return [];
    const c0 = toCellX(minPx);
    const c1 = toCellX(maxPx);
    const r0 = toCellY(minPy);
    const r1 = toCellY(maxPy);
    const out = [];
    const seen = new Set();

    for (let ry = r0; ry <= r1; ry++) {
      for (let cx = c0; cx <= c1; cx++) {
        const bucket = bldGrid[cellIndex(cx, ry)];
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const b = bucket[i];
          if (seen.has(b.id)) continue;
          seen.add(b.id);
          const [bx0, by0, bx1, by1] = b.bbox;
          if (bx1 >= minPx && bx0 <= maxPx && by1 >= minPy && by0 <= maxPy) {
            out.push(b);
          }
        }
      }
    }
    return out;
  }

  function findBlockAtPx(px, py) {
    if (!Number.isFinite(px) || !Number.isFinite(py)) return null;
    const bucket = blockGrid[cellIndex(toCellX(px), toCellY(py))];
    return findBlockInBucket(bucket, px, py, blkPadPx, "pxBbox", "quadPx", "polygonPx");
  }

  function findBlockAtLngLat(lng, lat) {
    if (!Number.isFinite(lng) || !Number.isFinite(lat) || !hasGeoBounds) return null;
    if (
      lng < geoOriginLng ||
      lng > geoOriginLng + geoSpanLng ||
      lat < geoOriginLat ||
      lat > geoOriginLat + geoSpanLat
    ) {
      return null;
    }
    const bucket = geoBlockGrid[toGeoCellY(lat) * GEO_GRID_DIM + toGeoCellX(lng)];
    return findBlockInBucket(
      bucket,
      lng,
      lat,
      geoPadDeg,
      "geoBbox",
      "quadLngLat",
      "polygonLngLat",
      true
    );
  }

  function applyBuildingCurationOverrides(nextOverrides) {
    return createBuildingIndex({
      buildingsPack,
      streetLattice,
      imageSize,
      cellSizePx,
      overrides: nextOverrides,
    });
  }

  return {
    getBuildings: () => buildings,
    getBuildingCount: () => buildings.length,
    getBuildingsInBlock,
    getBuildingById: (id) => byId.get(id) || null,
    getBaseBuildingById: (id) => baseBuildingById.get(id) || null,
    getBuildingBySpotId: (spotId) => bySpotId.get(spotId) || null,
    getBuildingBySpecialId: resolveBuildingBySpecialId,
    getBuildingsBySpecialId: resolveBuildingsBySpecialId,
    resolveBuildingTarget,
    getStreets: () => streets,
    getStreetById: (id) => streetById.get(id) || null,
    getBlocks: () => blocks,
    getBlockById: (id) => blockById.get(id) || null,
    hitTestBuilding,
    hitTestBuildingInBlock,
    hitTestStreet,
    queryBuildingsInBbox,
    findBlockAtPx,
    findBlockAtLngLat,
    applyBuildingCurationOverrides,
  };
}

/**
 * Return the rounded `[px, py]` point at 50% Euclidean arc length along `pts`
 * (matching `computeVisiblePolylineLabelAnchor`'s arc-length definition so foreshortened
 * perspective streets center visually on-polyline), or `null` for empty/non-array input.
 */
export function getPolylineMidpointPx(pts) {
  if (!Array.isArray(pts) || pts.length === 0 || !pts.every(isValidCoordPair)) return null;
  if (pts.length === 1) return [Math.round(pts[0][0]), Math.round(pts[0][1])];
  let totalLen = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    totalLen += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
  }
  if (!(totalLen > 0)) return [Math.round(pts[0][0]), Math.round(pts[0][1])];
  let rem = totalLen * 0.5;
  for (let i = 0; i < pts.length - 1; i++) {
    const dx = pts[i + 1][0] - pts[i][0];
    const dy = pts[i + 1][1] - pts[i][1];
    const segLen = Math.hypot(dx, dy);
    if (rem <= segLen && segLen > 0) {
      const t = rem / segLen;
      return [Math.round(pts[i][0] + dx * t), Math.round(pts[i][1] + dy * t)];
    }
    rem -= segLen;
  }
  const last = pts[pts.length - 1];
  return [Math.round(last[0]), Math.round(last[1])];
}

/**
 * Derive consistent vignette presentation labels and click-routing behavior from an era manifest.
 * Honors an optional explicit `vignetteStyle` ("lower_engraving" | "border_inset"), falling back
 * to `vignetteBandY` band geometry when omitted.
 */
export function getVignettePresentation(eraManifest) {
  const hasLowerBand =
    Array.isArray(eraManifest?.vignetteBandY) && eraManifest.vignetteBandY.length >= 2;
  const isLowerEngraving = eraManifest?.vignetteStyle
    ? eraManifest.vignetteStyle === "lower_engraving"
    : hasLowerBand;
  const vigCount = Array.isArray(eraManifest?.vignettes) ? eraManifest.vignettes.length : 0;
  const isSingle = vigCount === 1;
  return {
    hasLowerBand,
    isLowerEngraving,
    preferLinkedLandmark: isLowerEngraving,
    buttonLabel: isLowerEngraving
      ? isSingle
        ? "Engraving"
        : "Engravings"
      : isSingle
        ? "Inset"
        : "Insets",
    singularLabel: isLowerEngraving ? "Border Engraving" : "Border Inset",
    pluralLabel: isLowerEngraving ? "Border Engravings" : "Border Insets",
  };
}

/**
 * Unified CoordinateTransform port (`{ imagePxToLngLat, lngLatToImagePx }`) combining exact
 * `C^0`-continuous bilinear Block-Quad interpolation inside street-bounded blocks (plus symmetric
 * local-Jacobian extrapolation across protruding `polygonPx \ quadPx` arms in both directions) with
 * seamless fallback to the global Homography+TPS transform across bayous, rail yards, and margins.
 */
export function createLatticeCoordinateTransform({ buildingIndex, fallbackTransform }) {
  return {
    imagePxToLngLat(px, py) {
      if (buildingIndex) {
        const hit = buildingIndex.findBlockAtPx(px, py);
        if (hit) {
          return extrapolateBlockQuadLngLat(hit.block, px, py, hit.u, hit.v);
        }
      }
      if (fallbackTransform && typeof fallbackTransform.imagePxToLngLat === "function") {
        return fallbackTransform.imagePxToLngLat(px, py);
      }
      return [-95.36108, 29.76108];
    },
    lngLatToImagePx(lng, lat) {
      if (buildingIndex) {
        const hit = buildingIndex.findBlockAtLngLat(lng, lat);
        if (hit) {
          return extrapolateBlockQuadPx(hit.block, lng, lat, hit.u, hit.v);
        }
      }
      if (fallbackTransform && typeof fallbackTransform.lngLatToImagePx === "function") {
        return fallbackTransform.lngLatToImagePx(lng, lat);
      }
      return [7100, 3400];
    },
  };
}
