/**
 * Optional Zero-External Offline Asset Resolver for Pre-Bundled Static Deployments.
 *
 * When `globalThis.__PANORAMA_OFFLINE_MANIFEST__` is injected by a self-contained static build
 * (`scripts/build_offline_pages_bundle.py`), this module:
 * 1. Hydrates `eraManifest` with local DeepZoom `.dzi` tile metadata for matching panorama eras
 *    and hydrates every Sanborn sheet in `sanbornAtlas.sheets` with its local `assets/sanborn/*.jpg`.
 * 2. Resolves offline MapLibre vector/glyph/satellite templates against the active document URL
 *    while preserving literal `{z}/{x}/{y}` and `{fontstack}/{range}` placeholders.
 * 3. Intercepts Library of Congress IIIF crop URLs (`.../region/size/0/default.jpg`) and exposes
 *    `resolvePanoramaCrop({ eraId, cropRect, maxOutDim })` for both IIIF (`1891`, `1912`) and
 *    direct-image (`1873`) eras to render exact offscreen `<canvas>` crops directly from local
 *    DeepZoom tiles or decoded Sanborn JPEGs (with bounded LRU caches), while failing closed on
 *    any unmapped external `http(s)://` or `//` URL at runtime.
 * 4. Keeps zero-overhead no-op behavior in standard dev/CI builds when the manifest is absent.
 *
 * Strictly static ESM subset compatible with `scripts/pack_singlefile_x20.py` (zero `innerHTML`).
 */

const IIIF_IMAGE_URL_RE =
  /^(https?:\/\/[^/]+\/image-services\/iiif\/.+?)\/(full|\d+,\d+,\d+,\d+)\/(full|pct:[0-9.]+|\d+,|,\d+|\d+,\d+)\/0\/default\.jpg$/i;

const EXTERNAL_ORIGIN_URL_RE = /^(?:https?:)?\/\//i;

export const DEFAULT_MAX_CROP_DIM = 1280;

// Level 8 spans 256 px on the longest side; descending below level 8 blurs small engraving crops,
// while the 0.95 floor avoids oversampling a coarser level by more than ~5%.
const MIN_DZI_CROP_LEVEL = 8;
const DZI_DOWNSCALE_COVERAGE_FLOOR = 0.95;

export function getOfflineAssetManifest(globalTarget = globalThis) {
  const m = globalTarget?.__PANORAMA_OFFLINE_MANIFEST__;
  return m && typeof m === "object" ? m : null;
}

export function resolveRelativeBaseHref(locationHref = globalThis.location?.href || "") {
  try {
    const u = new URL("./", locationHref || "http://localhost/");
    return u.href.endsWith("/") ? u.href : `${u.href}/`;
  } catch (_err) {
    return "";
  }
}

