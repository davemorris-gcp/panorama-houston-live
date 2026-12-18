/**
 * Three-Mode Split-Stage Layout (`none` | `sanborn` | `skyline`), Responsive Divider Drag &
 * Explore Jump-Strip Builder (`DF-5`, `SIMP-3`).
 *
 * Extracted from `main.js` so right-pane mode orchestration (`Compare Sanborn` 50/50 OpenSeadragon
 * IIIF sheet view vs `Compare 2026` 50/50 MapLibre 3D skyline vs single-pane Explorer),
 * responsive desktop/mobile divider resizing, and safe-DOM quick-jump chips remain governed by a
 * single canonical 3-value `rightPaneMode` without overlapping boolean flags.
 */

import { getVignettePresentation } from "../math/buildingIndex.js";
import { getCorridorColor } from "../math/corridorPalette.js";

export function createSplitStageController({
  eraId = "1891",
  eraYear = 1891,
  splitStageEl,
  panesStageEl = null,
  leftPaneEl,
  dividerEl,
  sanbornWrapEl = null,
  skylineWrapEl = null,
  sanbornOnlyControlsEl = null,
  splitOnlyControlsEl = null,
  eraModePillEl,
  btnCompareSanborn = null,
  btnCompare2026 = null,
  onClearReticles = null,
  lazySanborn = null,
  lazySkyline = null,
  osdController,
  getCameraSync,
  getRibbonCanvas,
  win = globalThis.window,
}) {
  let rightPaneMode = "none"; // "none" | "sanborn" | "skyline"
  let draggingSplit = false;

  const isStackedMobile = () => Boolean(win?.matchMedia?.("(max-width: 820px)")?.matches);

  function normalizeRightPaneMode(mode) {
    if (mode === "sanborn" || mode === "skyline") return mode;
    if (mode === "split") return "skyline";
    return "none";
  }

  function applySplitDimensions() {
    if (!leftPaneEl) return;
    // Split widths/heights are driven declaratively via `--split-col-pct` (desktop) and
    // `--split-row-pct` (`<= 820px` stacked) in `main.css` so responsive media-query transitions
    // apply synchronously on layout without inline `style.width` / `style.height` overrides.
    leftPaneEl.style.removeProperty?.("width");
    leftPaneEl.style.removeProperty?.("height");
  }

  function setRightPaneMode(
    rawMode,
    {
      syncToCurrentOsd = true,
      updateHash = true,
      preferredYear = undefined,
      matchAngle = null,
    } = {}
  ) {
    rightPaneMode = normalizeRightPaneMode(rawMode);
    const isSplit = rightPaneMode !== "none";
    const isSanborn = rightPaneMode === "sanborn";
    const isSkyline = rightPaneMode === "skyline";

    splitStageEl?.classList.toggle("single-pane", !isSplit);
    splitStageEl?.classList.toggle("split-active", isSplit);
    splitStageEl?.classList.toggle("sanborn-mode", isSanborn);
    splitStageEl?.classList.toggle("skyline-mode", isSkyline);

    if (sanbornWrapEl) {
      sanbornWrapEl.hidden = !isSanborn;
      sanbornWrapEl.classList.toggle("active", isSanborn);
    }
    if (skylineWrapEl) {
      skylineWrapEl.hidden = !isSkyline;
      skylineWrapEl.classList.toggle("active", isSkyline);
    }

    sanbornOnlyControlsEl?.classList.toggle("visible", isSanborn);
    splitOnlyControlsEl?.classList.toggle("visible", isSkyline);

    btnCompareSanborn?.classList.toggle("active", isSanborn);
    if (btnCompareSanborn) {
      btnCompareSanborn.textContent = isSanborn ? `${eraYear} Full Screen` : "Compare Sanborn";
    }
    btnCompare2026?.classList.toggle("active", isSkyline);
    if (btnCompare2026) {
      btnCompare2026.textContent = isSkyline ? `${eraYear} Full Screen` : "Compare 2026";
    }

    if (eraModePillEl) {
      eraModePillEl.textContent = isSanborn
        ? `${eraYear} \u2194 Sanborn`
        : isSkyline
          ? `${eraYear} \u2194 2026`
          : `${eraYear} Explorer`;
    }

    onClearReticles?.();
    lazySanborn?.clearHover?.();

    const cameraSync = getCameraSync?.();
    const ribbonCanvas = getRibbonCanvas?.();

    if (isSanborn) {
      applySplitDimensions();
      if (lazySanborn) {
        if (!lazySanborn.isMounted()) {
          lazySanborn.ensureMounted();
        } else {
          lazySanborn.resize();
        }
      }
      osdController?.resize?.();
      cameraSync?.attachSanbornPort?.(lazySanborn, {
        syncToCurrentOsd,
        updateHash,
        preferredYear,
        matchAngle,
      });
    } else if (isSkyline) {
      applySplitDimensions();
      // Unhide `#right-pane` before constructing MapLibre so canvas dimensions are non-zero.
      if (lazySkyline) {
        if (!lazySkyline.isMounted()) {
          lazySkyline.ensureMounted();
        } else {
          lazySkyline.resize();
        }
      }
      osdController?.resize?.();
      cameraSync?.attachSkylinePort?.(lazySkyline, { syncToCurrentOsd, updateHash });
    } else {
      applySplitDimensions();
      osdController?.resize?.();
      cameraSync?.setViewMode?.(eraId, { updateHash });
    }
    ribbonCanvas?.render?.();
  }

  function setSplitViewActive(nextActive, opts = {}) {
    setRightPaneMode(nextActive ? "skyline" : "none", opts);
  }

  function resizeActiveRightPane() {
    if (rightPaneMode === "sanborn") {
      lazySanborn?.resize?.();
    } else if (rightPaneMode === "skyline") {
      lazySkyline?.resize?.();
      lazySkyline?.syncPadding?.();
    }
  }

  const onDividerPointerDown = (ev) => {
    if (rightPaneMode === "none") return;
    draggingSplit = true;
    dividerEl.classList.add("dragging");
    if (dividerEl.setPointerCapture) {
      try {
        dividerEl.setPointerCapture(ev.pointerId);
      } catch (_err) {
        // Ignore synthetic pointer events without an active pointerId.
      }
    }
  };

  const onWinPointerMove = (ev) => {
    if (!draggingSplit || rightPaneMode === "none") return;
    const rect = (panesStageEl || splitStageEl).getBoundingClientRect();
    if (isStackedMobile()) {
      const pct = Math.max(25, Math.min(75, ((ev.clientY - rect.top) / rect.height) * 100));
      leftPaneEl.style.setProperty("--split-row-pct", `${pct}%`);
    } else {
      const pct = Math.max(24, Math.min(76, ((ev.clientX - rect.left) / rect.width) * 100));
      leftPaneEl.style.setProperty("--split-col-pct", `${pct}%`);
    }
    resizeActiveRightPane();
    osdController?.resize?.();
    getRibbonCanvas?.()?.render?.();
  };

  const stopSplitDrag = () => {
    if (draggingSplit) {
      draggingSplit = false;
      dividerEl?.classList.remove("dragging");
      resizeActiveRightPane();
      osdController?.resize?.();
      getCameraSync?.()?.noteOverlayLayoutShift?.();
      getRibbonCanvas?.()?.render?.();
    }
  };

  const onWinResize = () => {
    if (rightPaneMode !== "none") {
      applySplitDimensions();
      resizeActiveRightPane();
    }
    osdController?.resize?.();
    getCameraSync?.()?.noteOverlayLayoutShift?.();
    getRibbonCanvas?.()?.render?.();
  };

  dividerEl?.addEventListener("pointerdown", onDividerPointerDown);
  win?.addEventListener("pointermove", onWinPointerMove);
  win?.addEventListener("pointerup", stopSplitDrag);
  win?.addEventListener("pointercancel", stopSplitDrag);
  win?.addEventListener("resize", onWinResize);

  function destroy() {
    draggingSplit = false;
    dividerEl?.classList.remove("dragging");
    dividerEl?.removeEventListener("pointerdown", onDividerPointerDown);
    win?.removeEventListener("pointermove", onWinPointerMove);
    win?.removeEventListener("pointerup", stopSplitDrag);
    win?.removeEventListener("pointercancel", stopSplitDrag);
    win?.removeEventListener("resize", onWinResize);
  }

  return {
    getRightPaneMode: () => rightPaneMode,
    isSplitActive: () => rightPaneMode !== "none",
    isSanbornActive: () => rightPaneMode === "sanborn",
    isSkylineActive: () => rightPaneMode === "skyline",
    isDraggingDivider: () => draggingSplit,
    resizeActiveRightPane,
    setRightPaneMode,
    setSplitViewActive,
    destroy,
  };
}

