/**
 * Domain-Neutral Library of Congress IIIF Image API v2 Tile Source & OpenSeadragon
 * Throttling Resilience Configuration.
 *
 * Keeps generic IIIF v2 descriptor construction and shared OpenSeadragon network retry
 * helpers decoupled from era- or atlas-specific indexes so both `lithograph/osdController.js`
 * and `sanborn/sanbornController.js` stay laterally isolated.
 *
 * Strictly static ESM subset compatible with `scripts/pack_singlefile_x20.py`.
 */

export const LOC_OSD_RESILIENCE_OPTIONS = Object.freeze({
  crossOriginPolicy: "Anonymous",
  imageLoaderLimit: 2,
  tileRetryMax: 3,
  tileRetryDelay: 1200,
  timeout: 25000,
});

/**
 * Build an inline IIIF Image API 2.0 tileSource descriptor for Library of Congress
 * `tile.loc.gov` images when `info.json` fails due to transient throttling or CORS drops.
 * Requires explicit positive `[width, height]` dimensions so non-Sanborn panoramas never
 * silently inherit Sanborn sheet pixel sizes.
 */
export function buildInlineIiifTileSource(iiifBaseUrl, imageSize) {
  const base = String(iiifBaseUrl || "").replace(/\/+$/, "");
  const w = Number(imageSize?.[0]);
  const h = Number(imageSize?.[1]);
  if (!base || !(w > 0) || !(h > 0)) return null;
  return {
    "@context": "http://iiif.io/api/image/2/context.json",
    "@id": base,
    protocol: "http://iiif.io/api/image",
    width: Math.max(64, Math.round(w)),
    height: Math.max(64, Math.round(h)),
    tiles: [{ width: 512, scaleFactors: [1, 2, 4, 8, 16, 32] }],
    profile: ["http://iiif.io/api/image/2/level2.json"],
  };
}

/**
 * Resolve a canonical string key for an OpenSeadragon tileSource or layer option
 * (string info.json URL, `{ type: "image", url }`, inline IIIF `{ "@id" }`, or wrapped layer).
 */
export function getOsdTileSourceKey(source) {
  if (!source) return null;
  if (typeof source === "string") return source;
  if (typeof source === "object") {
    if (typeof source.url === "string" && source.url) return source.url;
    if (typeof source["@id"] === "string" && source["@id"]) return source["@id"];
    if (source.tileSource) return getOsdTileSourceKey(source.tileSource);
  }
  return null;
}

export function extractOsdFailedTileSource(ev) {
  return (
    getOsdTileSourceKey(ev?.options?.tileSource) ||
    getOsdTileSourceKey(ev?.source) ||
    null
  );
}

export function buildFullWidthTiledLayer(tileSource) {
  return {
    tileSource,
    width: 1,
    x: 0,
    y: 0,
    opacity: 1,
  };
}

function isValidHttpsUrl(url) {
  return typeof url === "string" && url.trim().startsWith("https://");
}

/**
 * Resolve the primary archival provenance link `{ href, label }` for an era manifest.
 * Supports non-LOC archives (`sourceResourceUrl` + `sourceLabel`, e.g., Texas GLO / Wikimedia
 * Commons for 1873) as well as Library of Congress panoramas (`locResourceUrl`).
 */
export function resolveEraSourceLink(eraManifest) {
  if (!eraManifest || typeof eraManifest !== "object") return null;
  const eraYear = eraManifest.year || eraManifest.id || "";
  const sourceUrl = isValidHttpsUrl(eraManifest.sourceResourceUrl)
    ? eraManifest.sourceResourceUrl.trim()
    : "";
  const locUrl = isValidHttpsUrl(eraManifest.locResourceUrl)
    ? eraManifest.locResourceUrl.trim()
    : "";
  const href = sourceUrl || locUrl;
  if (!href) return null;
  const customLabel =
    typeof eraManifest.sourceLabel === "string" ? eraManifest.sourceLabel.trim() : "";
  if (customLabel) {
    return { href, label: customLabel };
  }
  if (!sourceUrl && locUrl) {
    return { href, label: eraYear ? `LOC ${eraYear} Print` : "LOC Print" };
  }
  return { href, label: eraYear ? `Archival ${eraYear} Print` : "Archival Print" };
}

