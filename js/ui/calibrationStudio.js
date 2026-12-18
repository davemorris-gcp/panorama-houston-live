/**
 * Interactive Map Layers & Alignment Control Point Studio.
 *
 * Backed by `createCalibrationSession` (`tpsSolver.js`) so collinear, duplicate,
 * or folded (`det(J) <= 0`) anchor edits surface clear diagnostics while preserving
 * the prior valid projection transform without mutating live GCP entries prior to validation.
 */

export function createCalibrationStudio({
  rootEl = null,
  eraYear = 1891,
  calibrationSession,
  initialGcps,
  sandboxAdapter,
  filterState,
  onTransformUpdated,
  onFiltersChanged,
  onRebuildGcpMarkers,
  onOpenStateChanged,
  onEnsureSplitView = null,
}) {
  const doc = rootEl?.ownerDocument || rootEl || globalThis.document;
  const byId = (id) => doc?.getElementById?.(id) || null;

  const btnCalib = byId("btn-calibrate");
  const drawerEl = byId("calib-drawer");
  const stageEl = byId("split-stage");
  const badgeEl = byId("gcp-count-badge");
  const statsEl = byId("calib-stats-readout");
  const hintEl = byId("calib-hint");
  const btnAdd = byId("btn-add-gcp");
  const btnCopy = byId("btn-copy-gcps");
  const btnReset = byId("btn-reset-gcps");
  const btnClose = byId("btn-close-calib");
  const advancedDetailsEl = byId("calib-advanced-details");
  const ADD_CONTROL_POINT_LABEL = "+ Add Control Point";
  const defaultHintText =
    hintEl?.textContent?.trim() ||
    "Drag green numbered alignment targets to refine fallback out-of-block bayou & rail projection.";

  let isOpen = false;
  let pairingState = null;
  let copyResetTimer = null;
  const controllerAbort = new AbortController();
  const { signal } = controllerAbort;

  function resetPairingState(nextHintText = null, { clearWarning = false } = {}) {
    pairingState = null;
    stageEl?.classList.remove("calib-pairing");
    if (btnAdd) btnAdd.textContent = ADD_CONTROL_POINT_LABEL;
    hintEl?.classList.remove("pairing");
    if (clearWarning) hintEl?.classList.remove("warning");
    if (nextHintText !== null && hintEl) {
      hintEl.textContent = nextHintText;
    }
  }

  function syncGcpOverlayVisibility() {
    const showGcps = Boolean(isOpen && (!advancedDetailsEl || advancedDetailsEl.open));
    stageEl?.classList.toggle("calib-on", showGcps);
    if (!showGcps) {
      resetPairingState(pairingState ? defaultHintText : null);
    }
  }

  function cloneGcps() {
    return calibrationSession.getGcps().map((g) => ({
      ...g,
      px: [g.px[0], g.px[1]],
      lngLat: [g.lngLat[0], g.lngLat[1]],
    }));
  }

  function renderStats(errorDiagnostic = null) {
    const xform = calibrationSession.getTransform();
    const count = calibrationSession.getGcps().length;
    if (badgeEl) badgeEl.textContent = String(count);
    if (statsEl) {
      statsEl.textContent = `${count} Control Points \u00b7 Mean Fit: ${xform.meanResidualMeters.toFixed(2)} m`;
    }
    if (hintEl) {
      if (errorDiagnostic) {
        hintEl.classList.add("warning");
        hintEl.textContent = `Rejected (${errorDiagnostic.code}): ${errorDiagnostic.message} Kept prior valid spline.`;
      } else {
        hintEl.classList.remove("warning");
      }
    }
  }

  function setOpen(nextOpen, { silent = false } = {}) {
    const targetOpen = Boolean(nextOpen);
    const changed = isOpen !== targetOpen;
    isOpen = targetOpen;
    btnCalib?.classList.toggle("calib-active", isOpen);
    btnCalib?.setAttribute("aria-expanded", String(isOpen));
    drawerEl?.classList.toggle("open", isOpen);
    if (!isOpen && advancedDetailsEl) {
      advancedDetailsEl.open = false;
    }
    syncGcpOverlayVisibility();
    if (changed && !silent && typeof onOpenStateChanged === "function") {
      onOpenStateChanged(isOpen);
    }
  }

  function handleDragOsdPx(index, newPx) {
    const current = cloneGcps();
    if (!current[index]) return;
    current[index] = { ...current[index], px: [newPx[0], newPx[1]] };
    const res = calibrationSession.updateGcps(current);
    if (!res.ok) {
      renderStats(res);
      onRebuildGcpMarkers();
      return;
    }
    renderStats(null);
    onTransformUpdated();
  }

  function handleDragMapLngLat(index, newLngLat) {
    const current = cloneGcps();
    if (!current[index]) return;
    current[index] = {
      ...current[index],
      lngLat: [Number(newLngLat[0].toFixed(6)), Number(newLngLat[1].toFixed(6))],
    };
    const res = calibrationSession.updateGcps(current);
    if (!res.ok) {
      renderStats(res);
      onRebuildGcpMarkers();
      return;
    }
    renderStats(null);
    onTransformUpdated();
  }

  function handleNeatlineClickStep1(px, py) {
    if (!pairingState || pairingState.step !== 1) return false;
    pairingState = { step: 2, px: [px, py] };
    onEnsureSplitView?.();
    if (hintEl) {
      hintEl.textContent = `Step 2 of 2: Click the matching real-world street intersection on the 2026 map (${eraYear} px: ${px}, ${py}).`;
    }
    return true;
  }

  function handleMapClickStep2(lng, lat) {
    if (!pairingState || pairingState.step !== 2) return false;
    const next = cloneGcps();
    const newIdx = next.length + 1;
    next.push({
      id: `custom_gcp_${newIdx}`,
      label: `Custom Street Intersection #${newIdx}`,
      px: pairingState.px,
      lngLat: [Number(lng.toFixed(6)), Number(lat.toFixed(6))],
    });
    resetPairingState();

    const res = calibrationSession.updateGcps(next);
    if (!res.ok) {
      renderStats(res);
      return true;
    }
    if (hintEl) {
      hintEl.textContent = `Added Control Point #${newIdx} and solved Two-Stage Homography + TPS across ${next.length} anchors.`;
    }
    renderStats(null);
    onRebuildGcpMarkers();
    onTransformUpdated();
    return true;
  }

  btnCalib?.addEventListener("click", () => setOpen(!isOpen), { signal });
  btnClose?.addEventListener("click", () => setOpen(false), { signal });
  advancedDetailsEl?.addEventListener("toggle", () => syncGcpOverlayVisibility(), { signal });

  btnAdd?.addEventListener(
    "click",
    () => {
      if (pairingState) {
        resetPairingState("Pairing canceled. Drag any green numbered target to adjust alignment.");
      } else {
        pairingState = { step: 1 };
        stageEl?.classList.add("calib-pairing");
        btnAdd.textContent = "Cancel Pairing";
        hintEl?.classList.remove("warning");
        hintEl?.classList.add("pairing");
        if (hintEl) {
          hintEl.textContent = `Step 1 of 2: Click a ground-level street intersection on the ${eraYear} drawing (left pane).`;
        }
      }
    },
    { signal }
  );

  btnCopy?.addEventListener(
    "click",
    async () => {
      const jsonText = JSON.stringify(calibrationSession.getGcps(), null, 2);
      const res = await sandboxAdapter.safeClipboardWrite(jsonText);
      if (signal.aborted) return;
      btnCopy.textContent = res.ok ? "\u2713 Copied!" : "Copied to Buffer";
      if (copyResetTimer !== null) clearTimeout(copyResetTimer);
      copyResetTimer = setTimeout(() => {
        copyResetTimer = null;
        if (!signal.aborted) {
          btnCopy.textContent = "Copy GCP JSON";
        }
      }, 1600);
    },
    { signal }
  );

  btnReset?.addEventListener(
    "click",
    () => {
      const clean = initialGcps.map((g) => ({
        ...g,
        px: [...g.px],
        lngLat: [...g.lngLat],
      }));
      resetPairingState(`Reset to ${clean.length} surveyed street-intersection anchors.`, {
        clearWarning: true,
      });
      calibrationSession.updateGcps(clean);
      renderStats(null);
      onRebuildGcpMarkers();
      onTransformUpdated();
    },
    { signal }
  );

  const checkboxBindings = [
    ["chk-cat-surviving", "surviving"],
    ["chk-cat-changed", "changed"],
    ["chk-cat-water", "water"],
    ["chk-cat-cutoffs", "showModernCutoffsOn1891"],
    ["chk-cat-rail", "rail"],
  ];

  for (const [id, key] of checkboxBindings) {
    const el = byId(id);
    if (el) {
      el.checked = Boolean(filterState[key]);
      el.addEventListener(
        "change",
        (e) => {
          filterState[key] = Boolean(e.target.checked);
          onFiltersChanged();
        },
        { signal }
      );
    }
  }

  function destroy() {
    controllerAbort.abort();
    if (copyResetTimer !== null) {
      clearTimeout(copyResetTimer);
      copyResetTimer = null;
    }
    setOpen(false, { silent: true });
    resetPairingState(defaultHintText, { clearWarning: true });
    if (btnCopy) btnCopy.textContent = "Copy GCP JSON";
  }

  renderStats(null);

  return {
    isOpen: () => isOpen,
    setOpen,
    handleDragOsdPx,
    handleDragMapLngLat,
    handleNeatlineClickStep1,
    handleMapClickStep2,
    destroy,
  };
}
