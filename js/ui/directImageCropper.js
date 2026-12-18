/**
 * Standalone Two-Tier Direct-Image Panorama Cropper for Non-IIIF Archival Prints
 * (e.g., 1873 Augustus Koch Texas GLO / Wikimedia Commons scan in online / x20web modes).
 *
 * Implements the unified PanoramaCropProvider port (`resolvePanoramaCrop({ eraId, cropRect, maxOutDim })`)
 * identically to `offlineAssets.js`'s local DZI cropper while keeping peak browser memory low:
 * 1. Tier 1 (Zero-Network Live Canvas): For loupe crops (`maxOutDim <= 480`), attempts synchronous
 *    capture from the painted OpenSeadragon canvas first.
 * 2. Tier 2 (Bounded Cached Thumbnail): Decodes `eraManifest.thumbImageUrl` (`1920 px`) once with
 *    `crossOrigin = "anonymous"` and `referrerPolicy = "no-referrer"` for off-screen loupe crops,
 *    avoiding a ~266 MB full-resolution RGBA decode during routine browsing.
 * 3. Tier 3 (Lazy Deduplicated Master): Lazily decodes `eraManifest.masterImageUrl` only when the
 *    user requests a high-resolution lightbox enlargement (`maxOutDim > 480`), deduplicating
 *    concurrent loads, cancelling on `AbortSignal` / `destroy()`, and catching opaque-origin CORS
 *    or CSP `SecurityError` cleanly with zero uncaught console errors.
 *
 * Strictly static ESM subset compatible with `scripts/pack_singlefile_x20.py` (zero `innerHTML`).
 */

const LOUPE_TIER_MAX_DIM = 480;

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

function computeCropOutputDims(cw, ch, maxOutDim) {
  const safeW = Math.max(1, Number(cw) || 1);
  const safeH = Math.max(1, Number(ch) || 1);
  const cap = Math.max(32, Math.round(Number(maxOutDim) || 420));
  const scale = Math.min(1, cap / Math.max(safeW, safeH));
  return [
    Math.max(16, Math.round(safeW * scale)),
    Math.max(16, Math.round(safeH * scale)),
  ];
}

