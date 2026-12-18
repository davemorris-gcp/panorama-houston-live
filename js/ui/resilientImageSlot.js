/**
 * Resilient Archival IIIF Image Slot Controller with Exponential Backoff Retry,
 * Optional Offline Asset URL Resolution, Local Canvas Fallback Preview, and Zero Broken-Image Icon Guarantee.
 *
 * Contract:
 * - Maintains explicit JS state (`status`: "idle" | "loading" | "loaded" | "error",
 *   `hasLocalFallback`: boolean, `localFallbackUrl`: string) and projects it onto optional
 *   `triggerBtn`/`statusEl` through a single `syncUi()` helper.
 * - When `resolveUrl` is omitted (default online mode), assigns `imgEl.src = url` synchronously
 *   so DOM assertions and browser preloading see the canonical IIIF URL immediately. When
 *   `resolveUrl` is supplied (offline static bundle), clears any stale `src`, resolves the local
 *   crop URL without issuing external fetches, and routes throws/rejections/empty results strictly
 *   to local-fallback or error UI.
 * - Hides the `<img>` (`opacity: 0` via `.is-idle` / `.is-loading` / `.is-error`) whenever
 *   unloaded or throttled so native broken-image icons never appear.
 * - Uses `imgEl.removeAttribute("src")` before retrying identical URLs so browsers issue a
 *   fresh fetch without queuing empty-`src` error tasks.
 * - Preserves an attached local live map preview across subsequent retry failures even if
 *   the user pans the source map off-screen, and exposes `getLocalFallbackDataUrl()` for
 *   seamless lightbox enlargement.
 * - Zero `innerHTML` and strictly static ESM subset for `scripts/pack_singlefile_x20.py`.
 */

export const DEFAULT_LOUPE_RETRY_DELAYS_MS = Object.freeze([1200, 2800, 5500]);

export const DEFAULT_IMAGE_SLOT_MESSAGES = Object.freeze({
  loading: "Loading crop...",
  retrying: "Retrying archival scan...",
  throttled: "Scan throttled \u00b7 Click to retry",
  liveFallback: "Live map preview",
});

function isStructuredImageProvider(source) {
  return Boolean(source && typeof source === "object" && typeof source.load === "function");
}

/**
 * @param {object} options
 * @param {HTMLImageElement} options.imgEl
 * @param {HTMLElement | null} [options.triggerBtn]
 * @param {HTMLElement | null} [options.statusEl]
 * @param {number[]} [options.retryDelaysMs]
 * @param {object | null} [options.messages]
 * @param {{ setTimeout: Function, clearTimeout: Function }} [options.timerApi]
 * @param {((url: string) => string | Promise<string>) | null} [options.resolveUrl] Optional offline asset URL resolver.
 */
