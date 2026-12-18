/**
 * Cohesive Progressive Two-Layer Archival Lightbox Controller (`#iiif-lightbox`).
 *
 * Architectural & Race-Safety Invariants:
 * 1. Two-Layer `0 ms` Progressive Preview: Immediately renders `thumbUrl` on `#iiif-lightbox-preview`
 *    inside a non-collapsing `.iiif-lightbox-stage` (syncing `--lightbox-aspect` from intrinsic preview
 *    dimensions so percentage-based `#iiif-lightbox-ring` overlays never shift into horizontal letterbox
 *    margins on short viewports), while loading `hiresUrl` on `#iiif-lightbox-img` (`opacity: 0` -> `.loaded`).
 * 2. Stale-Request, Offline Isolation & Retry Safety: Rejects superseded `load`/`error` tasks when the
 *    decoded image URL differs from the active request, clears prior `src` attributes via
 *    `removeAttribute("src")` before async offline URL resolution so stale items never show under new
 *    captions, cancels high-res renders when closed or superseded, and never leaks raw external URLs
 *    when an offline `resolveUrl` fails.
 * 3. Zero `innerHTML` & Static ESM Subset: Uses `textContent` / DOM properties exclusively and static
 *    top-level ES module bindings compatible with `scripts/pack_singlefile_x20.py`.
 */

export function formatFallbackLightboxStatus(canCompareSanborn) {
  return canCompareSanborn
    ? "Preview crop shown \u00b7 Open Split View for full zoom"
    : "Preview crop shown";
}

function formatUnavailableLightboxStatus(canCompareSanborn) {
  return canCompareSanborn
    ? "Preview unavailable \u00b7 Open Split View for full zoom"
    : "Preview unavailable";
}

function matchesExpectedImageSrc(imgEl, expectedUrl) {
  if (!imgEl || !expectedUrl) return false;
  if ("currentSrc" in imgEl && imgEl.currentSrc) {
    return imgEl.currentSrc === expectedUrl;
  }
  return imgEl.src === expectedUrl;
}

function isStructuredImageProvider(source) {
  return Boolean(source && typeof source === "object" && typeof source.load === "function");
}

function getSourceIdentityKey(source) {
  if (typeof source === "string") return source;
  if (isStructuredImageProvider(source)) return String(source.cacheKey || "");
  return "";
}

function clearImageSrc(imgEl) {
  if (!imgEl) return;
  if (typeof imgEl.removeAttribute === "function") {
    imgEl.removeAttribute("src");
  } else {
    imgEl.src = "";
  }
}

/**
 * Create a progressive two-layer archival lightbox controller bound to `#iiif-lightbox*` DOM IDs.
 *
 * @param {object} [options]
 * @param {Document} [options.doc] Document containing `#iiif-lightbox` and child control IDs.
 * @param {{ setTimeout: Function, clearTimeout: Function }} [options.timerApi] Injectable timer host.
 * @param {number} [options.hiresTimeoutMs=7000] Fallback status delay while high-res scan loads.
 * @param {(() => void) | null} [options.onCompareSanborn] Optional Split View CTA callback.
 * @param {((url: string) => string | Promise<string>) | null} [options.resolveUrl] Optional offline asset URL resolver.
 * @returns {{ open: (state: object) => void, close: () => void, isOpen: () => boolean, destroy: () => void }}
 */
