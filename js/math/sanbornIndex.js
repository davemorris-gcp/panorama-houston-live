/**
 * Zero-DOM Georeferenced Sanborn Fire Insurance Atlas Index, Canonical `[NW, NE, SE, SW]`
 * Bilinear Lot Projection, Aspect-Locked IIIF Region Clamping & Rotated Viewport Math.
 *
 * Coordinate-Space, Orientation & Precondition Contract:
 * 1. Sanborn Sheet Pixel Space (`[sx, sy]`): Unscaled pixel coordinates on each Library of Congress
 *    archival Sanborn master (`[6450, 7650]` on Oct 1890 `g4034hm_g085801890`; `[6744, 7913]` on
 *    1896 `g4034hm_g085801896`). Note that OpenSeadragon viewport space normalizes BOTH X and Y by
 *    `sheetW = imageSize[0]` (`vpX = sx / sheetW`, `vpY = sy / sheetW`).
 * 2. Canonical `[NW, NE, SE, SW]` Block-Quad Correspondence: Outer-ward subgrids in
 *    `1891_street_lattice.json` (`fifth_ward`, `sixth_first_ward`, `first_sixth_north`, `frost_town`,
 *    `east_canal_grid`, `san_felipe_fourth_west`) store clockwise screen `quadPx` in `[SE, SW, NW, NE]`
 *    order, whereas `borden_south` stores `[NW, NE, SE, SW]`. `alignQuadToGeographicCardinalOrder`
 *    permutes `blk.quadPx` via `blk.quadLngLat` corner azimuths so `(u, v)` ALWAYS spans
 *    `(0..1 West->East, 0..1 North->South)`, matching `1891_sanborn_atlas.json` `blockQuads` 1:1
 *    without 180-degree `(1 - u, 1 - v)` lot inversions.
 * 3. Upright (`0 deg`) vs `Match 1891 Angle` (`alignRotationDeg`): Sanborn sheets carry per-sheet
 *    `northBearingDeg` (`-35 deg` Downtown Borden, `+55 deg` rotated Midtown sheets, `0 deg` North-up
 *    Fifth/Sixth Wards, `+-90 deg` cross-oriented sheets), defined clockwise from sheet-up `(0, -1)`.
 *    `computeBlockEdgeMatchAngleDeg` computes the circular mean edge-angle delta between the active
 *    block's 1891 `quadPx` and its Sanborn `blockQuad`, falling back to `computeSanbornMatchAngleDeg`
 *    relative to Westyard's SSE oblique view (`artistBearingDeg = 168`) when no block is active.
 * 4. Multi-Wing `sPt: [year, sheet, sx, sy]` vs `specialId` Precedence:
 *    - Forward (`resolveSanbornContext`, `buildYearLinksForContext`): Validated per-wing `bld.sPt`
 *      takes precedence on its matching Sanborn edition year ahead of shared `matchedSpecial.sx/sy`,
 *      centering IIIF dossier crops and `Compare Sanborn` views on each clicked sub-building wing
 *      (`Machine Shop`, `Foundry`, `Cleaning & Casting Room`, `Pattern Shop & Storage`); on cross-edition
 *      years (`1896`), 1-to-many `isSharedMultiWingSpecial` complexes project each wing's `(u, v)` onto
 *      the target block quad, while 1-to-1 Specials resolve their curated cross-edition `chosenSpecial`.
 *    - Reverse (`sanbornPointToPanoramaPx`): Preserves exact `[projPx, projPy]` bilinear inverse
 *      round-trip symmetry (`< 0.5 px`) on mapped blocks while selecting `building` by tight per-lot
 *      `sPt` (`<= 95 px`) vs tight 1-to-1 `linkedSpBld` (`<= 95 px`) before block-scoped target hit-testing.
 * 5. Single-Solver Reuse & Zero-DOM Purity: Imports `clamp01`, `evalBilinearQuad`, `invertBilinearQuad`,
 *    `computePolygonBounds`, `minDistSqToPolygonEdges`, `isValidSanbornPointTuple`, and `pointInPolygon2D`
 *    directly from `./buildingIndex.js` with zero references to `window`, `document`, `localStorage`,
 *    `OpenSeadragon`, or `maplibregl`.
 */

import {
  DEFAULT_SANBORN_YEAR_PRIORITY as SCHEMA_DEFAULT_SANBORN_YEAR_PRIORITY,
  SANBORN_EDITION_YEARS as SCHEMA_SANBORN_EDITION_YEARS,
  SANBORN_QUAD_QUALITIES,
  SANBORN_UV_CURB_MARGIN,
  SYNTHETIC_HOTSPOT_PROXY_SPECIAL_PATTERN,
} from "./schemaCatalogs.js";
import {
  alignQuadToGeographicCardinalOrder as alignQuadCardinalOrder,
  canonicalSanbornSpecialSlug,
  clamp01,
  computePolygonBounds,
  evalBilinearQuad,
  extrapolateBlockQuadPx,
  getBlockGridAzimuthDeg,
  invertBilinearQuad,
  isValidSanbornPointTuple,
  minDistSqToPolygonEdges,
  pointInPolygon2D,
  projectQuadUvClamped,
  resolveBlockIdentityFields,
  resolveBuildingTargetFromIndex,
} from "./buildingIndex.js";

export const SANBORN_EDITION_YEARS = SCHEMA_SANBORN_EDITION_YEARS;
export const DEFAULT_SANBORN_YEAR_PRIORITY = SCHEMA_DEFAULT_SANBORN_YEAR_PRIORITY;
// Houston completed its modern 100-block street renumbering/renaming transition across 1895-1897.
export const HOUSTON_POST_RENUMBERING_YEAR = 1897;
const ALLOWED_SANBORN_QUAD_QUALITY_SET = new Set(SANBORN_QUAD_QUALITIES);
const SYNTHETIC_HOTSPOT_PROXY_SPECIAL_RE = new RegExp(SYNTHETIC_HOTSPOT_PROXY_SPECIAL_PATTERN);
const SHORT_MONTH_TO_LONG = Object.freeze({
  Jan: "January",
  Feb: "February",
  Mar: "March",
  Apr: "April",
  May: "May",
  Jun: "June",
  Jul: "July",
  Aug: "August",
  Sep: "September",
  Oct: "October",
  Nov: "November",
  Dec: "December",
});

export function resolveYearPriorityList(rawPriority, editionYears = SANBORN_EDITION_YEARS) {
  const validYears =
    Array.isArray(editionYears) && editionYears.length > 0
      ? [...new Set(editionYears.map(Number).filter((y) => Number.isInteger(y)))]
      : [...SANBORN_EDITION_YEARS];
  const validSet = new Set(validYears);
  const out = [];
  const seen = new Set();
  const pushIfValid = (yr) => {
    const n = Number(yr);
    if (Number.isInteger(n) && validSet.has(n) && !seen.has(n)) {
      seen.add(n);
      out.push(n);
    }
  };
  if (Array.isArray(rawPriority)) {
    for (const yr of rawPriority) pushIfValid(yr);
  }
  for (const yr of DEFAULT_SANBORN_YEAR_PRIORITY) pushIfValid(yr);
  for (const yr of validYears) pushIfValid(yr);
  return Object.freeze(out);
}

export function getSanbornEditionLabel(editions, year, { longForm = false } = {}) {
  const yr = Number(year);
  if (Array.isArray(editions)) {
    const match = editions.find((ed) => Number(ed?.year) === yr);
    if (match?.label) {
      if (longForm) {
        if (match.longLabel) return String(match.longLabel);
        return String(match.label).replace(
          /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/,
          (m) => SHORT_MONTH_TO_LONG[m] || m
        );
      }
      return String(match.label);
    }
  }
  if (yr === 1890) return longForm ? "October 1890" : "Oct 1890";
  if (yr === 1885) return longForm ? "August 1885" : "Aug 1885";
  return Number.isFinite(yr) && yr > 0 ? String(yr) : "";
}

function pickBestByYearPriority(yearMap, yearPriority = DEFAULT_SANBORN_YEAR_PRIORITY) {
  if (!yearMap || typeof yearMap.get !== "function" || yearMap.size === 0) return null;
  if (Array.isArray(yearPriority)) {
    for (let i = 0; i < yearPriority.length; i++) {
      const yr = yearPriority[i];
      if (yearMap.has(yr)) return yearMap.get(yr);
    }
  }
  return yearMap.values().next().value ?? null;
}

function isPlainRecord(val) {
  return Boolean(val && typeof val === "object" && !Array.isArray(val));
}

function extractFinitePoint2D(pt) {
  if (!Array.isArray(pt) || pt.length < 2) return null;
  return Number.isFinite(pt[0]) && Number.isFinite(pt[1]) ? [pt[0], pt[1]] : null;
}

function getSheetOwnedPointList(sheet, prop, blockId, minLen) {
  if (!sheet || typeof blockId !== "string" || !blockId) return null;
  const mapObj = sheet[prop];
  if (
    isPlainRecord(mapObj) &&
    Object.hasOwn(mapObj, blockId) &&
    Array.isArray(mapObj[blockId]) &&
    mapObj[blockId].length >= minLen
  ) {
    return mapObj[blockId];
  }
  return null;
}

/**
 * Return `sheet.blockQuads[blockId]` strictly via `Object.hasOwn` when it is an array of `>= 4` vertices.
 */
function getSheetBlockQuad(sheet, blockId) {
  return getSheetOwnedPointList(sheet, "blockQuads", blockId, 4);
}

/**
 * Return `sheet.blockPolygons[blockId]` strictly via `Object.hasOwn` when it is an array of `>= 3` vertices.
 */
function getSheetBlockPolygon(sheet, blockId) {
  return getSheetOwnedPointList(sheet, "blockPolygons", blockId, 3);
}

/**
 * Return the authoritative visual and hit-testing outline polygon for `(sheet, blockId)`:
 * uses `sheet.blockPolygons[blockId]` when present (`>= 3` vertices), falling back to
 * `sheet.blockQuads[blockId]` (strictly accessed via `Object.hasOwn`).
 */
export function getSheetBlockOutline(sheet, blockId) {
  return getSheetBlockPolygon(sheet, blockId) || getSheetBlockQuad(sheet, blockId);
}

function shouldPreferSpecialOverSpt({
  isTightSpecial,
  isMultiWingSpecial,
  nearDistSq,
  isTightSpt,
  bestTightSptDistSq,
}) {
  if (!isTightSpecial) return false;
  return isMultiWingSpecial ? !isTightSpt : !isTightSpt || nearDistSq <= bestTightSptDistSq;
}

function canBindSpecialBuildingToCustomBlock(sh, special, linkedBld, customBlockId) {
  if (!linkedBld) return false;
  if (isCompatibleBlock(linkedBld.blockId, customBlockId)) return true;
  // Hotspot-wired Specials (`spotId`, e.g., `[T] Phoenix Iron Works`, `[S] Dickson Car Wheel`)
  // may reference an 1891 lithograph landmark whose lattice block is not drawn on this sheet;
  // allow binding only when `linkedBld.blockId` is absent from `sh.blockQuads`.
  const linkedBlockOnSameSheet = Boolean(getSheetBlockQuad(sh, linkedBld.blockId));
  return Boolean(special?.spotId && linkedBld.spotId === special.spotId && !linkedBlockOnSameSheet);
}

