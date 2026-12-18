/**
 * Pure Zero-DOM Historical City Directory Text Normalization & Statutory Commercial Filter.
 *
 * Driven directly from `scripts/privacy_schema_contract.json` (`schemaCatalogs.js`) so offline
 * Python ETL (`scripts/privacy_and_hygiene.py`) and runtime JS (`inspectorCard.js`,
 * `schemaValidator.js`) apply identical OCR repairs and `<= 1926` commercial-only filtering
 * without coupling spatial-hash geometry (`buildingIndex.js`) to text regexes.
 */

import {
  ALLOWED_DIRECTORY_KIND_PATTERN,
  CITY_DIR_MAX_YEAR,
  COMMERCIAL_DIR_KEYWORD_PATTERN,
  CONFIDENTIAL_OWNER_PATTERN,
  DIRECTORY_OCR_REPLACEMENTS,
  DIRECTORY_RESIDENT_KIND,
  RESIDENTIAL_DIR_CASE_SENSITIVE_PATTERN,
  RESIDENTIAL_DIR_OCCUPANT_PATTERN,
  RESIDENTIAL_ROLE_PREFIX_PATTERN,
} from "./schemaCatalogs.js";

const ALLOWED_DIRECTORY_KIND_RE = new RegExp(ALLOWED_DIRECTORY_KIND_PATTERN);
const COMMERCIAL_DIR_RE = new RegExp(COMMERCIAL_DIR_KEYWORD_PATTERN, "i");
const CONFIDENTIAL_OWNER_RE = new RegExp(CONFIDENTIAL_OWNER_PATTERN, "i");
const RESIDENTIAL_DIR_CS_RE = new RegExp(RESIDENTIAL_DIR_CASE_SENSITIVE_PATTERN);
const RESIDENTIAL_DIR_RE = new RegExp(RESIDENTIAL_DIR_OCCUPANT_PATTERN, "i");
const RESIDENTIAL_ROLE_RE = new RegExp(RESIDENTIAL_ROLE_PREFIX_PATTERN);
const COMPILED_OCR_REPLACEMENTS = DIRECTORY_OCR_REPLACEMENTS.map(([pattern, replacement]) => [
  new RegExp(pattern, "g"),
  replacement,
]);

function cleanText(val) {
  if (val === null || val === undefined) return "";
  return String(val)
    .replace(/\u2014/g, " - ")
    .replace(/\u2013/g, "-")
    .replace(/\s+/g, " ")
    .trim();
}

export function cleanDirectorySnippet(val) {
  let cleaned = cleanText(val);
  if (!cleaned) return "";
  for (let i = 0; i < COMPILED_OCR_REPLACEMENTS.length; i++) {
    const [patRe, repl] = COMPILED_OCR_REPLACEMENTS[i];
    cleaned = cleaned.replace(patRe, repl);
  }
  return cleanText(cleaned);
}

function hasResidentialMarker(text) {
  return Boolean(
    text &&
      (RESIDENTIAL_ROLE_RE.test(text) ||
        RESIDENTIAL_DIR_CS_RE.test(text) ||
        RESIDENTIAL_DIR_RE.test(text))
  );
}

export function isCommercialDirectoryListing(snippet, kind = "") {
  const cleanSnip = cleanDirectorySnippet(snippet);
  const cleanKind = cleanText(kind);
  if (!cleanSnip || cleanKind === DIRECTORY_RESIDENT_KIND) return false;
  if (cleanKind && !ALLOWED_DIRECTORY_KIND_RE.test(cleanKind)) return false;
  if (CONFIDENTIAL_OWNER_RE.test(cleanSnip) || (cleanKind && CONFIDENTIAL_OWNER_RE.test(cleanKind))) {
    return false;
  }
  if (hasResidentialMarker(cleanSnip) || hasResidentialMarker(cleanKind)) return false;
  return COMMERCIAL_DIR_RE.test(cleanSnip);
}

export function isSafeCommercialCitation(citation) {
  const cleanCite = cleanText(citation);
  if (!cleanCite) return true;
  if (cleanCite.includes('"')) return false;
  const years = cleanCite.match(/\b(?:18|19|20)\d{2}\b/g);
  if (years && years.some((y) => Number(y) > CITY_DIR_MAX_YEAR)) return false;
  if (CONFIDENTIAL_OWNER_RE.test(cleanCite)) return false;
  if (hasResidentialMarker(cleanCite)) return false;
  return true;
}
