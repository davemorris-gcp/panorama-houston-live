/**
 * Pre-Indexed, Deduplicated Building, Street, Legend Key, Vignette & Landmark Search.
 *
 * Key Search & Deduplication Invariants:
 * 1. Case-Sensitive 1-Char Legend Keys: `'A'..'Z'` vs `'a'..'f'` (`[C]`, `Key C`, `C.`) remain
 *    strictly distinct so uppercase `'C'` (`1889 U.S. Post Office`) never collides with lowercase
 *    `'c'` (`1883 Capitol Hotel`).
 * 2. Cross-Catalog Deduplication: `createSearchIndex()` unifies `<era>_buildings.json` (`Tier 1/2/3`)
 *    with `eraManifest.hotspots`, `churchDirectory`, `core_lost.geojson`, and `core_buildings.geojson`
 *    via `spotId`, `hcad`, and `lostId` so landmarks appear once rather than emitting duplicate rows.
 * 3. `100`-Block Odd/Even House-Number Matching: Queries like `"1014 Caroline"` or `"400 Main"`
 *    parse the numeric street number (`1014`, even) and match block-face ranges (`1000-1098 Caroline`)
 *    with parity awareness alongside exact Tier 1/2 addresses (`"202 Travis"`, `"909 Texas"`).
 * 4. `< 8 ms` Latency & Safe DOM: Pre-lowercased haystack strings avoid per-keystroke allocations,
 *    and dropdown rendering uses `document.createElement` + `textContent` exclusively (zero `innerHTML`).
 */

import {
  HISTORIC_ADDR_PREFIX_PATTERN,
  SCHEMA_OCCUPANCY_CATALOG,
  SCHEMA_TYPOLOGY_CATALOG,
} from "../math/schemaCatalogs.js";
import { getSanbornEditionLabel, resolveYearPriorityList } from "../math/sanbornIndex.js";
import {
  canonicalSanbornSpecialSlug,
  formatBlockStreetsSlash,
  formatDrawnBuildingDisplay,
  formatStreetDisplayLabel,
  getBlockDisplayLabel,
  hydrateCompactBuildingRecord,
  isSanbornOccupancyMatched,
  resolveStreetNames,
} from "../math/buildingIndex.js";
import { isBuildingStandingInEra } from "../math/spatialIndex.js";

