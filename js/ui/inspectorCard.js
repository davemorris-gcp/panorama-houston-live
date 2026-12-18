/**
 * Safe-DOM 3-Tier Building Dossier Drawer, Dual-Crop 1891 + Sanborn Comparison Header &
 * Unified Landmark Inspector (`DF-3`, `DF-8`, `SIMP-1`, `SIMP-3`, `IT-1`, `E2E-1`).
 *
 * Historical Provenance Tier & Corroboration Contract:
 * - `Tier 1` (`Verified <Era> Landmark`): Primary callouts printed on the historic panorama sheet
 *   (`A-Z` keys, `a-f` keys, `10` lower-border architectural vignettes, `31` `Church Directory`
 *   entries, indexed Oct 1890 Sanborn `SPECIALS`, and verified pre-era `Lost Houston` landmarks).
 * - `Tier 2` (`Archival Record Match`): Parcel-matched pre-era survivors in `core_buildings.geojson`
 *   and institutional/commercial `<= 1926` `city_directory` records.
 * - `Tier 3` (`<Era> Block & Typology`): Individual drawn cottages, dwellings, storefronts, and mills
 *   hydrated with both pre-1895 `1890 Nos.` (from Oct 1890 Sanborn Sheet 1 where available) and
 *   post-1895 `Approx. <100-block>` odd/even block-face ranges, surveyed `Block <N>` context, and
 *   drawn typology, paired directly with a zoomed IIIF Sanborn crop + `Compare Side-by-Side` button
 *   so users can visually verify or transcribe exact printed numbers and occupancy labels.
 *
 * Single-Solver Reuse & Zero `innerHTML` Contract:
 * - Imports `buildClampedIiifCropWithRing` from `../math/sanbornIndex.js` (`SIMP-1`).
 * - Routes all 6 inspector view-model builders through `resolveUnifiedSanbornBundle` (`DF-8`).
 * - Constructs all DOM nodes via `document.createElement` + `textContent` exclusively (zero `innerHTML`).
 */

import { CITY_DIR_MAX_YEAR, UNNAMED_STREET_FALLBACK } from "../math/schemaCatalogs.js";
import {
  formatBlockStreetsCardinal,
  formatDrawnBuildingDisplay,
  formatStreetDisplayLabel,
  getBlockDisplayLabel,
  getVignettePresentation,
  isSanbornOccupancyMatched,
  isValidSanbornPointTuple,
  resolveStreetNames,
} from "../math/buildingIndex.js";
import {
  cleanDirectorySnippet,
  isCommercialDirectoryListing,
} from "../math/directoryHygiene.js";
import { resolveEraSourceLink } from "../math/iiifTileSource.js";
import {
  buildClampedIiifCropWithRing,
  DEFAULT_SANBORN_YEAR_PRIORITY,
  getSanbornEditionLabel,
  normalizeSanbornYear,
  SANBORN_EDITION_YEARS,
} from "../math/sanbornIndex.js";
import { estimateMetersBetween, isBuildingStandingInEra } from "../math/spatialIndex.js";
import { createIiifLightbox } from "./iiifLightbox.js";
import {
  createResilientImageSlot,
  DEFAULT_LOUPE_RETRY_DELAYS_MS,
} from "./resilientImageSlot.js";

export const ATLAS_BASE_URL = "https://davemorris-gcp.github.io/houston-building-atlas/";
export const DEFAULT_IIIF_CROP_SIZE = Object.freeze([480, 312]);

export function buildAtlasRecordUrl({ id = "", hcad = "" } = {}) {
  if (id) return `${ATLAS_BASE_URL}#id=${encodeURIComponent(id)}&tab=history`;
  if (hcad) return `${ATLAS_BASE_URL}#hcad=${encodeURIComponent(hcad)}&tab=history`;
  return "";
}

export function getTierProvenanceMeta(tier, eraYear = 1891, { sanbornMatched = false } = {}) {
  if (tier === 1) return { label: `Verified ${eraYear} Landmark`, cssClass: "survivor" };
  if (tier === 2) return { label: "Archival Record Match", cssClass: "replaced_historic" };
  if (sanbornMatched) return { label: "Sanborn Lot Occupancy", cssClass: "replaced_historic" };
  return { label: `${eraYear} Block & Typology`, cssClass: "block" };
}