export function resolveTemplateAgainstBase(template, locationHref = globalThis.location?.href || "") {
  if (!template || typeof template !== "string") return "";
  if (/^https?:\/\//i.test(template)) return template;
  const base = resolveRelativeBaseHref(locationHref);
  return base ? `${base}${template.replace(/^\/+/, "")}` : template;
}

export function resolveOfflineSkylineConfig(skyline, locationHref = globalThis.location?.href || "") {
  if (!skyline || typeof skyline !== "object") return null;
  return {
    ...skyline,
    glyphsUrl: skyline.glyphsUrl ? resolveTemplateAgainstBase(skyline.glyphsUrl, locationHref) : "",
    vectorTilesUrl: skyline.vectorTilesUrl
      ? resolveTemplateAgainstBase(skyline.vectorTilesUrl, locationHref)
      : "",
    satTilesUrl: skyline.satTilesUrl ? resolveTemplateAgainstBase(skyline.satTilesUrl, locationHref) : "",
  };
}

export function buildLocalDziTileSource(panoramaMeta) {
  if (!panoramaMeta || !panoramaMeta.tilesUrl || !Array.isArray(panoramaMeta.size)) {
    return null;
  }
  const rawW = Number(panoramaMeta.size[0]);
  const rawH = Number(panoramaMeta.size[1]);
  if (!(rawW > 0 && rawH > 0)) return null;
  const w = Math.max(64, Math.round(rawW));
  const h = Math.max(64, Math.round(rawH));
  const tilesUrl = panoramaMeta.tilesUrl.endsWith("/")
    ? panoramaMeta.tilesUrl
    : `${panoramaMeta.tilesUrl}/`;
  return {
    Image: {
      xmlns: "http://schemas.microsoft.com/deepzoom/2008",
      Url: tilesUrl,
      Format: panoramaMeta.format || "jpg",
      Overlap: String(panoramaMeta.overlap ?? 1),
      TileSize: String(panoramaMeta.tileSize ?? 512),
      Size: {
        Width: String(w),
        Height: String(h),
      },
    },
  };
}

function normalizeSourceUrl(url) {
  return typeof url === "string" ? url.trim().replace(/\/+$/, "") : "";
}

function panoramaMetaMatchesEraSource(eraManifest, meta) {
  if (!eraManifest || !meta || typeof meta !== "object") return false;
  const eraBase = normalizeSourceUrl(eraManifest.iiifBaseUrl);
  const eraMaster = normalizeSourceUrl(eraManifest.masterImageUrl);
  const metaBase = normalizeSourceUrl(meta.iiifBaseUrl);
  const metaMaster = normalizeSourceUrl(meta.masterImageUrl);
  const metaMode = typeof meta.sourceMode === "string" ? meta.sourceMode.trim() : "";

  if (eraBase) {
    if (metaMode && metaMode !== "iiif") return false;
    if (metaMaster) return false;
    return !metaBase || eraBase === metaBase;
  }
  if (eraMaster) {
    if (metaMode && metaMode !== "direct" && metaMode !== "direct_image") return false;
    if (metaBase) return false;
    return Boolean(metaMaster && eraMaster === metaMaster);
  }
  return false;
}

function findMatchingOfflinePanoramaMeta(eraManifest, manifest) {
  if (!eraManifest || !manifest || typeof manifest !== "object") return null;
  const eraId = typeof eraManifest.id === "string" ? eraManifest.id.trim() : "";
  const eraBase = normalizeSourceUrl(eraManifest.iiifBaseUrl);
  const eraMaster = normalizeSourceUrl(eraManifest.masterImageUrl);
  const panoramas =
    manifest.panoramas && typeof manifest.panoramas === "object" && !Array.isArray(manifest.panoramas)
      ? manifest.panoramas
      : null;

  if (panoramas) {
    if (eraId && Object.hasOwn(panoramas, eraId)) {
      const byId = panoramas[eraId];
      if (panoramaMetaMatchesEraSource(eraManifest, byId)) {
        return byId;
      }
    }
    if (eraBase) {
      for (const meta of Object.values(panoramas)) {
        if (
          meta &&
          typeof meta === "object" &&
          !normalizeSourceUrl(meta.masterImageUrl) &&
          normalizeSourceUrl(meta.iiifBaseUrl) === eraBase
        ) {
          return meta;
        }
      }
    }
    if (eraMaster) {
      for (const meta of Object.values(panoramas)) {
        if (
          meta &&
          typeof meta === "object" &&
          !normalizeSourceUrl(meta.iiifBaseUrl) &&
          normalizeSourceUrl(meta.masterImageUrl) === eraMaster
        ) {
          return meta;
        }
      }
    }
  }

  // Backward-compatible v1 fallback to `manifest.westyard`: allow ONLY on exact non-empty
  // `iiifBaseUrl` match, or for legacy v1 manifests (`!manifest.panoramas`) targeting 1891 IIIF.
  const wy = manifest.westyard;
  if (wy && typeof wy === "object" && !eraMaster) {
    const wyBase = normalizeSourceUrl(wy.iiifBaseUrl);
    if (eraBase && wyBase && eraBase === wyBase) {
      return wy;
    }
    if (!panoramas && (!eraId || eraId === "1891") && (!eraBase || !wyBase)) {
      return wy;
    }
  }
  return null;
}

export function applyOfflineManifestToPacks({ eraManifest, sanbornAtlas, manifest } = {}) {
  if (!manifest || typeof manifest !== "object") return false;
  let applied = false;

  const panoMeta = findMatchingOfflinePanoramaMeta(eraManifest, manifest);
  if (eraManifest && panoMeta) {
    if (panoMeta.thumbUrl) {
      eraManifest.localThumbUrl = panoMeta.thumbUrl;
      applied = true;
    }
    const dziSpec = buildLocalDziTileSource(panoMeta);
    if (dziSpec) {
      eraManifest.localDziTileSource = dziSpec;
      applied = true;
    }
  }

  if (sanbornAtlas && Array.isArray(sanbornAtlas.sheets) && manifest.sanbornSheets) {
    for (const sh of sanbornAtlas.sheets) {
      const entry = sh?.id ? manifest.sanbornSheets[sh.id] : null;
      if (entry?.url) {
        sh.localImageUrl = entry.url;
        applied = true;
      }
    }
  }

  return applied;
}

export function parseIiifImageUrl(url) {
  if (typeof url !== "string" || !url) return null;
  const match = IIIF_IMAGE_URL_RE.exec(url.trim());
  if (!match) return null;
  const baseUrl = match[1].replace(/\/+$/, "");
  const regionStr = match[2];
  const sizeStr = match[3];
  let region = null;
  if (regionStr !== "full") {
    const parts = regionStr.split(",").map((v) => Number(v));
    if (parts.length !== 4 || parts.some((v) => !Number.isFinite(v))) return null;
    region = parts;
  }
  return { baseUrl, region, sizeStr };
}

export function computeOutputDimensionsFromIiifSize(
  sizeStr,
  srcW,
  srcH,
  maxOutDim = DEFAULT_MAX_CROP_DIM
) {
  const safeSrcW = Math.max(1, Number(srcW) || 1);
  const safeSrcH = Math.max(1, Number(srcH) || 1);
  let outW = safeSrcW;
  let outH = safeSrcH;

  if (sizeStr && sizeStr !== "full") {
    if (sizeStr.startsWith("pct:")) {
      const pct = Number(sizeStr.slice(4));
      if (Number.isFinite(pct) && pct > 0) {
        outW = Math.max(16, Math.round((safeSrcW * pct) / 100));
        outH = Math.max(16, Math.round((safeSrcH * pct) / 100));
      }
    } else if (sizeStr.includes(",")) {
      const [wPart, hPart] = sizeStr.split(",");
      const reqW = wPart ? Number(wPart) : null;
      const reqH = hPart ? Number(hPart) : null;
      if (Number.isFinite(reqW) && reqW > 0 && Number.isFinite(reqH) && reqH > 0) {
        outW = Math.round(reqW);
        outH = Math.round(reqH);
      } else if (Number.isFinite(reqW) && reqW > 0) {
        outW = Math.round(reqW);
        outH = Math.max(16, Math.round((reqW * safeSrcH) / safeSrcW));
      } else if (Number.isFinite(reqH) && reqH > 0) {
        outH = Math.round(reqH);
        outW = Math.max(16, Math.round((reqH * safeSrcW) / safeSrcH));
      }
    }
  }

  const maxSide = Math.max(outW, outH);
  if (maxSide > maxOutDim) {
    const s = maxOutDim / maxSide;
    outW = Math.max(16, Math.round(outW * s));
    outH = Math.max(16, Math.round(outH * s));
  }
  return [Math.max(16, outW), Math.max(16, outH)];
}

export function computeDziLevelDims(fullW, fullH, maxLevel, targetLevel) {
  let w = Math.max(1, Math.round(fullW));
  let h = Math.max(1, Math.round(fullH));
  const steps = Math.max(0, Math.round(maxLevel) - Math.round(targetLevel));
  for (let i = 0; i < steps; i++) {
    w = Math.max(1, Math.ceil(w / 2));
    h = Math.max(1, Math.ceil(h / 2));
  }
  return [w, h];
}

export function pickDziLevelForCrop(cropW, outW, maxLevel) {
  let level = Math.max(0, Math.round(maxLevel));
  const desired = Math.max(16, Number(outW) || 420);
  const srcW = Math.max(16, Number(cropW) || desired);
  while (
    level > MIN_DZI_CROP_LEVEL &&
    srcW / Math.pow(2, maxLevel - (level - 1)) >= desired * DZI_DOWNSCALE_COVERAGE_FLOOR
  ) {
    level -= 1;
  }
  return level;
}

function lruGet(map, key) {
  if (!map.has(key)) return undefined;
  const val = map.get(key);
  map.delete(key);
  map.set(key, val);
  return val;
}

function lruSet(map, key, val, limit) {
  if (map.has(key)) map.delete(key);
  map.set(key, val);
  while (map.size > limit) {
    const oldest = map.keys().next().value;
    map.delete(oldest);
  }
}

export function createOfflineIiifCropResolver({
  manifest,
  doc = globalThis.document,
  ImageCtor = globalThis.Image,
  maxSheetCache = 12,
  maxTileCache = 72,
  maxCropCache = 64,
  jpegQuality = 0.88,
} = {}) {
  const byBaseUrl = new Map();
  const byEraId = new Map();

  const registerPanoramaDzi = (meta, explicitEraId = "") => {
    if (!meta || typeof meta !== "object" || !meta.tilesUrl) return;
    const keyEra = String(explicitEraId || meta.eraId || "").trim();
    if (keyEra && !byEraId.has(keyEra)) {
      byEraId.set(keyEra, meta);
    }
    const base = normalizeSourceUrl(meta.iiifBaseUrl);
    if (base && !byBaseUrl.has(base)) {
      byBaseUrl.set(base, {
        kind: "panorama",
        meta,
      });
    }
  };
  if (manifest?.panoramas && typeof manifest.panoramas === "object" && !Array.isArray(manifest.panoramas)) {
    for (const [eraIdKey, meta] of Object.entries(manifest.panoramas)) {
      registerPanoramaDzi(meta, eraIdKey);
    }
  }
  registerPanoramaDzi(manifest?.westyard, manifest?.westyard?.eraId || "1891");

  if (manifest?.sanbornSheets && typeof manifest.sanbornSheets === "object") {
    for (const [sheetId, meta] of Object.entries(manifest.sanbornSheets)) {
      const base = normalizeSourceUrl(meta?.iiifBaseUrl);
      if (base && meta?.url) {
        byBaseUrl.set(base, {
          kind: "sanborn",
          sheetId,
          meta,
        });
      }
    }
  }

  const sheetImgCache = new Map();
  const tileImgCache = new Map();
  const cropDataCache = new Map();

  function loadImageCached(cacheMap, limit, srcUrl) {
    const hit = lruGet(cacheMap, srcUrl);
    if (hit) return hit;
    if (typeof ImageCtor !== "function") {
      return Promise.reject(new Error("Image constructor unavailable"));
    }
    let img;
    let settledSyncError = false;
    const promise = new Promise((resolve, reject) => {
      img = new ImageCtor();
      img.decoding = "async";
      img.onload = () => resolve(img);
      img.onerror = () => {
        if (cacheMap.get(srcUrl) === promise) {
          cacheMap.delete(srcUrl);
        }
        settledSyncError = true;
        reject(new Error(`Failed to load local asset ${srcUrl}`));
      };
    });
    lruSet(cacheMap, srcUrl, promise, limit);
    img.src = srcUrl;
    if (settledSyncError && cacheMap.get(srcUrl) === promise) {
      cacheMap.delete(srcUrl);
    }
    return promise;
  }

  async function renderSanbornCrop(meta, region, sizeStr) {
    const img = await loadImageCached(sheetImgCache, maxSheetCache, meta.url);
    const natW = Math.max(1, img.naturalWidth || meta.naturalSize?.[0] || 1);
    const natH = Math.max(1, img.naturalHeight || meta.naturalSize?.[1] || 1);
    const masterW = Math.max(1, Number(meta.imageSize?.[0]) || natW);
    const masterH = Math.max(1, Number(meta.imageSize?.[1]) || natH);

    const [cx, cy, cw, ch] = region || [0, 0, masterW, masterH];
    const [outW, outH] = computeOutputDimensionsFromIiifSize(
      sizeStr,
      cw,
      ch,
      DEFAULT_MAX_CROP_DIM
    );

    const sx = Math.max(0, Math.min(natW - 1, (cx / masterW) * natW));
    const sy = Math.max(0, Math.min(natH - 1, (cy / masterH) * natH));
    const sw = Math.max(1, Math.min(natW - sx, (cw / masterW) * natW));
    const sh = Math.max(1, Math.min(natH - sy, (ch / masterH) * natH));

    const canvas = doc.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return meta.url;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);
    return canvas.toDataURL("image/jpeg", jpegQuality);
  }

  async function renderPanoramaDziCrop(meta, region, sizeStr) {
    const fullW = Number(meta.size?.[0]);
    const fullH = Number(meta.size?.[1]);
    if (!(fullW > 0 && fullH > 0)) {
      if (meta.thumbUrl) return meta.thumbUrl;
      throw new Error("Offline panorama metadata missing valid size");
    }
    const tileSize = Math.max(64, Number(meta.tileSize) || 512);
    const overlap = Math.max(0, Number(meta.overlap ?? 1));
    const maxLevel = Number.isFinite(meta.maxLevel)
      ? Math.round(meta.maxLevel)
      : Math.ceil(Math.log2(Math.max(fullW, fullH)));
    const fmt = meta.format || "jpg";
    const tilesUrl = meta.tilesUrl.endsWith("/") ? meta.tilesUrl : `${meta.tilesUrl}/`;

    const [cx, cy, cw, ch] = region || [0, 0, fullW, fullH];
    const [outW, outH] = computeOutputDimensionsFromIiifSize(
      sizeStr,
      cw,
      ch,
      DEFAULT_MAX_CROP_DIM
    );
    const level = pickDziLevelForCrop(cw, outW, maxLevel);
    const [lvlW, lvlH] = computeDziLevelDims(fullW, fullH, maxLevel, level);

    const scaleX = lvlW / fullW;
    const scaleY = lvlH / fullH;
    const lx0 = Math.max(0, Math.min(lvlW - 1, cx * scaleX));
    const ly0 = Math.max(0, Math.min(lvlH - 1, cy * scaleY));
    const lw = Math.max(1, Math.min(lvlW - lx0, cw * scaleX));
    const lh = Math.max(1, Math.min(lvlH - ly0, ch * scaleY));

    const maxCols = Math.ceil(lvlW / tileSize);
    const maxRows = Math.ceil(lvlH / tileSize);
    const col0 = Math.max(0, Math.floor(lx0 / tileSize));
    const col1 = Math.min(maxCols - 1, Math.floor((lx0 + lw - 0.001) / tileSize));
    const row0 = Math.max(0, Math.floor(ly0 / tileSize));
    const row1 = Math.min(maxRows - 1, Math.floor((ly0 + lh - 0.001) / tileSize));

    const tileCoords = [];
    for (let col = col0; col <= col1; col++) {
      for (let row = row0; row <= row1; row++) {
        tileCoords.push([col, row]);
      }
    }

    const tileImgs = await Promise.all(
      tileCoords.map(([col, row]) =>
        loadImageCached(tileImgCache, maxTileCache, `${tilesUrl}${level}/${col}_${row}.${fmt}`)
      )
    );

    const canvas = doc.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      if (meta.thumbUrl) return meta.thumbUrl;
      throw new Error("2D canvas context unavailable for offline panorama crop");
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";

    const dstScaleX = outW / lw;
    const dstScaleY = outH / lh;

    for (let i = 0; i < tileCoords.length; i++) {
      const [col, row] = tileCoords[i];
      const tImg = tileImgs[i];
      const tileOriginX = col * tileSize - (col > 0 ? overlap : 0);
      const tileOriginY = row * tileSize - (row > 0 ? overlap : 0);
      const tileW = tImg.naturalWidth || tileSize;
      const tileH = tImg.naturalHeight || tileSize;
      const dx = (tileOriginX - lx0) * dstScaleX;
      const dy = (tileOriginY - ly0) * dstScaleY;
      const dw = tileW * dstScaleX;
      const dh = tileH * dstScaleY;
      ctx.drawImage(tImg, dx, dy, dw, dh);
    }

    return canvas.toDataURL("image/jpeg", jpegQuality);
  }

  function canResolve(url) {
    const parsed = parseIiifImageUrl(url);
    return Boolean(parsed && byBaseUrl.has(parsed.baseUrl));
  }

  function resolvePanoramaCrop({ eraId, cropRect, maxOutDim = DEFAULT_MAX_CROP_DIM } = {}) {
    const cleanEraId = String(eraId || "").trim();
    const meta = cleanEraId ? byEraId.get(cleanEraId) || null : null;
    if (!meta) {
      return Promise.reject(new Error(`Unmapped offline panorama era: ${cleanEraId || "(empty)"}`));
    }
    if (
      !Array.isArray(cropRect) ||
      cropRect.length < 4 ||
      !cropRect.slice(0, 4).every((n) => Number.isFinite(Number(n)))
    ) {
      return Promise.reject(new Error(`Invalid cropRect for offline panorama era: ${cleanEraId}`));
    }
    const cx = Math.max(0, Math.round(Number(cropRect[0])));
    const cy = Math.max(0, Math.round(Number(cropRect[1])));
    const cw = Math.max(1, Math.round(Number(cropRect[2])));
    const ch = Math.max(1, Math.round(Number(cropRect[3])));
    const requestedDim = Math.max(
      32,
      Math.min(DEFAULT_MAX_CROP_DIM, Math.round(Number(maxOutDim) || DEFAULT_MAX_CROP_DIM))
    );
    const nativeLongest = Math.max(cw, ch);
    const dim = nativeLongest >= 32 ? Math.min(requestedDim, nativeLongest) : requestedDim;
    const cacheKey = `pano:${cleanEraId}:${cx},${cy},${cw},${ch}:${dim}`;
    const cached = lruGet(cropDataCache, cacheKey);
    if (cached) return Promise.resolve(cached);
    const sizeStr = cw >= ch ? `${dim},` : `,${dim}`;
    return renderPanoramaDziCrop(meta, [cx, cy, cw, ch], sizeStr).then((dataUrl) => {
      if (!dataUrl) {
        throw new Error(`Empty offline panorama crop result for era ${cleanEraId}`);
      }
      lruSet(cropDataCache, cacheKey, dataUrl, maxCropCache);
      return dataUrl;
    });
  }

  function resolveUrl(url) {
    const cached = lruGet(cropDataCache, url);
    if (cached) return cached;
    const parsed = parseIiifImageUrl(url);
    if (!parsed) {
      if (typeof url === "string" && EXTERNAL_ORIGIN_URL_RE.test(url.trim())) {
        return Promise.reject(new Error("Unmapped external archival asset in offline mode"));
      }
      return url;
    }
    const target = byBaseUrl.get(parsed.baseUrl);
    if (!target) {
      if (EXTERNAL_ORIGIN_URL_RE.test(url.trim())) {
        return Promise.reject(new Error(`Unmapped offline IIIF base: ${parsed.baseUrl}`));
      }
      return url;
    }
    return (
      target.kind === "panorama"
        ? renderPanoramaDziCrop(target.meta, parsed.region, parsed.sizeStr)
        : renderSanbornCrop(target.meta, parsed.region, parsed.sizeStr)
    ).then((dataUrl) => {
      if (!dataUrl) {
        throw new Error(`Empty offline crop result for ${parsed.baseUrl}`);
      }
      lruSet(cropDataCache, url, dataUrl, maxCropCache);
      return dataUrl;
    });
  }

  return { canResolve, resolveUrl, resolvePanoramaCrop };
}