/**
 * Resolve an explicit mode-tagged OpenSeadragon layer plan for an era manifest.
 *
 * Modes:
 * - `"offline"`: Strictly uses `localThumbUrl` / `localDziTileSource`; fails closed with zero
 *   external URLs when `offlineMode` is true and offline metadata is absent or mismatched.
 * - `"iiif"`: Loads `iiifThumbPct12Url` followed by `iiifInfoUrl` with one-shot inline IIIF fallback.
 * - `"direct_image"`: Loads `thumbImageUrl || masterImageUrl` followed by `masterImageUrl`
 *   (omitting duplicate layer mounts when `thumbImageUrl` is absent or equals `masterImageUrl`).
 * - `"none"`: No valid image source configured.
 */
export function resolvePanoramaOsdPlan(eraManifest, { offlineMode = false } = {}) {
  if (!eraManifest || typeof eraManifest !== "object") {
    return {
      mode: "none",
      initialLayer: null,
      deepZoomLayer: null,
      inlineIiifFallback: null,
      directFallbackLayer: null,
    };
  }

  const localThumb =
    typeof eraManifest.localThumbUrl === "string" ? eraManifest.localThumbUrl.trim() : "";
  const localDzi =
    eraManifest.localDziTileSource && typeof eraManifest.localDziTileSource === "object"
      ? eraManifest.localDziTileSource
      : null;

  if (offlineMode || localThumb || localDzi) {
    if (localThumb) {
      const dziLayer = localDzi ? buildFullWidthTiledLayer(localDzi) : null;
      return {
        mode: "offline",
        initialLayer: buildFullWidthTiledLayer({
          type: "image",
          url: localThumb,
          crossOriginPolicy: "Anonymous",
        }),
        deepZoomLayer: dziLayer,
        inlineIiifFallback: null,
        directFallbackLayer: dziLayer,
      };
    }
    if (localDzi) {
      return {
        mode: "offline",
        initialLayer: buildFullWidthTiledLayer(localDzi),
        deepZoomLayer: null,
        inlineIiifFallback: null,
        directFallbackLayer: null,
      };
    }
    return {
      mode: "offline",
      initialLayer: null,
      deepZoomLayer: null,
      inlineIiifFallback: null,
      directFallbackLayer: null,
    };
  }

  const iiifBase = isValidHttpsUrl(eraManifest.iiifBaseUrl) ? eraManifest.iiifBaseUrl.trim() : "";
  const iiifInfo = isValidHttpsUrl(eraManifest.iiifInfoUrl) ? eraManifest.iiifInfoUrl.trim() : "";
  const iiifThumb = isValidHttpsUrl(eraManifest.iiifThumbPct12Url)
    ? eraManifest.iiifThumbPct12Url.trim()
    : "";
  if (iiifBase && iiifInfo) {
    const inlineFallback = buildInlineIiifTileSource(iiifBase, eraManifest.imageSize);
    if (iiifThumb) {
      return {
        mode: "iiif",
        initialLayer: buildFullWidthTiledLayer({
          type: "image",
          url: iiifThumb,
          crossOriginPolicy: "Anonymous",
        }),
        deepZoomLayer: buildFullWidthTiledLayer(iiifInfo),
        inlineIiifFallback: inlineFallback,
        directFallbackLayer: null,
      };
    }
    return {
      mode: "iiif",
      initialLayer: buildFullWidthTiledLayer(iiifInfo),
      deepZoomLayer: null,
      inlineIiifFallback: inlineFallback,
      directFallbackLayer: null,
    };
  }

  const masterUrl = isValidHttpsUrl(eraManifest.masterImageUrl)
    ? eraManifest.masterImageUrl.trim()
    : "";
  const thumbUrl = isValidHttpsUrl(eraManifest.thumbImageUrl)
    ? eraManifest.thumbImageUrl.trim()
    : "";
  if (masterUrl) {
    const initialUrl = thumbUrl || masterUrl;
    const distinctMasterLayer =
      initialUrl !== masterUrl
        ? buildFullWidthTiledLayer({
            type: "image",
            url: masterUrl,
            crossOriginPolicy: "Anonymous",
          })
        : null;
    return {
      mode: "direct_image",
      initialLayer: buildFullWidthTiledLayer({
        type: "image",
        url: initialUrl,
        crossOriginPolicy: "Anonymous",
      }),
      deepZoomLayer: distinctMasterLayer,
      inlineIiifFallback: null,
      directFallbackLayer: distinctMasterLayer,
    };
  }

  return {
    mode: "none",
    initialLayer: null,
    deepZoomLayer: null,
    inlineIiifFallback: null,
    directFallbackLayer: null,
  };
}