function getSheetCustomBlockMeta(sheet, blockId) {
  if (!sheet || typeof blockId !== "string" || !blockId) return null;
  const cbs = sheet.customBlocks;
  if (
    cbs &&
    typeof cbs === "object" &&
    !Array.isArray(cbs) &&
    Object.hasOwn(cbs, blockId) &&
    cbs[blockId] &&
    typeof cbs[blockId] === "object" &&
    !Array.isArray(cbs[blockId])
  ) {
    return cbs[blockId];
  }
  return null;
}

/**
 * Resolve calibration quality for `(sh, blockId)` using `SANBORN_QUAD_QUALITIES`:
 * - Returns `null` when the sheet or `blockQuads[blockId]` is absent (so Key Maps and
 *   unblocked Special-only sheets never report spurious `"estimated"` badges).
 * - Otherwise validates `sh.blockQuadQuality` as a plain object with own-key membership in
 *   `SANBORN_QUAD_QUALITIES`, failing closed to `"estimated"` (including when omitted).
 */
function resolveQuadQualityForSheetBlock(sh, blockId) {
  if (!getSheetBlockQuad(sh, blockId)) {
    return null;
  }
  const bqq = sh.blockQuadQuality;
  if (!bqq || typeof bqq !== "object" || Array.isArray(bqq)) {
    return "estimated";
  }
  if (!Object.hasOwn(bqq, blockId)) {
    return "estimated";
  }
  const raw = bqq[blockId];
  return typeof raw === "string" && ALLOWED_SANBORN_QUAD_QUALITY_SET.has(raw) ? raw : "estimated";
}

function formatProvenanceFields(kind, quadQuality) {
  const isQuadCalibrated = quadQuality === "verified" || quadQuality === "grid_template";
  const isPinpointCrop =
    kind === "spt" || kind === "special"
      ? true
      : kind === "block"
        ? isQuadCalibrated
        : false;
  return {
    quadQuality: quadQuality ?? null,
    isQuadCalibrated,
    isPinpointCrop,
  };
}

/**
 * Returns true for out-of-grid synthetic hotspot proxy Specials (retained for forward
 * lookup to sheet margins, but excluded from reverse sheet clicks so they never hijack
 * unrelated nearby lots).
 */
export function isSyntheticHotspotProxySpecial(sp) {
  return Boolean(
    sp?.isSyntheticProxy === true ||
      (typeof sp?.id === "string" && SYNTHETIC_HOTSPOT_PROXY_SPECIAL_RE.test(sp.id))
  );
}

export function normalizeSanbornYear(value, allowedYears = SANBORN_EDITION_YEARS) {
  if (value === null || value === undefined || value === "" || value === "auto") return null;
  const yr = Number(value);
  const validList =
    Array.isArray(allowedYears) && allowedYears.length > 0 ? allowedYears : SANBORN_EDITION_YEARS;
  return validList.includes(yr) ? yr : null;
}

export function normalizeSignedAngleDeg(deg) {
  if (!Number.isFinite(deg)) return 0;
  let a = ((deg + 180) % 360 + 360) % 360 - 180;
  if (a <= -180) a += 360;
  return a;
}

export const alignQuadToGeographicCardinalOrder = alignQuadCardinalOrder;

/**
 * Aspect-locked IIIF region clamping shared across `sanbornIndex.js` and `inspectorCard.js`.
 * Preserves exact `cropW : cropH` aspect ratio against `[imgW, imgH]`
 * borders and returns accurate `[ringXPct, ringYPct]` (`50, 50` for interior lots; shifted inside
 * `(0, 100)` when clamped against sheet margins).
 */
export function buildClampedIiifCropWithRing(
  iiifBaseUrl,
  imageSize = [6450, 7650],
  centerX = 3225,
  centerY = 3825,
  cropW = 960,
  cropH = 720,
  outWidthPx = 420
) {
  const imgW = Math.max(64, Math.round(Number(imageSize?.[0]) || 6450));
  const imgH = Math.max(64, Math.round(Number(imageSize?.[1]) || 7650));
  const reqW = Math.max(32, Number(cropW) || 960);
  const reqH = Math.max(32, Number(cropH) || 720);
  const aspect = reqW / reqH;

  const scale = Math.min(1, imgW / reqW, imgH / reqH);
  let cw = Math.max(2, Math.min(imgW, Math.round(reqW * scale)));
  let ch = Math.max(2, Math.min(imgH, Math.round(cw / aspect)));
  if (ch > imgH) {
    ch = imgH;
    cw = Math.max(2, Math.min(imgW, Math.round(ch * aspect)));
  }

  const targetX = Math.max(0, Math.min(imgW, Number(centerX) || 0));
  const targetY = Math.max(0, Math.min(imgH, Number(centerY) || 0));
  const unclampedX = targetX - 0.5 * cw;
  const unclampedY = targetY - 0.5 * ch;
  const clampedX = Math.max(0, Math.min(imgW - cw, unclampedX));
  const clampedY = Math.max(0, Math.min(imgH - ch, unclampedY));

  const cx = Math.max(0, Math.min(imgW - cw, Math.round(clampedX)));
  const cy = Math.max(0, Math.min(imgH - ch, Math.round(clampedY)));

  const rawRingX = ((targetX - clampedX) / cw) * 100;
  const rawRingY = ((targetY - clampedY) / ch) * 100;
  const ringXPct = Number(Math.max(0.5, Math.min(99.5, rawRingX)).toFixed(2));
  const ringYPct = Number(Math.max(0.5, Math.min(99.5, rawRingY)).toFixed(2));

  const base = String(iiifBaseUrl || "").replace(/\/+$/, "");
  const wThumb = Math.max(120, Math.round(Number(outWidthPx) || 420));
  const wHires = Math.min(cw, Math.max(wThumb * 2, 1100));
  const thumbUrl = base ? `${base}/${cx},${cy},${cw},${ch}/${wThumb},/0/default.jpg` : "";
  const hiresUrl = base ? `${base}/${cx},${cy},${cw},${ch}/${wHires},/0/default.jpg` : "";

  return {
    url: thumbUrl,
    thumbUrl,
    hiresUrl,
    cropRect: [cx, cy, cw, ch],
    ringXPct,
    ringYPct,
  };
}

/**
 * Convert Sanborn master sheet pixels `[sx, sy]` to OpenSeadragon `sheetW`-normalized viewport
 * coordinates `[vpX, vpY]` (`vpX = sx / sheetW`, `vpY = sy / sheetW`).
 */
export function sheetPxToViewportPoint(sx, sy, imageSize = [6450, 7650]) {
  const sw = Math.max(1, Number(imageSize?.[0]) || 6450);
  return [Number(sx) / sw, Number(sy) / sw];
}

/**
 * Convert OpenSeadragon `sheetW`-normalized viewport coordinates `[vpX, vpY]` back to clamped
 * master sheet pixels `[sx, sy]`, returning `null` if outside `[-marginPx .. dim + marginPx]`.
 */
export function viewportPointToClampedSheetPx(vpX, vpY, imageSize = [6450, 7650], marginPx = 120) {
  const sw = Math.max(1, Number(imageSize?.[0]) || 6450);
  const sh = Math.max(1, Number(imageSize?.[1]) || 7650);
  const sx = Number(vpX) * sw;
  const sy = Number(vpY) * sw;
  if (!Number.isFinite(sx) || !Number.isFinite(sy)) return null;
  if (sx < -marginPx || sx > sw + marginPx || sy < -marginPx || sy > sh + marginPx) return null;
  return [Math.max(0, Math.min(sw, sx)), Math.max(0, Math.min(sh, sy))];
}

/**
 * Resolve the effective north bearing (`deg`) for `(sheet, blockId)`, honoring optional per-block
 * `sheet.blockNorthBearings[blockId]` overrides (e.g., boxed insets with independent north arrows)
 * before falling back to `sheet.northBearingDeg` (`0` when omitted).
 */
export function getSheetBlockNorthBearingDeg(sh, blockId = "") {
  const bnb = sh?.blockNorthBearings;
  if (
    blockId &&
    bnb &&
    typeof bnb === "object" &&
    !Array.isArray(bnb) &&
    Object.hasOwn(bnb, blockId) &&
    Number.isFinite(bnb[blockId])
  ) {
    return Number(bnb[blockId]);
  }
  return Number.isFinite(sh?.northBearingDeg) ? Number(sh.northBearingDeg) : 0;
}

/**
 * Fallback global sheet rotation (`deg` clockwise in OpenSeadragon) aligning a Sanborn sheet's
 * `northBearingDeg` with Westyard's SSE oblique viewing bearing (`artistBearingDeg = 168`).
 */
export function computeSanbornMatchAngleDeg(northBearingDeg = -35, artistBearingDeg = 168) {
  const nb = Number(northBearingDeg) || 0;
  const ab = Number.isFinite(artistBearingDeg) ? Number(artistBearingDeg) : 168;
  return Number(normalizeSignedAngleDeg(-ab - nb).toFixed(2));
}

/**
 * Compute the clockwise OpenSeadragon rotation (`deg`) that aligns a Sanborn block quad's edges
 * with the active 1891 panorama block quad's screen edges.
 *
 * Canonical Edge-Index Contract (`[NW, NE, SE, SW]` vertex order):
 * - `0`: `NW -> NE` (`N` street face)
 * - `1`: `NE -> SE` (`E` street face)
 * - `2`: `SE -> SW` (`S` street face)
 * - `3`: `SW -> NW` (`W` street face)
 *
 * Trapezoidal Frontage Rationale:
 * When `face` identifies a specific street frontage (`'N' | 'E' | 'S' | 'W'`), the active frontage
 * edge (`primaryEdge`) is weighted `3:1` over the opposite stabilizing block edge so converging
 * trapezoidal bayou/rail blocks (e.g. `Wood St` vs `Liberty Ave & Shea St`) align the building's
 * actual street curb within `< 2.0 deg` while preserving exact symmetry on rectangular blocks.
 */