export function createIiifLightbox({
  doc = globalThis.document,
  timerApi = globalThis,
  hiresTimeoutMs = 7000,
  onCompareSanborn = null,
  resolveUrl = null,
} = {}) {
  const byId = (id) => doc?.getElementById?.(id) || null;

  const lightboxEl = byId("iiif-lightbox");
  const previewEl = byId("iiif-lightbox-preview");
  const hiresEl = byId("iiif-lightbox-img");
  const ringEl = byId("iiif-lightbox-ring");
  const statusEl = byId("iiif-lightbox-status");
  const captionEl = byId("iiif-lightbox-caption");
  const compareBtnEl = byId("btn-lightbox-compare-sanborn");
  const locLinkEl = byId("btn-lightbox-loc-link");
  const closeBtnEl = byId("btn-close-lightbox");

  let reqSeq = 0;
  let timerId = null;
  let activePreviewUrl = "";
  let activePrimaryUrl = "";
  let activeCanCompare = false;

  function clearTimer() {
    if (timerId !== null) {
      timerApi?.clearTimeout?.(timerId);
      timerId = null;
    }
  }

  function setStatus(msg = "") {
    if (!statusEl) return;
    if (msg) {
      statusEl.textContent = msg;
      statusEl.style.display = "inline-flex";
    } else {
      statusEl.textContent = "";
      statusEl.style.display = "none";
    }
  }

  function syncPreviewAspectFromNaturalSize() {
    if (!previewEl?.style) return;
    const nw = Number(previewEl.naturalWidth);
    const nh = Number(previewEl.naturalHeight);
    if (nw > 0 && nh > 0) {
      const ratio = Math.max(0.4, Math.min(3.5, nw / nh));
      previewEl.style.setProperty?.("--lightbox-aspect", ratio.toFixed(4));
    }
  }

  function isOpen() {
    return Boolean(lightboxEl?.classList.contains("open"));
  }

  function applyResolvedPreview(reqId, resolvedPreview) {
    if (!previewEl || reqSeq !== reqId || !isOpen()) return;
    activePreviewUrl = resolvedPreview;
    previewEl.referrerPolicy = "no-referrer";
    if (previewEl.style) previewEl.style.visibility = "";
    previewEl.style?.removeProperty?.("--lightbox-aspect");
    previewEl.src = resolvedPreview;
    if (
      previewEl.complete &&
      Number(previewEl.naturalWidth) > 0 &&
      matchesExpectedImageSrc(previewEl, resolvedPreview)
    ) {
      syncPreviewAspectFromNaturalSize();
    }
  }

  function applyResolvedPrimary(reqId, resolvedPrimary, resolvedPreviewRef, canCompareSanborn) {
    if (!hiresEl || reqSeq !== reqId || !isOpen()) return;
    activePrimaryUrl = resolvedPrimary;
    hiresEl.referrerPolicy = "no-referrer";
    if (resolvedPrimary === resolvedPreviewRef) {
      hiresEl.classList.add("loaded");
      hiresEl.src = resolvedPrimary;
      setStatus("");
      return;
    }
    const alreadyDecoded =
      hiresEl.complete &&
      Number(hiresEl.naturalWidth) > 0 &&
      matchesExpectedImageSrc(hiresEl, resolvedPrimary);
    if (alreadyDecoded) {
      hiresEl.classList.add("loaded");
      setStatus("");
      return;
    }
    hiresEl.classList.remove("loaded");
    setStatus("Loading high-res scan...");
    // Clear identical failed `src` via `removeAttribute("src")` so browsers dispatch
    // a fresh network fetch without queuing a spurious HTML5 empty-`src` error task.
    if (hiresEl.src === resolvedPrimary) {
      clearImageSrc(hiresEl);
    }
    hiresEl.src = resolvedPrimary;
    if (
      hiresEl.complete &&
      Number(hiresEl.naturalWidth) > 0 &&
      matchesExpectedImageSrc(hiresEl, resolvedPrimary)
    ) {
      hiresEl.classList.add("loaded");
      setStatus("");
    } else if (Number.isFinite(hiresTimeoutMs) && hiresTimeoutMs > 0 && timerApi?.setTimeout) {
      timerId = timerApi.setTimeout(() => {
        if (reqSeq === reqId && isOpen()) {
          setStatus(formatFallbackLightboxStatus(canCompareSanborn));
        }
      }, hiresTimeoutMs);
    }
  }

  function close() {
    reqSeq += 1;
    activePreviewUrl = "";
    activePrimaryUrl = "";
    activeCanCompare = false;
    clearTimer();
    setStatus("");
    lightboxEl?.classList.remove("open");
  }

  /**
   * Open `#iiif-lightbox` with progressive preview + high-res loading.
   * @param {{ thumbUrl?: string, hiresUrl?: string, caption?: string, ringXPct?: number, ringYPct?: number, showRing?: boolean, isSanborn?: boolean, locUrl?: string }} [state]
   */
  function open(state = {}) {
    const primaryUrl = state?.hiresUrl || state?.thumbUrl || "";
    const previewUrl = state?.thumbUrl || primaryUrl;
    if (!primaryUrl || !lightboxEl) return;

    const reqId = ++reqSeq;
    clearTimer();
    const canCompareSanborn = Boolean(
      state?.isSanborn && typeof onCompareSanborn === "function" && compareBtnEl
    );
    activePreviewUrl = "";
    activePrimaryUrl = "";
    activeCanCompare = canCompareSanborn;

    if (ringEl) {
      const rx = Number.isFinite(state?.ringXPct) ? state.ringXPct : 50;
      const ry = Number.isFinite(state?.ringYPct) ? state.ringYPct : 50;
      ringEl.classList.toggle("sanborn-ring", Boolean(state?.isSanborn));
      ringEl.style.left = `${rx}%`;
      ringEl.style.top = `${ry}%`;
      ringEl.style.display = state?.showRing ? "block" : "none";
    }

    if (compareBtnEl) {
      compareBtnEl.style.display = canCompareSanborn ? "inline-flex" : "none";
    }

    if (locLinkEl) {
      if (typeof state?.locUrl === "string" && state.locUrl.startsWith("https://")) {
        locLinkEl.href = state.locUrl;
        const customLbl =
          typeof state?.sourceLabel === "string" ? state.sourceLabel.trim() : "";
        if (state?.isSanborn) {
          locLinkEl.textContent = "LOC Sheet \u2197";
        } else if (customLbl) {
          locLinkEl.textContent = `${customLbl} \u2197`;
        } else if (state.locUrl.includes("loc.gov")) {
          locLinkEl.textContent = "LOC Sheet \u2197";
        } else {
          locLinkEl.textContent = "Archival Source \u2197";
        }
        locLinkEl.style.display = "inline-flex";
      } else {
        locLinkEl.style.display = "none";
      }
    }

    if (captionEl) {
      captionEl.textContent = state?.caption || "";
    }

    lightboxEl.classList.add("open");

    const needsAsync =
      typeof resolveUrl === "function" ||
      isStructuredImageProvider(previewUrl) ||
      isStructuredImageProvider(primaryUrl);

    const resolveOneSource = (src) => {
      if (isStructuredImageProvider(src)) {
        return Promise.resolve().then(() => src.load());
      }
      if (typeof resolveUrl === "function") {
        return Promise.resolve().then(() => resolveUrl(src));
      }
      return Promise.resolve(src);
    };

    const sameSource =
      previewUrl === primaryUrl ||
      (getSourceIdentityKey(previewUrl) !== "" &&
        getSourceIdentityKey(previewUrl) === getSourceIdentityKey(primaryUrl));

    if (needsAsync) {
      clearImageSrc(previewEl);
      clearImageSrc(hiresEl);
      if (previewEl?.style) previewEl.style.visibility = "hidden";
      hiresEl?.classList?.remove?.("loaded");
      setStatus("Loading high-res scan...");

      resolveOneSource(previewUrl)
        .then((resPrev) => {
          if (reqSeq !== reqId || !isOpen()) return null;
          if (!resPrev || typeof resPrev !== "string") {
            throw new Error("Empty preview crop");
          }
          applyResolvedPreview(reqId, resPrev);
          if (sameSource) {
            applyResolvedPrimary(reqId, resPrev, resPrev, canCompareSanborn);
            return null;
          }
          return resolveOneSource(primaryUrl)
            .then((resPri) => {
              if (reqSeq !== reqId || !isOpen()) return;
              if (!resPri || typeof resPri !== "string") {
                setStatus(formatFallbackLightboxStatus(canCompareSanborn));
                return;
              }
              applyResolvedPrimary(reqId, resPri, resPrev, canCompareSanborn);
            })
            .catch(() => {
              if (reqSeq === reqId && isOpen()) {
                setStatus(formatFallbackLightboxStatus(canCompareSanborn));
              }
            });
        })
        .catch(() => {
          if (reqSeq !== reqId || !isOpen()) return null;
          if (!sameSource) {
            return resolveOneSource(primaryUrl)
              .then((resPri) => {
                if (reqSeq !== reqId || !isOpen()) return;
                if (!resPri || typeof resPri !== "string") {
                  setStatus(formatUnavailableLightboxStatus(canCompareSanborn));
                  return;
                }
                applyResolvedPreview(reqId, resPri);
                applyResolvedPrimary(reqId, resPri, resPri, canCompareSanborn);
              })
              .catch(() => {
                if (reqSeq === reqId && isOpen()) {
                  setStatus(formatUnavailableLightboxStatus(canCompareSanborn));
                }
              });
          }
          setStatus(formatUnavailableLightboxStatus(canCompareSanborn));
          return null;
        });
    } else {
      applyResolvedPreview(reqId, previewUrl);
      applyResolvedPrimary(reqId, primaryUrl, previewUrl, canCompareSanborn);
    }
  }

  const onPreviewLoad = () => {
    if (!previewEl || !isOpen()) return;
    if (!matchesExpectedImageSrc(previewEl, activePreviewUrl)) return;
    syncPreviewAspectFromNaturalSize();
  };

  const onPreviewError = () => {
    if (!previewEl || !isOpen()) return;
    if (!matchesExpectedImageSrc(previewEl, activePreviewUrl)) return;
    if (previewEl.style) previewEl.style.visibility = "hidden";
  };

  const onHiresLoad = () => {
    if (!hiresEl || !isOpen()) return;
    if (!matchesExpectedImageSrc(hiresEl, activePrimaryUrl)) return;
    clearTimer();
    hiresEl.classList.add("loaded");
    setStatus("");
  };

  const onHiresError = () => {
    if (!hiresEl || !isOpen()) return;
    if (!matchesExpectedImageSrc(hiresEl, activePrimaryUrl)) return;
    clearTimer();
    hiresEl.classList.remove("loaded");
    setStatus(formatFallbackLightboxStatus(activeCanCompare));
  };

  const onCompareClick = () => {
    close();
    if (typeof onCompareSanborn === "function") {
      onCompareSanborn();
    }
  };

  const onBackdropClick = (ev) => {
    if (ev.target === lightboxEl) close();
  };

  const onKeyDown = (ev) => {
    if (ev.key === "Escape" && isOpen()) {
      close();
    }
  };

  previewEl?.addEventListener("load", onPreviewLoad);
  previewEl?.addEventListener("error", onPreviewError);
  hiresEl?.addEventListener("load", onHiresLoad);
  hiresEl?.addEventListener("error", onHiresError);
  compareBtnEl?.addEventListener("click", onCompareClick);
  closeBtnEl?.addEventListener("click", close);
  lightboxEl?.addEventListener("click", onBackdropClick);
  doc?.addEventListener("keydown", onKeyDown);

  function destroy() {
    close();
    previewEl?.removeEventListener("load", onPreviewLoad);
    previewEl?.removeEventListener("error", onPreviewError);
    hiresEl?.removeEventListener("load", onHiresLoad);
    hiresEl?.removeEventListener("error", onHiresError);
    compareBtnEl?.removeEventListener("click", onCompareClick);
    closeBtnEl?.removeEventListener("click", close);
    lightboxEl?.removeEventListener("click", onBackdropClick);
    doc?.removeEventListener("keydown", onKeyDown);
  }

  return { open, close, isOpen, destroy };
}
