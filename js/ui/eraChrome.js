/**
 * Declarative Multi-Era Chrome & Toolbar Synchronizer.
 *
 * Keeps all era-specific labels, ARIA titles, Sanborn edition options, and toolbar active states
 * synchronized across `1873`, `1891`, `1912`, and future panorama eras without embedding imperative DOM
 * tables inside `main.js`.
 *
 * Supported optional `eraManifest.chrome` override keys:
 * - `paneTitle`: string (left-pane header title)
 * - `curateAddrLabel`: string (curation address input label)
 * - `curateAddrPlaceholder`: string (curation address input placeholder)
 * - `cutoffsLabel`: string (calibration flood-control cutoff toggle label)
 */

import { getVignettePresentation } from "../math/buildingIndex.js";
import {
  DEFAULT_SANBORN_YEAR_PRIORITY,
  HOUSTON_POST_RENUMBERING_YEAR,
} from "../math/sanbornIndex.js";
import { DEFAULT_ERA_ID } from "../sync/eraTransition.js";

export function populateSanbornYearSelect(selectEl, editionYears = []) {
  if (!selectEl || typeof selectEl.replaceChildren !== "function") return;
  const doc = selectEl.ownerDocument || globalThis.document;
  if (!doc || typeof doc.createElement !== "function") return;
  const autoOpt = doc.createElement("option");
  autoOpt.value = "auto";
  autoOpt.textContent = "Auto";
  autoOpt.selected = true;
  const nodes = [autoOpt];
  for (const yr of editionYears || []) {
    const opt = doc.createElement("option");
    opt.value = String(yr);
    opt.textContent = String(yr);
    nodes.push(opt);
  }
  selectEl.replaceChildren(...nodes);
  selectEl.value = "auto";
}

function syncEraTextAndAria({
  byId,
  eraYear,
  artistName,
  paneTitle,
  addrLabel,
  addrPlaceholder,
  cutoffsLabel,
  defaultSbYear,
  defaultSbLabel,
  camBearing,
  camPitch,
}) {
  const textBindings = [
    [
      "brand-subtitle",
      `Hover any block or verified place across ${artistName}'s ${eraYear} panorama and Sanborn Fire Insurance Atlases`,
    ],
    ["left-pane-era-year", String(eraYear)],
    ["left-pane-title", paneTitle],
    ["osd-reticle-tag", `${eraYear} Spot`],
    ["btn-toggle-pins", `${eraYear} Keys`],
    ["sanborn-pane-year", String(defaultSbYear)],
    ["sanborn-sheet-readout", `${defaultSbLabel} \u00b7 Upright Text (0 deg)`],
    ["sanborn-legend-hint", `Click any lot to locate on ${eraYear} map`],
    ["camera-readout", `Camera: ${camBearing}\u00b0 Bearing, ${camPitch}\u00b0 Pitch`],
    ["skyline-legend-surviving-text", `Built \u2264${eraYear}`],
    ["skyline-legend-vanished-text", `Vanished ${eraYear}`],
    ["calib-lbl-surviving", `Surviving Ruled ${eraYear} Streets`],
    ["calib-lbl-water", `${eraYear} Natural Bayous & Ghost Oxbows`],
    ["calib-lbl-cutoffs", cutoffsLabel],
    ["calib-lbl-rail", `${eraYear} Steam Rail Mainlines`],
    [
      "curate-target-id",
      `Click any verified place on the ${eraYear} print to edit, or click + Pin Circle`,
    ],
    ["curate-addr-label", addrLabel],
    ["ctx-hist-col-head", `In the ${eraYear} Drawing & Sanborn Record`],
    ["loupe-caption", `${eraYear} Bird's-Eye Detail`],
    ["sanborn-loupe-caption", `${defaultSbLabel} Sanborn Sheet`],
    ["ctx-pill", `Verified ${eraYear} Landmark`],
  ];
  for (const [id, text] of textBindings) {
    const el = byId(id);
    if (el) el.textContent = text;
  }

  const attrBindings = [
    ["lens-toolbar", "aria-label", `${eraYear} Map Lenses and Tools`],
    ["jump-strip", "aria-label", `Featured ${eraYear} Landmarks and Districts`],
    ["left-pane", "aria-label", `${eraYear} ${artistName} Bird's-Eye Panorama`],
    ["left-pane-badge", "title", `${artistName} ${eraYear} Bird's-Eye Panorama`],
    ["btn-reset-osd", "title", `Zoom out to full ${eraYear} drawing`],
    [
      "btn-compare-sanborn",
      "title",
      `Open synchronized 50/50 ${defaultSbLabel} Sanborn Fire Insurance Map split view`,
    ],
    ["btn-sanborn-sync-lock", "title", `Pan ${eraYear} panorama and Sanborn sheet together`],
    [
      "btn-verified-places",
      "title",
      `Show or hide verified ${eraYear} landmark and Sanborn place rings (zoom in for storefronts and industrial wings)`,
    ],
    [
      "btn-street-grid",
      "title",
      `Show pixel-locked straight street gutters, ${eraYear} street names, and natural bayous`,
    ],
    ["btn-toggle-pins", "title", `Show or hide ${eraYear} directory key badges`],
    [
      "btn-sanborn-rotate",
      "title",
      `Toggle between upright readable text (0 deg) and matching ${artistName}'s ${eraYear} perspective angle`,
    ],
    ["btn-artist-angle", "title", `Match ${artistName} ${eraYear} 3D aerial angle`],
    ["btn-survivors", "title", `Highlight surviving pre-${eraYear + 1} structures in gold`],
    ["btn-ghosts", "title", `Show vanished ${eraYear} landmark volumes`],
    ["curate-drawer", "aria-label", `${eraYear} Building Transcription Editor`],
    ["curate-input-addr", "placeholder", addrPlaceholder],
    ["loupe-trigger-btn", "title", `Click to enlarge ${eraYear} bird's-eye crop`],
    ["loupe-img", "alt", `${eraYear} Bird's-Eye Detail Crop`],
  ];
  for (const [id, attr, value] of attrBindings) {
    const el = byId(id);
    if (el) el.setAttribute?.(attr, value);
  }
}