export function createResilientImageSlot({
  imgEl,
  triggerBtn = null,
  statusEl = null,
  retryDelaysMs = DEFAULT_LOUPE_RETRY_DELAYS_MS,
  messages = null,
  timerApi = globalThis,
  resolveUrl = null,
}) {
  const retryDelays = Array.isArray(retryDelaysMs)
    ? retryDelaysMs.filter((n) => Number.isFinite(n) && n >= 0)
    : [...DEFAULT_LOUPE_RETRY_DELAYS_MS];
  const copy = {
    ...DEFAULT_IMAGE_SLOT_MESSAGES,
    ...(messages && typeof messages === "object" ? messages : null),
  };

  let seq = 0;
  let activeSource = null; // string URL or `{ cacheKey, load: () => Promise<string> }`
  let activeUrl = "";
  let resolvedUrl = "";
  let pendingAsyncResolve = false;
  let attemptIdx = 0;
  let retryTimer = null;
  let fallbackResolver = null;
  let status = "idle"; // "idle" | "loading" | "loaded" | "error"
  let hasLocalFallback = false;
  let localFallbackUrl = "";

  function clearTimer() {
    if (retryTimer !== null) {
      timerApi?.clearTimeout?.(retryTimer);
      retryTimer = null;
    }
  }

  function syncUi(message = "") {
    triggerBtn?.classList?.toggle?.("is-idle", status === "idle");
    triggerBtn?.classList?.toggle?.("is-loading", status === "loading");
    triggerBtn?.classList?.toggle?.("is-error", status === "error");
    triggerBtn?.classList?.toggle?.("has-local-fallback", hasLocalFallback);
    if (triggerBtn?.style) {
      triggerBtn.style.backgroundImage =
        hasLocalFallback && localFallbackUrl ? `url("${localFallbackUrl}")` : "";
    }
    if (statusEl) statusEl.textContent = message;
  }

  function matchesExpectedSrc(url) {
    const expected = resolvedUrl || url;
    if (!imgEl || !expected) return false;
    return Boolean(
      imgEl.currentSrc === expected ||
        imgEl.src === expected ||
        imgEl.getAttribute?.("src") === expected
    );
  }

  function isAlreadyDecoded(url) {
    return Boolean(
      imgEl &&
        imgEl.complete &&
        Number(imgEl.naturalWidth) > 0 &&
        matchesExpectedSrc(url)
    );
  }

  function applyLocalFallback() {
    if (typeof fallbackResolver !== "function") return false;
    const dataUrl = fallbackResolver();
    if (typeof dataUrl === "string" && dataUrl.startsWith("data:image/")) {
      hasLocalFallback = true;
      localFallbackUrl = dataUrl;
      return true;
    }
    return false;
  }

  function markLoaded() {
    clearTimer();
    status = "loaded";
    hasLocalFallback = false;
    localFallbackUrl = "";
    syncUi("");
  }

  function handleResolveFailure() {
    pendingAsyncResolve = false;
    resolvedUrl = "";
    imgEl?.removeAttribute?.("src");
    if (!hasLocalFallback) {
      applyLocalFallback();
    }
    status = "error";
    syncUi(hasLocalFallback ? copy.liveFallback : copy.throttled);
  }

  function commitSrc(srcUrl) {
    pendingAsyncResolve = false;
    if (!srcUrl || typeof srcUrl !== "string") {
      handleResolveFailure();
      return;
    }
    resolvedUrl = srcUrl;
    if (isAlreadyDecoded(srcUrl)) {
      markLoaded();
      return;
    }
    status = "loading";
    syncUi(copy.loading);
    if (matchesExpectedSrc(srcUrl) && typeof imgEl.removeAttribute === "function") {
      imgEl.removeAttribute("src");
    }
    imgEl.src = srcUrl;
    if (isAlreadyDecoded(srcUrl)) {
      markLoaded();
    }
  }

  const onLoad = () => {
    if (!imgEl || !activeSource || pendingAsyncResolve) return;
    if (!matchesExpectedSrc(activeUrl)) return;
    markLoaded();
  };

  const onError = () => {
    if (!imgEl || !activeSource || pendingAsyncResolve || retryTimer !== null) return;
    if (!matchesExpectedSrc(activeUrl)) return;
    const mySeq = seq;
    if (!hasLocalFallback) {
      applyLocalFallback();
    }
    if (attemptIdx < retryDelays.length && timerApi?.setTimeout) {
      const delayMs = retryDelays[attemptIdx];
      attemptIdx += 1;
      status = "loading";
      syncUi(hasLocalFallback ? copy.liveFallback : copy.retrying);
      retryTimer = timerApi.setTimeout(() => {
        retryTimer = null;
        if (mySeq !== seq || !activeSource || !imgEl || pendingAsyncResolve) return;
        if (isStructuredImageProvider(activeSource)) {
          if (resolvedUrl) {
            if (typeof imgEl.removeAttribute === "function") {
              imgEl.removeAttribute("src");
            }
            imgEl.src = resolvedUrl;
          } else {
            beginStructuredProviderLoad(activeSource, mySeq);
          }
          return;
        }
        const targetSrc = resolvedUrl || activeUrl;
        if (!targetSrc) {
          handleResolveFailure();
          return;
        }
        if (typeof imgEl.removeAttribute === "function") {
          imgEl.removeAttribute("src");
        }
        imgEl.src = targetSrc;
      }, delayMs);
    } else {
      status = "error";
      syncUi(hasLocalFallback ? copy.liveFallback : copy.throttled);
    }
  };

  imgEl?.addEventListener?.("load", onLoad);
  imgEl?.addEventListener?.("error", onError);

  function beginStructuredProviderLoad(provider, mySeq) {
    pendingAsyncResolve = true;
    resolvedUrl = "";
    imgEl?.removeAttribute?.("src");
    status = "loading";
    syncUi(copy.loading);
    Promise.resolve()
      .then(() => provider.load())
      .then((nextSrc) => {
        if (mySeq !== seq || !imgEl || activeSource !== provider) return;
        commitSrc(nextSrc);
      })
      .catch(() => {
        if (mySeq !== seq || !imgEl || activeSource !== provider) return;
        handleResolveFailure();
      });
  }

  function load(source, { getLocalFallback = null } = {}) {
    seq += 1;
    const mySeq = seq;
    clearTimer();
    attemptIdx = 0;
    fallbackResolver = getLocalFallback;
    hasLocalFallback = false;
    localFallbackUrl = "";
    resolvedUrl = "";
    pendingAsyncResolve = false;
    const isProvider = isStructuredImageProvider(source);
    const isUrlStr = typeof source === "string" && source.length > 0;
    if (!imgEl || (!isProvider && !isUrlStr)) {
      activeSource = null;
      activeUrl = "";
      status = "idle";
      imgEl?.removeAttribute?.("src");
      syncUi("");
      return;
    }
    imgEl.referrerPolicy = "no-referrer";
    if (isProvider) {
      activeSource = source;
      activeUrl = "";
      beginStructuredProviderLoad(source, mySeq);
      return;
    }
    activeSource = source;
    activeUrl = source;
    if (typeof resolveUrl === "function") {
      let maybe;
      try {
        maybe = resolveUrl(source);
      } catch (_err) {
        handleResolveFailure();
        return;
      }
      if (maybe && typeof maybe.then === "function") {
        pendingAsyncResolve = true;
        imgEl?.removeAttribute?.("src");
        status = "loading";
        syncUi(copy.loading);
        maybe
          .then((nextSrc) => {
            if (mySeq !== seq || !imgEl || !activeSource) return;
            commitSrc(nextSrc);
          })
          .catch(() => {
            if (mySeq !== seq || !imgEl || !activeSource) return;
            handleResolveFailure();
          });
        return;
      }
      commitSrc(maybe);
      return;
    }
    commitSrc(source);
  }

  function retryNow() {
    if (!activeSource) return false;
    load(activeSource, { getLocalFallback: fallbackResolver });
    return true;
  }

  function isInErrorWithoutFallback() {
    return status === "error" && !hasLocalFallback;
  }

  function getLocalFallbackDataUrl() {
    return hasLocalFallback && localFallbackUrl ? localFallbackUrl : null;
  }

  function cancel() {
    seq += 1;
    activeSource = null;
    activeUrl = "";
    resolvedUrl = "";
    pendingAsyncResolve = false;
    fallbackResolver = null;
    status = "idle";
    hasLocalFallback = false;
    localFallbackUrl = "";
    imgEl?.removeAttribute?.("src");
    clearTimer();
    syncUi("");
  }

  function destroy() {
    cancel();
    imgEl?.removeEventListener?.("load", onLoad);
    imgEl?.removeEventListener?.("error", onError);
  }

  return { load, retryNow, isInErrorWithoutFallback, getLocalFallbackDataUrl, cancel, destroy };
}