export function computeBlockEdgeMatchAngleDeg(
  panoQuadPx,
  sanbornQuadPx,
  fallbackNorthBearingDeg = -35,
  face = "",
  artistBearingDeg = 168
) {
  if (!Array.isArray(panoQuadPx) || panoQuadPx.length < 4 || !Array.isArray(sanbornQuadPx) || sanbornQuadPx.length < 4) {
    return computeSanbornMatchAngleDeg(fallbackNorthBearingDeg, artistBearingDeg);
  }
  const fUp = String(face || "").toUpperCase();
  const primaryEdge =
    fUp === "N" ? 0 : fUp === "E" ? 1 : fUp === "S" ? 2 : fUp === "W" ? 3 : -1;
  const edgeIndices =
    fUp === "N" || fUp === "S"
      ? [0, 2]
      : fUp === "E" || fUp === "W"
        ? [1, 3]
        : [0, 1, 2, 3];

  let sumSin = 0;
  let sumCos = 0;
  let validCount = 0;
  for (const k of edgeIndices) {
    const nxt = (k + 1) % 4;
    const pdx = panoQuadPx[nxt][0] - panoQuadPx[k][0];
    const pdy = panoQuadPx[nxt][1] - panoQuadPx[k][1];
    const sdx = sanbornQuadPx[nxt][0] - sanbornQuadPx[k][0];
    const sdy = sanbornQuadPx[nxt][1] - sanbornQuadPx[k][1];
    if (pdx * pdx + pdy * pdy < 1e-6 || sdx * sdx + sdy * sdy < 1e-6) continue;
    const weight = k === primaryEdge ? 3 : 1;
    const delta = Math.atan2(pdy, pdx) - Math.atan2(sdy, sdx);
    sumSin += weight * Math.sin(delta);
    sumCos += weight * Math.cos(delta);
    validCount += 1;
  }
  if (validCount === 0 || (Math.abs(sumSin) < 1e-9 && Math.abs(sumCos) < 1e-9)) {
    return computeSanbornMatchAngleDeg(fallbackNorthBearingDeg, artistBearingDeg);
  }
  const deg = (Math.atan2(sumSin, sumCos) * 180) / Math.PI;
  return Number(normalizeSignedAngleDeg(deg).toFixed(2));
}

function buildCornerHintFromBlock(blk, u, v, faceCode = "", { preferModernStreet = false } = {}) {
  const faces = blk?.faces;
  if (!faces || typeof faces !== "object") return "";
  const nsLabel = v <= 0.5 ? "N" : "S";
  const ewLabel = u <= 0.5 ? "W" : "E";
  const cornerCard = `${nsLabel}${ewLabel}`;
  const pickStreet = (faceObj) =>
    preferModernStreet
      ? faceObj?.street || faceObj?.street1891 || ""
      : faceObj?.street1891 || faceObj?.street || "";
  const nStreet = pickStreet(faces[nsLabel.toLowerCase()]);
  const wStreet = pickStreet(faces[ewLabel.toLowerCase()]);
  const fKey = String(faceCode || "").toLowerCase();
  const frontStreet = pickStreet(faces[fKey]);
  if (nStreet && wStreet) {
    if (frontStreet) {
      return `Fronts ${frontStreet} · Near ${cornerCard} Corner (${wStreet} & ${nStreet})`;
    }
    return `Near ${cornerCard} Corner (${wStreet} & ${nStreet})`;
  }
  return frontStreet ? `Fronts ${frontStreet}` : "";
}

// Scale-documented reverse-lookup tolerances on 300-DPI LOC Sanborn scans (~6450 x 7650 px)
// and 1891 Westyard master pixels (12941 x 8272 px):
const UV_CURB_MARGIN = SANBORN_UV_CURB_MARGIN;
const NEAR_SPECIAL_SCAN_RADIUS_SQ = 520 * 520;
const NEAREST_SPECIAL_FALLBACK_RADIUS_SQ = 260 * 260;
const SPT_TIGHT_HIT_RADIUS_PX = 95;
const SPT_TIGHT_HIT_RADIUS_SQ = SPT_TIGHT_HIT_RADIUS_PX * SPT_TIGHT_HIT_RADIUS_PX;
const BLOCK_ENTRY_BBOX_PAD_PX = 45;
const DIRECT_TARGET_PAD_PX = 8;
const SPECIAL_FALLBACK_PAD_PX = 16;
const UNBLOCKED_FALLBACK_PAD_PX = 8;
const GUTTER_HIT_PAD_PX = 8;

function isUvWithinMargin(uv, margin = UV_CURB_MARGIN) {
  return Boolean(
    Array.isArray(uv) &&
      uv[0] >= -margin &&
      uv[0] <= 1 + margin &&
      uv[1] >= -margin &&
      uv[1] <= 1 + margin
  );
}

function isPointClaimedByMappedQuad(
  quad,
  sx,
  sy,
  margin = UV_CURB_MARGIN,
  maxEdgeDistPx = Infinity
) {
  if (!Array.isArray(quad) || !Number.isFinite(sx) || !Number.isFinite(sy)) return false;
  if (pointInPolygon2D(sx, sy, quad)) return true;
  if (
    Number.isFinite(maxEdgeDistPx) &&
    minDistSqToPolygonEdges(sx, sy, quad) > maxEdgeDistPx * maxEdgeDistPx
  ) {
    return false;
  }
  return isUvWithinMargin(invertBilinearQuad(quad, sx, sy), margin);
}

function isCompatibleBlock(candBlockId, targetBlockId) {
  return !targetBlockId || !candBlockId || candBlockId === targetBlockId;
}

function isCompatibleLotBlock(candBlockId, targetBlockId) {
  return targetBlockId ? Boolean(candBlockId && candBlockId === targetBlockId) : !candBlockId;
}

/**
 * Build an indexed query service over `<era>_sanborn_atlas.json` + `<era>_street_lattice.json`.
 */
