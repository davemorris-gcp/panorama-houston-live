/**
 * Narrow Deferred `SkylinePort` Host.
 *
 * Buffers markers, corridors, filters, listeners, and pending camera jumps while unmounted so
 * single-pane bird's-eye boot allocates zero WebGL2 contexts or Web Workers, then replays all
 * buffered state deterministically the moment `ensureMounted()` is invoked.
 */

export function createLazySkylineHost(factory) {
  let instance = null;
  const buffered = {
    buildingsFc: null,
    corridors: null,
    corridorsVisible: false,
    survivorsHighlighted: true,
    ghostsVisible: true,
    ghostBayousVisible: true,
    satelliteVisible: false,
    pinsVisible: false,
    hotspotMarkers: [],
    gcpArgs: null,
    hoveredCorridorId: null,
    listeners: [],
    canvasLeaveHandlers: [],
    pendingCamera: null,
  };

  function ensureMounted() {
    if (instance) return instance;
    instance = factory();
    if (buffered.buildingsFc !== null) {
      instance.setBuildingsFc?.(buffered.buildingsFc);
    }
    for (const [el, lngLat] of buffered.hotspotMarkers) {
      instance.addHotspotMarker(el, lngLat);
    }
    instance.setPinsVisible(buffered.pinsVisible);
    instance.setSurvivorsHighlighted(buffered.survivorsHighlighted);
    instance.setGhostsVisible(buffered.ghostsVisible);
    instance.setGhostBayousVisible?.(buffered.ghostBayousVisible);
    instance.setSatelliteVisible(buffered.satelliteVisible);
    if (buffered.corridors !== null) {
      instance.setCorridors(buffered.corridors, buffered.corridorsVisible);
    }
    if (buffered.gcpArgs) {
      instance.setGcpMarkers(buffered.gcpArgs.gcps, buffered.gcpArgs.onDrag);
    }
    if (buffered.hoveredCorridorId) {
      instance.setHoveredCorridor(buffered.hoveredCorridorId);
    }
    for (const [evName, handler] of buffered.listeners) {
      instance.on(evName, handler);
    }
    const canvas = instance.getCanvas?.();
    if (canvas) {
      for (const fn of buffered.canvasLeaveHandlers) {
        canvas.addEventListener("mouseleave", fn);
      }
    }
    if (buffered.pendingCamera) {
      instance.jumpTo(buffered.pendingCamera);
    } else {
      instance.syncPadding();
    }
    instance.resize();
    return instance;
  }

  return {
    get isCanvasFallback() {
      return instance ? Boolean(instance.isCanvasFallback) : false;
    },
    isMounted: () => instance !== null,
    getInstance: () => instance,
    ensureMounted,
    getCamera: () => (instance ? instance.getCamera() : null),
    getCenter: () => (instance ? instance.getCenter() : null),
    getZoom: () => (instance ? instance.getZoom() : 16.0),
    getBearing: () => (instance ? instance.getBearing() : 175),
    getPitch: () => (instance ? instance.getPitch() : 53),
    getCanvas: () => (instance ? instance.getCanvas() : null),
    getDebugState: () =>
      instance
        ? instance.getDebugState()
        : { renderer: "unmounted", isStyleLoaded: false, mounted: false },
    project: (lngLat) => (instance ? instance.project(lngLat) : { x: -9999, y: -9999 }),
    unproject: (pt) => (instance ? instance.unproject(pt) : null),
    jumpTo(opts) {
      buffered.pendingCamera = opts;
      if (instance) instance.jumpTo(opts);
    },
    flyTo(opts) {
      buffered.pendingCamera = opts;
      if (instance) instance.flyTo(opts);
    },
    easeTo(opts) {
      if (instance) instance.easeTo(opts);
    },
    resize() {
      if (instance) instance.resize();
    },
    syncPadding() {
      if (instance) {
        instance.syncPadding();
      }
    },
    setBuildingsFc(nextBuildingsFc) {
      buffered.buildingsFc = nextBuildingsFc;
      if (instance) instance.setBuildingsFc?.(nextBuildingsFc);
    },
    setCorridors(corridors, visible) {
      buffered.corridors = corridors;
      buffered.corridorsVisible = visible;
      if (instance) instance.setCorridors(corridors, visible);
    },
    setSurvivorsHighlighted(val) {
      buffered.survivorsHighlighted = Boolean(val);
      if (instance) instance.setSurvivorsHighlighted(val);
    },
    setGhostsVisible(val) {
      buffered.ghostsVisible = Boolean(val);
      if (instance) instance.setGhostsVisible(val);
    },
    setGhostBayousVisible(val) {
      buffered.ghostBayousVisible = Boolean(val);
      if (instance) instance.setGhostBayousVisible?.(val);
    },
    setSatelliteVisible(val) {
      buffered.satelliteVisible = Boolean(val);
      if (instance) instance.setSatelliteVisible(val);
    },
    setPinsVisible(val) {
      buffered.pinsVisible = Boolean(val);
      if (instance) instance.setPinsVisible(val);
    },
    setHoveredCorridor(id) {
      buffered.hoveredCorridorId = id;
      if (instance) instance.setHoveredCorridor(id);
    },
    addHotspotMarker(el, lngLat) {
      buffered.hotspotMarkers.push([el, lngLat]);
      if (instance) instance.addHotspotMarker(el, lngLat);
    },
    setGcpMarkers(gcps, onDrag) {
      buffered.gcpArgs = { gcps, onDrag };
      if (instance) instance.setGcpMarkers(gcps, onDrag);
    },
    on(evName, handler) {
      buffered.listeners.push([evName, handler]);
      if (instance) instance.on(evName, handler);
    },
    onCanvasMouseLeave(fn) {
      buffered.canvasLeaveHandlers.push(fn);
      if (instance?.getCanvas?.()) {
        instance.getCanvas().addEventListener("mouseleave", fn);
      }
    },
    destroy() {
      if (instance) {
        instance.destroy?.();
        instance = null;
      }
    },
  };
}