function syncSearchVignetteAndLocLinks({ byId, eraYear, vigCount, vigPres, defaultSbLocUrl }) {
  const searchInputEl = byId("search-input");
  if (searchInputEl) {
    searchInputEl.value = "";
    searchInputEl.setAttribute?.(
      "aria-label",
      `Search ${eraYear} verified places, Sanborn blocks, Specials, keys, streets, or churches`
    );
  }
  const searchDropdownEl = byId("search-dropdown");
  if (searchDropdownEl) {
    searchDropdownEl.classList?.remove?.("open");
    searchDropdownEl.replaceChildren?.();
  }

  const btnVignettes = byId("btn-vignettes-osd");
  if (btnVignettes) {
    btnVignettes.hidden = vigCount === 0;
    btnVignettes.textContent = vigPres.buttonLabel;
    if (vigCount === 1) {
      btnVignettes.title =
        vigPres.hasLowerBand || vigPres.isLowerEngraving
          ? "Pan to the lower-border architectural engraving"
          : "Frame the border inset illustration";
    } else {
      btnVignettes.title =
        vigPres.hasLowerBand || vigPres.isLowerEngraving
          ? `Pan to the ${vigCount} lower-border architectural engravings`
          : `Frame the ${vigCount} border inset illustrations`;
    }
  }

  for (const locId of ["btn-sanborn-open-loc", "btn-ctx-loc-sheet", "btn-lightbox-loc-link"]) {
    const linkEl = byId(locId);
    if (linkEl) linkEl.href = defaultSbLocUrl;
  }
}

function syncToolbarActiveStates({
  byId,
  filterState,
  pinsVisible,
  is3dArtistAngle,
  showSatellite,
  survivorsHighlighted,
  showGhosts,
  syncLocked,
  matchAngle,
}) {
  byId("btn-verified-places")?.classList?.toggle?.("gold-active", Boolean(filterState?.verifiedPlaces));
  byId("btn-street-grid")?.classList?.toggle?.("ribbon-active", Boolean(filterState?.streetGrid));
  byId("btn-block-numbers")?.classList?.toggle?.("gold-active", Boolean(filterState?.blockNumbers));
  byId("btn-toggle-pins")?.classList?.toggle?.("active", Boolean(pinsVisible));
  byId("btn-curate")?.classList?.remove?.("calib-active");
  for (const syncId of ["btn-sync-lock", "btn-sanborn-sync-lock"]) {
    const b = byId(syncId);
    if (b) {
      b.classList?.toggle?.("active", Boolean(syncLocked));
      b.textContent = syncLocked ? "Sync: On" : "Sync: Off";
    }
  }
  byId("btn-survivors")?.classList?.toggle?.("gold-active", Boolean(survivorsHighlighted));
  byId("btn-ghosts")?.classList?.toggle?.("active", Boolean(showGhosts));
  byId("btn-satellite")?.classList?.toggle?.("active", Boolean(showSatellite));
  byId("btn-artist-angle")?.classList?.toggle?.("active", Boolean(is3dArtistAngle));
  byId("btn-top-down")?.classList?.toggle?.("active", !is3dArtistAngle);
  const btnRot = byId("btn-sanborn-rotate");
  if (btnRot) {
    btnRot.classList?.toggle?.("active", Boolean(matchAngle));
    btnRot.textContent = matchAngle ? "Upright 0\u00b0" : "Match Angle";
  }
}