export function createDirectImageCropper({
  eraManifest,
  getLiveCanvasCrop = null,
  signal = null,
  doc = globalThis.document,
  ImageCtor = globalThis.Image,
  maxCropCache = 64,
  jpegQuality = 0.88,
} = {}) {
  const targetEraId = typeof eraManifest?.id === "string" ? eraManifest.id.trim() : "";
  const masterW = Number(eraManifest?.imageSize?.[0]) || 0;
  const masterH = Number(eraManifest?.imageSize?.[1]) || 0;
  const thumbUrl =
    typeof eraManifest?.thumbImageUrl === "string" && eraManifest.thumbImageUrl.startsWith("https://")
      ? eraManifest.thumbImageUrl.trim()
      : "";
  const masterUrl =
    typeof eraManifest?.masterImageUrl === "string" && eraManifest.masterImageUrl.startsWith("https://")
      ? eraManifest.masterImageUrl.trim()
      : "";

  const imagePromiseByUrl = new Map();
  const cropCache = new Map();
  let destroyed = false;

  const isAborted = () => destroyed || Boolean(signal?.aborted);

  const onAbort = () => {
    destroyed = true;
    imagePromiseByUrl.clear();
    cropCache.clear();
  };
  signal?.addEventListener?.("abort", onAbort, { once: true });

  function loadCorsImage(url) {
    if (!url) return Promise.reject(new Error("Missing direct image URL"));
    if (isAborted()) return Promise.reject(new Error("Direct image cropper aborted"));
    const existing = imagePromiseByUrl.get(url);
    if (existing) return existing;
    if (typeof ImageCtor !== "function") {
      return Promise.reject(new Error("Image constructor unavailable"));
    }
    let img;
    let settledSyncError = false;
    const promise = new Promise((resolve, reject) => {
      img = new ImageCtor();
      img.crossOrigin = "anonymous";
      img.referrerPolicy = "no-referrer";
      img.decoding = "async";
      const cleanupAbort = () => {
        if (imagePromiseByUrl.get(url) === promise) {
          imagePromiseByUrl.delete(url);
        }
        reject(new Error("Direct image load aborted"));
      };
      signal?.addEventListener?.("abort", cleanupAbort, { once: true });
      img.onload = () => {
        signal?.removeEventListener?.("abort", cleanupAbort);
        if (isAborted()) {
          reject(new Error("Direct image load aborted"));
          return;
        }
        resolve(img);
      };
      img.onerror = () => {
        signal?.removeEventListener?.("abort", cleanupAbort);
        if (imagePromiseByUrl.get(url) === promise) {
          imagePromiseByUrl.delete(url);
        }
        settledSyncError = true;
        reject(new Error(`Failed to load archival image ${url}`));
      };
    });
    imagePromiseByUrl.set(url, promise);
    img.src = url;
    if (settledSyncError && imagePromiseByUrl.get(url) === promise) {
      imagePromiseByUrl.delete(url);
    }
    return promise;
  }

  function renderCropFromImage(img, cropRect, outW, outH) {
    if (!doc || typeof doc.createElement !== "function") {
      throw new Error("Document unavailable for direct image crop");
    }
    const natW = Math.max(1, Number(img?.naturalWidth) || 0);
    const natH = Math.max(1, Number(img?.naturalHeight) || 0);
    if (!(natW > 0 && natH > 0) || !(masterW > 0 && masterH > 0)) {
      throw new Error("Invalid image dimensions for direct crop");
    }
    const [cx, cy, cw, ch] = cropRect;
    const sx = Math.max(0, Math.min(natW - 1, (cx / masterW) * natW));
    const sy = Math.max(0, Math.min(natH - 1, (cy / masterH) * natH));
    const sw = Math.max(1, Math.min(natW - sx, (cw / masterW) * natW));
    const sh = Math.max(1, Math.min(natH - sy, (ch / masterH) * natH));

    const canvas = doc.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("2D canvas context unavailable");
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);
    try {
      const dataUrl = canvas.toDataURL("image/jpeg", jpegQuality);
      if (!dataUrl || !dataUrl.startsWith("data:image/")) {
        throw new Error("Empty data URL from direct image crop");
      }
      return dataUrl;
    } catch (_err) {
      throw new Error("Canvas crop export blocked by cross-origin or CSP policy");
    }
  }

  function tryLiveCanvasCrop(cropRect, outW, outH) {
    if (typeof getLiveCanvasCrop !== "function") return null;
    try {
      const dataUrl = getLiveCanvasCrop(cropRect, outW, outH);
      return typeof dataUrl === "string" && dataUrl.startsWith("data:image/") ? dataUrl : null;
    } catch (_err) {
      return null;
    }
  }

  async function resolvePanoramaCrop({ eraId, cropRect, maxOutDim = 420 } = {}) {
    if (isAborted()) {
      throw new Error("Direct image cropper destroyed");
    }
    const reqEra = typeof eraId === "string" ? eraId.trim() : "";
    if (!targetEraId || (reqEra && reqEra !== targetEraId)) {
      throw new Error(`Direct image cropper era mismatch: ${reqEra || "(empty)"}`);
    }
    if (
      !Array.isArray(cropRect) ||
      cropRect.length < 4 ||
      !cropRect.slice(0, 4).every((n) => Number.isFinite(Number(n)))
    ) {
      throw new Error("Invalid cropRect for direct panorama crop");
    }
    const cx = Math.max(0, Math.round(Number(cropRect[0])));
    const cy = Math.max(0, Math.round(Number(cropRect[1])));
    const cw = Math.max(1, Math.round(Number(cropRect[2])));
    const ch = Math.max(1, Math.round(Number(cropRect[3])));
    const safeRect = [cx, cy, cw, ch];
    const [outW, outH] = computeCropOutputDims(cw, ch, maxOutDim);

    const cacheKey = `${targetEraId}:${cx},${cy},${cw},${ch}:${outW}x${outH}`;
    const cached = lruGet(cropCache, cacheKey);
    if (cached) return cached;

    const isLoupeTier = Number(maxOutDim) <= LOUPE_TIER_MAX_DIM;
    if (isLoupeTier) {
      const liveDataUrl = tryLiveCanvasCrop(safeRect, outW, outH);
      if (liveDataUrl) {
        lruSet(cropCache, cacheKey, liveDataUrl, maxCropCache);
        return liveDataUrl;
      }
    }

    const preferredUrl = isLoupeTier ? thumbUrl || masterUrl : masterUrl || thumbUrl;
    const alternateUrl = preferredUrl === masterUrl ? thumbUrl : masterUrl;
    const fallbackUrl = alternateUrl && alternateUrl !== preferredUrl ? alternateUrl : "";

    let lastErr = null;
    for (const candidateUrl of fallbackUrl ? [preferredUrl, fallbackUrl] : [preferredUrl]) {
      if (!candidateUrl) continue;
      try {
        const img = await loadCorsImage(candidateUrl);
        if (isAborted()) {
          throw new Error("Direct image cropper destroyed");
        }
        const dataUrl = renderCropFromImage(img, safeRect, outW, outH);
        lruSet(cropCache, cacheKey, dataUrl, maxCropCache);
        return dataUrl;
      } catch (err) {
        lastErr = err;
      }
    }

    const emergencyLive = tryLiveCanvasCrop(safeRect, outW, outH);
    if (emergencyLive) {
      lruSet(cropCache, cacheKey, emergencyLive, maxCropCache);
      return emergencyLive;
    }

    throw lastErr || new Error("Unable to render direct panorama crop");
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    signal?.removeEventListener?.("abort", onAbort);
    imagePromiseByUrl.clear();
    cropCache.clear();
  }

  return {
    resolvePanoramaCrop,
    destroy,
  };
}