export function inferBordenBlockFromHcad(hcad) {
  if (typeof hcad !== "string" || !hcad.startsWith("001") || hcad.length < 6) return null;
  const parsed = Number(hcad.slice(3, 6));
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function extractCityDirExcerpt(coreContext, hcad, maxYear = CITY_DIR_MAX_YEAR) {
  const rawRec =
    hcad && coreContext?.city_directory?.by_hcad
      ? coreContext.city_directory.by_hcad[hcad] || null
      : null;
  const ey = Number(rawRec?.earliest_year);
  if (!rawRec || !Number.isFinite(ey) || ey <= 0 || ey > maxYear) return null;
  const validListings = Array.isArray(rawRec.listings)
    ? rawRec.listings
        .filter(
          (l) =>
            Array.isArray(l) &&
            Number.isFinite(Number(l[0])) &&
            Number(l[0]) > 0 &&
            Number(l[0]) <= maxYear &&
            typeof l[1] === "string" &&
            isCommercialDirectoryListing(l[1], l[2] || "")
        )
        .sort((a, b) => Number(a[0]) - Number(b[0]))
    : [];
  if (validListings.length === 0) return null;
  const firstListing = validListings[0];
  const displaySnippet = cleanDirectorySnippet(firstListing[1]);
  return {
    earliestYear: Number(firstListing[0]) || ey,
    snippet: `${firstListing[0]}: "${displaySnippet}"`,
    collectionUrl: coreContext?.city_directory?.collection_url || "",
  };
}

export function resolveSanbornLinksForBlock(legacySanbornIndex, bordenBlock) {
  if (!legacySanbornIndex) return [];
  const volMaps = legacySanbornIndex.volume_index_maps || {};
  const blockEntries =
    bordenBlock && legacySanbornIndex.blocks && legacySanbornIndex.blocks[String(bordenBlock)]
      ? legacySanbornIndex.blocks[String(bordenBlock)]
      : [];

  const byYear = new Map();
  for (const ent of blockEntries) {
    if (ent.loc_url?.startsWith("https://") && !byYear.has(String(ent.year))) {
      byYear.set(String(ent.year), {
        year: ent.year,
        editionLabel: String(ent.year),
        label: `Sanborn ${ent.year} (Blk ${bordenBlock})`,
        loc_url: ent.loc_url,
        thumb_url: ent.thumb_url,
        hires_url: ent.thumb_url,
        ringXPct: 50,
        ringYPct: 50,
        isBlockExact: true,
        quadQuality: "grid_template",
        isQuadCalibrated: true,
        isPinpointCrop: true,
      });
    }
  }

  for (const yr of SANBORN_EDITION_YEARS.map(String)) {
    if (!byYear.has(yr) && volMaps[yr]?.loc_url?.startsWith("https://")) {
      byYear.set(yr, {
        year: Number(yr),
        editionLabel: yr,
        label: bordenBlock ? `Sanborn ${yr} Key` : `Sanborn ${yr} Index`,
        loc_url: volMaps[yr].loc_url,
        thumb_url: volMaps[yr].thumb_url,
        hires_url: volMaps[yr].thumb_url,
        ringXPct: 50,
        ringYPct: 50,
        isBlockExact: false,
        quadQuality: null,
        isQuadCalibrated: false,
        isPinpointCrop: false,
      });
    }
  }

  return Array.from(byYear.values()).sort((a, b) => a.year - b.year);
}

/**
 * Unified Sanborn resolution adapter shared across ALL SIX inspector view-model builders
 * (`DF-8`, `SIMP-3`). Uses `sanbornIndex` (from `createSanbornIndex`) when present and falls back
 * gracefully to `coreContext?.sanborn_index` when omitted.
 */
function resolveSanbornPriority(sanbornIndex) {
  const prio = sanbornIndex?.getYearPriority?.();
  return Array.isArray(prio) && prio.length > 0 ? prio : DEFAULT_SANBORN_YEAR_PRIORITY;
}

function resolveDefaultSanbornYear(sanbornIndex) {
  return sanbornIndex?.getDefaultYear?.() || resolveSanbornPriority(sanbornIndex)[0];
}

function pickSanbornLinkByPriority(sanbornLinks, yearPriority) {
  if (!Array.isArray(sanbornLinks) || sanbornLinks.length === 0) return null;
  for (const yr of yearPriority) {
    const exactMatch = sanbornLinks.find((l) => Number(l.year) === yr && l.isBlockExact);
    if (exactMatch) return exactMatch;
  }
  const anyExact = sanbornLinks.find((l) => l.isBlockExact);
  if (anyExact) return anyExact;
  for (const yr of yearPriority) {
    const anyYr = sanbornLinks.find((l) => Number(l.year) === yr);
    if (anyYr) return anyYr;
  }
  return sanbornLinks[0] || null;
}

function resolveUnifiedSanbornBundle(
  sanbornIndex,
  coreContext,
  {
    bld = null,
    px = null,
    py = null,
    block = null,
    bordenBlock = null,
    spotId = null,
    specialId = null,
    preferredYear = null,
  } = {}
) {
  const yearPriority = resolveSanbornPriority(sanbornIndex);
  const defaultYear = resolveDefaultSanbornYear(sanbornIndex);
  const sanbornTarget = {
    bldId: bld?.id || null,
    spotId: spotId || bld?.spotId || null,
    specialId: specialId || bld?.specialId || null,
    blockId: block?.id || bld?.blockId || null,
    px: Number.isFinite(px) ? Number(px) : Array.isArray(bld?.px) ? Number(bld.px[0]) : null,
    py: Number.isFinite(py) ? Number(py) : Array.isArray(bld?.px) ? Number(bld.px[1]) : null,
  };
  if (sanbornIndex && typeof sanbornIndex.resolveSanbornContext === "function") {
    const ctx = sanbornIndex.resolveSanbornContext({
      bld,
      px,
      py,
      block,
      bordenBlock,
      spotId,
      specialId,
      preferredYear,
    });
    const blkText = getBlockDisplayLabel(ctx);
    const blkSuffix = blkText ? ` · ${blkText}` : "";
    return {
      sanbornTarget,
      sanbornLinks: ctx.years || [],
      sanbornCropUrl: ctx.cropUrl || "",
      sanbornHiresUrl: ctx.cropHiresUrl || ctx.cropUrl || "",
      sanbornRingXPct: Number.isFinite(ctx.ringXPct) ? ctx.ringXPct : 50,
      sanbornRingYPct: Number.isFinite(ctx.ringYPct) ? ctx.ringYPct : 50,
      sanbornSheetId: ctx.sheetId || "",
      sanbornSheetTitle: ctx.sheetTitle ? `${ctx.sheetTitle}${blkSuffix}` : "Sanborn Fire Insurance Sheet",
      sanbornLocUrl: ctx.locUrl || "",
      sanbornYear: ctx.year || defaultYear,
      sanbornIsBlockExact: Boolean(ctx.isBlockExact || ctx.isSpecialExact),
      sanbornQuadQuality: ctx.quadQuality ?? null,
      sanbornIsPinpointCrop:
        typeof ctx.isPinpointCrop === "boolean"
          ? ctx.isPinpointCrop
          : Boolean(ctx.isSpecialExact) ||
            (Boolean(ctx.isBlockExact) && (ctx.quadQuality ?? null) !== "estimated"),
      sanbornCornerHint: ctx.cornerHint || "",
    };
  }

  const fallbackLinks = resolveSanbornLinksForBlock(coreContext?.sanborn_index, bordenBlock);
  const bestFallback = pickSanbornLinkByPriority(fallbackLinks, yearPriority);

  return {
    sanbornTarget,
    sanbornLinks: fallbackLinks,
    sanbornCropUrl: bestFallback?.thumb_url || "",
    sanbornHiresUrl: bestFallback?.hires_url || bestFallback?.thumb_url || "",
    sanbornRingXPct: 50,
    sanbornRingYPct: 50,
    sanbornSheetId: "",
    sanbornSheetTitle: bestFallback?.label || "Sanborn Fire Insurance Index",
    sanbornLocUrl: bestFallback?.loc_url || "",
    sanbornYear: bestFallback?.year || defaultYear,
    sanbornIsBlockExact: Boolean(bestFallback?.isBlockExact),
    sanbornQuadQuality: bestFallback?.quadQuality ?? null,
    sanbornIsPinpointCrop: Boolean(bestFallback?.isPinpointCrop),
    sanbornCornerHint: "",
  };
}

function buildStreetViewUrl(lng, lat) {
  return `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${lat.toFixed(6)},${lng.toFixed(6)}`;
}

function buildModernLinkDescriptors({ hcad = "", atlasId = "", lng, lat }) {
  const links = [];
  if (atlasId) {
    links.push({ label: "Lost Houston Dossier", href: buildAtlasRecordUrl({ id: atlasId }) });
  }
  if (hcad) {
    links.push({ label: "Houston Building Atlas", href: buildAtlasRecordUrl({ hcad }) });
  }
  links.push({ label: "Street View", href: buildStreetViewUrl(lng, lat) });
  return links;
}

function buildArchivalHistLinks({
  sanbornBundle = null,
  atlasId = "",
  atlasLabel = "Archival Record in Atlas",
  extraLinks = [],
  eraManifest = null,
  eraYear = 1891,
}) {
  const links = [];
  if (sanbornBundle?.sanbornLocUrl) {
    links.push({
      kind: "sanborn_sheet",
      label: `LOC ${sanbornBundle.sanbornYear} Sanborn Sheet`,
      href: sanbornBundle.sanbornLocUrl,
    });
  }
  if (atlasId) {
    links.push({ label: atlasLabel, href: buildAtlasRecordUrl({ id: atlasId }) });
  }
  for (const ex of extraLinks) {
    if (ex?.href) links.push(ex);
  }
  const eraSourceLink = resolveEraSourceLink(eraManifest);
  if (eraSourceLink) {
    links.push({ label: eraSourceLink.label, href: eraSourceLink.href });
  }
  return links;
}

function computeLoupePair(iiifBaseUrl, imageSize, px, py, vignetteCrop, captionText, eraYear) {
  if (Array.isArray(vignetteCrop) && vignetteCrop.length === 4) {
    const [vx, vy, vw, vh] = vignetteCrop;
    const crop = buildClampedIiifCropWithRing(
      iiifBaseUrl,
      imageSize,
      vx + 0.5 * vw,
      vy + 0.5 * vh,
      vw,
      vh,
      480
    );
    return {
      thumbIiifUrl: crop.thumbUrl,
      hiresIiifUrl: crop.hiresUrl,
      loupeCropRect: crop.cropRect,
      loupeRingXPct: 50,
      loupeRingYPct: 50,
      useTargetRing: false,
      loupeCaption: captionText || `${eraYear} Panorama Detail`,
    };
  }
  const [cw, ch] = DEFAULT_IIIF_CROP_SIZE;
  const crop = buildClampedIiifCropWithRing(iiifBaseUrl, imageSize, px, py, cw, ch, 420);
  return {
    thumbIiifUrl: crop.thumbUrl,
    hiresIiifUrl: crop.hiresUrl,
    loupeCropRect: crop.cropRect,
    loupeRingXPct: crop.ringXPct,
    loupeRingYPct: crop.ringYPct,
    useTargetRing: true,
    loupeCaption: captionText || `${eraYear} Bird's-Eye Detail`,
  };
}

/**
 * Pure zero-DOM view-model builder for any drawn building (`Tier 1`, `Tier 2`, or `Tier 3`),
 * enabling exhaustive cross-module integration testing across committed JSON packs (`IT-1`).
 */
export function buildBuildingDossierViewModel(
  bld,
  {
    eraManifest,
    coreContext = null,
    spatialIndex = null,
    sanbornIndex = null,
    preferredSanbornYear = null,
  } = {}
) {
  const eraYear = eraManifest?.year || 1891;
  const imageSize = eraManifest?.imageSize || [12941, 8272];
  const iiifBaseUrl = eraManifest?.iiifBaseUrl || "";
  const tier = bld.tier === 1 || bld.tier === 2 ? bld.tier : 3;
  const sanbornMatched = isSanbornOccupancyMatched(bld);
  const tierMeta = getTierProvenanceMeta(tier, eraYear, { sanbornMatched });

  const hotspots = eraManifest?.hotspots || [];
  const linkedHotspot = bld.spotId ? hotspots.find((h) => h.id === bld.spotId) || null : null;

  const [lng, lat] = Array.isArray(bld.lngLat) ? bld.lngLat : [-95.36108, 29.76108];
  const nearBld = spatialIndex
    ? (bld.hcad && spatialIndex.findBuildingByHcad(bld.hcad)) ||
      spatialIndex.findBuildingAt(lng, lat, 52)
    : null;
  const nearLost = spatialIndex
    ? (bld.lostId && spatialIndex.findLostById(bld.lostId)) ||
      spatialIndex.findLostAt(lng, lat, bld.lostId ? 60 : 48)
    : null;
  const wardObj = spatialIndex ? spatialIndex.findWardAt(lng, lat) : null;
  const wardName = bld.ward || wardObj?.name || "Historic Houston";
  const wardBadge = wardName ? `${wardName} (1896 Charter)` : "";

  const hcad = bld.hcad || linkedHotspot?.hcad || nearBld?.hcad_num || "";
  const bordenBlock =
    bld.bordenBlock ||
    nearBld?.borden_block ||
    nearLost?.borden_block ||
    inferBordenBlockFromHcad(hcad);
  const atlasId = bld.lostId || linkedHotspot?.atlasId || nearLost?.id || "";
  const { title, addressLabel } = formatDrawnBuildingDisplay(bld, linkedHotspot, eraYear);

  const loupe = computeLoupePair(
    iiifBaseUrl,
    imageSize,
    bld.px[0],
    bld.px[1],
    linkedHotspot?.vignetteCrop || null,
    linkedHotspot?.vignetteCrop
      ? `${eraYear} Border Engraving`
      : `${eraYear} Bird's-Eye Detail`,
    eraYear
  );

  const sanbornBundle = resolveUnifiedSanbornBundle(sanbornIndex, coreContext, {
    bld,
    px: bld.px[0],
    py: bld.px[1],
    bordenBlock,
    spotId: bld.spotId || "",
    specialId: bld.specialId || "",
    preferredYear: preferredSanbornYear,
  });

  const hsStory = linkedHotspot?.story1891 || linkedHotspot?.story || "";
  let histBody = "";
  if (bld.curatedNature && linkedHotspot) {
    histBody = bld.nature ? `${bld.nature}. ${hsStory}` : hsStory;
  } else if (linkedHotspot) {
    histBody = hsStory;
  } else if (tier === 1 && nearLost) {
    histBody = `${nearLost.name} (${nearLost.lifespan_label || eraYear}). ${
      nearLost.historic_significance || `Verified ${eraYear} landmark documented in Lost Houston.`
    }`;
  } else if (tier === 1) {
    histBody = `${bld.title} (${bld.nature}). Corroborated on ${sanbornBundle.sanbornSheetTitle} at ${bld.addr}.`;
  } else if (tier === 2 && bld.status === "survivor") {
    histBody = `${bld.nature} at ${bld.addr}. Matched to a surviving pre-${eraYear + 1} parcel record that was already standing in ${eraYear}.`;
  } else if (tier === 2) {
    histBody = `${bld.title} at ${bld.addr} (${bld.nature}). Matched via historical Houston City Directory commercial/institutional records (\u2264${CITY_DIR_MAX_YEAR}).`;
  } else if (sanbornMatched) {
    const blkText = bordenBlock ? `Surveyed Block ${bordenBlock}` : wardName;
    let sourceSheetLabel = "the Sanborn Fire Insurance Map";
    if (isValidSanbornPointTuple(bld.sPt)) {
      const sptSheet = sanbornIndex?.getSheetByYearAndNumber?.(bld.sPt[0], bld.sPt[1]) || null;
      sourceSheetLabel = sptSheet?.title
        ? `${sptSheet.title} (${bld.sPt[0]})`
        : `${bld.sPt[0]} Sanborn Sheet ${bld.sPt[1]}`;
    } else if (sanbornBundle.sanbornIsBlockExact && sanbornBundle.sanbornSheetTitle) {
      sourceSheetLabel = sanbornBundle.sanbornSheetTitle;
    }
    histBody = `Corroborated on ${sourceSheetLabel} (${blkText}) as ${
      bld.nature || bld.title || "a labeled Sanborn structure"
    } (~${bld.storiesEst || 1} stor${(bld.storiesEst || 1) === 1 ? "y" : "ies"}).`;
  } else {
    const blkText = bordenBlock ? `Surveyed Block ${bordenBlock}` : wardName;
    histBody = `Drawn on the ${eraYear} lithograph as a ${bld.nature || "historic structure"} (~${
      bld.storiesEst || 1
    } stor${(bld.storiesEst || 1) === 1 ? "y" : "ies"}) in ${blkText}. Compare directly against ${
      sanbornBundle.sanbornSheetTitle
    } above to verify exact printed house numbers, story counts, and occupancy.`;
  }

  const matchedStandingBld =
    nearBld &&
    ((bld.hcad && nearBld.hcad_num === bld.hcad) || isBuildingStandingInEra(nearBld, eraYear))
      ? nearBld
      : null;

  let modBody = "";
  if (linkedHotspot) {
    modBody = linkedHotspot.storyNow;
  } else if (bld.status === "survivor" && matchedStandingBld) {
    modBody = `Still standing in 2026: ${
      matchedStandingBld.building_name
        ? `${matchedStandingBld.building_name} (${matchedStandingBld.address})`
        : matchedStandingBld.address
    }, built ${matchedStandingBld.year_built || `pre-${eraYear + 1}`}.`;
  } else if (bld.status === "survivor") {
    modBody = `Curated as still standing in 2026 at ${bld.addr || "this historic parcel"}.`;
  } else if (nearBld && Number(nearBld.year_built) > eraYear) {
    modBody = `${eraYear} structure vanished; lot now occupied by ${
      nearBld.building_name || nearBld.address
    } (built ${nearBld.year_built}, ${nearBld.use_category || "modern parcel"}).`;
  } else if (nearBld) {
    modBody = `Modern parcel at ${nearBld.address} (${nearBld.use_category || "urban block"}).`;
  } else {
    modBody = `${eraYear} structure no longer extant; site is open lot, parkland, or modern transportation right-of-way in 2026.`;
  }

  const cityDirExcerpt = extractCityDirExcerpt(coreContext, hcad);
  const showBayouExplainer = Boolean(linkedHotspot?.showBayouExplainer);
  const isUnlabeledTier3 = Boolean(tier === 3 && !bld.curatedTitle && !sanbornMatched);
  const corroborationCallout = isUnlabeledTier3
    ? `Unlabeled ${eraYear} Structure \u00b7 Verify exact house number & occupancy on the linked Sanborn sheet, or click Edit to transcribe.`
    : "";
  const sanbornDetails = Array.isArray(bld.sanbornDetails)
    ? bld.sanbornDetails.filter((item) => typeof item === "string" && item.trim().length > 0)
    : [];
  const sanbornDetailsText = sanbornDetails.length
    ? `Sanborn Interior Labels: ${sanbornDetails.join(", ")}`
    : "";

  const histLinks = buildArchivalHistLinks({ sanbornBundle, atlasId, eraManifest, eraYear });
  const modLinks = buildModernLinkDescriptors({ hcad, lng, lat });

  return {
    id: bld.id,
    tier,
    tierBadge: tierMeta.label,
    tierCssClass: tierMeta.cssClass,
    wardBadge,
    addressLabel,
    title,
    nature: bld.nature || "",
    histBody,
    modBody,
    histLinks,
    modLinks,
    isUnlabeledTier3,
    corroborationCallout,
    sanbornDetails,
    sanbornDetailsText,
    verifiedPlacesOnBlock: [],
    ...loupe,
    ...sanbornBundle,
    cityDirExcerpt,
    hcad,
    atlasId,
    bordenBlock,
    lngLat: [lng, lat],
    showBayouExplainer,
  };
}

export function buildHotspotInspectorViewModel(
  h,
  {
    eraManifest,
    coreContext = null,
    spatialIndex = null,
    sanbornIndex = null,
    preferredSanbornYear = null,
  } = {}
) {
  const eraYear = eraManifest?.year || 1891;
  const imageSize = eraManifest?.imageSize || [12941, 8272];
  const iiifBaseUrl = eraManifest?.iiifBaseUrl || "";
  const [lng, lat] = h.lngLat;
  const ward = spatialIndex ? spatialIndex.findWardAt(lng, lat) : null;
  const hsTitle = h.title1891 || h.title || "";
  const nearBld = spatialIndex ? spatialIndex.findBuildingAt(lng, lat, 95) : null;
  const bordenBlock = (nearBld && nearBld.borden_block) || inferBordenBlockFromHcad(h.hcad);
  const resolvedHcad = h.hcad || nearBld?.hcad_num || "";

  const sanbornBundle = resolveUnifiedSanbornBundle(sanbornIndex, coreContext, {
    px: h.px[0],
    py: h.px[1],
    bordenBlock,
    spotId: h.id,
    preferredYear: preferredSanbornYear,
  });

  const histLinks = buildArchivalHistLinks({
    sanbornBundle,
    atlasId: h.atlasId || "",
    eraManifest,
    eraYear,
  });

  const loupe = computeLoupePair(
    iiifBaseUrl,
    imageSize,
    h.px[0],
    h.px[1],
    h.vignetteCrop || null,
    h.vignetteCrop ? `${eraYear} Border Engraving` : `${eraYear} Bird's-Eye Detail`,
    eraYear
  );

  return {
    tierCssClass: h.status,
    tierBadge: h.statusLabel,
    wardBadge: ward ? `${ward.name} (1896 Charter)` : "",
    addressLabel: h.verbatimLegend ? `${h.verbatimLegend} \u00b7 ${h.address}` : h.address,
    title: hsTitle,
    histBody: h.story1891 || h.story || "",
    modBody: h.storyNow,
    histLinks,
    modLinks: buildModernLinkDescriptors({ hcad: h.hcad || "", lng, lat }),
    ...sanbornBundle,
    cityDirExcerpt: extractCityDirExcerpt(coreContext, resolvedHcad),
    showBayouExplainer: Boolean(h.showBayouExplainer),
    ...loupe,
  };
}

export function buildVignetteInspectorViewModel(
  vig,
  {
    eraManifest,
    coreContext = null,
    spatialIndex = null,
    sanbornIndex = null,
    preferredSanbornYear = null,
  } = {}
) {
  const eraYear = eraManifest?.year || 1891;
  const imageSize = eraManifest?.imageSize || [12941, 8272];
  const iiifBaseUrl = eraManifest?.iiifBaseUrl || "";
  const [lng, lat] = vig.lngLat;
  const ward = spatialIndex ? spatialIndex.findWardAt(lng, lat) : null;
  const nearBld = spatialIndex ? spatialIndex.findBuildingAt(lng, lat, 95) : null;
  const targetId = vig.targetSpotId || vig.spotId || "";
  const linkedSpot = targetId
    ? (eraManifest?.hotspots || []).find(
        (h) => h.id === targetId || (Array.isArray(h.aliases) && h.aliases.includes(targetId))
      ) || null
    : null;
  const sanbornBundle = resolveUnifiedSanbornBundle(sanbornIndex, coreContext, {
    px: linkedSpot?.px?.[0] ?? null,
    py: linkedSpot?.px?.[1] ?? null,
    bordenBlock: nearBld?.borden_block || null,
    spotId: linkedSpot?.id || targetId,
    preferredYear: preferredSanbornYear,
  });
  const histLinks = buildArchivalHistLinks({ sanbornBundle, eraManifest, eraYear });
  const loupe = computeLoupePair(
    iiifBaseUrl,
    imageSize,
    0,
    0,
    vig.cropRect,
    `Border Vignette #${vig.index}`,
    eraYear
  );

  const vigPres = getVignettePresentation(eraManifest);
  const vignetteModBody =
    vig.modernNote ||
    (vigPres.hasLowerBand || vigPres.isLowerEngraving
      ? "Compare the architectural engraving in the lower margin with this Downtown block."
      : `Compare this ${eraYear} border inset illustration with its Downtown site and Sanborn sheet.`);

  return {
    tierCssClass: "corridor",
    tierBadge: `${eraYear} ${vigPres.singularLabel} #${vig.index}`,
    wardBadge: ward ? `${ward.name} (1896 Charter)` : "",
    addressLabel: vig.caption1891 || vig.caption || "",
    title: vig.title,
    histBody: vig.summary,
    modBody: vignetteModBody,
    histLinks,
    modLinks: buildModernLinkDescriptors({ hcad: nearBld?.hcad_num || "", lng, lat }),
    ...sanbornBundle,
    cityDirExcerpt: extractCityDirExcerpt(coreContext, nearBld?.hcad_num || ""),
    showBayouExplainer: false,
    ...loupe,
  };
}

export function buildStreetInspectorViewModel(
  st,
  midLngLat,
  midPx,
  {
    eraManifest,
    coreContext = null,
    spatialIndex = null,
    sanbornIndex = null,
    preferredSanbornYear = null,
  } = {}
) {
  const eraYear = eraManifest?.year || 1891;
  const imageSize = eraManifest?.imageSize || [12941, 8272];
  const iiifBaseUrl = eraManifest?.iiifBaseUrl || "";
  const [lng, lat] = midLngLat;
  const ward = spatialIndex ? spatialIndex.findWardAt(lng, lat) : null;
  const sanbornBundle = resolveUnifiedSanbornBundle(sanbornIndex, coreContext, {
    px: midPx[0],
    py: midPx[1],
    preferredYear: preferredSanbornYear,
  });
  const { modern, isUnnamed } = resolveStreetNames(st);
  const primaryName = formatStreetDisplayLabel(st, { fallback: UNNAMED_STREET_FALLBACK });
  const fullTitle = formatStreetDisplayLabel(st, { mode: "paren", fallback: UNNAMED_STREET_FALLBACK });
  const modName = modern || primaryName;
  const districtLabel = String(st?.district || "historic").replace(/_/g, " ");
  const loupe = computeLoupePair(
    iiifBaseUrl,
    imageSize,
    midPx[0],
    midPx[1],
    null,
    `${eraYear} Street Alignment: ${primaryName}`,
    eraYear
  );

  return {
    tierCssClass: st.status === "surviving" ? "corridor" : "vanished",
    tierBadge:
      st.status === "vanished"
        ? `Vanished ${eraYear} Street`
        : st.status === "renamed"
          ? `Renamed ${eraYear} Street`
          : `Surviving ${eraYear} Street`,
    wardBadge: ward ? `${ward.name} (1896 Charter)` : "",
    addressLabel: `${districtLabel} \u00b7 Traced Street Alignment`,
    title: fullTitle,
    histBody:
      isUnnamed
        ? `Traced directly across the ${eraYear} lithograph as an unnamed local cross-street. Toggle Streets to inspect its exact centerline across surrounding blocks.`
        : `Traced directly across the ${eraYear} lithograph as "${primaryName}". Toggle Streets to inspect its exact centerline across surrounding blocks.`,
    modBody:
      st.status === "vanished"
        ? `No longer carries through-traffic in 2026 (${modName}).`
        : isUnnamed
          ? `Local ${eraYear} cross-street alignment in ${districtLabel}.`
          : `Known in 2026 as ${modName}.`,
    histLinks: buildArchivalHistLinks({ sanbornBundle, eraManifest, eraYear }),
    modLinks: buildModernLinkDescriptors({ lng, lat }),
    ...sanbornBundle,
    cityDirExcerpt: null,
    showBayouExplainer: false,
    ...loupe,
  };
}

export function buildCorridorInspectorViewModel(
  corr,
  midLngLat,
  midPx,
  {
    eraManifest,
    coreContext = null,
    spatialIndex = null,
    sanbornIndex = null,
    preferredSanbornYear = null,
  } = {}
) {
  const eraYear = eraManifest?.year || 1891;
  const imageSize = eraManifest?.imageSize || [12941, 8272];
  const iiifBaseUrl = eraManifest?.iiifBaseUrl || "";
  const [lng, lat] = midLngLat;
  const ward = spatialIndex ? spatialIndex.findWardAt(lng, lat) : null;
  const nearBld = spatialIndex ? spatialIndex.findBuildingAt(lng, lat, 135) : null;
  const sanbornBundle = resolveUnifiedSanbornBundle(sanbornIndex, coreContext, {
    px: midPx[0],
    py: midPx[1],
    bordenBlock: nearBld?.borden_block || null,
    preferredYear: preferredSanbornYear,
  });

  let tierCssClass = "corridor";
  let tierBadge = "Historic Corridor & Infrastructure";
  if (corr.category === "vanished" || corr.category === "renamed") {
    tierCssClass = "vanished";
    tierBadge =
      corr.category === "vanished" ? `Vanished ${eraYear} Corridor` : "Renamed Historic Road";
  } else if (corr.category.startsWith("waterway")) {
    tierBadge =
      corr.waterwayClass === "filled_1891_oxbow"
        ? `Filled ${eraYear} Oxbow ('Ghost Bayou')`
        : corr.waterwayClass === "excavated_modern_cutoff"
          ? "1940s-1950s Flood-Control Cutoff"
          : "Surviving 1836-2026 Waterway";
  }

  const loupe = computeLoupePair(
    iiifBaseUrl,
    imageSize,
    midPx[0],
    midPx[1],
    null,
    `${eraYear} Detail Along ${corr.name}`,
    eraYear
  );

  return {
    tierCssClass,
    tierBadge,
    wardBadge: ward ? `${ward.name} (1896 Charter)` : "",
    addressLabel: corr.sub || "",
    title: corr.name,
    histBody: corr.desc || "",
    modBody: nearBld
      ? `Passes ${nearBld.building_name || nearBld.address} (built ${nearBld.year_built || "modern"}, ${nearBld.ward_1896 || nearBld.neighborhood || "Inner Core"}).`
      : `Compare its ${eraYear} path with modern bridges, parks, and bayou channels.`,
    histLinks: buildArchivalHistLinks({ sanbornBundle, eraManifest, eraYear }),
    modLinks: buildModernLinkDescriptors({ hcad: nearBld?.hcad_num || "", lng, lat }),
    ...sanbornBundle,
    cityDirExcerpt: extractCityDirExcerpt(coreContext, nearBld?.hcad_num || ""),
    showBayouExplainer: corr.category.startsWith("waterway"),
    ...loupe,
  };
}

function formatModernParcelNote(
  nearBld,
  { distanceMeters = null, prefixWhenNoDist = "" } = {}
) {
  const titlePart = nearBld.building_name
    ? `${nearBld.building_name} (${nearBld.address})`
    : nearBld.address;
  const meta = [];
  if (nearBld.year_built) meta.push(`Built ${nearBld.year_built}`);
  if (nearBld.stories) meta.push(`${nearBld.stories} stories`);
  if (nearBld.use_category) meta.push(nearBld.use_category);
  if (distanceMeters !== null || prefixWhenNoDist) {
    const prefix =
      distanceMeters !== null ? `Nearest 2026 parcel (~${distanceMeters} m): ` : prefixWhenNoDist;
    return `${prefix}${titlePart}${meta.length ? ` (${meta.join(" \u00b7 ")})` : ""}.`;
  }
  return `${titlePart}${meta.length ? `. ${meta.join(" \u00b7 ")}` : ""}.`;
}

function buildEntityOverrideSpotCopy({
  eraYear,
  lng,
  lat,
  blkLabel,
  wardName,
  sanbornSpecialOverride,
  churchOverride,
  lostOverride,
  buildingOverride,
  nearBld,
  nearLost,
  sanbornIndex,
}) {
  const bldSurvived = nearBld && isBuildingStandingInEra(nearBld, eraYear);
  const lostStood = nearLost && isBuildingStandingInEra(nearLost, eraYear);
  let tierCssClass = "block";
  let tierBadge = blkLabel ? `${eraYear} ${blkLabel}` : `${eraYear} Block & Spot Inspector`;

  if (sanbornSpecialOverride) {
    const spYear = Number(sanbornSpecialOverride.year) || eraYear;
    const spEditionTag = getSanbornEditionLabel(sanbornIndex?.getEditions?.(), spYear);
    tierCssClass = "survivor";
    tierBadge = `${spEditionTag} Sanborn Special (Sheet ${sanbornSpecialOverride.sheet})`;
  } else if (churchOverride) {
    tierCssClass = "replaced_historic";
    tierBadge = `${eraYear} ${churchOverride.denomination} Directory`;
  } else if (lostOverride && nearLost) {
    tierCssClass = lostStood ? "vanished" : "replaced_historic";
    tierBadge = lostStood
      ? `Stood in ${eraYear} (${nearLost.lifespan_label})`
      : `Lost Houston (${nearLost.lifespan_label || "Demolished"})`;
  } else if (buildingOverride && nearBld) {
    tierCssClass = bldSurvived ? "survivor" : "block";
    tierBadge = bldSurvived
      ? `${eraYear} Survivor (Built ${nearBld.year_built})`
      : `Post-${eraYear} Parcel${nearBld.year_built ? ` (Built ${nearBld.year_built})` : ""}`;
  }

  const churchLoc = churchOverride?.location1891 || churchOverride?.location || "";
  const addressLabel =
    sanbornSpecialOverride?.addr1890 ||
    churchLoc ||
    (lostOverride && nearLost?.address) ||
    (buildingOverride && nearBld?.address) ||
    (blkLabel ? `${eraYear} ${blkLabel}${wardName ? ` (${wardName})` : ""}` : null) ||
    `${lat.toFixed(5)}, ${lng.toFixed(5)}`;

  const title =
    sanbornSpecialOverride?.title ||
    churchOverride?.name ||
    (buildingOverride && (nearBld?.building_name || nearBld?.address)) ||
    (lostOverride && nearLost?.name) ||
    (blkLabel ? `${blkLabel}${wardName ? ` (${wardName})` : ""}` : "Historic Houston Site");

  let histBody;
  if (sanbornSpecialOverride) {
    const spYear = Number(sanbornSpecialOverride.year) || eraYear;
    const spFullEdition = getSanbornEditionLabel(sanbornIndex?.getEditions?.(), spYear, {
      longForm: true,
    });
    histBody = `Indexed in the ${spFullEdition} Sanborn Fire Insurance Atlas (${sanbornSpecialOverride.category}, Sheet ${sanbornSpecialOverride.sheet}) at ${sanbornSpecialOverride.addr1890}.`;
  } else if (churchOverride) {
    histBody = `Recorded in the ${eraYear} Church Directory under ${churchOverride.denomination}: "${churchOverride.name}, ${churchLoc}" (${churchOverride.ward || wardName || "Houston"}).`;
  } else if (lostOverride && nearLost) {
    histBody = `${nearLost.name} (${nearLost.lifespan_label}). ${nearLost.historic_significance || "Documented in Lost Houston."}`;
  } else if (buildingOverride && bldSurvived) {
    histBody = `Constructed in ${nearBld.year_built}, standing when this ${eraYear} Houston panorama was drawn.`;
  } else {
    histBody = `Parcel in ${wardName ? `Houston's ${wardName}` : "Houston's historic street grid"}. Compare directly against the linked Sanborn sheet above.`;
  }

  const modBody = nearBld
    ? formatModernParcelNote(nearBld)
    : "Public right-of-way, bayou parkland, or urban corridor in 2026.";

  return { tierCssClass, tierBadge, addressLabel, title, histBody, modBody };
}

function buildUnlabeledBlockSpotCopy({
  eraYear,
  lng,
  lat,
  block,
  blkLabel,
  wardName,
  boundingStreets,
  blockPlaces,
  nearBld,
  nearLost,
}) {
  // Unlabeled-spot inspection (`DF-7`): derive header strictly from verified block identity & 4 bounding streets
  const tierCssClass = "block";
  const tierBadge = blkLabel ? `${eraYear} ${blkLabel}` : `${eraYear} Block & Spot Inspector`;
  const title = blkLabel
    ? wardName && !blkLabel.toLowerCase().includes(wardName.toLowerCase())
      ? `${blkLabel} (${wardName})`
      : blkLabel
    : wardName
      ? `Historic ${wardName} Corridor`
      : "Historic Houston Block";
  const addressLabel =
    boundingStreets ||
    (blkLabel ? `${eraYear} ${blkLabel}` : `${lat.toFixed(5)}, ${lng.toFixed(5)}`);

  let histBody;
  if (block) {
    const placePrompt =
      blockPlaces.length > 0
        ? `Select any of the ${blockPlaces.length} verified place${blockPlaces.length === 1 ? "" : "s"} on this block below, or compare this exact spot on the linked Sanborn sheet.`
        : "No transcribed structures are cataloged at this exact spot yet. Compare directly against the linked Sanborn sheet above, or open Transcribe -> + Pin Circle to transcribe it.";
    histBody = `${blkLabel || "Surveyed block"}${wardName ? ` in Houston's ${wardName}` : ""}${boundingStreets ? ` (${boundingStreets})` : ""}. ${placePrompt}`;
  } else {
    histBody = `Unlabeled bayou, rail, or outer-ward corridor spot${wardName ? ` in Houston's ${wardName}` : ""}. Compare directly against the linked Sanborn sheet above.`;
  }

  let modBody = "Public right-of-way, bayou parkland, or urban corridor in 2026.";
  if (nearBld) {
    const distM = estimateMetersBetween(lng, lat, Number(nearBld.lng), Number(nearBld.lat));
    modBody = formatModernParcelNote(nearBld, {
      distanceMeters: distM,
      prefixWhenNoDist: "Modern site context: ",
    });
  } else if (nearLost) {
    const distM = estimateMetersBetween(lng, lat, Number(nearLost.lng), Number(nearLost.lat));
    const distPrefix = distM !== null ? `Nearby historical site (~${distM} m): ` : "Nearby historical site: ";
    modBody = `${distPrefix}${nearLost.name} (${nearLost.lifespan_label || "Lost Houston"}).`;
  }

  return { tierCssClass, tierBadge, addressLabel, title, histBody, modBody };
}

export function buildArbitrarySpotInspectorViewModel(
  {
    lng,
    lat,
    px,
    py,
    block = null,
    verifiedPlacesOnBlock = [],
    churchOverride = null,
    lostOverride = null,
    buildingOverride = null,
    sanbornSpecialOverride = null,
  },
  {
    eraManifest,
    coreContext = null,
    spatialIndex = null,
    sanbornIndex = null,
    preferredSanbornYear = null,
  } = {}
) {
  const eraYear = eraManifest?.year || 1891;
  const imageSize = eraManifest?.imageSize || [12941, 8272];
  const iiifBaseUrl = eraManifest?.iiifBaseUrl || "";
  const hasEntityOverride = Boolean(
    sanbornSpecialOverride || churchOverride || lostOverride || buildingOverride
  );
  const nearBld =
    buildingOverride ||
    (!lostOverride && spatialIndex ? spatialIndex.findBuildingAt(lng, lat, 110) : null);
  const nearLost =
    lostOverride ||
    (!buildingOverride && spatialIndex ? spatialIndex.findLostAt(lng, lat, 105) : null);
  const ward = spatialIndex ? spatialIndex.findWardAt(lng, lat) : null;
  const wardName = block?.ward || ward?.name || "";
  const blkLabel = getBlockDisplayLabel(block);
  const boundingStreets = formatBlockStreetsCardinal(block);
  const blockPlaces = Array.isArray(verifiedPlacesOnBlock)
    ? verifiedPlacesOnBlock
        .filter((b) => b && typeof b === "object" && b.id)
        .map((b) => ({
          id: b.id,
          tier: b.tier || 3,
          title: b.title || b.addr || b.id,
          bld: b,
        }))
    : [];

  const { tierCssClass, tierBadge, addressLabel, title, histBody, modBody } = hasEntityOverride
    ? buildEntityOverrideSpotCopy({
        eraYear,
        lng,
        lat,
        blkLabel,
        wardName,
        sanbornSpecialOverride,
        churchOverride,
        lostOverride,
        buildingOverride,
        nearBld,
        nearLost,
        sanbornIndex,
      })
    : buildUnlabeledBlockSpotCopy({
        eraYear,
        lng,
        lat,
        block,
        blkLabel,
        wardName,
        boundingStreets,
        blockPlaces,
        nearBld,
        nearLost,
      });

  const resolvedHcad = hasEntityOverride ? nearBld?.hcad_num || nearLost?.hcad_num || "" : "";
  const resolvedBlock =
    sanbornSpecialOverride?.bordenBlock ||
    block?.bordenBlock ||
    (hasEntityOverride ? nearBld?.borden_block || nearLost?.borden_block : null);

  const sanbornBundle = resolveUnifiedSanbornBundle(sanbornIndex, coreContext, {
    px,
    py,
    block,
    bordenBlock: resolvedBlock,
    specialId: sanbornSpecialOverride?.id || "",
    preferredYear: preferredSanbornYear,
  });

  const histLinks = buildArchivalHistLinks({
    sanbornBundle,
    atlasId: hasEntityOverride ? nearLost?.id || "" : "",
    atlasLabel: "Lost Houston Record",
    extraLinks:
      hasEntityOverride && nearLost?.sanborn_loc_url
        ? [{ label: "Sanborn Plate", href: nearLost.sanborn_loc_url }]
        : [],
    eraManifest,
    eraYear,
  });

  const loupe = computeLoupePair(
    iiifBaseUrl,
    imageSize,
    px,
    py,
    null,
    `${eraYear} Bird's-Eye Detail`,
    eraYear
  );

  return {
    tierCssClass,
    tierBadge,
    wardBadge: wardName ? `${wardName} (1896 Charter)` : "",
    addressLabel,
    title,
    histBody,
    modBody,
    histLinks,
    modLinks: buildModernLinkDescriptors({ hcad: resolvedHcad, lng, lat }),
    blockBoundingStreets: boundingStreets,
    verifiedPlacesOnBlock: blockPlaces,
    sanbornDetails: [],
    sanbornDetailsText: "",
    ...sanbornBundle,
    cityDirExcerpt: hasEntityOverride ? extractCityDirExcerpt(coreContext, resolvedHcad) : null,
    showBayouExplainer: false,
    ...loupe,
  };
}

export function createInspectorCard({
  cardEl,
  eraManifest,
  coreContext,
  bayouExplainer,
  spatialIndex,
  sanbornIndex = null,
  getSanbornIndex = null,
  onClose = null,
  onLayoutStateChanged = null,
  getLocalPanoramaCrop = null,
  onEditBuilding = null,
  onSelectBuilding = null,
  onCompareSanborn = null,
  onSelectSanbornYear = null,
  resolveImageUrl = null,
  panoramaCropProvider = null,
  hiresTimeoutMs = 7000,
  loupeRetryDelaysMs = DEFAULT_LOUPE_RETRY_DELAYS_MS,
  timerApi = globalThis,
  win = globalThis.window,
}) {
  const doc = cardEl?.ownerDocument || globalThis.document;
  const byId = (id) => doc?.getElementById?.(id) || null;
  const isMobileSheetViewport = () => Boolean(win?.matchMedia?.("(max-width: 820px)")?.matches);
  const eraYear = eraManifest.year || 1891;
  const imageSize = eraManifest.imageSize;
  let preferredSanbornYear = null;
  const resolveSbIdx = () =>
    typeof getSanbornIndex === "function" ? getSanbornIndex() : sanbornIndex;

  function getVmDeps() {
    return {
      eraManifest,
      coreContext,
      spatialIndex,
      sanbornIndex: resolveSbIdx(),
      preferredSanbornYear,
    };
  }

  function createEl(tag, className = "", text = "") {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function createSafeLink(label, href, className = "ext-link") {
    const a = doc.createElement("a");
    a.className = className;
    a.textContent = `${label} \u2197`;
    if (typeof href === "string" && href.startsWith("https://")) {
      a.href = href;
    } else {
      a.href = "#";
    }
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    return a;
  }

  const pillEl = byId("ctx-pill");
  const wardPillEl = byId("ctx-ward-pill");
  const addrEl = byId("ctx-address");
  const titleEl = byId("ctx-title");
  const cornerHintEl = byId("ctx-corner-hint");
  const unlabeledCalloutEl = byId("ctx-unlabeled-callout");
  const sanbornDetailsEl = byId("ctx-sanborn-details");
  const blockPlacesEl = byId("ctx-block-places");
  const histBodyEl = byId("ctx-hist-body");
  const modBodyEl = byId("ctx-mod-body");
  const histLinksEl = byId("ctx-hist-links");
  const modLinksEl = byId("ctx-mod-links");
  const extraDrawerEl = byId("ctx-archival-strip");
  const bayouBoxEl = byId("ctx-bayou-explainer");

  const loupeImgEl = byId("loupe-img");
  const loupeTargetRingEl = byId("loupe-target-ring");
  const loupeCaptionEl = byId("loupe-caption");
  const loupeTriggerBtn = byId("loupe-trigger-btn");
  const loupeStatusEl = byId("loupe-status-overlay");

  const sanbornLoupeWrapEl = byId("sanborn-loupe-wrap");
  const sanbornLoupeTriggerBtn = byId("sanborn-loupe-trigger-btn");
  const sanbornLoupeImgEl = byId("sanborn-loupe-img");
  const sanbornLoupeRingEl = byId("sanborn-loupe-ring");
  const sanbornLoupeCaptionEl = byId("sanborn-loupe-caption");
  const sanbornLoupeStatusEl = byId("sanborn-loupe-status-overlay");
  const sanbornYearPillsEl = byId("ctx-sanborn-year-pills");
  const btnCtxCompareSanborn = byId("btn-ctx-compare-sanborn");
  const btnCtxLocSheet = byId("btn-ctx-loc-sheet");

  const sheetHandleBtn = byId("btn-ctx-sheet-handle");
  const headerEl = cardEl?.querySelector?.(".context-header") || null;
  const collapseCardBtn = byId("btn-collapse-ctx");
  const editBldBtn = byId("btn-edit-building-ctx");
  const closeCardBtn = byId("btn-close-ctx");

  let currentBuilding = null;
  let currentVm = null;
  let lastRenderAction = null;
  let isOpenState = false;
  let isCollapsed = false;
  let touchStartY = null;

  const panoLoupeSlot = createResilientImageSlot({
    imgEl: loupeImgEl,
    triggerBtn: loupeTriggerBtn,
    statusEl: loupeStatusEl,
    retryDelaysMs: loupeRetryDelaysMs,
    timerApi,
    resolveUrl: resolveImageUrl,
  });
  const sanbornLoupeSlot = createResilientImageSlot({
    imgEl: sanbornLoupeImgEl,
    triggerBtn: sanbornLoupeTriggerBtn,
    statusEl: sanbornLoupeStatusEl,
    retryDelaysMs: loupeRetryDelaysMs,
    timerApi,
    resolveUrl: resolveImageUrl,
  });

  function syncCollapseUi() {
    cardEl?.classList?.toggle?.("collapsed", isCollapsed);
    if (collapseCardBtn) {
      collapseCardBtn.textContent = isCollapsed ? "Details" : "Hide";
      collapseCardBtn.setAttribute?.("aria-expanded", String(!isCollapsed));
      collapseCardBtn.title = isCollapsed
        ? "Expand full building dossier and crops"
        : "Collapse dossier into a compact bar so maps take full width";
    }
    if (sheetHandleBtn) {
      sheetHandleBtn.setAttribute?.("aria-expanded", String(!isCollapsed));
    }
    if (editBldBtn) {
      const hideInMobilePeek = isCollapsed && isMobileSheetViewport();
      editBldBtn.style.display = currentBuilding && !hideInMobilePeek ? "inline-flex" : "none";
    }
  }

  function setCollapsed(nextCollapsed, { notify = true } = {}) {
    const next = Boolean(nextCollapsed);
    if (isCollapsed === next) return;
    isCollapsed = next;
    syncCollapseUi();
    if (notify && isOpenState) {
      onLayoutStateChanged?.({ open: true, collapsed: isCollapsed });
    }
  }

  const onCollapseClick = () => setCollapsed(!isCollapsed);
  collapseCardBtn?.addEventListener("click", onCollapseClick);
  sheetHandleBtn?.addEventListener("click", onCollapseClick);

  const onSheetTouchStart = (ev) => {
    if (!isMobileSheetViewport()) return;
    const t = ev.touches?.[0];
    touchStartY = t && Number.isFinite(t.clientY) ? t.clientY : null;
  };
  const onSheetTouchEnd = (ev) => {
    if (!isMobileSheetViewport() || !Number.isFinite(touchStartY)) {
      touchStartY = null;
      return;
    }
    const t = ev.changedTouches?.[0];
    const endY = t && Number.isFinite(t.clientY) ? t.clientY : null;
    const startY = touchStartY;
    touchStartY = null;
    if (!Number.isFinite(endY)) return;
    const dy = endY - startY;
    if (dy < -28 && isCollapsed) {
      setCollapsed(false);
    } else if (dy > 64 && isCollapsed) {
      close();
    } else if (dy > 28 && !isCollapsed) {
      setCollapsed(true);
    }
  };
  sheetHandleBtn?.addEventListener("touchstart", onSheetTouchStart, { passive: true });
  sheetHandleBtn?.addEventListener("touchend", onSheetTouchEnd, { passive: true });
  headerEl?.addEventListener("touchstart", onSheetTouchStart, { passive: true });
  headerEl?.addEventListener("touchend", onSheetTouchEnd, { passive: true });

  const onEditClick = () => {
    if (currentBuilding && typeof onEditBuilding === "function") {
      onEditBuilding(currentBuilding);
    }
  };
  editBldBtn?.addEventListener("click", onEditClick);

  const onCompareSanbornClick = () => {
    if (typeof onCompareSanborn === "function") {
      onCompareSanborn({
        building: currentBuilding,
        year: preferredSanbornYear,
        vm: currentVm,
      });
    }
  };
  btnCtxCompareSanborn?.addEventListener("click", onCompareSanbornClick);

  const lightbox = createIiifLightbox({
    doc,
    timerApi,
    hiresTimeoutMs,
    onCompareSanborn: typeof onCompareSanborn === "function" ? onCompareSanbornClick : null,
    resolveUrl: resolveImageUrl,
  });

  const eraId = typeof eraManifest?.id === "string" ? eraManifest.id.trim() : String(eraYear);
  const eraSourceLink = resolveEraSourceLink(eraManifest);

  function buildPanoramaImageSource(vm, { hires = false } = {}) {
    if (!vm) return "";
    const directUrl = hires
      ? vm.hiresIiifUrl || vm.thumbIiifUrl || ""
      : vm.thumbIiifUrl || vm.hiresIiifUrl || "";
    if (directUrl) return directUrl;
    if (
      panoramaCropProvider &&
      typeof panoramaCropProvider.resolvePanoramaCrop === "function" &&
      Array.isArray(vm.loupeCropRect) &&
      vm.loupeCropRect.length >= 4
    ) {
      const rect = vm.loupeCropRect.slice(0, 4);
      const maxOutDim = hires ? 1280 : 420;
      const cacheKey = `pano:${eraId}:${rect.join(",")}:${maxOutDim}`;
      return {
        cacheKey,
        load: () =>
          panoramaCropProvider.resolvePanoramaCrop({
            eraId,
            cropRect: rect,
            maxOutDim,
          }),
      };
    }
    return "";
  }

  const onLoupeClick = () => {
    if (!currentVm) return;
    if (panoLoupeSlot.isInErrorWithoutFallback()) {
      panoLoupeSlot.retryNow();
      return;
    }
    const localPreviewUrl = panoLoupeSlot.getLocalFallbackDataUrl();
    const thumbSource = localPreviewUrl || buildPanoramaImageSource(currentVm, { hires: false });
    const hiresSource = buildPanoramaImageSource(currentVm, { hires: true }) || thumbSource;
    lightbox.open({
      thumbUrl: thumbSource,
      hiresUrl: hiresSource,
      caption: currentVm.loupeCaption || `${eraYear} Panorama Detail`,
      ringXPct: Number.isFinite(currentVm.loupeRingXPct) ? currentVm.loupeRingXPct : 50,
      ringYPct: Number.isFinite(currentVm.loupeRingYPct) ? currentVm.loupeRingYPct : 50,
      showRing: Boolean(currentVm.useTargetRing),
      isSanborn: false,
      locUrl: eraSourceLink?.href || "",
      sourceLabel: eraSourceLink?.label || "",
    });
  };
  function isApproxSanbornCrop(quadQuality, isPinpointCrop) {
    return quadQuality === "estimated" && isPinpointCrop === false;
  }

  function formatSanbornCaption(baseCaption, isApprox) {
    return isApprox ? `${baseCaption} · Approx. area` : baseCaption;
  }

  const onSanbornLoupeClick = () => {
    if (!currentVm) return;
    if (sanbornLoupeSlot.isInErrorWithoutFallback()) {
      sanbornLoupeSlot.retryNow();
      return;
    }
    const sUrl = currentVm.sanbornCropUrl || currentVm.sanbornHiresUrl || "";
    const lUrl = currentVm.sanbornLocUrl;
    const isApproxCrop = isApproxSanbornCrop(
      currentVm.sanbornQuadQuality,
      currentVm.sanbornIsPinpointCrop
    );
    const baseCap = currentVm.sanbornSheetTitle || "Sanborn Fire Insurance Sheet";
    lightbox.open({
      thumbUrl: sUrl,
      hiresUrl: currentVm.sanbornHiresUrl || sUrl,
      caption: formatSanbornCaption(baseCap, isApproxCrop),
      ringXPct: Number.isFinite(currentVm.sanbornRingXPct) ? currentVm.sanbornRingXPct : 50,
      ringYPct: Number.isFinite(currentVm.sanbornRingYPct) ? currentVm.sanbornRingYPct : 50,
      showRing: Boolean(
        currentVm.sanbornCropUrl &&
          currentVm.sanbornIsBlockExact &&
          currentVm.sanbornIsPinpointCrop !== false
      ),
      isSanborn: true,
      locUrl: typeof lUrl === "string" && lUrl.startsWith("https://") ? lUrl : "",
    });
  };
  loupeTriggerBtn?.addEventListener("click", onLoupeClick);
  sanbornLoupeTriggerBtn?.addEventListener("click", onSanbornLoupeClick);

  function open() {
    const wasOpen = isOpenState;
    isOpenState = true;
    if (!wasOpen && isMobileSheetViewport()) {
      isCollapsed = true;
    }
    cardEl?.classList.add("open");
    syncCollapseUi();
    if (!wasOpen) {
      onLayoutStateChanged?.({ open: true, collapsed: isCollapsed });
    }
  }

  function close({ silent = false } = {}) {
    if (lightbox.isOpen()) {
      lightbox.close();
    }
    panoLoupeSlot.cancel();
    sanbornLoupeSlot.cancel();
    const wasOpen = isOpenState;
    isOpenState = false;
    currentBuilding = null;
    currentVm = null;
    lastRenderAction = null;
    isCollapsed = false;
    cardEl?.classList.remove("open");
    syncCollapseUi();
    if (wasOpen && !silent && typeof onClose === "function") {
      onClose();
    }
    if (wasOpen) {
      onLayoutStateChanged?.({ open: false, collapsed: false });
    }
  }

  const onCloseBtnClick = () => close();
  closeCardBtn?.addEventListener("click", onCloseBtnClick);

  function renderLinkList(container, links = []) {
    if (!container) return;
    container.replaceChildren();
    for (const item of links) {
      if (item?.label && item?.href) {
        container.appendChild(createSafeLink(item.label, item.href));
      }
    }
  }

  function renderWardBadgeFromText(wardText) {
    if (!wardPillEl) return;
    if (wardText) {
      wardPillEl.style.display = "inline-flex";
      wardPillEl.textContent = wardText;
    } else {
      wardPillEl.style.display = "none";
      wardPillEl.textContent = "";
    }
  }

  function applySanbornPreviewState({
    cropUrl,
    hiresUrl,
    ringXPct = 50,
    ringYPct = 50,
    caption,
    locUrl,
    year,
    isBlockExact = true,
    quadQuality = null,
    isPinpointCrop = true,
  }) {
    const resolvedYear = Number(year) || resolveDefaultSanbornYear(resolveSbIdx());
    const isApproxCrop = isApproxSanbornCrop(quadQuality, isPinpointCrop);
    if (sanbornLoupeWrapEl) {
      sanbornLoupeWrapEl.style.display = cropUrl ? "flex" : "none";
    }
    if (sanbornLoupeImgEl) {
      sanbornLoupeSlot.load(cropUrl || "");
    }
    if (sanbornLoupeRingEl) {
      sanbornLoupeRingEl.style.display =
        cropUrl && isBlockExact && isPinpointCrop !== false ? "block" : "none";
      sanbornLoupeRingEl.style.left = `${ringXPct}%`;
      sanbornLoupeRingEl.style.top = `${ringYPct}%`;
    }
    if (sanbornLoupeCaptionEl) {
      const baseCap = caption || "Sanborn Sheet Crop";
      const cap = formatSanbornCaption(baseCap, isApproxCrop);
      sanbornLoupeCaptionEl.textContent = cap;
      sanbornLoupeCaptionEl.title = cap;
    }
    if (btnCtxLocSheet) {
      if (typeof locUrl === "string" && locUrl.startsWith("https://")) {
        btnCtxLocSheet.href = locUrl;
        btnCtxLocSheet.style.display = "inline-flex";
      } else {
        btnCtxLocSheet.style.display = "none";
      }
    }

    if (sanbornYearPillsEl) {
      sanbornYearPillsEl.querySelectorAll(".sanborn-year-pill").forEach((btn) => {
        const btnYr = Number(btn.dataset.year);
        const isPinned = preferredSanbornYear !== null && btnYr === preferredSanbornYear;
        btn.classList.toggle("active", btnYr === resolvedYear);
        btn.classList.toggle("pinned", isPinned);
        const baseTitle = btn.dataset.baseTitle || `Sanborn ${btnYr}`;
        btn.title = isPinned ? `${baseTitle} (Pinned; click again for Auto)` : baseTitle;
      });
    }
  }

  function applySanbornLinkEntry(entry) {
    if (!entry) return;
    const entryQuadQuality = entry.quadQuality ?? null;
    const entryIsPinpoint =
      typeof entry.isPinpointCrop === "boolean"
        ? entry.isPinpointCrop
        : Boolean(entry.isBlockExact) && entryQuadQuality !== "estimated";
    applySanbornPreviewState({
      cropUrl: entry.thumb_url,
      hiresUrl: entry.hires_url || entry.thumb_url,
      ringXPct: Number.isFinite(entry.ringXPct) ? entry.ringXPct : 50,
      ringYPct: Number.isFinite(entry.ringYPct) ? entry.ringYPct : 50,
      caption: entry.label,
      locUrl: entry.loc_url,
      year: entry.year,
      isBlockExact: Boolean(entry.isBlockExact),
      quadQuality: entryQuadQuality,
      isPinpointCrop: entryIsPinpoint,
    });
    if (currentVm && Array.isArray(currentVm.histLinks)) {
      const updatedLinks = currentVm.histLinks.map((lnk) =>
        lnk.kind === "sanborn_sheet" && entry.loc_url
          ? { ...lnk, label: `LOC ${entry.year} Sanborn Sheet`, href: entry.loc_url }
          : lnk
      );
      currentVm = {
        ...currentVm,
        sanbornCropUrl: entry.thumb_url || "",
        sanbornHiresUrl: entry.hires_url || entry.thumb_url || "",
        sanbornRingXPct: Number.isFinite(entry.ringXPct) ? entry.ringXPct : 50,
        sanbornRingYPct: Number.isFinite(entry.ringYPct) ? entry.ringYPct : 50,
        sanbornSheetId: entry.sheetId || "",
        sanbornSheetTitle: entry.label || "Sanborn Fire Insurance Sheet",
        sanbornYear: entry.year,
        sanbornLocUrl: entry.loc_url,
        sanbornIsBlockExact: Boolean(entry.isBlockExact),
        sanbornQuadQuality: entryQuadQuality,
        sanbornIsPinpointCrop: entryIsPinpoint,
        histLinks: updatedLinks,
      };
      renderLinkList(histLinksEl, updatedLinks);
    }
  }

  function applyPreferredSanbornYear(yr) {
    const sbIdxNow = resolveSbIdx();
    const allowedYears = sbIdxNow?.getEditionYears?.() || SANBORN_EDITION_YEARS;
    const activePriority = resolveSanbornPriority(sbIdxNow);
    preferredSanbornYear = normalizeSanbornYear(yr, allowedYears);
    if (
      cardEl?.classList.contains("open") &&
      Array.isArray(currentVm?.sanbornLinks) &&
      currentVm.sanbornLinks.length > 0
    ) {
      const match =
        preferredSanbornYear !== null
          ? currentVm.sanbornLinks.find((s) => Number(s.year) === preferredSanbornYear)
          : pickSanbornLinkByPriority(currentVm.sanbornLinks, activePriority);
      if (match) {
        applySanbornLinkEntry(match);
        if (lightbox.isOpen()) {
          lightbox.close();
        }
      }
    }
  }

  function renderSanbornYearPills(sanbornLinks = [], selectedYear = null) {
    if (!sanbornYearPillsEl) return;
    const effSelectedYear = selectedYear ?? resolveDefaultSanbornYear(resolveSbIdx());
    sanbornYearPillsEl.replaceChildren();
    for (const s of sanbornLinks) {
      const isPinned = preferredSanbornYear !== null && s.year === preferredSanbornYear;
      const isApprox = isApproxSanbornCrop(s.quadQuality, s.isPinpointCrop);
      const rawTitle = s.label || `Sanborn ${s.year}`;
      const baseTitle = isApprox
        ? `${rawTitle} (approximate sheet area; outline hidden until calibrated)`
        : rawTitle;
      const btn = createEl(
        "button",
        `sanborn-year-pill${s.isBlockExact ? " exact" : ""}${isApprox ? " approx" : ""}${s.year === effSelectedYear ? " active" : ""}${isPinned ? " pinned" : ""}`
      );
      btn.type = "button";
      btn.dataset.year = String(s.year);
      btn.dataset.baseTitle = baseTitle;
      btn.textContent = s.isBlockExact ? `${s.year} Sheet ${s.sheet || ""}`.trim() : `${s.year} Key`;
      btn.title = isPinned ? `${baseTitle} (Pinned; click again for Auto)` : baseTitle;
      btn.addEventListener("click", () => {
        const nextYr = preferredSanbornYear === s.year ? null : s.year;
        applyPreferredSanbornYear(nextYr);
        onSelectSanbornYear?.(nextYr);
      });
      sanbornYearPillsEl.appendChild(btn);
    }
  }

  function renderArchivalStripFromLinks(sanbornLinks = [], cityDirExcerpt = null) {
    if (!extraDrawerEl) return;
    extraDrawerEl.replaceChildren();
    if (!sanbornLinks.length && !cityDirExcerpt) {
      extraDrawerEl.style.display = "none";
      return;
    }
    extraDrawerEl.style.display = "flex";

    if (sanbornLinks.length) {
      const sbGroup = createEl("div", "archival-group");
      sbGroup.appendChild(createEl("span", "archival-label", "LOC Sanborn Sheets:"));
      for (const s of sanbornLinks) {
        sbGroup.appendChild(createSafeLink(s.label, s.loc_url, "sanborn-pill"));
      }
      extraDrawerEl.appendChild(sbGroup);
    }

    if (cityDirExcerpt) {
      const cdGroup = createEl("div", "archival-group");
      cdGroup.appendChild(
        createEl(
          "span",
          "archival-label",
          `City Directories (\u2264${CITY_DIR_MAX_YEAR}): Earliest ${cityDirExcerpt.earliestYear}`
        )
      );
      cdGroup.appendChild(createEl("span", "citydir-snip", cityDirExcerpt.snippet));
      if (cityDirExcerpt.collectionUrl) {
        cdGroup.appendChild(createSafeLink("HPL Archive", cityDirExcerpt.collectionUrl, "sanborn-pill"));
      }
      extraDrawerEl.appendChild(cdGroup);
    }
  }

  function renderBayouExplainer(visible) {
    if (!bayouBoxEl) return;
    bayouBoxEl.replaceChildren();
    if (!visible || !bayouExplainer) {
      bayouBoxEl.style.display = "none";
      return;
    }
    bayouBoxEl.style.display = "block";
    const head = createEl("div", "bayou-exp-head", bayouExplainer.headline);
    const body = createEl("div", "bayou-exp-summary", bayouExplainer.summary);
    const swatchRow = createEl("div", "bayou-swatch-row");

    for (const sw of bayouExplainer.swatches || []) {
      const item = createEl("div", "bayou-swatch-item");
      const dot = createEl("span", "bayou-swatch-bar");
      dot.style.backgroundColor = sw.color;
      const txtWrap = createEl("div", "bayou-swatch-text");
      txtWrap.appendChild(createEl("strong", "", `${sw.label}: `));
      txtWrap.appendChild(createEl("span", "", sw.detail));
      item.append(dot, txtWrap);
      swatchRow.appendChild(item);
    }

    bayouBoxEl.append(head, body, swatchRow);
  }

  function renderInspectorViewModel(vm, editableBuilding = null) {
    if (lightbox.isOpen()) {
      lightbox.close();
    }
    currentBuilding = editableBuilding;
    currentVm = vm;
    if (editBldBtn) {
      editBldBtn.style.display = editableBuilding ? "inline-flex" : "none";
      editBldBtn.textContent = vm.isUnlabeledTier3 ? "Edit / Transcribe" : "Edit";
    }
    if (pillEl) {
      pillEl.className = `status-pill ${vm.tierCssClass}`;
      pillEl.textContent = vm.tierBadge;
    }
    renderWardBadgeFromText(vm.wardBadge);
    if (addrEl) addrEl.textContent = vm.addressLabel;
    if (titleEl) titleEl.textContent = vm.title;
    if (cornerHintEl) {
      if (vm.sanbornCornerHint) {
        cornerHintEl.textContent = vm.sanbornCornerHint;
        cornerHintEl.style.display = "block";
      } else {
        cornerHintEl.textContent = "";
        cornerHintEl.style.display = "none";
      }
    }
    if (unlabeledCalloutEl) {
      if (vm.corroborationCallout) {
        unlabeledCalloutEl.textContent = vm.corroborationCallout;
        unlabeledCalloutEl.style.display = "block";
      } else {
        unlabeledCalloutEl.textContent = "";
        unlabeledCalloutEl.style.display = "none";
      }
    }
    if (sanbornDetailsEl) {
      if (vm.sanbornDetailsText) {
        sanbornDetailsEl.textContent = vm.sanbornDetailsText;
        sanbornDetailsEl.style.display = "block";
      } else {
        sanbornDetailsEl.textContent = "";
        sanbornDetailsEl.style.display = "none";
      }
    }
    if (blockPlacesEl) {
      blockPlacesEl.replaceChildren();
      const places = Array.isArray(vm.verifiedPlacesOnBlock) ? vm.verifiedPlacesOnBlock : [];
      if (places.length > 0) {
        blockPlacesEl.style.display = "block";
        blockPlacesEl.appendChild(
          createEl(
            "div",
            "ctx-block-places-head",
            `Verified Places on This Block (${places.length})`
          )
        );
        const chipList = createEl("div", "ctx-block-places-chips");
        for (const item of places) {
          const btn = createEl("button", `block-place-chip tier-${item.tier || 3}`, item.title);
          btn.type = "button";
          btn.dataset.bldId = item.id;
          btn.addEventListener("click", () => {
            if (item.bld && typeof onSelectBuilding === "function") {
              onSelectBuilding(item.bld, { fly: false, preserveZoom: true });
            }
          });
          chipList.appendChild(btn);
        }
        blockPlacesEl.appendChild(chipList);
      } else {
        blockPlacesEl.style.display = "none";
      }
    }
    if (histBodyEl) histBodyEl.textContent = vm.histBody;
    if (modBodyEl) modBodyEl.textContent = vm.modBody;
    renderLinkList(histLinksEl, vm.histLinks);
    renderLinkList(modLinksEl, vm.modLinks);
    renderArchivalStripFromLinks(vm.sanbornLinks, vm.cityDirExcerpt);
    renderBayouExplainer(vm.showBayouExplainer);

    if (loupeCaptionEl) {
      const lCap = vm.loupeCaption || `${eraYear} Bird's-Eye Detail`;
      loupeCaptionEl.textContent = lCap;
      loupeCaptionEl.title = lCap;
    }
    if (loupeImgEl) {
      panoLoupeSlot.load(buildPanoramaImageSource(vm, { hires: false }), {
        getLocalFallback:
          typeof getLocalPanoramaCrop === "function" && Array.isArray(vm.loupeCropRect)
            ? () => getLocalPanoramaCrop(vm.loupeCropRect)
            : null,
      });
    }
    if (loupeTargetRingEl) {
      loupeTargetRingEl.style.display = vm.useTargetRing ? "block" : "none";
      loupeTargetRingEl.style.left = `${Number.isFinite(vm.loupeRingXPct) ? vm.loupeRingXPct : 50}%`;
      loupeTargetRingEl.style.top = `${Number.isFinite(vm.loupeRingYPct) ? vm.loupeRingYPct : 50}%`;
    }

    renderSanbornYearPills(vm.sanbornLinks, vm.sanbornYear);
    applySanbornPreviewState({
      cropUrl: vm.sanbornCropUrl,
      hiresUrl: vm.sanbornHiresUrl,
      ringXPct: vm.sanbornRingXPct,
      ringYPct: vm.sanbornRingYPct,
      caption: vm.sanbornSheetTitle,
      locUrl: vm.sanbornLocUrl,
      year: vm.sanbornYear,
      isBlockExact: vm.sanbornIsBlockExact,
      quadQuality: vm.sanbornQuadQuality ?? null,
      isPinpointCrop: vm.sanbornIsPinpointCrop !== false,
    });

    open();
  }

  function showDrawnBuilding(bld) {
    lastRenderAction = () =>
      renderInspectorViewModel(buildBuildingDossierViewModel(bld, getVmDeps()), bld);
    lastRenderAction();
  }

  function showHotspot(h, linkedBld = null) {
    if (linkedBld) {
      showDrawnBuilding(linkedBld);
      return;
    }
    lastRenderAction = () =>
      renderInspectorViewModel(buildHotspotInspectorViewModel(h, getVmDeps()), null);
    lastRenderAction();
  }

  function showVignette(vig, linkedHotspot = null, linkedBld = null) {
    // 1891 lower-border engravings portray individual landmarks 1:1 with their linked building
    // dossiers, whereas corner border insets (such as 1912's Ship Channel and Main Street Viaduct)
    // represent regional scenes whose own title/summary must stay primary over the nearest landmark.
    const { preferLinkedLandmark } = getVignettePresentation(eraManifest);
    if (preferLinkedLandmark && linkedBld) {
      lastRenderAction = () => {
        const vm = buildBuildingDossierViewModel(linkedBld, getVmDeps());
        const vigLoupe = computeLoupePair(
          eraManifest.iiifBaseUrl,
          imageSize,
          0,
          0,
          vig.cropRect,
          `Border Vignette #${vig.index}`,
          eraYear
        );
        renderInspectorViewModel({ ...vm, ...vigLoupe }, linkedBld);
      };
      lastRenderAction();
      return;
    }
    if (preferLinkedLandmark && linkedHotspot) {
      showHotspot({ ...linkedHotspot, vignetteCrop: vig.cropRect });
      return;
    }
    lastRenderAction = () =>
      renderInspectorViewModel(buildVignetteInspectorViewModel(vig, getVmDeps()), null);
    lastRenderAction();
  }

  function showStreet(st, midLngLat, midPx) {
    lastRenderAction = () =>
      renderInspectorViewModel(buildStreetInspectorViewModel(st, midLngLat, midPx, getVmDeps()), null);
    lastRenderAction();
  }

  function showCorridor(corr, midLngLat, midPx) {
    lastRenderAction = () =>
      renderInspectorViewModel(buildCorridorInspectorViewModel(corr, midLngLat, midPx, getVmDeps()), null);
    lastRenderAction();
  }

  function showArbitrarySpot(spotArgs) {
    lastRenderAction = () =>
      renderInspectorViewModel(buildArbitrarySpotInspectorViewModel(spotArgs, getVmDeps()), null);
    lastRenderAction();
  }

  function refresh() {
    if (isOpenState && typeof lastRenderAction === "function") {
      lastRenderAction();
    }
  }

  function destroy() {
    close({ silent: true });
    lightbox.destroy();
    panoLoupeSlot.destroy();
    sanbornLoupeSlot.destroy();
    collapseCardBtn?.removeEventListener("click", onCollapseClick);
    sheetHandleBtn?.removeEventListener("click", onCollapseClick);
    sheetHandleBtn?.removeEventListener("touchstart", onSheetTouchStart);
    sheetHandleBtn?.removeEventListener("touchend", onSheetTouchEnd);
    headerEl?.removeEventListener("touchstart", onSheetTouchStart);
    headerEl?.removeEventListener("touchend", onSheetTouchEnd);
    editBldBtn?.removeEventListener("click", onEditClick);
    btnCtxCompareSanborn?.removeEventListener("click", onCompareSanbornClick);
    loupeTriggerBtn?.removeEventListener("click", onLoupeClick);
    sanbornLoupeTriggerBtn?.removeEventListener("click", onSanbornLoupeClick);
    closeCardBtn?.removeEventListener("click", onCloseBtnClick);
  }

  return {
    open,
    close,
    refresh,
    destroy,
    isOpen: () => isOpenState,
    isCollapsed: () => isCollapsed,
    setCollapsed,
    setPreferredSanbornYear: applyPreferredSanbornYear,
    showDrawnBuilding,
    showHotspot,
    showVignette,
    showStreet,
    showCorridor,
    showArbitrarySpot,
  };
}