export function syncEraChromeAndControls({
  doc = globalThis.document,
  eraId = DEFAULT_ERA_ID,
  eraManifest,
  sanbornIndex,
  filterState,
  pinsVisible = false,
  is3dArtistAngle = true,
  showSatellite = false,
  survivorsHighlighted = true,
  showGhosts = true,
  syncLocked = true,
  matchAngle = false,
} = {}) {
  if (!doc || !eraManifest) return;
  const byId = (id) => doc.getElementById?.(id) || null;
  const eraYear = eraManifest.year || Number(eraId) || 1891;
  const artistName = eraManifest.artist || `${eraYear} Panorama`;
  const chrome = eraManifest.chrome && typeof eraManifest.chrome === "object" ? eraManifest.chrome : {};
  const defaultSbMeta = sanbornIndex?.getDefaultEditionMeta?.() || null;
  const defaultSbYear =
    defaultSbMeta?.year || sanbornIndex?.getDefaultYear?.() || DEFAULT_SANBORN_YEAR_PRIORITY[0];
  const defaultSbLabel = defaultSbMeta?.label || String(defaultSbYear);
  const defaultSbLocUrl =
    defaultSbMeta?.locUrl || "https://www.loc.gov/collections/sanborn-maps/";
  const vigCount = Array.isArray(eraManifest.vignettes) ? eraManifest.vignettes.length : 0;
  const vigPres = getVignettePresentation(eraManifest);

  const paneTitle =
    chrome.paneTitle || (vigPres.hasLowerBand ? "Bird's-Eye Lithograph" : "Bird's-Eye Panorama");
  const addrLabel =
    chrome.curateAddrLabel ||
    (eraYear >= HOUSTON_POST_RENUMBERING_YEAR
      ? `${eraYear} / Sanborn Street Number & Street`
      : `${eraYear} / Pre-1895 Street Number & Street`);
  const addrPlaceholder =
    chrome.curateAddrPlaceholder ||
    (eraYear >= HOUSTON_POST_RENUMBERING_YEAR
      ? "e.g., 909 Texas Ave (Block 57)"
      : "e.g., 1890 No. 25 Franklin Ave (Block 21)");
  const cutoffsLabel =
    chrome.cutoffsLabel || `Show 1940s Flood-Control Cutoffs on ${eraYear}`;
  const camBearing = Math.round(((Number(eraManifest.artistCamera?.bearing) || 0) % 360 + 360) % 360);
  const camPitch = Math.round(Number(eraManifest.artistCamera?.pitch) || 53);

  if (typeof doc.title === "string") {
    doc.title = `Panorama Houston | ${eraYear} Bird's-Eye Explorer & Sanborn Building Atlas`;
  }

  const switcherEl = byId("era-switcher");
  if (switcherEl) {
    switcherEl.classList?.remove?.("is-loading");
    const btns = switcherEl.querySelectorAll?.(".era-switch-btn") || [];
    for (const btn of btns) {
      const isCurrent = btn.dataset?.era === eraId;
      btn.classList?.toggle?.("active", isCurrent);
      btn.setAttribute?.("aria-pressed", String(isCurrent));
    }
  }

  syncEraTextAndAria({
    byId,
    eraYear,
    artistName,
    paneTitle,
    addrLabel,
    addrPlaceholder,
    cutoffsLabel,
    defaultSbYear,
    defaultSbLabel,
    camBearing,
    camPitch,
  });
  syncSearchVignetteAndLocLinks({ byId, eraYear, vigCount, vigPres, defaultSbLocUrl });
  syncToolbarActiveStates({
    byId,
    filterState,
    pinsVisible,
    is3dArtistAngle,
    showSatellite,
    survivorsHighlighted,
    showGhosts,
    syncLocked,
    matchAngle,
  });
}
