/**
 * Narrow Deferred `SanbornPort` Host (`MOD-2`).
 *
 * Buffers preferred Sanborn edition year, `Match Angle` rotation toggle, Curate gesture lock,
 * and pending target focus while unmounted so single-pane panorama boot creates zero extra
 * OpenSeadragon instances until the user opens `Compare Sanborn` (or loads `#view=sanborn`),
 * without leaking raw OpenSeadragon internals to `sync/` or `ui/`.
 */

import { DEFAULT_SANBORN_YEAR_PRIORITY, normalizeSanbornYear } from "../math/sanbornIndex.js";

export function createLazySanbornHost(factory, { getDefaultYear = null, getEditionYears = null } = {}) {
  let instance = null;
  const resolveDefaultYear = () =>
    (typeof getDefaultYear === "function" ? getDefaultYear() : null) ||
    DEFAULT_SANBORN_YEAR_PRIORITY[0];
  const resolveEditionYears = () =>
    typeof getEditionYears === "function" ? getEditionYears() : undefined;
  const buffered = {
    preferredYear: null,
    matchedAngle: false,
    curateLockMode: "none",
    pendingTarget: null,
  };

  function ensureMounted() {
    if (instance) return instance;
    instance = factory({
      initialPreferredYear: buffered.preferredYear,
      initialMatchAngle: buffered.matchedAngle,
    });
    instance.setCurateInteractionLock(buffered.curateLockMode);
    if (buffered.pendingTarget) {
      instance.focusPanoramaTarget({ ...buffered.pendingTarget, immediate: true });
    }
    instance.resize();
    return instance;
  }

  return {
    isMounted: () => instance !== null,
    isReady: () => (instance ? instance.isReady() : false),
    ensureMounted,
    getPreferredYear: () => (instance ? instance.getPreferredYear() : buffered.preferredYear),
    isMatchedAngle: () => (instance ? instance.isMatchedAngle() : buffered.matchedAngle),
    getRotationDeg: () => (instance ? instance.getRotationDeg() : 0),
    getAlignRotationDeg: () => (instance ? instance.getAlignRotationDeg() : 0),
    getCurrentSheet: () => (instance ? instance.getCurrentSheet() : null),
    getDebugState: () =>
      instance
        ? instance.getDebugState()
          : {
              mounted: false,
              isOpen: false,
              sheetId: "",
              sheetNumber: 0,
              year: buffered.preferredYear || resolveDefaultYear(),
              preferredYear: buffered.preferredYear,
              zoom: 0,
              rotationDeg: 0,
              alignRotationDeg: 0,
              isMatchedAngle: buffered.matchedAngle,
              loadCount: 0,
              activeBuildingId: null,
              activeSx: null,
              activeSy: null,
            },
    projectSheetPxToScreen(sx, sy) {
      return instance ? instance.projectSheetPxToScreen(sx, sy) : null;
    },
    focusPanoramaTarget(target) {
      buffered.pendingTarget = target;
      if (instance) return instance.focusPanoramaTarget(target);
      return null;
    },
    clearSelection() {
      if (buffered.pendingTarget) {
        buffered.pendingTarget = {
          ...buffered.pendingTarget,
          bldId: null,
          spotId: null,
          specialId: null,
          blockId: null,
          isSpotSelection: false,
        };
      }
      if (instance) instance.clearSelection();
    },
    syncFromPanoramaPx(px, py, opts) {
      if (instance) instance.syncFromPanoramaPx(px, py, opts);
    },
    getCenterPanoramaPx() {
      return instance ? instance.getCenterPanoramaPx() : null;
    },
    setHoverFromPanoramaPx(px, py) {
      if (instance) instance.setHoverFromPanoramaPx(px, py);
    },
    clearHover() {
      if (instance) instance.clearHover();
    },
    setPreferredYear(year, opts = {}) {
      buffered.preferredYear = normalizeSanbornYear(year, resolveEditionYears());
      if (instance) instance.setPreferredYear(buffered.preferredYear, opts);
    },
    setMatchedAngle(matched) {
      buffered.matchedAngle = Boolean(matched);
      if (instance) instance.setMatchedAngle(buffered.matchedAngle);
    },
    setCurateInteractionLock(mode) {
      buffered.curateLockMode = mode || "none";
      if (instance) instance.setCurateInteractionLock(buffered.curateLockMode);
    },
    noteOverlayLayoutShift() {
      if (instance) instance.noteOverlayLayoutShift?.();
    },
    resize() {
      if (instance) instance.resize();
    },
    destroy() {
      if (instance) {
        instance.destroy();
        instance = null;
      }
    },
  };
}