export function createSanbornIndex({
  sanbornAtlas = null,
  streetLattice = null,
  buildingIndex = null,
  coordinateTransform = null,
  artistBearingDeg = 168,
  eraYear = 1891,
} = {}) {
  const effArtistBearingDeg = Number.isFinite(artistBearingDeg) ? Number(artistBearingDeg) : 168;
  const effEraYear = Number.isFinite(Number(eraYear)) ? Number(eraYear) : 1891;
  const preferModernStreet = effEraYear >= HOUSTON_POST_RENUMBERING_YEAR;
  const rawSheets = Array.isArray(sanbornAtlas?.sheets) ? sanbornAtlas.sheets : [];
  const rawSpecials = Array.isArray(sanbornAtlas?.specials) ? sanbornAtlas.specials : [];
  const rawEditions = Array.isArray(sanbornAtlas?.editions) ? sanbornAtlas.editions : [];

  const editionsByYear = new Map();
  for (const ed of rawEditions) {
    if (ed && typeof ed.year === "number") {
      editionsByYear.set(ed.year, ed);
    }
  }
  const editionYears = Object.freeze(
    editionsByYear.size > 0
      ? Array.from(editionsByYear.keys()).sort((a, b) => a - b)
      : [...SANBORN_EDITION_YEARS]
  );
  const yearPriority = resolveYearPriorityList(sanbornAtlas?.defaultYearPriority, editionYears);
  const defaultYear = yearPriority[0] || editionYears[0] || DEFAULT_SANBORN_YEAR_PRIORITY[0];

  // Index canonical `[NW, NE, SE, SW]` era block quads & surveyed corner anchors
  const rawBlocks = Array.isArray(streetLattice?.blocks) ? streetLattice.blocks : [];
  const blockById = new Map();
  const blockByBorden = new Map();
  const canonicalPanoQuads = new Map();
  const latticeCorners = [];

  for (const blk of rawBlocks) {
    if (!blk || !blk.id || !Array.isArray(blk.quadPx) || !Array.isArray(blk.quadLngLat)) continue;
    blockById.set(blk.id, blk);
    if (typeof blk.bordenBlock === "number" && !blockByBorden.has(blk.bordenBlock)) {
      blockByBorden.set(blk.bordenBlock, blk);
    }
    canonicalPanoQuads.set(
      blk.id,
      alignQuadToGeographicCardinalOrder(blk.quadPx, blk.quadLngLat, {
        gridAzimuthDeg: getBlockGridAzimuthDeg(blk),
      })
    );
    for (let k = 0; k < Math.min(4, blk.quadPx.length, blk.quadLngLat.length); k++) {
      const ll = blk.quadLngLat[k];
      const pq = blk.quadPx[k];
      if (Array.isArray(ll) && Array.isArray(pq)) {
        latticeCorners.push({ lng: Number(ll[0]), lat: Number(ll[1]), px: Number(pq[0]), py: Number(pq[1]) });
      }
    }
  }

  // Index Sanborn sheets & blockId -> per-year `{ sheet, quad, quadBbox }`
  const sheetById = new Map();
  const sheetByYearAndNum = new Map();
  const keySheetByYear = new Map();
  const blockSheetMap = new Map(); // blockId -> Map<year, { sheet, quad }>
  const sheetsOut = [];

  for (const sh of rawSheets) {
    if (!sh || typeof sh.id !== "string") continue;
    const blockEntries = [];
    const bqObj = sh.blockQuads && typeof sh.blockQuads === "object" ? sh.blockQuads : {};
    const bpObj =
      sh.blockPolygons && typeof sh.blockPolygons === "object" && !Array.isArray(sh.blockPolygons)
        ? sh.blockPolygons
        : null;
    for (const [blkId, quad] of Object.entries(bqObj)) {
      if (!Array.isArray(quad) || quad.length < 4) continue;
      const numQuad = quad.map((p) => [Number(p[0]), Number(p[1])]);
      const rawPoly =
        bpObj && Object.hasOwn(bpObj, blkId) && Array.isArray(bpObj[blkId]) && bpObj[blkId].length >= 3
          ? bpObj[blkId].map((p) => [Number(p[0]), Number(p[1])])
          : null;
      const outlinePoly = rawPoly || numQuad;
      const customBlock = getSheetCustomBlockMeta(sh, blkId);
      // Compute AABB from `outlinePoly` so curved bayou lobes outside the inscribed quad are never culled.
      const bbox = computePolygonBounds(outlinePoly);
      blockEntries.push({
        blockId: blkId,
        quad: numQuad,
        polygon: rawPoly,
        outlinePoly,
        customBlock,
        bbox,
      });
      let yrMap = blockSheetMap.get(blkId);
      if (!yrMap) {
        yrMap = new Map();
        blockSheetMap.set(blkId, yrMap);
      }
      if (!yrMap.has(sh.year) || sh.isKeyMap === false) {
        yrMap.set(sh.year, { sheet: sh, quad: numQuad, polygon: rawPoly, outlinePoly, customBlock });
      }
    }
    const enriched = {
      ...sh,
      _blockEntries: blockEntries,
    };
    sheetById.set(sh.id, enriched);
    if (!sh.isKeyMap && typeof sh.year === "number" && typeof sh.sheet === "number") {
      sheetByYearAndNum.set(`${sh.year}:${sh.sheet}`, enriched);
    }
    sheetsOut.push(enriched);
    if (sh.isKeyMap && !keySheetByYear.has(sh.year)) {
      keySheetByYear.set(sh.year, enriched);
    }
  }

  for (const [yr, ed] of editionsByYear.entries()) {
    if (!keySheetByYear.has(yr) && ed.keySheetId && sheetById.has(ed.keySheetId)) {
      keySheetByYear.set(yr, sheetById.get(ed.keySheetId));
    }
  }

  const defaultEditionObj = editionsByYear.get(defaultYear) || null;
  const firstDefaultSheet = sheetsOut.find((s) => s.year === defaultYear) || null;
  const defaultEditionMeta = Object.freeze({
    label: getSanbornEditionLabel(rawEditions, defaultYear) || String(defaultYear),
    locUrl:
      defaultEditionObj?.locVolumeUrl ||
      keySheetByYear.get(defaultYear)?.locUrl ||
      firstDefaultSheet?.locUrl ||
      "https://www.loc.gov/collections/sanborn-maps/",
  });

  const specialById = new Map();
  const specialBySpotId = new Map();
  const specialsBySpotId = new Map(); // spotId -> Map<year, special>
  const specialsByBaseSlug = new Map(); // canonical slug -> Map<year, special>
  const specialsBySheetId = new Map();
  const specialPanoramaPxById = new Map();
  const specialGeometryPanoramaPxById = new Map();

  function projectLngLatFallbackToPx(lng, lat) {
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
    if (coordinateTransform && typeof coordinateTransform.lngLatToImagePx === "function") {
      const pt = coordinateTransform.lngLatToImagePx(lng, lat);
      if (Array.isArray(pt) && Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
        return [Math.round(pt[0]), Math.round(pt[1])];
      }
    }
    const blkHit = buildingIndex?.findBlockAtLngLat?.(lng, lat);
    if (blkHit?.block && Array.isArray(blkHit.block.quadPx) && blkHit.block.quadPx.length >= 4) {
      const [pxF, pyF] = extrapolateBlockQuadPx(blkHit.block, lng, lat, blkHit.u, blkHit.v);
      if (Number.isFinite(pxF) && Number.isFinite(pyF)) {
        return [Math.round(pxF), Math.round(pyF)];
      }
    }
    // Extrapolate from the nearest surveyed block's local 2x2 Jacobian (quadLngLat -> quadPx)
    let bestBlk = null;
    let bestDistSq = Infinity;
    const cosLat = Math.cos((29.76 * Math.PI) / 180);
    for (const blk of rawBlocks) {
      if (!Array.isArray(blk.quadLngLat) || blk.quadLngLat.length < 4) continue;
      const clng =
        0.25 *
        (blk.quadLngLat[0][0] + blk.quadLngLat[1][0] + blk.quadLngLat[2][0] + blk.quadLngLat[3][0]);
      const clat =
        0.25 *
        (blk.quadLngLat[0][1] + blk.quadLngLat[1][1] + blk.quadLngLat[2][1] + blk.quadLngLat[3][1]);
      const dx = (lng - clng) * cosLat;
      const dy = lat - clat;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestBlk = blk;
      }
    }
    if (bestBlk && Array.isArray(bestBlk.quadPx) && bestBlk.quadPx.length >= 4) {
      const qLL = bestBlk.quadLngLat;
      const qPx = bestBlk.quadPx;
      const uLLx = 0.5 * (qLL[1][0] - qLL[0][0] + (qLL[2][0] - qLL[3][0]));
      const uLLy = 0.5 * (qLL[1][1] - qLL[0][1] + (qLL[2][1] - qLL[3][1]));
      const vLLx = 0.5 * (qLL[3][0] - qLL[0][0] + (qLL[2][0] - qLL[1][0]));
      const vLLy = 0.5 * (qLL[3][1] - qLL[0][1] + (qLL[2][1] - qLL[1][1]));
      const det = uLLx * vLLy - uLLy * vLLx;
      if (Math.abs(det) > 1e-12) {
        const dLng = lng - qLL[0][0];
        const dLat = lat - qLL[0][1];
        const u = Math.max(-6, Math.min(7, (dLng * vLLy - dLat * vLLx) / det));
        const v = Math.max(-6, Math.min(7, (uLLx * dLat - uLLy * dLng) / det));
        const uPxx = 0.5 * (qPx[1][0] - qPx[0][0] + (qPx[2][0] - qPx[3][0]));
        const uPxy = 0.5 * (qPx[1][1] - qPx[0][1] + (qPx[2][1] - qPx[3][1]));
        const vPxx = 0.5 * (qPx[3][0] - qPx[0][0] + (qPx[2][0] - qPx[1][0]));
        const vPxy = 0.5 * (qPx[3][1] - qPx[0][1] + (qPx[2][1] - qPx[1][1]));
        return [
          Math.round(qPx[0][0] + u * uPxx + v * vPxx),
          Math.round(qPx[0][1] + u * uPxy + v * vPxy),
        ];
      }
    }
    if (latticeCorners.length > 0) {
      return [Math.round(latticeCorners[0].px), Math.round(latticeCorners[0].py)];
    }
    return null;
  }

  function computeSpecialGeometryPanoramaPx(sp) {
    if (sp.blockId && canonicalPanoQuads.has(sp.blockId)) {
      const canonQ = canonicalPanoQuads.get(sp.blockId);
      const sh = sp.sheetId ? sheetById.get(sp.sheetId) : null;
      const sbQuad = getSheetBlockQuad(sh, sp.blockId);
      if (Array.isArray(sbQuad) && Number.isFinite(sp.sx) && Number.isFinite(sp.sy)) {
        const uv = invertBilinearQuad(sbQuad, sp.sx, sp.sy);
        if (isUvWithinMargin(uv)) {
          const [px, py] = evalBilinearQuad(canonQ, clamp01(uv[0]), clamp01(uv[1]));
          return [Math.round(px), Math.round(py)];
        }
      }
      const llPt = extractFinitePoint2D(sp.lngLat);
      if (llPt) {
        const llPx = projectLngLatFallbackToPx(llPt[0], llPt[1]);
        if (llPx) return llPx;
      }
      const [cpx, cpy] = evalBilinearQuad(canonQ, 0.5, 0.5);
      return [Math.round(cpx), Math.round(cpy)];
    }
    const llPt = extractFinitePoint2D(sp.lngLat);
    if (llPt) {
      return projectLngLatFallbackToPx(llPt[0], llPt[1]);
    }
    return null;
  }

  function computeSpecialPanoramaPx(sp, geomPx = null) {
    const linkedBld = resolveBuildingTargetFromIndex(buildingIndex, {
      spotId: sp.spotId,
      specialId: sp.id,
    });
    const bldPx = extractFinitePoint2D(linkedBld?.px);
    if (bldPx) {
      return bldPx;
    }
    return geomPx ?? computeSpecialGeometryPanoramaPx(sp);
  }

  for (const sp of rawSpecials) {
    if (!sp || typeof sp.id !== "string") continue;
    specialById.set(sp.id, sp);
    if (sp.spotId) {
      let yrBySpot = specialsBySpotId.get(sp.spotId);
      if (!yrBySpot) {
        yrBySpot = new Map();
        specialsBySpotId.set(sp.spotId, yrBySpot);
      }
      if (!yrBySpot.has(sp.year)) yrBySpot.set(sp.year, sp);
    }
    const baseSlug = canonicalSanbornSpecialSlug(sp.id);
    if (baseSlug) {
      let yrBySlug = specialsByBaseSlug.get(baseSlug);
      if (!yrBySlug) {
        yrBySlug = new Map();
        specialsByBaseSlug.set(baseSlug, yrBySlug);
      }
      if (!yrBySlug.has(sp.year)) yrBySlug.set(sp.year, sp);
    }
    if (sp.sheetId) {
      let arr = specialsBySheetId.get(sp.sheetId);
      if (!arr) {
        arr = [];
        specialsBySheetId.set(sp.sheetId, arr);
      }
      arr.push(sp);
    }
    const geomSpPx = computeSpecialGeometryPanoramaPx(sp);
    if (geomSpPx) {
      specialGeometryPanoramaPxById.set(sp.id, geomSpPx);
    }
    const resolvedSpPx = computeSpecialPanoramaPx(sp, geomSpPx);
    if (resolvedSpPx) {
      specialPanoramaPxById.set(sp.id, resolvedSpPx);
    }
  }
  for (const [spotIdKey, yrBySpot] of specialsBySpotId.entries()) {
    const bestSp = pickBestByYearPriority(yrBySpot, yearPriority);
    if (bestSp) {
      specialBySpotId.set(spotIdKey, bestSp);
    }
  }

  function findSpecialForYear(sp, year) {
    if (!sp || typeof year !== "number") return null;
    if (sp.spotId) {
      const bySpot = specialsBySpotId.get(sp.spotId)?.get(year);
      if (bySpot) return bySpot;
    }
    const baseSlug = canonicalSanbornSpecialSlug(sp.id);
    if (baseSlug) {
      const bySlug = specialsByBaseSlug.get(baseSlug)?.get(year);
      if (bySlug) return bySlug;
    }
    return sp.year === year ? sp : null;
  }

  function buildSpecialCrop(sh, sp, minRadiusPx = 420, defaultRadiusPx = 720) {
    const rad = Math.max(minRadiusPx, Number(sp?.cropRadiusPx) || defaultRadiusPx);
    return buildClampedIiifCropWithRing(
      sh.iiifBaseUrl,
      sh.imageSize,
      sp.sx,
      sp.sy,
      Math.round(rad * 1.4),
      Math.round(rad * 1.05),
      420
    );
  }

  function buildLotPointCrop(sh, sx, sy, radiusPx = 520) {
    const rad = Math.max(480, Number(radiusPx) || 520);
    return buildClampedIiifCropWithRing(
      sh.iiifBaseUrl,
      sh.imageSize,
      sx,
      sy,
      Math.round(rad * 1.95),
      Math.round(rad * 1.46),
      420
    );
  }

  function resolveValidBuildingSpt(bld) {
    if (!isValidSanbornPointTuple(bld?.sPt)) return null;
    const [ptYear, ptSheet, ptSx, ptSy] = bld.sPt;
    const sh = sheetByYearAndNum.get(`${ptYear}:${ptSheet}`) || null;
    if (!sh) return null;
    const [sw, shH] = sh.imageSize;
    if (ptSx < 0 || ptSx > sw || ptSy < 0 || ptSy > shH) return null;
    return { year: ptYear, sheetNumber: ptSheet, sx: ptSx, sy: ptSy, sheet: sh };
  }

  function isSharedMultiWingSpecial(specialId) {
    if (!specialId || typeof buildingIndex?.getBuildingsBySpecialId !== "function") return false;
    return buildingIndex.getBuildingsBySpecialId(specialId).length > 1;
  }

  const sPtBuildingsBySheetId = new Map();
  const indexedBuildings = buildingIndex?.getBuildings?.() || [];
  for (let i = 0; i < indexedBuildings.length; i++) {
    const b = indexedBuildings[i];
    const validSpt = resolveValidBuildingSpt(b);
    if (!validSpt) continue;
    let list = sPtBuildingsBySheetId.get(validSpt.sheet.id);
    if (!list) {
      list = [];
      sPtBuildingsBySheetId.set(validSpt.sheet.id, list);
    }
    list.push({ bld: b, sx: validSpt.sx, sy: validSpt.sy });
  }

  function buildBlockQuadCrop(sh, quad, sx, sy) {
    const qBounds = computePolygonBounds(quad);
    const qSpan = Math.max(780, Math.max(qBounds[2] - qBounds[0], qBounds[3] - qBounds[1]) * 0.72);
    return buildClampedIiifCropWithRing(
      sh.iiifBaseUrl,
      sh.imageSize,
      sx,
      sy,
      Math.round(qSpan * 1.25),
      Math.round(qSpan * 0.94),
      420
    );
  }

  function formatSanbornResolution(sh, crop, years, overrides = {}) {
    const effNorthBearingDeg = Number.isFinite(overrides.northBearingDeg)
      ? Number(overrides.northBearingDeg)
      : getSheetBlockNorthBearingDeg(sh, overrides.blockId || "");
    return {
      found: Boolean(sh),
      isBlockExact: false,
      isSpecialExact: false,
      quadQuality: null,
      isQuadCalibrated: false,
      isPinpointCrop: false,
      special: null,
      sheet: sh || null,
      sheetId: sh?.id || "",
      year: sh?.year ?? defaultYear,
      sheetNumber: sh?.sheet ?? 1,
      sheetTitle: sh?.title || `${defaultEditionMeta.label} Sanborn Atlas`,
      locUrl: sh?.locUrl || defaultEditionMeta.locUrl,
      iiifInfoUrl: sh?.iiifInfoUrl || "",
      imageSize: sh?.imageSize || [6450, 7650],
      northBearingDeg: effNorthBearingDeg,
      alignRotationDeg: sh
        ? computeSanbornMatchAngleDeg(effNorthBearingDeg, effArtistBearingDeg)
        : 0,
      blockId: "",
      bordenBlock: null,
      sanbornBlock: null,
      sanbornBlockLabel: "",
      u: 0.5,
      v: 0.5,
      sx: sh ? Math.round(0.5 * sh.imageSize[0]) : 3225,
      sy: sh ? Math.round(0.5 * sh.imageSize[1]) : 3825,
      sanbornQuad: null,
      sanbornPolygon: null,
      isCustomSanbornBlock: false,
      panoQuadPx: null,
      cropUrl: crop?.thumbUrl || "",
      cropHiresUrl: crop?.hiresUrl || "",
      cropRect: crop?.cropRect || [0, 0, 6450, 7650],
      ringXPct: crop?.ringXPct ?? 50,
      ringYPct: crop?.ringYPct ?? 50,
      cornerHint: "",
      years,
      ...overrides,
    };
  }

  // Emitted `blockId` stays strictly lattice-only ("" for custom `blk_sb_*` blocks), so whenever
  // `blockNorthBearings` is present and `(sx, sy)` are finite, exact-interior hit-testing across
  // non-overlapping sheet block outlines runs first (preventing a fallback panorama `blockId`
  // from shadowing the compass panel that actually contains `(sx, sy)`).
  function resolveEffectiveStepNorthBearingDeg(sh, blockId, sx, sy) {
    if (!sh) return 0;
    const bnb = sh.blockNorthBearings;
    if (
      bnb &&
      typeof bnb === "object" &&
      !Array.isArray(bnb) &&
      Number.isFinite(sx) &&
      Number.isFinite(sy)
    ) {
      const enrichedSh = sheetById.get(sh.id) || sh;
      if (Array.isArray(enrichedSh._blockEntries)) {
        const hitBid = findSheetBlockEntry(enrichedSh, sx, sy, 0)?.blockId || "";
        if (hitBid) return getSheetBlockNorthBearingDeg(sh, hitBid);
      }
    }
    return getSheetBlockNorthBearingDeg(sh, blockId || "");
  }

  function resolveContainingSheetQuad(sh, blockId, sx, sy, uvHint = null) {
    const quad = getSheetBlockQuad(sh, blockId);
    if (!quad) return null;
    const poly = getSheetBlockPolygon(sh, blockId);
    if (poly && pointInPolygon2D(sx, sy, poly)) return quad;
    return pointInPolygon2D(sx, sy, quad) ||
      isUvWithinMargin(uvHint ?? invertBilinearQuad(quad, sx, sy))
      ? quad
      : null;
  }

  function computeAlignRotationDeg(sh, canonQuad, sanbornQuad, face = "", effNorthBearingDeg = null) {
    const bearingDeg = Number.isFinite(effNorthBearingDeg)
      ? Number(effNorthBearingDeg)
      : getSheetBlockNorthBearingDeg(sh, "");
    return sanbornQuad
      ? computeBlockEdgeMatchAngleDeg(
          canonQuad,
          sanbornQuad,
          bearingDeg,
          face,
          effArtistBearingDeg
        )
      : computeSanbornMatchAngleDeg(bearingDeg, effArtistBearingDeg);
  }

  function buildSpecialResolutionStep(sp, fallbackBlockId) {
    const sh = sp && sheetById.get(sp.sheetId);
    if (!sh) return null;
    const stepBlockId = sp.blockId || fallbackBlockId || "";
    const sanbornQuad = resolveContainingSheetQuad(sh, stepBlockId, sp.sx, sp.sy);
    const sanbornPolygon = sanbornQuad ? getSheetBlockPolygon(sh, stepBlockId) : null;
    const isCustomSanbornBlock = Boolean(sanbornQuad && getSheetCustomBlockMeta(sh, stepBlockId));
    const quadQuality = sanbornQuad ? resolveQuadQualityForSheetBlock(sh, stepBlockId) : null;
    return {
      kind: "special",
      sheet: sh,
      blockId: stepBlockId,
      sx: sp.sx,
      sy: sp.sy,
      crop: buildSpecialCrop(sh, sp, 420, 720),
      sanbornQuad,
      sanbornPolygon,
      isCustomSanbornBlock,
      quadQuality,
      special: sp,
    };
  }

  function resolveEditionTargetForYear(
    yr,
    {
      activeBlockId = "",
      activeSpecial = null,
      activeSpt = null,
      isSharedSpecial = false,
      u = 0.5,
      v = 0.5,
      sptUvHint = null,
    }
  ) {
    if (activeSpt && activeSpt.year === yr) {
      const sh = activeSpt.sheet;
      const validSptQuad = resolveContainingSheetQuad(
        sh,
        activeBlockId,
        activeSpt.sx,
        activeSpt.sy,
        sptUvHint
      );
      const sanbornPolygon = validSptQuad ? getSheetBlockPolygon(sh, activeBlockId) : null;
      const isCustomSanbornBlock = Boolean(validSptQuad && getSheetCustomBlockMeta(sh, activeBlockId));
      const quadQuality = validSptQuad ? resolveQuadQualityForSheetBlock(sh, activeBlockId) : null;
      const crop = buildLotPointCrop(sh, activeSpt.sx, activeSpt.sy, 520);
      return {
        kind: "spt",
        sheet: sh,
        blockId: activeBlockId || "",
        sx: activeSpt.sx,
        sy: activeSpt.sy,
        crop,
        sanbornQuad: validSptQuad,
        sanbornPolygon,
        isCustomSanbornBlock,
        quadQuality,
        special: activeSpecial,
      };
    }

    const yrMap = activeBlockId ? blockSheetMap.get(activeBlockId) : null;
    const exact = yrMap ? yrMap.get(yr) : null;
    const preferWingBlockProjection = Boolean(isSharedSpecial && exact);
    const yrSpecial =
      !preferWingBlockProjection && activeSpecial ? findSpecialForYear(activeSpecial, yr) : null;
    const yrSpecialStep = yrSpecial ? buildSpecialResolutionStep(yrSpecial, activeBlockId) : null;
    if (yrSpecialStep) {
      return yrSpecialStep;
    }

    if (exact) {
      const { sheet: sh, quad, polygon = null, outlinePoly = quad, customBlock = null } = exact;
      const [sxF, syF] = evalBilinearQuad(quad, u, v);
      const sx = Number(sxF.toFixed(2));
      const sy = Number(syF.toFixed(2));
      const crop = buildBlockQuadCrop(sh, outlinePoly || quad, sx, sy);
      const quadQuality = resolveQuadQualityForSheetBlock(sh, activeBlockId);
      return {
        kind: "block",
        sheet: sh,
        blockId: activeBlockId || "",
        sx,
        sy,
        crop,
        sanbornQuad: quad,
        sanbornPolygon: polygon,
        isCustomSanbornBlock: Boolean(customBlock),
        quadQuality,
        special: activeSpecial,
      };
    }

    return null;
  }

  function buildYearLinksFromSteps(stepsByYear) {
    return editionYears.map((yr) => {
      const ed = editionsByYear.get(yr);
      const edLabel = ed?.label || String(yr);
      const step = stepsByYear.get(yr) || null;
      if (step) {
        const sh = step.sheet;
        const prov = formatProvenanceFields(step.kind, step.quadQuality);
        return {
          year: yr,
          editionLabel: edLabel,
          label: `${edLabel} · Sheet ${sh.sheet}`,
          sheetId: sh.id,
          sheet: sh.sheet,
          blockId: step.blockId || "",
          isBlockExact: true,
          ...prov,
          sx: step.sx,
          sy: step.sy,
          ...(Array.isArray(step.sanbornQuad) ? { sanbornQuad: step.sanbornQuad } : {}),
          ...(Array.isArray(step.sanbornPolygon) ? { sanbornPolygon: step.sanbornPolygon } : {}),
          ...(step.isCustomSanbornBlock ? { isCustomSanbornBlock: true } : {}),
          loc_url: sh.locUrl,
          thumb_url: step.crop.thumbUrl,
          hires_url: step.crop.hiresUrl,
          cropRect: step.crop.cropRect,
          ringXPct: step.crop.ringXPct,
          ringYPct: step.crop.ringYPct,
        };
      }

      const keySh = keySheetByYear.get(yr) || null;
      return {
        year: yr,
        editionLabel: edLabel,
        label: keySh ? `${edLabel} · Key Map` : `${edLabel} · Index`,
        sheetId: keySh?.id || "",
        sheet: keySh?.sheet ?? 1,
        blockId: "",
        isBlockExact: false,
        ...formatProvenanceFields("keymap", null),
        sx: keySh ? Math.round(0.5 * keySh.imageSize[0]) : 3225,
        sy: keySh ? Math.round(0.5 * keySh.imageSize[1]) : 3825,
        loc_url: keySh?.locUrl || ed?.locVolumeUrl || "https://www.loc.gov/collections/sanborn-maps/",
        thumb_url: keySh?.thumbUrl || "",
        hires_url: keySh?.thumbUrl || "",
        ringXPct: 50,
        ringYPct: 50,
      };
    });
  }

  function buildYearLinksForContext(targetCtx) {
    const stepsByYear = new Map(
      editionYears.map((yr) => [yr, resolveEditionTargetForYear(yr, targetCtx)])
    );
    return buildYearLinksFromSteps(stepsByYear);
  }

  function resolveSanbornContext({
    bld = null,
    px = null,
    py = null,
    block = null,
    blockId = null,
    bordenBlock = null,
    spotId = null,
    specialId = null,
    preferredYear = null,
  } = {}) {
    const qPx = Number.isFinite(px) ? Number(px) : Array.isArray(bld?.px) ? Number(bld.px[0]) : null;
    const qPy = Number.isFinite(py) ? Number(py) : Array.isArray(bld?.px) ? Number(bld.px[1]) : null;
    const effSpecialId = specialId || bld?.specialId || "";
    const effSpotId = spotId || bld?.spotId || "";

    const effSlug = canonicalSanbornSpecialSlug(effSpecialId);
    const slugMap = effSlug ? specialsByBaseSlug.get(effSlug) : null;
    const rawMatchedSpecial =
      (effSpecialId && specialById.get(effSpecialId)) ||
      (slugMap && pickBestByYearPriority(slugMap, yearPriority)) ||
      (effSpotId && specialBySpotId.get(effSpotId)) ||
      null;

    // Resolve block from explicit argument, `bld.blockId`, `bordenBlock`, `rawMatchedSpecial.blockId`, or `[qPx, qPy]`
    const explicitBlk =
      block ||
      (blockId && blockById.get(blockId)) ||
      (bld?.blockId && blockById.get(bld.blockId)) ||
      (typeof bordenBlock === "number" && blockByBorden.get(bordenBlock)) ||
      (typeof bld?.bordenBlock === "number" && blockByBorden.get(bld.bordenBlock)) ||
      null;
    const matchedSpecial =
      rawMatchedSpecial &&
      (!explicitBlk || !rawMatchedSpecial.blockId || rawMatchedSpecial.blockId === explicitBlk.id)
        ? rawMatchedSpecial
        : null;

    let blk =
      explicitBlk ||
      (matchedSpecial?.blockId && blockById.get(matchedSpecial.blockId)) ||
      null;

    if (!blk && qPx !== null && qPy !== null && buildingIndex && typeof buildingIndex.findBlockAtPx === "function") {
      const hit = buildingIndex.findBlockAtPx(qPx, qPy);
      if (hit?.block) {
        blk = blockById.get(hit.block.id) || hit.block;
      }
    }

    const validSpt = resolveValidBuildingSpt(bld);
    const isSharedSpecial = isSharedMultiWingSpecial(effSpecialId || matchedSpecial?.id || "");

    // Compute canonical `[NW, NE, SE, SW]` `(u, v)` (`0..1 W->E`, `0..1 N->S`), refining from
    // `validSpt` on its mapped `blockQuad` when available so cross-edition pills preserve wing `(u, v)`.
    let u = 0.5;
    let v = 0.5;
    let canonPanoQuad = null;
    let sptUv = null;
    if (blk) {
      canonPanoQuad =
        canonicalPanoQuads.get(blk.id) ||
        alignQuadToGeographicCardinalOrder(blk.quadPx, blk.quadLngLat, {
          gridAzimuthDeg: getBlockGridAzimuthDeg(blk),
        });
      const sptQuad = validSpt ? getSheetBlockQuad(validSpt.sheet, blk.id) : null;
      sptUv =
        Array.isArray(sptQuad) && validSpt
          ? invertBilinearQuad(sptQuad, validSpt.sx, validSpt.sy)
          : null;
      if (isUvWithinMargin(sptUv)) {
        u = clamp01(sptUv[0]);
        v = clamp01(sptUv[1]);
      } else if (qPx !== null && qPy !== null) {
        const [uClamped, vClamped] = projectQuadUvClamped(canonPanoQuad, qPx, qPy);
        u = uClamped;
        v = vClamped;
      }
    }

    // 0. Per-lot / per-wing `bld.sPt` (`[year, sheet, sx, sy]`) takes precedence in Auto mode
    //    so buildings corroborated on specific sheets open their exact lot crop rather than a
    //    generic block-quad fallback, while keeping all edition pills selectable in `years[]`.
    const prefYr = normalizeSanbornYear(preferredYear, editionYears);
    const candidateYears =
      prefYr !== null
        ? [prefYr]
        : validSpt
          ? [validSpt.year, ...yearPriority.filter((y) => y !== validSpt.year)]
          : yearPriority;

    // 0..2. Resolve every edition year once (`sPt` -> `Special` -> `blockQuad`) so `years[]` and primary target match 1:1
    const effSharedSpecial = Boolean(bld && blk && isSharedSpecial);
    const editionTargetCtx = {
      activeBlockId: blk?.id || "",
      activeSpecial: matchedSpecial,
      activeSpt: validSpt,
      isSharedSpecial: effSharedSpecial,
      u,
      v,
      sptUvHint: sptUv,
    };
    const stepsByYear = new Map(
      editionYears.map((yr) => [yr, resolveEditionTargetForYear(yr, editionTargetCtx)])
    );
    const years = buildYearLinksFromSteps(stepsByYear);
    let chosenStep = candidateYears.map((yr) => stepsByYear.get(yr)).find(Boolean) || null;
    if (!chosenStep && prefYr === null && matchedSpecial && !effSharedSpecial) {
      chosenStep = buildSpecialResolutionStep(matchedSpecial, blk?.id || "");
    }

    if (chosenStep) {
      const sh = chosenStep.sheet;
      const isSp = chosenStep.kind === "special";
      const effSpecial = isSp ? chosenStep.special : matchedSpecial;
      const effBlk = (isSp && effSpecial?.blockId && blockById.get(effSpecial.blockId)) || blk;
      const effCanonPanoQuad = effBlk
        ? canonicalPanoQuads.get(effBlk.id) ||
          alignQuadToGeographicCardinalOrder(effBlk.quadPx, effBlk.quadLngLat, {
            gridAzimuthDeg: getBlockGridAzimuthDeg(effBlk),
          })
        : canonPanoQuad;
      const sanbornQuad = chosenStep.sanbornQuad;
      const sanbornPolygon = chosenStep.sanbornPolygon || null;
      const isCustomSanbornBlock = Boolean(chosenStep.isCustomSanbornBlock);
      const effStepNorthBearingDeg = resolveEffectiveStepNorthBearingDeg(
        sh,
        chosenStep.blockId || effBlk?.id || "",
        chosenStep.sx,
        chosenStep.sy
      );
      const alignRotationDeg = computeAlignRotationDeg(
        sh,
        effCanonPanoQuad,
        sanbornQuad,
        bld?.face || "",
        effStepNorthBearingDeg
      );
      const blockCornerHint = effBlk
        ? buildCornerHintFromBlock(effBlk, u, v, bld?.face, { preferModernStreet })
        : "";
      const cornerHint = isSp
        ? effSpecial?.addr1890 || blockCornerHint
        : chosenStep.kind === "spt"
          ? blockCornerHint || matchedSpecial?.addr1890 || ""
          : blockCornerHint;
      const prov = formatProvenanceFields(chosenStep.kind, chosenStep.quadQuality);
      return formatSanbornResolution(sh, chosenStep.crop, years, {
        isBlockExact: true,
        isSpecialExact: isSp || (chosenStep.kind === "spt" && Boolean(matchedSpecial)),
        ...prov,
        special: effSpecial,
        northBearingDeg: effStepNorthBearingDeg,
        alignRotationDeg,
        blockId: effBlk?.id || "",
        ...resolveBlockIdentityFields(effBlk, effSpecial?.bordenBlock ?? null),
        u,
        v,
        sx: chosenStep.sx,
        sy: chosenStep.sy,
        sanbornQuad,
        sanbornPolygon,
        isCustomSanbornBlock,
        panoQuadPx: effCanonPanoQuad,
        cornerHint,
      });
    }

    // 3. Nearest Special proximity fallback (both linked and standalone coordinate-indexed specials)
    if (qPx !== null && qPy !== null) {
      let bestSp = null;
      let bestDistSq = Infinity;
      for (const sp of rawSpecials) {
        if (prefYr !== null && sp.year !== prefYr && keySheetByYear.has(prefYr)) continue;
        const linkedBld = resolveBuildingTargetFromIndex(buildingIndex, {
          spotId: sp.spotId,
          specialId: sp.id,
        });
        const spPx = extractFinitePoint2D(linkedBld?.px) || specialGeometryPanoramaPxById.get(sp.id) || null;
        if (!spPx) continue;
        const dx = spPx[0] - qPx;
        const dy = spPx[1] - qPy;
        const dSq = dx * dx + dy * dy;
        if (dSq < bestDistSq && dSq <= NEAREST_SPECIAL_FALLBACK_RADIUS_SQ) {
          bestDistSq = dSq;
          bestSp = sp;
        }
      }
      if (bestSp && sheetById.has(bestSp.sheetId)) {
        const sh = sheetById.get(bestSp.sheetId);
        const crop = buildSpecialCrop(sh, bestSp, 520, 760);
        const specialYears = buildYearLinksForContext({
          activeBlockId: blk?.id || "",
          activeSpecial: bestSp,
          u,
          v,
        });
        const spBlk = bestSp.blockId ? blockById.get(bestSp.blockId) || blk : blk;
        const spIdentity = resolveBlockIdentityFields(spBlk, bestSp.bordenBlock ?? null);
        const effSpNorthBearingDeg = resolveEffectiveStepNorthBearingDeg(
          sh,
          spBlk?.id || bestSp.blockId || "",
          bestSp.sx,
          bestSp.sy
        );
        return formatSanbornResolution(sh, crop, specialYears, {
          isBlockExact: false,
          isSpecialExact: true,
          ...formatProvenanceFields("special", null),
          special: bestSp,
          northBearingDeg: effSpNorthBearingDeg,
          blockId: spBlk?.id || "",
          ...spIdentity,
          bordenBlock: bestSp.bordenBlock ?? spIdentity.bordenBlock,
          sx: bestSp.sx,
          sy: bestSp.sy,
          cornerHint: `Near ${bestSp.title}`,
        });
      }
    }

    // 4. Key-map edition fallback
    const keySh =
      (prefYr !== null ? keySheetByYear.get(prefYr) : null) ||
      pickBestByYearPriority(keySheetByYear, yearPriority) ||
      sheetsOut[0] ||
      null;
    if (!keySh) {
      return formatSanbornResolution(null, null, years);
    }

    const crop = buildClampedIiifCropWithRing(
      keySh.iiifBaseUrl,
      keySh.imageSize,
      Math.round(0.5 * keySh.imageSize[0]),
      Math.round(0.5 * keySh.imageSize[1]),
      Math.round(0.75 * keySh.imageSize[0]),
      Math.round(0.56 * keySh.imageSize[0]),
      420
    );
    return formatSanbornResolution(keySh, crop, years, {
      blockId: blk?.id || "",
      ...resolveBlockIdentityFields(blk),
      u,
      v,
      panoQuadPx: canonPanoQuad,
    });
  }

  function resolveSanbornForBuilding(bld, { preferredYear = null } = {}) {
    if (!bld || typeof bld !== "object") return resolveSanbornContext({ preferredYear });
    return resolveSanbornContext({ bld, preferredYear });
  }

  /**
   * Hit-test a verified building on `targetBlockId` first (`blockPadPx`), falling back to `hitTestBuilding`
   * (`unblockedPadPx`) strictly for unblocked (`!blockId`) bayou/rail corridor targets or minimal test doubles.
   */
  function resolveScopedBuildingHit(px, py, targetBlockId, blockPadPx, unblockedPadPx) {
    if (typeof buildingIndex?.hitTestBuildingInBlock === "function" && targetBlockId) {
      const inBlk = buildingIndex.hitTestBuildingInBlock(px, py, targetBlockId, blockPadPx);
      if (inBlk) return inBlk;
    }
    if (typeof buildingIndex?.hitTestBuilding === "function") {
      const raw = buildingIndex.hitTestBuilding(px, py, unblockedPadPx);
      if (raw && isCompatibleBlock(raw.blockId, targetBlockId)) {
        return raw;
      }
    }
    return null;
  }

  function findSheetBlockEntry(sh, sx, sy, effMaxEdgeDistPx) {
    let bestEntry = null;
    let bestOverflow = Infinity;
    const maxCurbSq = effMaxEdgeDistPx * effMaxEdgeDistPx;
    for (const entry of sh._blockEntries) {
      const [b0, b1, b2, b3] = entry.bbox;
      const uvSpanPad = Math.ceil(Math.max(b2 - b0, b3 - b1) * UV_CURB_MARGIN * 2.2);
      const dynPad = Math.min(effMaxEdgeDistPx, Math.max(BLOCK_ENTRY_BBOX_PAD_PX, uvSpanPad));
      if (sx < b0 - dynPad || sx > b2 + dynPad || sy < b1 - dynPad || sy > b3 + dynPad) {
        continue;
      }
      if (pointInPolygon2D(sx, sy, entry.outlinePoly)) {
        const uvIn = invertBilinearQuad(entry.quad, sx, sy);
        return {
          blockId: entry.blockId,
          quad: entry.quad,
          polygon: entry.polygon,
          outlinePoly: entry.outlinePoly,
          customBlock: entry.customBlock,
          u: uvIn ? clamp01(uvIn[0]) : 0.5,
          v: uvIn ? clamp01(uvIn[1]) : 0.5,
          overflow: 0,
        };
      }
      if (minDistSqToPolygonEdges(sx, sy, entry.outlinePoly) > maxCurbSq) continue;
      const uv = invertBilinearQuad(entry.quad, sx, sy);
      if (!uv) continue;
      const overflow = Math.max(0, -uv[0], uv[0] - 1, -uv[1], uv[1] - 1);
      if (overflow <= 1e-4) {
        return {
          blockId: entry.blockId,
          quad: entry.quad,
          polygon: entry.polygon,
          outlinePoly: entry.outlinePoly,
          customBlock: entry.customBlock,
          u: clamp01(uv[0]),
          v: clamp01(uv[1]),
          overflow: 0,
        };
      }
      if (overflow <= UV_CURB_MARGIN && overflow < bestOverflow) {
        bestOverflow = overflow;
        bestEntry = {
          blockId: entry.blockId,
          quad: entry.quad,
          polygon: entry.polygon,
          outlinePoly: entry.outlinePoly,
          customBlock: entry.customBlock,
          u: clamp01(uv[0]),
          v: clamp01(uv[1]),
          overflow,
        };
      }
    }
    return bestEntry;
  }

  function findNearestSheetSpecial(sheetId, sx, sy, predicate = null) {
    const sheetSpecials = specialsBySheetId.get(sheetId) || [];
    let nearSp = null;
    let nearDistSq = Infinity;
    for (const sp of sheetSpecials) {
      if (isSyntheticHotspotProxySpecial(sp)) continue;
      if (predicate && !predicate(sp)) continue;
      const dx = sp.sx - sx;
      const dy = sp.sy - sy;
      const dSq = dx * dx + dy * dy;
      if (dSq <= NEAR_SPECIAL_SCAN_RADIUS_SQ && dSq < nearDistSq) {
        nearDistSq = dSq;
        nearSp = sp;
      }
    }
    return { nearSp, nearDistSq };
  }

  function findNearestSheetSpts(sheetId, sx, sy, predicate = null) {
    const sheetSpts = sPtBuildingsBySheetId.get(sheetId) || [];
    let bestTightSpt = null;
    let bestTightSptDistSq = Infinity;
    for (let i = 0; i < sheetSpts.length; i++) {
      const cand = sheetSpts[i];
      if (predicate && !predicate(cand)) continue;
      const dx = cand.sx - sx;
      const dy = cand.sy - sy;
      const dSq = dx * dx + dy * dy;
      if (dSq <= SPT_TIGHT_HIT_RADIUS_SQ && dSq < bestTightSptDistSq) {
        bestTightSptDistSq = dSq;
        bestTightSpt = cand;
      }
    }
    return { bestTightSpt, bestTightSptDistSq };
  }

  function isPointStrictlyInsideAnyMappedQuad(sh, sx, sy) {
    for (const entry of sh._blockEntries) {
      if (pointInPolygon2D(sx, sy, entry.outlinePoly)) return true;
    }
    return false;
  }

  function resolveWholeBlockSquareOwner(blockId) {
    if (!blockId || typeof buildingIndex?.getBuildingsInBlock !== "function") return null;
    const inBlk = buildingIndex.getBuildingsInBlock(blockId);
    return inBlk.find((b) => b.wholeBlock === true) || null;
  }

  function selectInBlockBuilding({
    linkedSpBld,
    nearDistSq,
    bestTightSpt,
    bestTightSptDistSq,
    projPx,
    projPy,
    blockId,
    wholeBlockOwner,
  }) {
    if (wholeBlockOwner) return wholeBlockOwner;
    const isTightSpecial = Boolean(linkedSpBld && nearDistSq <= SPT_TIGHT_HIT_RADIUS_SQ);
    if (isTightSpecial && (!bestTightSpt || nearDistSq <= bestTightSptDistSq)) return linkedSpBld;
    if (bestTightSpt?.bld) return bestTightSpt.bld;
    return resolveScopedBuildingHit(
      projPx,
      projPy,
      blockId,
      DIRECT_TARGET_PAD_PX,
      UNBLOCKED_FALLBACK_PAD_PX
    );
  }

  function resolveCustomBlockSanbornHit({ sh, entry, customBlk, sanbornPolygon, specialHit, sptHit }) {
    const { nearSp, nearDistSq } = specialHit;
    const { bestTightSpt, bestTightSptDistSq } = sptHit;
    const isTightSpecial = Boolean(nearSp && nearDistSq <= SPT_TIGHT_HIT_RADIUS_SQ);
    const sptPx =
      bestTightSpt && bestTightSptDistSq <= SPT_TIGHT_HIT_RADIUS_SQ
        ? extractFinitePoint2D(bestTightSpt.bld?.px)
        : null;
    const isTightSpt = Boolean(sptPx);
    let hitPx = null;
    let hitPy = null;
    let building = null;
    let special = null;
    let hitKind = "block";
    const isMultiWingSp = Boolean(nearSp && isSharedMultiWingSpecial(nearSp.id));
    const preferSp = shouldPreferSpecialOverSpt({
      isTightSpecial,
      isMultiWingSpecial: isMultiWingSp,
      nearDistSq,
      isTightSpt,
      bestTightSptDistSq,
    });
    if (preferSp) {
      special = nearSp;
      hitKind = "special";
      const linkedSpBld = !isMultiWingSp
        ? resolveBuildingTargetFromIndex(buildingIndex, {
            spotId: nearSp.spotId,
            specialId: nearSp.id,
          })
        : null;
      const linkedPx =
        linkedSpBld && canBindSpecialBuildingToCustomBlock(sh, nearSp, linkedSpBld, entry.blockId)
          ? extractFinitePoint2D(linkedSpBld.px)
          : null;
      if (linkedPx) {
        building = linkedSpBld;
        hitPx = linkedPx[0];
        hitPy = linkedPx[1];
      } else {
        // Use geometry-only Special projection so rejecting a mismatched lattice building never
        // leaks that rejected building's panorama coordinates back into `{ px, py }`.
        const spPx = extractFinitePoint2D(specialGeometryPanoramaPxById.get(nearSp.id));
        if (spPx) {
          hitPx = spPx[0];
          hitPy = spPx[1];
        }
      }
    } else if (isTightSpt) {
      building = bestTightSpt.bld;
      hitKind = "spt";
      hitPx = sptPx[0];
      hitPy = sptPx[1];
      if (
        isTightSpecial &&
        (!building.specialId ||
          canonicalSanbornSpecialSlug(building.specialId) === canonicalSanbornSpecialSlug(nearSp.id))
      ) {
        special = nearSp;
      }
    }
    const quadQuality = resolveQuadQualityForSheetBlock(sh, entry.blockId);
    return {
      px: Number.isFinite(hitPx) ? hitPx : null,
      py: Number.isFinite(hitPy) ? hitPy : null,
      blockId: entry.blockId,
      bordenBlock: null,
      sanbornBlock: customBlk.sanbornBlock || null,
      sanbornBlockLabel: customBlk.label || entry.blockId,
      sanbornQuad: entry.quad,
      sanbornPolygon,
      isCustomSanbornBlock: true,
      customFaces: isPlainRecord(customBlk.faces) ? customBlk.faces : null,
      ...formatProvenanceFields(hitKind, quadQuality),
      u: entry.u,
      v: entry.v,
      building,
      special,
    };
  }

  function resolveInBlockSanbornHit({ sh, entry, specialHit, sptHit }) {
    const { nearSp, nearDistSq } = specialHit;
    const { bestTightSpt, bestTightSptDistSq } = sptHit;
    const sanbornPolygon = Array.isArray(entry.polygon)
      ? entry.polygon
      : getSheetBlockPolygon(sh, entry.blockId);
    const canonPanoQuad = canonicalPanoQuads.get(entry.blockId);
    const customBlk = entry.customBlock || getSheetCustomBlockMeta(sh, entry.blockId);
    if (!canonPanoQuad) {
      if (!customBlk) return null;
      return resolveCustomBlockSanbornHit({
        sh,
        entry,
        customBlk,
        sanbornPolygon,
        specialHit,
        sptHit,
      });
    }
    const blk = blockById.get(entry.blockId) || null;
    const [projPx, projPy] = evalBilinearQuad(canonPanoQuad, entry.u, entry.v);
    const wholeBlockOwner = resolveWholeBlockSquareOwner(entry.blockId);
    const isTightSpecial = Boolean(nearSp && nearDistSq <= SPT_TIGHT_HIT_RADIUS_SQ);
    let verifiedNearSp = null;
    let linkedSpBld = null;
    if (isTightSpecial || (wholeBlockOwner && nearSp && isCompatibleBlock(nearSp.blockId, entry.blockId))) {
      verifiedNearSp = nearSp;
      if (!isSharedMultiWingSpecial(nearSp.id)) {
        const candBld = resolveBuildingTargetFromIndex(buildingIndex, {
          spotId: nearSp.spotId,
          specialId: nearSp.id,
        });
        if (!candBld || isCompatibleBlock(candBld.blockId, entry.blockId)) {
          linkedSpBld = candBld;
        }
      }
    }
    const building = selectInBlockBuilding({
      linkedSpBld,
      nearDistSq,
      bestTightSpt,
      bestTightSptDistSq,
      projPx,
      projPy,
      blockId: entry.blockId,
      wholeBlockOwner,
    });
    const quadQuality = resolveQuadQualityForSheetBlock(sh, entry.blockId);
    const hitKind = isTightSpecial ? "special" : bestTightSpt?.bld ? "spt" : "block";
    return {
      px: projPx,
      py: projPy,
      blockId: entry.blockId,
      ...resolveBlockIdentityFields(blk),
      sanbornQuad: entry.quad,
      sanbornPolygon,
      isCustomSanbornBlock: false,
      ...formatProvenanceFields(hitKind, quadQuality),
      u: entry.u,
      v: entry.v,
      building,
      special: building || isTightSpecial ? verifiedNearSp : null,
    };
  }

  function resolveUnmappedInsetSanbornHit({ sh, specialHit, sptHit, maxEdgeDistPx }) {
    const { nearSp, nearDistSq } = specialHit;
    const { bestTightSpt, bestTightSptDistSq } = sptHit;
    const maxInsetDistSq = Math.min(SPT_TIGHT_HIT_RADIUS_PX, maxEdgeDistPx) ** 2;
    const sptInsetPx =
      bestTightSpt && bestTightSptDistSq <= maxInsetDistSq
        ? extractFinitePoint2D(bestTightSpt.bld?.px)
        : null;
    const sptAllowedInInset = Boolean(sptInsetPx);
    const specialAllowedInInset = Boolean(nearSp && nearDistSq <= maxInsetDistSq);
    const preferDirectSpecialOverLot = shouldPreferSpecialOverSpt({
      isTightSpecial: specialAllowedInInset,
      isMultiWingSpecial: Boolean(nearSp && isSharedMultiWingSpecial(nearSp.id)),
      nearDistSq,
      isTightSpt: sptAllowedInInset,
      bestTightSptDistSq,
    });

    if (!preferDirectSpecialOverLot && sptAllowedInInset) {
      const hitBld = bestTightSpt.bld;
      const compatibleSpecial =
        specialAllowedInInset &&
        isCompatibleBlock(nearSp.blockId, hitBld.blockId) &&
        (typeof nearSp.bordenBlock !== "number" ||
          typeof hitBld.bordenBlock !== "number" ||
          nearSp.bordenBlock === hitBld.bordenBlock) &&
        (!hitBld.specialId ||
          canonicalSanbornSpecialSlug(hitBld.specialId) === canonicalSanbornSpecialSlug(nearSp.id))
          ? nearSp
          : null;
      const hitBlk = hitBld.blockId ? blockById.get(hitBld.blockId) || null : null;
      const hitIdentity = resolveBlockIdentityFields(hitBlk, hitBld.bordenBlock ?? null);
      const hitQuality = resolveQuadQualityForSheetBlock(sh, hitBld.blockId || "");
      return {
        px: sptInsetPx[0],
        py: sptInsetPx[1],
        blockId: hitBld.blockId || "",
        ...hitIdentity,
        ...formatProvenanceFields("spt", hitQuality),
        bordenBlock: hitBld.bordenBlock ?? hitIdentity.bordenBlock,
        u: 0.5,
        v: 0.5,
        building: hitBld,
        special: compatibleSpecial,
      };
    }

    if (specialAllowedInInset) {
      const bld = resolveBuildingTargetFromIndex(buildingIndex, {
        spotId: nearSp.spotId,
        specialId: nearSp.id,
      });
      const spPx = extractFinitePoint2D(bld?.px) || specialGeometryPanoramaPxById.get(nearSp.id) || null;
      if (spPx) {
        const hitBld =
          bld ||
          resolveScopedBuildingHit(
            spPx[0],
            spPx[1],
            nearSp.blockId,
            SPECIAL_FALLBACK_PAD_PX,
            UNBLOCKED_FALLBACK_PAD_PX
          );
        const spBlkId = hitBld?.blockId || nearSp.blockId || "";
        const spBlk = spBlkId ? blockById.get(spBlkId) || null : null;
        const spBorden = hitBld?.bordenBlock ?? nearSp.bordenBlock ?? spBlk?.bordenBlock ?? null;
        const spQuality = resolveQuadQualityForSheetBlock(sh, spBlkId);
        return {
          px: spPx[0],
          py: spPx[1],
          blockId: spBlkId,
          ...resolveBlockIdentityFields(spBlk, spBorden),
          ...formatProvenanceFields("special", spQuality),
          bordenBlock: spBorden,
          u: 0.5,
          v: 0.5,
          building: hitBld,
          special: nearSp,
        };
      }
    }
    return null;
  }

  function resolveSheetGutterSanbornHit(sh, sx, sy, effMaxEdgeDistPx) {
    const maxEdgeSq = effMaxEdgeDistPx ** 2;
    let closestEdgeBlk = null;
    let closestEdgeDistSq = maxEdgeSq;
    for (const entry of sh._blockEntries) {
      const dSq = minDistSqToPolygonEdges(sx, sy, entry.outlinePoly);
      if (dSq <= closestEdgeDistSq) {
        closestEdgeDistSq = dSq;
        closestEdgeBlk = entry;
      }
    }
    if (!closestEdgeBlk) return null;
    const uv = invertBilinearQuad(closestEdgeBlk.quad, sx, sy);
    const uClamped = uv ? clamp01(uv[0]) : 0.5;
    const vClamped = uv ? clamp01(uv[1]) : 0.5;
    const canonPanoQuad = canonicalPanoQuads.get(closestEdgeBlk.blockId);
    if (!canonPanoQuad) return null;
    const [px, py] = evalBilinearQuad(canonPanoQuad, uClamped, vClamped);
    const building = resolveScopedBuildingHit(
      px,
      py,
      closestEdgeBlk.blockId,
      GUTTER_HIT_PAD_PX,
      UNBLOCKED_FALLBACK_PAD_PX
    );
    const gutBlk = blockById.get(closestEdgeBlk.blockId) || null;
    const gutQuality = resolveQuadQualityForSheetBlock(sh, closestEdgeBlk.blockId);
    return {
      px,
      py,
      blockId: closestEdgeBlk.blockId,
      ...resolveBlockIdentityFields(gutBlk),
      sanbornQuad: closestEdgeBlk.quad,
      sanbornPolygon: closestEdgeBlk.polygon || null,
      isCustomSanbornBlock: false,
      ...formatProvenanceFields("block", gutQuality),
      u: uClamped,
      v: vClamped,
      building,
    };
  }

  /**
   * Reverse bilinear lookup from a Sanborn sheet coordinate `(sheetId, sx, sy)` back to
   * 1891 panorama `[px, py]` + nearest clickable drawn building.
   */
  function sanbornPointToPanoramaPx(sheetId, sx, sy, { maxEdgeDistPx = 240 } = {}) {
    const sh = sheetById.get(sheetId);
    if (!sh || !Number.isFinite(sx) || !Number.isFinite(sy)) return null;

    const effMaxEdgeDistPx = Math.max(
      0,
      Number.isFinite(Number(maxEdgeDistPx)) ? Number(maxEdgeDistPx) : 240
    );
    const bestEntry = findSheetBlockEntry(sh, sx, sy, effMaxEdgeDistPx);

    if (bestEntry) {
      if (bestEntry.overflow > 0 && bestEntry.quad) {
        // When a click falls in the 0.08 UV gutter outside a mapped block polygon, let a direct/tight
        // unmapped rail/bayou corridor `sPt` outside all block polygons win if closer than the block curb.
        const curbDistSq = minDistSqToPolygonEdges(sx, sy, bestEntry.outlinePoly || bestEntry.quad);
        const corrSpts = findNearestSheetSpts(sheetId, sx, sy, (cand) =>
          isCompatibleLotBlock(cand.bld.blockId, "")
        );
        if (
          corrSpts.bestTightSpt &&
          corrSpts.bestTightSptDistSq < curbDistSq &&
          !isPointStrictlyInsideAnyMappedQuad(sh, corrSpts.bestTightSpt.sx, corrSpts.bestTightSpt.sy) &&
          Array.isArray(corrSpts.bestTightSpt.bld?.px)
        ) {
          const hitBld = corrSpts.bestTightSpt.bld;
          return {
            px: Number(hitBld.px[0]),
            py: Number(hitBld.px[1]),
            blockId: "",
            ...resolveBlockIdentityFields(null, hitBld.bordenBlock ?? null),
            ...formatProvenanceFields("spt", null),
            u: 0.5,
            v: 0.5,
            building: hitBld,
            special: null,
          };
        }
      }
      const entryBlk = blockById.get(bestEntry.blockId) || null;
      const specialHit = findNearestSheetSpecial(
        sheetId,
        sx,
        sy,
        (sp) =>
          isCompatibleBlock(sp.blockId, bestEntry.blockId) &&
          (typeof sp.bordenBlock !== "number" ||
            typeof entryBlk?.bordenBlock !== "number" ||
            sp.bordenBlock === entryBlk.bordenBlock)
      );
      const isCustomEntry = Boolean(
        bestEntry.customBlock || getSheetCustomBlockMeta(sh, bestEntry.blockId)
      );
      const sptHit = findNearestSheetSpts(sheetId, sx, sy, (cand) =>
        isCustomEntry
          ? isCompatibleBlock(cand.bld.blockId, bestEntry.blockId)
          : isCompatibleLotBlock(cand.bld.blockId, bestEntry.blockId)
      );
      const inBlkHit = resolveInBlockSanbornHit({
        sh,
        entry: bestEntry,
        specialHit,
        sptHit,
      });
      if (inBlkHit) return inBlkHit;
    }

    const isUnmappedPoint = (blockIdCand, ptX, ptY) => {
      if (isPointStrictlyInsideAnyMappedQuad(sh, ptX, ptY)) return false;
      const mappedOutline = blockIdCand ? getSheetBlockOutline(sh, blockIdCand) : null;
      if (mappedOutline && pointInPolygon2D(ptX, ptY, mappedOutline)) return false;
      const mappedQ = getSheetBlockQuad(sh, blockIdCand);
      return !(
        mappedQ &&
        isPointClaimedByMappedQuad(mappedQ, ptX, ptY, UV_CURB_MARGIN, effMaxEdgeDistPx)
      );
    };
    const unmappedSpecialHit = findNearestSheetSpecial(sheetId, sx, sy, (sp) =>
      isUnmappedPoint(sp.blockId, sp.sx, sp.sy)
    );
    const unmappedSptHit = findNearestSheetSpts(sheetId, sx, sy, (cand) =>
      isUnmappedPoint(cand.bld?.blockId, cand.sx, cand.sy)
    );

    const insetHit = resolveUnmappedInsetSanbornHit({
      sh,
      specialHit: unmappedSpecialHit,
      sptHit: unmappedSptHit,
      maxEdgeDistPx: effMaxEdgeDistPx,
    });
    if (insetHit) return insetHit;

    return resolveSheetGutterSanbornHit(sh, sx, sy, effMaxEdgeDistPx);
  }

  function findBestSheetForPanoramaCenter(px, py, preferredYear = null) {
    return resolveSanbornContext({ px, py, preferredYear });
  }

  return {
    getDefaultYear: () => defaultYear,
    getYearPriority: () => yearPriority,
    getEditionYears: () => editionYears,
    getSheets: () => sheetsOut,
    getSheetById: (id) => sheetById.get(id) || null,
    getSheetByYearAndNumber: (year, sheetNum) =>
      sheetByYearAndNum.get(`${Number(year)}:${Number(sheetNum)}`) || null,
    getSheetsForYear: (yr) => sheetsOut.filter((s) => s.year === Number(yr)),
    getBlockQuadQuality: (sheetId, blockId) =>
      resolveQuadQualityForSheetBlock(sheetById.get(sheetId) || null, blockId),
    getEditions: () => rawEditions,
    getSpecials: () => rawSpecials,
    getSpecialById: (id) => specialById.get(id) || null,
    getSpecialBySpotId: (spotId) => specialBySpotId.get(spotId) || null,
    getSpecialPanoramaPx: (id) => specialPanoramaPxById.get(id) || null,
    resolveSanbornContext,
    resolveSanbornForBuilding,
    sanbornPointToPanoramaPx,
    findBestSheetForPanoramaCenter,
  };
}