const HOUSE_QUERY_RE = /^(\d{1,5})(\s*1\/2|[a-z])?\s+([a-z0-9.\s'-]+)$/i;
const RANGE_ADDR_GLOBAL_RE = /\b(\d{1,5})-(\d{1,5})\b/g;
const EXACT_NUM_RE = new RegExp(
  `^(?:${HISTORIC_ADDR_PREFIX_PATTERN})?(\\d{1,5})(\\s*1\\/2|[a-z])?(?!-\\d)(?!\\s+Nos?\\.)\\b`,
  "i"
);
const LEADING_RANGE_NUM_RE = new RegExp(
  `^(?:${HISTORIC_ADDR_PREFIX_PATTERN})?(\\d{1,5})-(\\d{1,5})\\b`,
  "i"
);

// Score bands keep exact curb house numbers > odd/even block-face ranges > phrase/prefix text > multi-token text,
// while ranking Sanborn-corroborated Tier-3 lots (`2.3`) below archival Tier-2 (`2.0`) and above unlabeled Tier-3 (`3.0`).
const SANBORN_MATCHED_TIER3_RANK = 2.3;
const SEARCH_WEIGHTS = Object.freeze({
  EXACT_HOUSE_BASE: 980,
  HOUSE_SUFFIX_MATCH_BONUS: 28,
  HOUSE_NO_SUFFIX_BONUS: 8,
  EXACT_HOUSE_TIER_PENALTY: 20,
  RANGE_HOUSE_BASE: 860,
  RANGE_PARITY_BONUS: 35,
  EXACT_STOREFRONT_RANGE_BONUS: 30,
  RANGE_HOUSE_TIER_PENALTY: 15,
  TEXT_PHRASE_BASE: 720,
  TITLE_PREFIX_BONUS: 90,
  TEXT_ALL_TOKENS_BASE: 580,
  TITLE_TOKEN_BONUS: 26,
  ALIAS_TOKEN_BONUS: 18,
  FULL_TITLE_MATCH_BONUS: 60,
  FULL_TITLE_OR_ALIAS_BONUS: 30,
  TEXT_TIER_PENALTY: 45,
});

function expandAbbreviatedRange(loStr, rawHiStr) {
  const lo = Number(loStr);
  const hi =
    rawHiStr.length < loStr.length
      ? Number(loStr.slice(0, loStr.length - rawHiStr.length) + rawHiStr)
      : Number(rawHiStr);
  return Number.isFinite(lo) && Number.isFinite(hi) && hi >= lo ? [lo, hi] : null;
}

export function parseBuildingHouseTokens(addrStr = "", sNum = "", isCuratedAddr = false) {
  let exactHouseNum = null;
  let houseSuffix = "";
  const rangeMap = new Map();

  const upsertRange = (lo, hi, parity, isExactStorefrontRange) => {
    const key = `${lo}-${hi}`;
    const prev = rangeMap.get(key);
    if (!prev) {
      rangeMap.set(key, { lo, hi, parity, isExactStorefrontRange });
    } else if (isExactStorefrontRange && !prev.isExactStorefrontRange) {
      prev.parity = parity;
      prev.isExactStorefrontRange = true;
    }
  };

  for (const m of String(addrStr || "").matchAll(RANGE_ADDR_GLOBAL_RE)) {
    const lo = Number(m[1]);
    const hi = Number(m[2]);
    if (Number.isFinite(lo) && Number.isFinite(hi) && hi >= lo) {
      upsertRange(lo, hi, lo % 2 === 0 ? "even" : "odd", false);
    }
  }
  const exMatch = String(addrStr || "").match(EXACT_NUM_RE);
  if (exMatch) {
    exactHouseNum = Number(exMatch[1]);
    houseSuffix = String(exMatch[2] || "").replace(/\s+/g, "").toLowerCase();
  } else {
    const leadRng = String(addrStr || "").match(LEADING_RANGE_NUM_RE);
    const expanded = leadRng ? expandAbbreviatedRange(leadRng[1], leadRng[2]) : null;
    if (expanded && expanded[1] - expanded[0] <= 10) {
      exactHouseNum = expanded[0];
      houseSuffix = "";
      upsertRange(expanded[0], expanded[1], "both", true);
    }
  }
  if (!isCuratedAddr && typeof sNum === "string" && sNum.trim()) {
    const sNumClean = sNum.trim();
    const sRng = sNumClean.match(/^(\d{1,5})-(\d{1,5})\b/);
    if (sRng) {
      const expanded = expandAbbreviatedRange(sRng[1], sRng[2]);
      if (expanded) {
        const [sLo, expandedHi] = expanded;
        const isTightStorefront = expandedHi - sLo <= 10;
        if (isTightStorefront) {
          exactHouseNum = sLo;
          houseSuffix = "";
        }
        upsertRange(
          sLo,
          expandedHi,
          isTightStorefront ? "both" : sLo % 2 === 0 ? "even" : "odd",
          isTightStorefront
        );
      }
    } else {
      const sLead = sNumClean.match(/^(\d{1,5})(\s*1\/2|[a-z])?\b/i);
      if (sLead) {
        exactHouseNum = Number(sLead[1]);
        houseSuffix = String(sLead[2] || "").replace(/\s+/g, "").toLowerCase();
      }
    }
  }
  return { exactHouseNum, houseSuffix, ranges: Array.from(rangeMap.values()) };
}

/**
 * Prevent substring token fallback from matching a `<number> <street>` query against:
 * 1) a building with the same house number on a DIFFERENT street (`202 Main` vs `202 Travis`), or
 * 2) a drawn building on the SAME street whose parsed `exactHouseNum`/`ranges` rejected `queryHouseNum`
 *    (preventing `"1896 Nos."` or `"1890 Nos."` edition-year prefixes in `haystack` from matching
 *    queries like `"1896 Franklin"` or `"1890 Main"`), unless `queryHouseNum` appears in `title` or `aliases`.
 */
function isMismatchedHouseStreetQuery(ent, queryHouseNum, queryStreetNorm) {
  if (queryHouseNum === null || !queryStreetNorm || !ent.streetNorm) return false;
  const numToken = String(queryHouseNum);
  const titleOrAlias = ent.aliasLower ? `${ent.titleLower} ${ent.aliasLower}` : ent.titleLower;
  let numInTitleOrAlias = false;
  for (
    let pos = titleOrAlias.indexOf(numToken);
    pos !== -1;
    pos = titleOrAlias.indexOf(numToken, pos + 1)
  ) {
    const before = pos > 0 ? titleOrAlias.charCodeAt(pos - 1) : 0;
    const after =
      pos + numToken.length < titleOrAlias.length ? titleOrAlias.charCodeAt(pos + numToken.length) : 0;
    if (!(before >= 48 && before <= 57) && !(after >= 48 && after <= 57)) {
      numInTitleOrAlias = true;
      break;
    }
  }
  if (
    ent.exactHouseNum === queryHouseNum &&
    ent.streetNorm.indexOf(queryStreetNorm) === -1
  ) {
    return !(numInTitleOrAlias && titleOrAlias.indexOf(queryStreetNorm) !== -1);
  }
  if (numInTitleOrAlias) return false;
  return (
    ent.kind === "drawn_building" &&
    ent.streetNorm.indexOf(queryStreetNorm) !== -1 &&
    (ent.exactHouseNum !== null || ent.ranges.length > 0)
  );
}

export function resolveHotspotByIdOrSlug(hotspots, queryId) {
  if (!Array.isArray(hotspots) || typeof queryId !== "string") return null;
  const raw = queryId.trim();
  if (!raw) return null;
  const exact = hotspots.find((h) => h.id === raw);
  if (exact) return exact;

  const lower = raw.toLowerCase();
  for (const h of hotspots) {
    if (Array.isArray(h.aliases) && h.aliases.some((a) => String(a).toLowerCase() === lower)) {
      return h;
    }
    if (h.atlasId && String(h.atlasId).toLowerCase() === lower) {
      return h;
    }
    if (h.vignetteId && String(h.vignetteId).toLowerCase() === lower) {
      return h;
    }
    const titleSlug = String(h.title1891 || h.title || "")
      .toLowerCase()
      .replace(/^houston\s+/, "")
      .replace(/\bbuilding\b/g, "")
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_+|_+$/g, "");
    if (titleSlug && titleSlug === lower) {
      return h;
    }
  }
  return null;
}

export function parseLegendKeyQuery(rawQuery, validKeysSet = null) {
  if (typeof rawQuery !== "string") return null;
  const trimmed = rawQuery.trim();
  if (!trimmed) return null;

  const isAllowedKey = (tok) =>
    validKeysSet instanceof Set && validKeysSet.size > 0
      ? validKeysSet.has(tok)
      : /^[A-Za-f]$/.test(tok);

  if (/^(?:[A-Za-z0-9]|\d{2})$/.test(trimmed) && isAllowedKey(trimmed)) {
    return { key: trimmed, caseSensitive: true };
  }
  const bracketMatch = trimmed.match(/^\[([A-Za-z0-9]|\d{2})\]\.?$/);
  if (bracketMatch && isAllowedKey(bracketMatch[1])) {
    return { key: bracketMatch[1], caseSensitive: true };
  }
  const keyPrefixMatch = trimmed.match(/^key\s+([A-Za-z0-9]|\d{2})\.?$/i);
  if (keyPrefixMatch && isAllowedKey(keyPrefixMatch[1])) {
    return { key: keyPrefixMatch[1], caseSensitive: true };
  }
  const dotMatch = trimmed.match(/^([A-Za-z0-9]|\d{2})\.$/);
  if (dotMatch && isAllowedKey(dotMatch[1])) {
    return { key: dotMatch[1], caseSensitive: true };
  }
  return null;
}

// Expand street directional abbreviations ('W. Broadway' -> 'west broadway')
// without rewriting personal or institutional initialisms like 'T. W. House', 'T.  W. House',
// 'M.E. Church', or 'S.W. cor. Main', while preserving expansion after multi-letter abbreviations
// ('Cor. W. Broadway', 'Preston Ave. W. Broadway'). Scoped strictly to W./E. (Houston's 1891
// W./E. Broadway corridors) so N./S. abbreviations (e.g. 'S. Pacific') are not spuriously expanded.
const DIR_ABBREV_CANDIDATE_RE = /(?<![a-z0-9.])([we])\.\s+([a-z][a-z0-9'-]*)/gi;
const PRECEDING_INITIAL_RE = /(?:^|[^a-z0-9])[a-z]\.\s+$/i;

function expandStreetDirectionalSynonyms(streetText) {
  const text = String(streetText || "");
  const seen = new Set();
  for (const m of text.matchAll(DIR_ABBREV_CANDIDATE_RE)) {
    if (PRECEDING_INITIAL_RE.test(text.slice(0, m.index))) continue;
    const dir = m[1].toLowerCase() === "w" ? "west " : "east ";
    seen.add(dir + m[2].toLowerCase());
  }
  return seen.size > 0 ? Array.from(seen).join(" ") : "";
}

function foldApostrophes(str) {
  return String(str || "").replace(/['\u2018\u2019]/g, "");
}

function normalizeSingleStreetPart(str) {
  const base = foldApostrophes(str)
    .toLowerCase()
    .replace(/\b(street|st\.?|avenue|ave\.?|road|rd\.?|boulevard|blvd\.?|lane|ln\.?)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const withoutSingleDirs = base.replace(/\b(n|s|e|w)\b/g, " ").replace(/\s+/g, " ").trim();
  const candidate = withoutSingleDirs || base;
  const strippedPrefix = candidate
    .replace(/^(north|south|east|west)\s+(?=[a-z])/g, "")
    .replace(/\s+(north|south|east|west)$/g, "")
    .trim();
  return strippedPrefix || candidate;
}

function normalizeStreetToken(str) {
  const parts = String(str || "")
    .split(/[\/(),]+/)
    .map((p) => normalizeSingleStreetPart(p))
    .filter(Boolean);
  return parts.join(" ");
}

const PAREN_RENAMED_STREET_RE =
  /(?:Post-1895\s+Approx\.\s+\d+-\d+\s+|(?:18|19)\d{2}\s+(?!Block\b|Blk\b))([A-Za-z0-9.\s'-]+?\b(?:St|Ave|Rd|Blvd|Ln|Dr|Ct|Pl|Sq|Row|Alley|Way|Park|Bayou|Road|Street|Avenue)\b)/gi;

const WARD_ORDINAL_TO_CANON = Object.freeze({
  first: "first",
  "1st": "first",
  second: "second",
  "2nd": "second",
  third: "third",
  "3rd": "third",
  fourth: "fourth",
  "4th": "fourth",
  fifth: "fifth",
  "5th": "fifth",
  sixth: "sixth",
  "6th": "sixth",
});

const WARD_SYNONYM_PHRASES = Object.freeze({
  first: "first ward 1st ward first wd 1st wd",
  second: "second ward 2nd ward second wd 2nd wd",
  third: "third ward 3rd ward third wd 3rd wd",
  fourth: "fourth ward 4th ward fourth wd 4th wd",
  fifth: "fifth ward 5th ward fifth wd 5th wd",
  sixth: "sixth ward 6th ward sixth wd 6th wd",
});

function canonicalWardKey(wardText) {
  const m = String(wardText || "")
    .toLowerCase()
    .match(/\b(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|sixth|6th)\b/);
  return m ? WARD_ORDINAL_TO_CANON[m[1]] || "" : "";
}

function expandWardSynonyms(wardText) {
  const key = canonicalWardKey(wardText);
  return key ? WARD_SYNONYM_PHRASES[key] || "" : "";
}

export function tokenizeSanbornBlock(sanbornBlock, bordenBlock = null) {
  const tokens = new Set();
  if (bordenBlock !== null && bordenBlock !== undefined && Number.isFinite(Number(bordenBlock))) {
    tokens.add(String(Math.round(Number(bordenBlock))));
  }
  const raw = typeof sanbornBlock === "string" ? sanbornBlock.trim() : "";
  if (raw) {
    const low = raw.toLowerCase();
    tokens.add(low);
    const compact = low.replace(/[.\s]+/g, "");
    if (compact) tokens.add(compact);
    for (const part of low.split(/[\s,&/]+/)) {
      const p = part.trim();
      if (!p) continue;
      tokens.add(p);
      const pNoDot = p.replace(/\.+$/g, "");
      if (pNoDot) tokens.add(pNoDot);
      const rangeM = p.match(/^(\d{1,4})-(\d{1,4})$/);
      if (rangeM) {
        const lo = Number(rangeM[1]);
        const hi = Number(rangeM[2]);
        tokens.add(String(lo));
        tokens.add(String(hi));
        if (hi > lo && hi - lo <= 8) {
          for (let n = lo; n <= hi; n++) tokens.add(String(n));
        }
      }
      const prefixM = p.match(/^([a-z]+)-(\d+[a-z]?)$/);
      if (prefixM) {
        tokens.add(`${prefixM[1]}${prefixM[2]}`);
        tokens.add(prefixM[2]);
      }
    }
  }
  return Array.from(tokens);
}

const PLAIN_BLOCK_QUERY_RE = /^(?:blocks?|blks?\.?)\s*([a-z0-9][a-z0-9.\-]*)$/i;
const WARD_BLOCK_QUERY_RE =
  /^(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|sixth|6th)\s+(?:ward|wd\.?)\s+(?:(?:blocks?|blks?\.?)\s*)?([a-z0-9][a-z0-9.\-]*)$/i;

function parseSanbornBlockQuery(qLower) {
  const wm = qLower.match(WARD_BLOCK_QUERY_RE);
  if (wm) {
    return {
      wardKey: WARD_ORDINAL_TO_CANON[wm[1]] || "",
      token: wm[2].toLowerCase().replace(/\.+$/g, ""),
    };
  }
  const bm = qLower.match(PLAIN_BLOCK_QUERY_RE);
  if (bm) {
    return {
      wardKey: "",
      token: bm[1].toLowerCase().replace(/\.+$/g, ""),
    };
  }
  return null;
}

function extractAddressStreetText(addrStr) {
  const raw = String(addrStr || "");
  const parenIdx = raw.indexOf("(");
  if (parenIdx === -1) return raw;
  const parts = [raw.slice(0, parenIdx)];
  const parenText = raw.slice(parenIdx + 1);
  for (const m of parenText.matchAll(PAREN_RENAMED_STREET_RE)) {
    if (m[1]) parts.push(m[1]);
  }
  return parts.join(" ");
}

/**
 * Precompute a deduplicated, fast-scanning search index across `<era>_buildings.json`,
 * `<era>_street_lattice.json`, `eraManifest`, `corridors`, `lostFc`, and `buildingsFc`.
 */
export function createSearchIndex({
  eraManifest = null,
  buildings = [],
  streets = [],
  streetLattice = null,
  corridors = [],
  buildingsFc = null,
  lostFc = null,
  sanbornAtlas = null,
  typologyCatalog = SCHEMA_TYPOLOGY_CATALOG,
  occupancyCatalog = SCHEMA_OCCUPANCY_CATALOG,
  complexCatalog = null,
} = {}) {
  const eraYear = eraManifest?.year || 1891;
  const hotspots = eraManifest?.hotspots || [];
  const vignettes = eraManifest?.vignettes || [];
  const churches = eraManifest?.churchDirectory || [];
  const sanbornSpecials = Array.isArray(sanbornAtlas?.specials) ? sanbornAtlas.specials : [];
  const sanbornEditions = Array.isArray(sanbornAtlas?.editions) ? sanbornAtlas.editions : [];
  const sanbornEditionYears = sanbornEditions
    .map((ed) => Number(ed?.year))
    .filter((y) => Number.isInteger(y));
  const sanbornYearPriority = resolveYearPriorityList(
    sanbornAtlas?.defaultYearPriority,
    sanbornEditionYears.length > 0 ? sanbornEditionYears : null
  );
  const yearPriorityRank = (yr) => {
    const idx = sanbornYearPriority.indexOf(Number(yr));
    return idx >= 0 ? idx : sanbornYearPriority.length + 1;
  };
  const specialById = new Map();
  const specialGroupBySlug = new Map();
  const specialSlugBySpotId = new Map();
  const specialSpotYearRank = new Map();
  for (const sp of sanbornSpecials) {
    if (!sp?.id) continue;
    specialById.set(sp.id, sp);
    const slug = canonicalSanbornSpecialSlug(sp.id);
    if (slug) {
      let grp = specialGroupBySlug.get(slug);
      if (!grp) {
        grp = [];
        specialGroupBySlug.set(slug, grp);
      }
      grp.push(sp);
      if (sp.spotId) {
        const rank = yearPriorityRank(sp.year);
        if (!specialSlugBySpotId.has(sp.spotId) || rank < (specialSpotYearRank.get(sp.spotId) ?? Infinity)) {
          specialSlugBySpotId.set(sp.spotId, slug);
          specialSpotYearRank.set(sp.spotId, rank);
        }
      }
    }
  }

  function formatSpecialGroupHaystack(slug, fallbackSp = null, { includeTitlesAndAliases = true } = {}) {
    const grp = (slug && specialGroupBySlug.get(slug)) || (fallbackSp ? [fallbackSp] : []);
    if (grp.length === 0) return "";
    return grp
      .map((s) =>
        includeTitlesAndAliases
          ? `${s.title || ""} ${s.category || ""} ${s.addr1890 || ""} ${(s.aliases || []).join(" ")} sanborn sheet ${s.sheet}`
          : `${s.category || ""} ${s.addr1890 || ""} sanborn sheet ${s.sheet}`
      )
      .join(" ");
  }
  const specialClaimCountBySlug = new Map();
  for (let i = 0; i < buildings.length; i++) {
    const rb = buildings[i];
    const bSlug =
      canonicalSanbornSpecialSlug(rb?.specialId) ||
      (rb?.spotId ? specialSlugBySpotId.get(rb.spotId) || "" : "");
    if (bSlug) {
      specialClaimCountBySlug.set(bSlug, (specialClaimCountBySlug.get(bSlug) || 0) + 1);
    }
  }
  const latticeBlockById = new Map();
  for (const blk of streetLattice?.blocks || []) {
    if (blk?.id) latticeBlockById.set(blk.id, blk);
  }

  const hotspotById = new Map();
  const validLegendKeys = new Set();
  const keyEntries = new Map();

  const hasPrintedLegendKey = (h) =>
    Boolean(
      h &&
        typeof h.legendKey === "string" &&
        h.legendKey &&
        (h.legendGroup === "upper" ||
          h.legendGroup === "lower" ||
          (h.legendGroup === "church" && /^\d+$/.test(h.legendKey)))
    );

  for (const h of hotspots) {
    hotspotById.set(h.id, h);
    if (hasPrintedLegendKey(h)) {
      validLegendKeys.add(h.legendKey);
    }
  }

  const claimedSpotIds = new Set();
  const claimedSpecialIds = new Set();
  const claimedHcads = new Set();
  const claimedLostIds = new Set();
  const entries = [];
  const defaultWard =
    (typeof streetLattice?.defaultWard === "string" && streetLattice.defaultWard) || "Third Ward";

  const makeSearchEntry = ({
    id,
    kind,
    tierRank,
    title,
    subtitle,
    badge,
    badgeTone,
    haystack,
    streetSource = "",
    aliasLower = "",
    streetNormOverride = null,
    exactHouseNum = null,
    houseSuffix = "",
    ranges = [],
    blockNum = null,
    sanbornBlockTokens = [],
    wardKey = "",
    payload,
    linkedHotspot = null,
  }) => {
    // Always derive directional synonyms from `streetSource`; pass `streetNormOverride` only when
    // normalized street matching must inspect a narrower or distinct street string than `streetSource`.
    const dirSyn = expandStreetDirectionalSynonyms(streetSource);
    const resolvedStreetNorm =
      streetNormOverride !== null
        ? streetNormOverride
        : streetSource
          ? normalizeStreetToken(streetSource)
          : "";
    return {
      id,
      kind,
      tierRank,
      title,
      titleLower: title.toLowerCase(),
      aliasLower,
      subtitle,
      badge,
      badgeTone,
      haystack: dirSyn ? `${haystack} ${dirSyn}` : haystack,
      streetNorm: resolvedStreetNorm,
      exactHouseNum,
      houseSuffix,
      ranges,
      blockNum,
      sanbornBlockTokens,
      wardKey,
      payload,
      linkedHotspot,
    };
  };

  // 1. Border Vignettes (#1..#10)
  for (const vig of vignettes) {
    const title = `Vignette #${vig.index}: ${vig.title}`;
    const vigCaption = vig.caption1891 || vig.caption || "";
    entries.push(
      makeSearchEntry({
        id: vig.id,
        kind: "vignette",
        tierRank: 1,
        title,
        subtitle: vigCaption,
        badge: `${eraYear} Engraving`,
        badgeTone: "navy",
        haystack: `${vig.title} ${vigCaption} vignette #${vig.index} border engraving`.toLowerCase(),
        payload: vig,
      })
    );
  }

  // 2. Drawn Buildings (`Tier 1`, `Tier 2`, `Tier 3`), unified with linked hotspots/specials/survivors/lost
  for (let i = 0; i < buildings.length; i++) {
    const rawB = buildings[i];
    const b =
      !rawB.title || !rawB.addr || !rawB.nature
        ? hydrateCompactBuildingRecord(
            rawB,
            latticeBlockById,
            typologyCatalog || SCHEMA_TYPOLOGY_CATALOG,
            eraYear,
            defaultWard,
            occupancyCatalog || SCHEMA_OCCUPANCY_CATALOG,
            complexCatalog
          )
        : rawB;
    const linkedSpot = b.spotId ? hotspotById.get(b.spotId) || null : null;
    const linkedSpecial = b.specialId ? specialById.get(b.specialId) || null : null;
    const linkedSpecialSlug =
      canonicalSanbornSpecialSlug(b.specialId) ||
      (b.spotId ? specialSlugBySpotId.get(b.spotId) || "" : "");
    if (b.spotId) claimedSpotIds.add(b.spotId);
    if (b.specialId) claimedSpecialIds.add(b.specialId);
    if (b.hcad) claimedHcads.add(b.hcad);
    if (b.lostId) claimedLostIds.add(b.lostId);

    const spotTitle = linkedSpot ? linkedSpot.title1891 || linkedSpot.title || "" : "";
    const { title: displayTitle, searchSubtitle: displaySub } = formatDrawnBuildingDisplay(
      b,
      linkedSpot,
      eraYear
    );

    const sanbornMatchedT3 = (b.tier || 3) === 3 && isSanbornOccupancyMatched(b);
    const badge =
      b.tier === 1
        ? b.status === "survivor"
          ? `${eraYear} Landmark`
          : `Verified ${eraYear}`
        : b.tier === 2
          ? b.status === "survivor"
            ? `${eraYear} Survivor`
            : "Archival Match"
          : sanbornMatchedT3
            ? "Sanborn Lot"
            : b.bordenBlock
              ? `Block ${b.bordenBlock}`
              : b.ward || `${eraYear} Building`;
    const badgeTone =
      b.tier === 1
        ? b.status === "survivor"
          ? "gold"
          : "terra"
        : b.tier === 2 || sanbornMatchedT3
          ? "teal"
          : "slate";

    const addrStr = b.addr || "";
    const { exactHouseNum, houseSuffix, ranges } = parseBuildingHouseTokens(
      addrStr,
      b.sNum,
      Boolean(b.curatedAddr)
    );

    const aliasStr = Array.isArray(b.aliases) ? b.aliases.join(" ") : "";
    const sNumStr = typeof b.sNum === "string" && b.sNum ? b.sNum : "";
    const spotExtra = linkedSpot
      ? `${linkedSpot.legendKey || ""} ${spotTitle} ${linkedSpot.verbatimLegend || ""} ${linkedSpot.address || ""}`
      : "";
    const isMultiWingComplex =
      Boolean(linkedSpecialSlug) && (specialClaimCountBySlug.get(linkedSpecialSlug) || 0) > 1;
    const specialExtra = formatSpecialGroupHaystack(linkedSpecialSlug, linkedSpecial, {
      includeTitlesAndAliases: !isMultiWingComplex,
    });
    const bBlk = b.blockId ? latticeBlockById.get(b.blockId) || null : null;
    const bSanbornBlock = bBlk?.sanbornBlock ?? null;
    const bSanbornLabel = bBlk?.sanbornBlockLabel || "";
    const bWardKey = canonicalWardKey(b.ward || bBlk?.ward || "");
    const bWardSyn = expandWardSynonyms(b.ward || bBlk?.ward || "");
    const bSanbornTokens = tokenizeSanbornBlock(bSanbornBlock, b.bordenBlock);
    const blockStr = [
      b.bordenBlock ? `block ${b.bordenBlock} blk ${b.bordenBlock}` : "",
      bSanbornLabel,
      bSanbornBlock ? `block ${bSanbornBlock} blk ${bSanbornBlock}` : "",
      bWardSyn,
    ]
      .filter(Boolean)
      .join(" ");

    const faceMeta =
      bBlk && b.face ? bBlk.faces?.[String(b.face).toLowerCase()] || null : null;
    const faceStreets = faceMeta ? `${faceMeta.street || ""} ${faceMeta.street1891 || ""}` : "";
    const addrStreetText = extractAddressStreetText(addrStr);
    const entry = makeSearchEntry({
      id: b.id,
      kind: "drawn_building",
      tierRank: sanbornMatchedT3 ? SANBORN_MATCHED_TIER3_RANK : b.tier || 3,
      title: displayTitle,
      subtitle: displaySub,
      badge,
      badgeTone,
      haystack: `${displayTitle} ${b.title || ""} ${sNumStr} ${addrStr} ${b.street || ""} ${b.nature || ""} ${b.ward || ""} ${blockStr} ${aliasStr} ${spotExtra} ${specialExtra}`.toLowerCase(),
      streetSource: b.curatedAddr
        ? addrStr
        : `${addrStr} ${b.street || ""} ${linkedSpot?.address || ""} ${linkedSpecial?.addr1890 || ""}`,
      aliasLower: aliasStr.toLowerCase(),
      streetNormOverride: normalizeStreetToken(
        b.curatedAddr ? addrStreetText : `${b.street || ""} ${addrStreetText} ${faceStreets}`
      ),
      exactHouseNum,
      houseSuffix,
      ranges,
      blockNum: b.bordenBlock || null,
      sanbornBlockTokens: bSanbornTokens,
      wardKey: bWardKey,
      payload: b,
      linkedHotspot: linkedSpot,
    });
    entries.push(entry);

    if (hasPrintedLegendKey(linkedSpot)) {
      keyEntries.set(linkedSpot.legendKey, entry);
    }
  }

  // 3. Any unlinked hotspots (e.g., when `buildings` array is empty in legacy tests)
  for (const h of hotspots) {
    if (claimedSpotIds.has(h.id)) continue;
    const prefix = hasPrintedLegendKey(h) ? `[${h.legendKey}] ` : "";
    const hsTitle = h.title1891 || h.title || "";
    const title = `${prefix}${hsTitle}`;
    const entry = makeSearchEntry({
      id: h.id,
      kind: "hotspot",
      tierRank: 1,
      title,
      subtitle: `${h.verbatimLegend || ""} · ${h.address || ""}`,
      badge: h.status === "survivor" ? `${eraYear} Survivor` : `${eraYear} Landmark`,
      badgeTone: h.status === "survivor" ? "gold" : "terra",
      haystack: `${h.legendKey || ""} ${h.verbatimLegend || ""} ${hsTitle} ${h.address || ""}`.toLowerCase(),
      streetSource: h.address || "",
      payload: h,
    });
    entries.push(entry);
    if (hasPrintedLegendKey(h) && !keyEntries.has(h.legendKey)) {
      keyEntries.set(h.legendKey, entry);
    }
  }

  // 4. Drawn Street Lattice & Corridors (deduplicated by normalized name; skip unnamed cross-streets)
  const seenStreetNames = new Set();
  for (const st of streets) {
    const { historic: n1891, modern: nMod, isUnnamed } = resolveStreetNames(st);
    if (isUnnamed) continue;
    const normKey = `${st.district || ""}_${n1891 || nMod}`.toLowerCase();
    if (seenStreetNames.has(normKey)) continue;
    seenStreetNames.add(normKey);
    const title = formatStreetDisplayLabel(st, { mode: "paren" });
    entries.push(
      makeSearchEntry({
        id: st.id,
        kind: "street",
        tierRank: 2,
        title,
        subtitle: `${(st.district || "historic").replace(/_/g, " ")} \u00b7 ${eraYear} Traced Street`,
        badge: st.status === "surviving" ? `${eraYear} Street` : "Renamed/Lost St",
        badgeTone: "sky",
        haystack: `${n1891} ${nMod} ${st.district || ""}`.toLowerCase(),
        streetSource: `${n1891} ${nMod}`,
        payload: st,
      })
    );
  }

  for (const c of corridors) {
    const title = c.name;
    entries.push(
      makeSearchEntry({
        id: c.id,
        kind: "corridor",
        tierRank: 2,
        title,
        subtitle: c.sub || "",
        badge:
          c.category === "vanished" || c.category === "renamed"
            ? `${eraYear} Street`
            : c.category?.startsWith("waterway")
              ? "Bayou"
              : "Corridor",
        badgeTone: "sky",
        haystack: `${c.name} ${c.sub || ""} ${c.desc || ""}`.toLowerCase(),
        streetSource: c.name || "",
        payload: c,
      })
    );
  }

  // 4b. Surveyed Sanborn / Borden City Blocks (`kind: "block"`) so every numbered block (including
  //     outer-ward blocks with 0 verified places) is directly searchable by number, ward, or streets.
  for (const blk of streetLattice?.blocks || []) {
    if (!blk || !blk.id) continue;
    const sBlk = typeof blk.sanbornBlock === "string" && blk.sanbornBlock.trim() ? blk.sanbornBlock.trim() : null;
    const bNum = blk.bordenBlock !== null && blk.bordenBlock !== undefined ? Number(blk.bordenBlock) : null;
    if (!sBlk && !Number.isFinite(bNum)) continue;
    const label = getBlockDisplayLabel(blk);
    const wardStr = blk.ward || defaultWard;
    const wardKey = canonicalWardKey(wardStr);
    const wardSyn = expandWardSynonyms(wardStr);
    const streetsList = formatBlockStreetsSlash(blk);
    const tokens = tokenizeSanbornBlock(sBlk, bNum);
    const blockPhrase = sBlk ? `block ${sBlk} blk ${sBlk}` : `block ${bNum} blk ${bNum}`;
    entries.push(
      makeSearchEntry({
        id: blk.id,
        kind: "block",
        tierRank: 1.6,
        title: label,
        subtitle: streetsList ? `${streetsList} \u00b7 ${wardStr}` : `${wardStr} \u00b7 Sanborn City Block`,
        badge: Number.isFinite(bNum) ? `Block ${bNum}` : sBlk ? `Blk ${sBlk}` : "Sanborn Block",
        badgeTone: Number.isFinite(bNum) ? "gold" : "sky",
        haystack: `${label} ${blockPhrase} ${tokens.join(" ")} ${wardStr} ${wardSyn} ${streetsList} sanborn block`.toLowerCase(),
        streetSource: streetsList,
        blockNum: Number.isFinite(bNum) ? bNum : null,
        sanbornBlockTokens: tokens,
        wardKey,
        payload: blk,
      })
    );
  }

  // 5. Unclaimed Church Directory entries
  for (let i = 0; i < churches.length; i++) {
    const ch = churches[i];
    const slugId = `church_${i}_${ch.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")}`;
    if ((ch.spotId && claimedSpotIds.has(ch.spotId)) || claimedSpotIds.has(slugId)) continue;
    if (!Array.isArray(ch.lngLat)) continue;
    const chLoc = ch.location1891 || ch.location || "";
    entries.push(
      makeSearchEntry({
        id: slugId,
        kind: "church",
        tierRank: 1,
        title: ch.name,
        subtitle: `${ch.denomination} · ${chLoc} (${ch.ward || `${eraYear} Directory`})`,
        badge: `${eraYear} Church`,
        badgeTone: "teal",
        haystack: `${ch.name} ${ch.denomination} ${chLoc} ${ch.ward || ""}`.toLowerCase(),
        streetSource: chLoc,
        payload: ch,
      })
    );
  }

  // 5b. Unclaimed Sanborn `SPECIALS` (deduplicated across 1890/1896 by canonical slug)
  const claimedSpecialSlugs = new Set(
    [
      ...[...claimedSpecialIds].map((sid) => canonicalSanbornSpecialSlug(sid)),
      ...[...claimedSpotIds].map((spotId) => specialSlugBySpotId.get(spotId)),
    ].filter(Boolean)
  );
  for (const sp of sanbornSpecials) {
    if (!sp?.id || claimedSpecialIds.has(sp.id)) continue;
    const slug = canonicalSanbornSpecialSlug(sp.id);
    if (!slug || claimedSpecialSlugs.has(slug)) continue;
    if (sp.spotId && claimedSpotIds.has(sp.spotId)) {
      claimedSpecialSlugs.add(slug);
      continue;
    }
    claimedSpecialSlugs.add(slug);
    const spYear = Number(sp.year) || sanbornYearPriority[0] || 1890;
    const spYearLabel = getSanbornEditionLabel(sanbornEditions, spYear);
    const spTitle = sp.title || sp.id;
    const spAddr = sp.addr1890 || `${spYearLabel} Sheet ${sp.sheet}`;
    const { exactHouseNum, houseSuffix, ranges } = sp.addr1890
      ? parseBuildingHouseTokens(sp.addr1890)
      : { exactHouseNum: null, houseSuffix: "", ranges: [] };
    const spGroupExtra = formatSpecialGroupHaystack(slug, sp);
    const spBlkStr = sp.bordenBlock ? `block ${sp.bordenBlock} blk ${sp.bordenBlock}` : "";
    entries.push(
      makeSearchEntry({
        id: sp.id,
        kind: "sanborn_special",
        tierRank: 1,
        title: spTitle,
        subtitle: `${spAddr} · ${spYearLabel} Sanborn Sheet ${sp.sheet}`,
        badge: `${spYear} Sheet ${sp.sheet}`,
        badgeTone: "gold",
        haystack: `${spGroupExtra} ${spBlkStr}`.toLowerCase(),
        streetSource: sp.addr1890 || "",
        exactHouseNum,
        houseSuffix,
        ranges,
        blockNum: sp.bordenBlock || null,
        payload: sp,
      })
    );
  }

  // 6. Unclaimed Lost Houston Sites
  for (const f of lostFc?.features || []) {
    const p = f.properties || {};
    if (!p.id || claimedLostIds.has(p.id)) continue;
    const title = p.name || p.address || p.id;
    entries.push(
      makeSearchEntry({
        id: p.id,
        kind: "lost",
        tierRank: 2,
        title,
        subtitle: `${p.address || ""} (${p.lifespan_label || ""})`,
        badge: "Lost Houston",
        badgeTone: "terra",
        haystack: `${p.name || ""} ${p.address || ""} ${p.category || ""}`.toLowerCase(),
        streetSource: p.address || "",
        blockNum: p.borden_block || null,
        payload: p,
      })
    );
  }

  // 7. Unclaimed Standing Buildings (`core_buildings.geojson`)
  for (const f of buildingsFc?.features || []) {
    const p = f.properties || {};
    if (p.hcad_num && claimedHcads.has(p.hcad_num)) continue;
    const isSurv = isBuildingStandingInEra(p, eraYear);
    const title = p.building_name ? `${p.building_name} (${p.address})` : p.address || p.id;
    const exMatch = String(p.address || "").match(EXACT_NUM_RE);
    entries.push(
      makeSearchEntry({
        id: p.id,
        kind: "building",
        tierRank: isSurv ? 2 : 4,
        title,
        subtitle: `Built ${p.year_built || "modern"} · ${p.ward_1896 || p.neighborhood || "Inner Core"}`,
        badge: isSurv ? `${eraYear} Survivor (${p.year_built})` : `${p.year_built || "2026"}`,
        badgeTone: isSurv ? "gold" : "slate",
        haystack: `${p.building_name || ""} ${p.address || ""} ${p.style || ""}`.toLowerCase(),
        streetSource: p.address || "",
        exactHouseNum: exMatch ? Number(exMatch[1]) : null,
        blockNum: p.borden_block || null,
        payload: p,
      })
    );
  }

  const byBlockNum = new Map();
  const bySanbornBlockToken = new Map();
  // Disambiguate colliding entries sharing an identical (title, subtitle) pair (e.g. multiple
  // Sanborn-matched Cotton Sheds or Storefronts in the same ward corridor) with truthful location
  // qualifiers drawn from each building's Sanborn sheet, street number, or block metadata.
  const titleSubGroups = new Map();
  for (let i = 0; i < entries.length; i++) {
    const ent = entries[i];
    if (ent.kind !== "drawn_building") continue;
    const key = `${ent.titleLower}\u0000${String(ent.subtitle || "").toLowerCase()}`;
    let grp = titleSubGroups.get(key);
    if (!grp) {
      grp = [];
      titleSubGroups.set(key, grp);
    }
    grp.push(ent);
  }
  for (const grp of titleSubGroups.values()) {
    if (grp.length < 2) continue;
    const buildQualifier = (ent) => {
      const b = ent.payload || {};
      const parts = [];
      if (typeof b.sNum === "string" && b.sNum.trim()) {
        parts.push(`No. ${b.sNum.trim()}`);
      }
      if (Number.isFinite(Number(b.bordenBlock))) {
        parts.push(`Block ${Math.round(Number(b.bordenBlock))}`);
      } else if (typeof b.blockId === "string" && latticeBlockById.has(b.blockId)) {
        const lbl = getBlockDisplayLabel(latticeBlockById.get(b.blockId));
        if (lbl) parts.push(lbl);
      }
      if (Array.isArray(b.sPt) && b.sPt.length >= 2 && Number.isFinite(Number(b.sPt[0])) && Number.isFinite(Number(b.sPt[1]))) {
        parts.push(`${Math.round(Number(b.sPt[0]))} Sanborn Sheet ${Math.round(Number(b.sPt[1]))}`);
      }
      if (parts.length === 0 && typeof b.face === "string" && b.face.trim()) {
        parts.push(`${b.face.trim().toUpperCase()} side`);
      }
      return parts.join(" \u00b7 ");
    };
    const quals = grp.map(buildQualifier);
    const qualCounts = new Map();
    for (const q of quals) {
      if (q) qualCounts.set(q, (qualCounts.get(q) || 0) + 1);
    }
    for (let j = 0; j < grp.length; j++) {
      const ent = grp[j];
      const b = ent.payload || {};
      let q = quals[j];
      if (!q || (qualCounts.get(q) || 0) > 1) {
        const pxHint = Array.isArray(b.px) && b.px.length >= 2 ? `Lot #${j + 1}` : `#${j + 1}`;
        q = q ? `${q} (${pxHint})` : pxHint;
      }
      if (q) {
        ent.subtitle = ent.subtitle ? `${ent.subtitle} \u00b7 ${q}` : q;
      }
    }
  }

  const byWordPrefix3 = new Map();
  for (let i = 0; i < entries.length; i++) {
    const ent = entries[i];
    ent.haystack = foldApostrophes(ent.haystack);
    ent.titleLower = foldApostrophes(ent.titleLower);
    if (ent.aliasLower) ent.aliasLower = foldApostrophes(ent.aliasLower);
    const bnum = ent.blockNum;
    if (bnum !== null && bnum !== undefined) {
      let bucket = byBlockNum.get(bnum);
      if (!bucket) {
        bucket = [];
        byBlockNum.set(bnum, bucket);
      }
      bucket.push(ent);
    }
    const sbTokens =
      Array.isArray(ent.sanbornBlockTokens) && ent.sanbornBlockTokens.length > 0
        ? ent.sanbornBlockTokens
        : bnum !== null && bnum !== undefined
          ? [String(bnum)]
          : [];
    for (let t = 0; t < sbTokens.length; t++) {
      const tok = sbTokens[t];
      let tBucket = bySanbornBlockToken.get(tok);
      if (!tBucket) {
        tBucket = [];
        bySanbornBlockToken.set(tok, tBucket);
      }
      tBucket.push(ent);
    }
    const words = ent.haystack.match(/[a-z0-9]{3,}/g);
    if (words) {
      const seenPfx = new Set();
      for (let w = 0; w < words.length; w++) {
        const pfx = words[w].slice(0, 3);
        if (seenPfx.has(pfx)) continue;
        seenPfx.add(pfx);
        let pBucket = byWordPrefix3.get(pfx);
        if (!pBucket) {
          pBucket = [];
          byWordPrefix3.set(pfx, pBucket);
        }
        pBucket.push(ent);
      }
    }
  }

  return {
    validLegendKeys,
    keyEntries,
    byBlockNum,
    bySanbornBlockToken,
    byWordPrefix3,
    entries,
  };
}

function scoreHouseStreetMatch(ent, query) {
  const { houseNum, houseSuffix, streetNorm, parity } = query;
  if (houseNum === null || !streetNorm || !ent.streetNorm || ent.streetNorm.indexOf(streetNorm) === -1) {
    return -1;
  }
  if (ent.exactHouseNum === houseNum) {
    const suffixBonus = houseSuffix
      ? ent.houseSuffix === houseSuffix
        ? SEARCH_WEIGHTS.HOUSE_SUFFIX_MATCH_BONUS
        : 0
      : ent.houseSuffix === ""
        ? SEARCH_WEIGHTS.HOUSE_NO_SUFFIX_BONUS
        : 0;
    return (
      SEARCH_WEIGHTS.EXACT_HOUSE_BASE +
      suffixBonus -
      ent.tierRank * SEARCH_WEIGHTS.EXACT_HOUSE_TIER_PENALTY
    );
  }
  let best = -1;
  for (let r = 0; r < ent.ranges.length; r++) {
    const rng = ent.ranges[r];
    if (houseNum < rng.lo || houseNum > rng.hi) continue;
    const parityBonus =
      rng.parity === "both" || rng.parity === parity ? SEARCH_WEIGHTS.RANGE_PARITY_BONUS : 0;
    const storefrontBonus = rng.isExactStorefrontRange
      ? SEARCH_WEIGHTS.EXACT_STOREFRONT_RANGE_BONUS
      : 0;
    const candScore =
      SEARCH_WEIGHTS.RANGE_HOUSE_BASE +
      parityBonus +
      storefrontBonus -
      ent.tierRank * SEARCH_WEIGHTS.RANGE_HOUSE_TIER_PENALTY;
    if (candScore > best) best = candScore;
  }
  return best;
}

function scoreTextSearchMatch(ent, query) {
  const { qLower, tokens, tokenCount, primaryToken, houseNum, streetNorm } = query;
  const hay = ent.haystack;
  if (isMismatchedHouseStreetQuery(ent, houseNum, streetNorm) || hay.indexOf(primaryToken) === -1) {
    return -1;
  }
  let titleHits = 0;
  let aliasHits = 0;
  for (let t = 0; t < tokenCount; t++) {
    const tok = tokens[t];
    if (ent.titleLower.indexOf(tok) !== -1) {
      titleHits++;
    } else if (ent.aliasLower && ent.aliasLower.indexOf(tok) !== -1) {
      aliasHits++;
    }
  }
  const titleTokenBonus =
    titleHits * SEARCH_WEIGHTS.TITLE_TOKEN_BONUS +
    aliasHits * SEARCH_WEIGHTS.ALIAS_TOKEN_BONUS +
    (titleHits === tokenCount
      ? SEARCH_WEIGHTS.FULL_TITLE_MATCH_BONUS
      : titleHits + aliasHits === tokenCount
        ? SEARCH_WEIGHTS.FULL_TITLE_OR_ALIAS_BONUS
        : 0);
  if (tokenCount === 1 || hay.indexOf(qLower) !== -1) {
    const prefixBonus = ent.titleLower.startsWith(qLower) ? SEARCH_WEIGHTS.TITLE_PREFIX_BONUS : 0;
    return (
      SEARCH_WEIGHTS.TEXT_PHRASE_BASE +
      prefixBonus +
      titleTokenBonus -
      ent.tierRank * SEARCH_WEIGHTS.TEXT_TIER_PENALTY
    );
  }
  for (let t = 1; t < tokenCount; t++) {
    if (hay.indexOf(tokens[t]) === -1) return -1;
  }
  return (
    SEARCH_WEIGHTS.TEXT_ALL_TOKENS_BASE +
    titleTokenBonus -
    ent.tierRank * SEARCH_WEIGHTS.TEXT_TIER_PENALTY
  );
}

function scoreSearchEntry(ent, query) {
  const houseScore = scoreHouseStreetMatch(ent, query);
  return houseScore >= 0 ? houseScore : scoreTextSearchMatch(ent, query);
}

export function searchCatalog(rawQuery, options = {}) {
  if (typeof rawQuery !== "string") return [];
  const trimmed = rawQuery.trim();
  if (!trimmed) return [];

  const maxResults = options.maxResults || 14;
  const index = options.searchIndex || createSearchIndex(options);

  // 1. Exact case-sensitive 1-character 1891 Legend Key lookup ('A'..'Z' vs 'a'..'f')
  const keyQuery = parseLegendKeyQuery(trimmed, index.validLegendKeys);
  if (keyQuery) {
    const hit = index.keyEntries.get(keyQuery.key);
    return hit ? [hit] : [];
  }

  if (trimmed.length < 2) return [];

  const qLower = foldApostrophes(trimmed.toLowerCase());
  const blockQuery = parseSanbornBlockQuery(qLower);
  if (blockQuery) {
    const tokenKey = blockQuery.token;
    const tokenBucket =
      index.bySanbornBlockToken?.get(tokenKey) ||
      (/^\d+$/.test(tokenKey) ? index.byBlockNum.get(Number(tokenKey)) || [] : []);
    const filteredBucket = blockQuery.wardKey
      ? tokenBucket.filter((ent) => ent.wardKey === blockQuery.wardKey)
      : tokenBucket;
    const useBucket = filteredBucket.length > 0 ? filteredBucket : tokenBucket;
    const blockScored = useBucket
      .map((ent) => {
        const exactTokenBoost =
          ent.kind === "block" &&
          String(ent.payload?.sanbornBlock || ent.blockNum || "").toLowerCase() === tokenKey
            ? 25
            : 0;
        const downtownBoost = !blockQuery.wardKey && ent.blockNum !== null ? 18 : 0;
        const wardBoost = blockQuery.wardKey && ent.wardKey === blockQuery.wardKey ? 80 : 0;
        return {
          score: 920 + wardBoost + exactTokenBoost + downtownBoost - ent.tierRank * 30,
          ent,
        };
      })
      .sort((a, b) => b.score - a.score);
    const out = [];
    for (let i = 0; i < Math.min(maxResults, blockScored.length); i++) {
      out.push(blockScored[i].ent);
    }
    return out;
  }

  const houseMatch = trimmed.match(HOUSE_QUERY_RE);
  const queryHouseNum = houseMatch ? Number(houseMatch[1]) : null;
  const queryHouseSuffix = houseMatch
    ? String(houseMatch[2] || "").replace(/\s+/g, "").toLowerCase()
    : "";
  const queryStreetNorm = houseMatch ? normalizeStreetToken(houseMatch[3]) : "";
  const queryParity = queryHouseNum !== null ? (queryHouseNum % 2 === 0 ? "even" : "odd") : null;
  const tokens = qLower
    .split(/\s+/)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  const parsedQuery = {
    qLower,
    tokens,
    tokenCount: tokens.length,
    primaryToken: tokens[0] || qLower,
    houseNum: queryHouseNum,
    houseSuffix: queryHouseSuffix,
    streetNorm: queryStreetNorm,
    parity: queryParity,
  };

  const topScores = [];
  const topEnts = [];
  const insertTop = (score, ent) => {
    const len = topScores.length;
    if (len >= maxResults && score <= topScores[len - 1]) return;
    const nextLen = len < maxResults ? len + 1 : maxResults;
    let pos = len < maxResults ? len : maxResults - 1;
    while (pos > 0 && score > topScores[pos - 1]) {
      topScores[pos] = topScores[pos - 1];
      topEnts[pos] = topEnts[pos - 1];
      pos--;
    }
    topScores.length = nextLen;
    topEnts.length = nextLen;
    topScores[pos] = score;
    topEnts[pos] = ent;
  };

  const streetPfxWord = queryStreetNorm
    ? queryStreetNorm.split(/\s+/).find((w) => w.length >= 3 && /^[a-z0-9]{3}/.test(w))
    : null;
  const pfxCandidates = streetPfxWord ? index.byWordPrefix3.get(streetPfxWord.slice(0, 3)) : null;
  const candidatePool =
    queryHouseNum !== null && pfxCandidates && pfxCandidates.length > 0
      ? pfxCandidates
      : index.entries;

  const scorePool = (pool) => {
    for (let i = 0; i < pool.length; i++) {
      const ent = pool[i];
      const score = scoreSearchEntry(ent, parsedQuery);
      if (score > 0) {
        insertTop(score, ent);
      }
    }
  };

  scorePool(candidatePool);
  if (topEnts.length === 0 && candidatePool !== index.entries) {
    scorePool(index.entries);
  }

  return topEnts;
}

const BADGE_STYLES = {
  gold: { bg: "#fef3c7", fg: "#92400e" },
  terra: { bg: "#fee2e2", fg: "#991b1b" },
  sky: { bg: "#e0f2fe", fg: "#075985" },
  teal: { bg: "#ccfbf1", fg: "#115e59" },
  navy: { bg: "#dbeafe", fg: "#1e3a8a" },
  slate: { bg: "#e2e8f0", fg: "#334155" },
};

export function mountSearchController({
  inputEl,
  dropdownEl,
  getCatalog,
  onSelectResult,
}) {
  function closeDropdown() {
    dropdownEl.classList.remove("open");
  }

  function renderResults(items) {
    dropdownEl.replaceChildren();
    if (!items.length) {
      closeDropdown();
      return;
    }

    for (const item of items) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "search-item";
      btn.dataset.resultId = item.id;
      btn.dataset.resultKind = item.kind;

      const mainDiv = document.createElement("div");
      mainDiv.className = "search-item-main";

      const titleDiv = document.createElement("div");
      titleDiv.className = "search-item-title";
      titleDiv.textContent = item.title;

      const subDiv = document.createElement("div");
      subDiv.className = "search-item-sub";
      subDiv.textContent = item.subtitle;

      mainDiv.append(titleDiv, subDiv);

      const badgeSpan = document.createElement("span");
      badgeSpan.className = "search-badge";
      const colors = BADGE_STYLES[item.badgeTone] || BADGE_STYLES.slate;
      badgeSpan.style.backgroundColor = colors.bg;
      badgeSpan.style.color = colors.fg;
      badgeSpan.textContent = item.badge;

      btn.append(mainDiv, badgeSpan);
      btn.addEventListener("click", () => {
        closeDropdown();
        inputEl.value = item.title;
        if (typeof onSelectResult === "function") {
          onSelectResult(item);
        }
      });

      dropdownEl.appendChild(btn);
    }
    dropdownEl.classList.add("open");
  }

  function runQuery(rawQuery) {
    const items = searchCatalog(rawQuery, getCatalog());
    renderResults(items);
    return items;
  }

  const onInput = () => {
    runQuery(inputEl.value);
  };

  const onFocus = () => {
    if (inputEl.value.trim()) {
      runQuery(inputEl.value);
    }
  };

  const onKeyDown = (ev) => {
    if (ev.key === "Escape") {
      closeDropdown();
      inputEl.blur();
    } else if (ev.key === "Enter") {
      const items = searchCatalog(inputEl.value, getCatalog());
      if (items.length > 0) {
        closeDropdown();
        if (typeof onSelectResult === "function") {
          onSelectResult(items[0]);
        }
      }
    }
  };

  const onDocClick = (ev) => {
    if (!ev.target?.closest?.(".search-box")) {
      closeDropdown();
    }
  };

  const doc = inputEl?.ownerDocument || globalThis.document;
  inputEl.addEventListener("input", onInput);
  inputEl.addEventListener("focus", onFocus);
  inputEl.addEventListener("keydown", onKeyDown);
  doc?.addEventListener?.("click", onDocClick);

  function destroy() {
    closeDropdown();
    dropdownEl?.replaceChildren?.();
    inputEl.removeEventListener("input", onInput);
    inputEl.removeEventListener("focus", onFocus);
    inputEl.removeEventListener("keydown", onKeyDown);
    doc?.removeEventListener?.("click", onDocClick);
  }

  return { closeDropdown, runQuery, destroy };
}