export function mountExploreJumpStrip({
  jumpStripEl,
  jumpStripShellEl = null,
  prevBtnEl = null,
  nextBtnEl = null,
  eraManifest,
  allCorridors,
  onSelectFeaturedHotspot,
  onOpenVignetteGallery,
  onSelectCorridor,
  win = globalThis.window,
}) {
  if (!jumpStripEl) {
    return { highlightJumpChip() {}, updateScrollCues() {}, destroy() {} };
  }
  const doc = jumpStripEl.ownerDocument || globalThis.document;
  const stripAbort = new AbortController();
  const { signal } = stripAbort;
  const mountedChips = [];

  // Idempotently remove any prior dynamic `.jump-chip` buttons while preserving `.jump-label`.
  const existingChips = jumpStripEl.querySelectorAll?.(".jump-chip") || [];
  for (const oldChip of existingChips) {
    oldChip.remove?.();
  }

  for (const h of (eraManifest.hotspots || []).filter((x) => x.featuredChip)) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "jump-chip";
    btn.dataset.id = h.id;
    const dot = doc.createElement("span");
    dot.className = `dot ${
      h.status === "survivor" ? "survivor" : h.status === "vanished" ? "vanished" : "replaced"
    }`;
    const lbl = doc.createElement("span");
    const keyPrefix =
      h.legendGroup === "upper" ||
      h.legendGroup === "lower" ||
      (h.legendGroup === "church" && typeof h.legendKey === "string" && /^\d+$/.test(h.legendKey))
        ? `[${h.legendKey}] `
        : "";
    const rawTitle = h.title1891 || h.title || "";
    lbl.textContent = `${keyPrefix}${rawTitle.replace(/\s*\([^)]*\)\s*$/, "")}`;
    btn.append(dot, lbl);
    btn.addEventListener("click", () => onSelectFeaturedHotspot(h), { signal });
    jumpStripEl.appendChild(btn);
    mountedChips.push(btn);
  }

  if (Array.isArray(eraManifest.vignettes) && eraManifest.vignettes.length > 0) {
    const vigJumpBtn = doc.createElement("button");
    vigJumpBtn.type = "button";
    vigJumpBtn.className = "jump-chip";
    vigJumpBtn.dataset.id = "vignette_gallery";
    const vigDot = doc.createElement("span");
    vigDot.className = "dot replaced";
    const vigPres = getVignettePresentation(eraManifest);
    const vigLbl = doc.createElement("span");
    const vigWord = eraManifest.vignettes.length === 1 ? vigPres.singularLabel : vigPres.pluralLabel;
    vigLbl.textContent = `${eraManifest.vignettes.length} ${vigWord}`;
    vigJumpBtn.append(vigDot, vigLbl);
    vigJumpBtn.addEventListener("click", () => onOpenVignetteGallery(), { signal });
    jumpStripEl.appendChild(vigJumpBtn);
    mountedChips.push(vigJumpBtn);
  }

  const featuredCorridorIds = Array.isArray(eraManifest.featuredCorridorIds)
    ? eraManifest.featuredCorridorIds
    : ["frost_town_streets", "san_felipe_rd", "buffalo_bayou_1891_oxbows"];
  for (const cid of featuredCorridorIds) {
    const corr = allCorridors.find((c) => c.id === cid);
    if (!corr) continue;
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "jump-chip";
    btn.dataset.id = corr.id;
    const sw = doc.createElement("span");
    sw.className = "line-swatch";
    sw.style.backgroundColor = getCorridorColor(corr, false);
    sw.style.width = "12px";
    sw.style.height = "4px";
    const lbl = doc.createElement("span");
    lbl.textContent = corr.name.replace(/\s*\([^)]*\)/g, "");
    btn.append(sw, lbl);
    btn.addEventListener("click", () => onSelectCorridor(corr), { signal });
    jumpStripEl.appendChild(btn);
    mountedChips.push(btn);
  }

  const shellEl =
    jumpStripShellEl ||
    jumpStripEl.closest?.(".jump-strip-shell") ||
    doc?.getElementById?.("jump-strip-shell") ||
    null;
  const prevBtn =
    prevBtnEl ||
    shellEl?.querySelector?.(".jump-scroll-prev") ||
    doc?.getElementById?.("btn-jump-scroll-prev") ||
    null;
  const nextBtn =
    nextBtnEl ||
    shellEl?.querySelector?.(".jump-scroll-next") ||
    doc?.getElementById?.("btn-jump-scroll-next") ||
    null;

  const OVERFLOW_EPS_PX = 4;

  function updateScrollCues() {
    const clientW = Number(jumpStripEl.clientWidth) || 0;
    const scrollW = Number(jumpStripEl.scrollWidth) || 0;
    const scrollL = Number(jumpStripEl.scrollLeft) || 0;
    const maxScroll = Math.max(0, scrollW - clientW);
    const hasOverflow = clientW > 0 && maxScroll > OVERFLOW_EPS_PX;
    const canPrev = hasOverflow && scrollL > OVERFLOW_EPS_PX;
    const canNext = hasOverflow && scrollL < maxScroll - OVERFLOW_EPS_PX;

    shellEl?.classList?.toggle?.("can-scroll-left", canPrev);
    shellEl?.classList?.toggle?.("can-scroll-right", canNext);
    if (prevBtn) prevBtn.hidden = !canPrev;
    if (nextBtn) nextBtn.hidden = !canNext;
    return { canPrev, canNext, hasOverflow };
  }

  function scrollByDirection(direction) {
    const step = Math.max(180, Math.round((Number(jumpStripEl.clientWidth) || 320) * 0.65));
    const delta = direction * step;
    if (typeof jumpStripEl.scrollBy === "function") {
      jumpStripEl.scrollBy({ left: delta, behavior: "smooth" });
    } else {
      jumpStripEl.scrollLeft = Math.max(0, (Number(jumpStripEl.scrollLeft) || 0) + delta);
    }
    updateScrollCues();
  }

  prevBtn?.addEventListener("click", () => scrollByDirection(-1), { signal });
  nextBtn?.addEventListener("click", () => scrollByDirection(1), { signal });
  jumpStripEl.addEventListener?.("scroll", () => updateScrollCues(), { passive: true, signal });
  win?.addEventListener?.("resize", () => updateScrollCues(), { signal });

  let resizeObserver = null;
  const ResizeObserverCtor = win?.ResizeObserver || globalThis.ResizeObserver;
  if (typeof ResizeObserverCtor === "function") {
    try {
      resizeObserver = new ResizeObserverCtor(() => updateScrollCues());
      resizeObserver.observe(jumpStripEl);
    } catch (_err) {
      resizeObserver = null;
    }
  }

  updateScrollCues();
  if (typeof win?.requestAnimationFrame === "function") {
    win.requestAnimationFrame(() => {
      if (!signal.aborted) updateScrollCues();
    });
  }

  function highlightJumpChip(targetId) {
    jumpStripEl.querySelectorAll?.(".jump-chip")?.forEach((ch) => {
      ch.classList.toggle("selected", ch.dataset.id === targetId);
    });
  }

  function destroy() {
    stripAbort.abort();
    resizeObserver?.disconnect?.();
    resizeObserver = null;
    shellEl?.classList?.remove?.("can-scroll-left", "can-scroll-right");
    if (prevBtn) prevBtn.hidden = true;
    if (nextBtn) nextBtn.hidden = true;
    for (const chip of mountedChips) {
      chip.remove?.();
    }
    mountedChips.length = 0;
  }

  return { highlightJumpChip, updateScrollCues, destroy };
}
