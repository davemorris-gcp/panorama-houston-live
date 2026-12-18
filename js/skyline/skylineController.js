/**
 * Unified 3D Modern Houston Skyline Controller (`SkylineAdapter` Port Contract)
 * supporting MapLibre GL WebGL2 (`z = 0..21.5`) and automatic Canvas2D Fallback.
 *
 * Rendering & Data Invariants (`DF-5` / `MOD-3` / `SIMP-1`):
 * 1. Infinite Porch-Level Deep Zoom (`z = 21.5`) with Zero Gray Missing Tiles:
 *    Uses 100% GPU-rendered OpenFreeMap vector layers (`park`, `landcover`, `water`,
 *    `transportation`, `building`, `transportation_name`) plus `maxzoom: 18` overzoom
 *    on `Esri World_Imagery` satellite. Zero legacy `World_Light_Gray_Base` URLs exist
 *    in either WebGL2 or Canvas2D fallback!
 * 2. Z-Fight-Free 3D Extrusions & Neutral Gray Survivor Fallback:
 *    - Pre-`eraYear` surviving buildings (`0 < year_built <= eraYear`) are masked out of
 *      OpenFreeMap's `osm-3d-skyline` layer via `["!", ["within", survivorMaskFeature]]`
 *      so OSM boxes never Z-fight with or occlude historic gold survivors.
 *    - When the Gold Survivors highlight toggle is turned OFF, pre-`eraYear` buildings
 *      switch cleanly to neutral modern slate-gray rather than vanishing into empty holes.
 * 3. Era-Truthful Ghost Bayous on 2026 Map:
 *    `filled_1891_oxbow` reaches render on the 2026 3D map with a translucent cyan-teal
 *    "Ghost Bayou" water-memory glow beneath modern I-45, Memorial Drive, and US-59.
 * 4. Uniform `SkylineAdapter` Interface:
 *    Both WebGL2 and Canvas2D adapters expose the identical method contract, iterate all
 *    `MultiPolygon` exterior rings, and implement `destroy()` listener disposal.
 */

import { HOUSTON_GEODESIC_BASIS } from "../math/tpsSolver.js";
import { isBuildingStandingInEra } from "../math/spatialIndex.js";
import { getCorridorColor } from "../math/corridorPalette.js";
import { ZERO_PADDING, computeOriginFromPadding } from "../math/paneViewportMath.js";

function extractExteriorRings(geometry) {
  if (!geometry || !Array.isArray(geometry.coordinates)) return [];
  if (geometry.type === "Polygon") {
    return geometry.coordinates[0] ? [geometry.coordinates[0]] : [];
  }
  if (geometry.type === "MultiPolygon") {
    const rings = [];
    for (const poly of geometry.coordinates) {
      if (Array.isArray(poly) && poly[0]) rings.push(poly[0]);
    }
    return rings;
  }
  return [];
}

function buildSurvivorMaskFeature(buildingsFc, eraYear) {
  const coords = [];
  for (const f of buildingsFc?.features || []) {
    if (!isBuildingStandingInEra(f.properties, eraYear)) continue;
    for (const ring of extractExteriorRings(f.geometry)) {
      if (ring.length >= 4) {
        coords.push([ring]);
      }
    }
  }
  return {
    type: "Feature",
    properties: {},
    geometry: {
      type: "MultiPolygon",
      coordinates: coords,
    },
  };
}

export function buildCorridorsGeoJSON(corridors, { showGhostBayous = true } = {}) {
  const features = [];
  for (const c of corridors || []) {
    if (c.waterwayClass === "filled_1891_oxbow" && !showGhostBayous) continue;
    const lines = c.multiCoords || (c.coords ? [c.coords] : []);
    const isGhostBayou = c.waterwayClass === "filled_1891_oxbow";
    for (const ln of lines) {
      features.push({
        type: "Feature",
        geometry: { type: "LineString", coordinates: ln },
        properties: {
          id: c.id,
          name: c.name,
          category: c.category,
          waterwayClass: c.waterwayClass || "",
          isGhostBayou: isGhostBayou ? 1 : 0,
          color: getCorridorColor(c, false),
          width:
            c.category === "streetcar" || c.category.startsWith("waterway")
              ? 3.8
              : 2.4,
        },
      });
    }
  }
  return { type: "FeatureCollection", features };
}

function canCreateWebGLContext(forceDisable = false) {
  if (forceDisable) return false;
  try {
    const testCanvas = document.createElement("canvas");
    const gl = testCanvas.getContext("webgl2") || testCanvas.getContext("webgl");
    return Boolean(gl && globalThis.maplibregl);
  } catch (_err) {
    return false;
  }
}

function survivorExtrusionColorExpr(highlighted) {
  if (highlighted) {
    return "#f59e0b";
  }
  return [
    "interpolate",
    ["linear"],
    ["coalesce", ["get", "height_m"], 8],
    0,
    "#cbd5e1",
    40,
    "#94a3b8",
    150,
    "#64748b",
  ];
}

function resolveFocalPadding(getFocalViewport) {
  const vis = typeof getFocalViewport === "function" ? getFocalViewport() : null;
  if (!vis) return null;
  return {
    top: Number(vis.padTop) || 0,
    bottom: Number(vis.padBottom) || 0,
    left: Number(vis.padLeft) || 0,
    right: Number(vis.padRight) || 0,
  };
}

function withUnobstructedPadding(o = {}, getFocalViewport = null) {
  if (!o || o.padding) return o;
  const padding = resolveFocalPadding(getFocalViewport);
  return padding ? { ...o, padding } : o;
}

function createMapLibreSkylineAdapter(container, opts) {
  const {
    eraYear,
    artistCamera,
    buildingsFc,
    lostFc,
    initialCorridors,
    offlineSkyline = null,
  } = opts;

  const stoodInEraLostFc = {
    type: "FeatureCollection",
    features: (lostFc?.features || []).filter((f) =>
      isBuildingStandingInEra(f.properties, eraYear)
    ),
  };

  // Pre-era buildings vs post-era surveyed buildings evaluated dynamically against `eraYear` (`SIMP-1`)
  const survivorFilter = [
    "all",
    [">", ["coalesce", ["get", "year_built"], 0], 0],
    ["<=", ["coalesce", ["get", "year_built"], 9999], eraYear],
  ];
  const postEraSurveyedFilter = [
    "all",
    [">", ["coalesce", ["get", "year_built"], 0], eraYear],
    ["<=", ["coalesce", ["get", "height_m"], 8], 32],
  ];

  const survivorMask = buildSurvivorMaskFeature(buildingsFc, eraYear);

  const glyphsUrl =
    offlineSkyline?.glyphsUrl || "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";

  const satelliteSource = offlineSkyline?.satTilesUrl
    ? {
        type: "raster",
        tiles: [offlineSkyline.satTilesUrl],
        tileSize: 256,
        minzoom: Number.isFinite(offlineSkyline.satMinZoom) ? offlineSkyline.satMinZoom : 13,
        maxzoom: Number.isFinite(offlineSkyline.satMaxZoom) ? offlineSkyline.satMaxZoom : 16,
        ...(Array.isArray(offlineSkyline.satBounds) ? { bounds: offlineSkyline.satBounds } : {}),
        attribution: "Esri, OpenStreetMap, Library of Congress, Preservation Houston",
      }
    : {
        type: "raster",
        tiles: [
          "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
        ],
        tileSize: 256,
        maxzoom: 18,
        attribution: "Esri, OpenStreetMap, Library of Congress, Preservation Houston",
      };

  const openFreeMapSource = offlineSkyline?.vectorTilesUrl
    ? {
        type: "vector",
        tiles: [offlineSkyline.vectorTilesUrl],
        minzoom: Number.isFinite(offlineSkyline.vectorMinZoom) ? offlineSkyline.vectorMinZoom : 10,
        maxzoom: Number.isFinite(offlineSkyline.vectorMaxZoom) ? offlineSkyline.vectorMaxZoom : 14,
        ...(Array.isArray(offlineSkyline.vectorBounds) ? { bounds: offlineSkyline.vectorBounds } : {}),
      }
    : {
        type: "vector",
        url: "https://tiles.openfreemap.org/planet",
      };

  const mlMap = new globalThis.maplibregl.Map({
    container,
    // Stage layout coordinates resizes deterministically so docked-rail collapse/expand
    // conserves physical scale without racing MapLibre's internal ResizeObserver.
    trackResize: false,
    center: artistCamera.center,
    zoom: artistCamera.zoom,
    bearing: artistCamera.bearing,
    pitch: artistCamera.pitch,
    maxZoom: 21.5,
    maxPitch: 75,
    antialias: true,
    attributionControl: false,
    style: {
      version: 8,
      glyphs: glyphsUrl,
      sources: {
        "satellite-base": satelliteSource,
        openfreemap: openFreeMapSource,
        "corridors-src": {
          type: "geojson",
          data: buildCorridorsGeoJSON(initialCorridors, { showGhostBayous: true }),
        },
        "atlas-buildings": {
          type: "geojson",
          data: buildingsFc,
        },
        "lost-era": {
          type: "geojson",
          data: stoodInEraLostFc,
        },
      },
      layers: [
        {
          id: "vec-bg",
          type: "background",
          paint: { "background-color": "#efeae0" },
        },
        {
          id: "vec-park",
          type: "fill",
          source: "openfreemap",
          "source-layer": "park",
          paint: { "fill-color": "#d8ead2", "fill-opacity": 0.78 },
        },
        {
          id: "vec-landuse-green",
          type: "fill",
          source: "openfreemap",
          "source-layer": "landcover",
          filter: ["match", ["get", "class"], ["grass", "wood"], true, false],
          paint: { "fill-color": "#dfeed9", "fill-opacity": 0.6 },
        },
        {
          id: "base-sat",
          type: "raster",
          source: "satellite-base",
          layout: { visibility: "none" },
        },
        {
          id: "water-highlight",
          type: "fill",
          source: "openfreemap",
          "source-layer": "water",
          paint: { "fill-color": "#7dd3fc", "fill-opacity": 0.82 },
        },
        {
          id: "vec-waterway",
          type: "line",
          source: "openfreemap",
          "source-layer": "waterway",
          paint: {
            "line-color": "#38bdf8",
            "line-width": ["interpolate", ["exponential", 1.6], ["zoom"], 13, 1.5, 18, 6, 21, 14],
          },
        },
        {
          id: "ghost-bayou-glow",
          type: "line",
          source: "corridors-src",
          filter: ["==", ["get", "isGhostBayou"], 1],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#06b6d4",
            "line-width": ["interpolate", ["exponential", 1.55], ["zoom"], 13, 6, 16, 18, 19, 42, 21.5, 76],
            "line-opacity": 0.28,
          },
        },
        {
          id: "vec-road-minor-casing",
          type: "line",
          source: "openfreemap",
          "source-layer": "transportation",
          filter: ["match", ["get", "class"], ["minor", "service", "track", "path"], true, false],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#d5cec0",
            "line-width": ["interpolate", ["exponential", 1.65], ["zoom"], 13, 1.2, 16, 4.5, 19, 16, 21.5, 36],
          },
        },
        {
          id: "vec-road-major-casing",
          type: "line",
          source: "openfreemap",
          "source-layer": "transportation",
          filter: ["match", ["get", "class"], ["primary", "secondary", "tertiary", "trunk", "motorway"], true, false],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#c5bcb0",
            "line-width": ["interpolate", ["exponential", 1.65], ["zoom"], 12, 2.2, 16, 7.5, 19, 24, 21.5, 52],
          },
        },
        {
          id: "vec-road-minor",
          type: "line",
          source: "openfreemap",
          "source-layer": "transportation",
          filter: ["match", ["get", "class"], ["minor", "service", "track", "path"], true, false],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#ffffff",
            "line-width": ["interpolate", ["exponential", 1.65], ["zoom"], 13, 0.8, 16, 3.2, 19, 13, 21.5, 30],
          },
        },
        {
          id: "vec-road-major",
          type: "line",
          source: "openfreemap",
          "source-layer": "transportation",
          filter: ["match", ["get", "class"], ["primary", "secondary", "tertiary", "trunk"], true, false],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#fffdf9",
            "line-width": ["interpolate", ["exponential", 1.65], ["zoom"], 12, 1.5, 16, 5.6, 19, 20, 21.5, 44],
          },
        },
        {
          id: "vec-motorway",
          type: "line",
          source: "openfreemap",
          "source-layer": "transportation",
          filter: ["==", ["get", "class"], "motorway"],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#fde68a",
            "line-width": ["interpolate", ["exponential", 1.65], ["zoom"], 12, 1.8, 16, 6.5, 19, 22, 21.5, 48],
          },
        },
        {
          id: "vec-railway",
          type: "line",
          source: "openfreemap",
          "source-layer": "transportation",
          filter: ["match", ["get", "class"], ["rail", "transit"], true, false],
          paint: {
            "line-color": "#94a3b8",
            "line-dasharray": [3, 3],
            "line-width": ["interpolate", ["exponential", 1.5], ["zoom"], 13, 1.0, 18, 3.0, 21, 6.0],
          },
        },
        {
          id: "corridors-line",
          type: "line",
          source: "corridors-src",
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": ["get", "color"],
            "line-width": ["get", "width"],
            "line-opacity": 0.86,
          },
        },
        {
          id: "corridors-hover",
          type: "line",
          source: "corridors-src",
          filter: ["==", ["get", "id"], ""],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: { "line-color": "#dc2626", "line-width": 7, "line-opacity": 0.98 },
        },
        {
          id: "osm-3d-skyline",
          type: "fill-extrusion",
          source: "openfreemap",
          "source-layer": "building",
          minzoom: 13,
          ...(survivorMask.geometry.coordinates.length > 0
            ? { filter: ["!", ["within", survivorMask]] }
            : {}),
          paint: {
            "fill-extrusion-color": [
              "interpolate",
              ["linear"],
              ["coalesce", ["get", "render_height"], 10],
              0,
              "#cbd5e1",
              40,
              "#94a3b8",
              150,
              "#64748b",
              305,
              "#3b82f6",
            ],
            "fill-extrusion-height": ["coalesce", ["get", "render_height"], 8],
            "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
            "fill-extrusion-opacity": 0.66,
          },
        },
        {
          id: "atlas-post-era-lowrise",
          type: "fill-extrusion",
          source: "atlas-buildings",
          filter: postEraSurveyedFilter,
          minzoom: 15,
          paint: {
            "fill-extrusion-color": "#cbd5e1",
            "fill-extrusion-height": ["coalesce", ["get", "height_m"], 8],
            "fill-extrusion-base": 0,
            "fill-extrusion-opacity": 0.45,
          },
        },
        {
          id: "lost-era-3d",
          type: "fill-extrusion",
          source: "lost-era",
          paint: {
            "fill-extrusion-color": "#b83b2a",
            "fill-extrusion-height": ["coalesce", ["get", "height_m"], 14],
            "fill-extrusion-base": 0,
            "fill-extrusion-opacity": 0.72,
          },
        },
        {
          id: "survivors-era-3d",
          type: "fill-extrusion",
          source: "atlas-buildings",
          filter: survivorFilter,
          paint: {
            "fill-extrusion-color": survivorExtrusionColorExpr(true),
            "fill-extrusion-height": ["+", ["coalesce", ["get", "height_m"], 9], 1.5],
            "fill-extrusion-base": 0,
            "fill-extrusion-opacity": 0.96,
          },
        },
        {
          id: "road-labels-3d",
          type: "symbol",
          source: "openfreemap",
          "source-layer": "transportation_name",
          minzoom: 13.5,
          layout: {
            "symbol-placement": "line",
            "text-field": ["coalesce", ["get", "name:en"], ["get", "name"]],
            "text-font": ["Noto Sans Bold"],
            "text-size": ["interpolate", ["linear"], ["zoom"], 14, 11.5, 18, 14, 21, 17],
          },
          paint: {
            "text-color": "#1e293b",
            "text-halo-color": "rgba(255,255,255,0.94)",
            "text-halo-width": 2.0,
          },
        },
      ],
    },
  });

  if (Number.isFinite(artistCamera?.fov) && mlMap.transform) {
    mlMap.transform.fov = artistCamera.fov;
  }

  mlMap.addControl(new globalThis.maplibregl.NavigationControl({ visualizePitch: true }), "bottom-left");
  if (typeof globalThis.maplibregl?.AttributionControl === "function") {
    mlMap.addControl(new globalThis.maplibregl.AttributionControl({ compact: true }), "bottom-right");
  }

  // Track persistent style initialization (`style.load`) rather than transient `isStyleLoaded()`
  // (which flips false while tiles stream or right after a paint/filter update, causing `once("load")`
  // callbacks registered post-boot to never fire).
  let styleReady = Boolean(mlMap.style && mlMap.getLayer("survivors-era-3d"));
  const pendingStyleOps = [];
  const runWhenStyleReady = (fn) => {
    if (styleReady || (mlMap.style && mlMap.getLayer("survivors-era-3d"))) {
      styleReady = true;
      fn();
    } else {
      pendingStyleOps.push(fn);
    }
  };
  mlMap.once("style.load", () => {
    styleReady = true;
    while (pendingStyleOps.length > 0) {
      const op = pendingStyleOps.shift();
      op();
    }
  });

  const mlMarkers = [];
  const mlGcpMarkers = [];
  let cachedCorridors = initialCorridors || [];
  let ribbonsVisible = true;
  let ghostBayousVisible = true;
  let suppressPaddingMoveEvents = false;

  function refreshCorridorSource() {
    runWhenStyleReady(() => {
      const src = mlMap.getSource("corridors-src");
      if (src) {
        src.setData(buildCorridorsGeoJSON(cachedCorridors, { showGhostBayous: ghostBayousVisible }));
      }
      for (const lid of ["corridors-line", "corridors-hover", "ghost-bayou-glow"]) {
        if (mlMap.getLayer(lid)) {
          const vis =
            lid === "ghost-bayou-glow"
              ? ribbonsVisible && ghostBayousVisible
              : ribbonsVisible;
          mlMap.setLayoutProperty(lid, "visibility", vis ? "visible" : "none");
        }
      }
    });
  }

  function jumpWithPadding(rawOpts = {}) {
    const padded = withUnobstructedPadding(rawOpts, opts.getFocalViewport);
    if (padded?.padding && typeof mlMap.setPadding === "function") {
      mlMap.setPadding(padded.padding);
    }
    mlMap.jumpTo(padded);
  }

  // Keep the current geographic center anchored at its existing screen pixel (targetScr) when
  // asymmetric overlay padding changes, evaluating mlMap.unproject(targetScr) directly at targetScr's
  // 3D perspective depth (<= 12 polish steps to <= 0.05 px for Mercator cos(lat) curvature).
  function syncPadding() {
    const nextPad = resolveFocalPadding(opts.getFocalViewport) || ZERO_PADDING;
    const w = container?.clientWidth || 0;
    const h = container?.clientHeight || 0;
    suppressPaddingMoveEvents = true;
    try {
      if (
        w > 0 &&
        h > 0 &&
        typeof mlMap.unproject === "function" &&
        typeof mlMap.project === "function"
      ) {
        const prevCenter = mlMap.getCenter();
        const targetScr = mlMap.project([prevCenter.lng, prevCenter.lat]);
        if (typeof mlMap.setPadding === "function") {
          mlMap.setPadding(nextPad);
        }
        mlMap.jumpTo({ center: [prevCenter.lng, prevCenter.lat], padding: nextPad });
        for (let step = 0; step < 12; step++) {
          const proj = mlMap.project([prevCenter.lng, prevCenter.lat]);
          if (!proj || !targetScr || Math.hypot(proj.x - targetScr.x, proj.y - targetScr.y) <= 0.05) {
            break;
          }
          const curC = mlMap.getCenter();
          const llAtTarget = mlMap.unproject([targetScr.x, targetScr.y]);
          if (!curC || !llAtTarget) break;
          mlMap.jumpTo({
            center: [
              prevCenter.lng + (curC.lng - llAtTarget.lng),
              prevCenter.lat + (curC.lat - llAtTarget.lat),
            ],
            padding: nextPad,
          });
        }
        return;
      }
      if (typeof mlMap.setPadding === "function") {
        mlMap.setPadding(nextPad);
      } else {
        mlMap.jumpTo({ padding: nextPad });
      }
    } finally {
      suppressPaddingMoveEvents = false;
    }
  }

  return {
    isCanvasFallback: false,
    getCamera() {
      const c = mlMap.getCenter();
      return {
        lng: c.lng,
        lat: c.lat,
        zoom: mlMap.getZoom(),
        bearing: mlMap.getBearing(),
        pitch: mlMap.getPitch(),
      };
    },
    getCenter: () => mlMap.getCenter(),
    getZoom: () => mlMap.getZoom(),
    getBearing: () => mlMap.getBearing(),
    getPitch: () => mlMap.getPitch(),
    getCanvas: () => mlMap.getCanvas(),
    project: (ll) => mlMap.project(ll),
    unproject: (pt) => mlMap.unproject(pt),
    // Suppress MapLibre's synchronous move/moveend events during programmatic container
    // resize so docked-rail transitions never hijack cameraSync state.
    resize() {
      suppressPaddingMoveEvents = true;
      try {
        mlMap.resize();
      } finally {
        suppressPaddingMoveEvents = false;
      }
    },
    syncPadding,
    jumpTo: (o) => jumpWithPadding(o),
    // Use `easeTo` rather than van Wijk & Nuij parabolic `flyTo` so clicking placemarkers or blocks
    // glides smoothly at constant/monotonic zoom without zooming the viewer out mid-transition.
    flyTo: (o) => mlMap.easeTo(withUnobstructedPadding(o, opts.getFocalViewport)),
    easeTo: (o) => mlMap.easeTo(withUnobstructedPadding(o, opts.getFocalViewport)),
    on: (ev, fn) =>
      mlMap.on(ev, (...args) => {
        if (suppressPaddingMoveEvents && (ev === "move" || ev === "moveend")) return;
        fn(...args);
      }),
    addHotspotMarker(el, lngLat) {
      el.style.transform = "none";
      const m = new globalThis.maplibregl.Marker({ element: el, anchor: "center" })
        .setLngLat(lngLat)
        .addTo(mlMap);
      mlMarkers.push(m);
    },
    setGcpMarkers(gcpList, onDragLngLat) {
      mlGcpMarkers.forEach((m) => m.remove());
      mlGcpMarkers.length = 0;
      (gcpList || []).forEach((g, idx) => {
        const el = document.createElement("div");
        el.className = "gcp-handle";
        el.style.transform = "none";
        el.dataset.gcpIndex = String(idx);
        el.textContent = String(idx + 1);
        el.title = `GCP #${idx + 1}: ${g.label} (drag to adjust 2026 anchor)`;
        const m = new globalThis.maplibregl.Marker({
          element: el,
          anchor: "center",
          draggable: true,
        })
          .setLngLat(g.lngLat)
          .addTo(mlMap);
        m.on("drag", () => {
          const ll = m.getLngLat();
          if (typeof onDragLngLat === "function") onDragLngLat(idx, [ll.lng, ll.lat]);
        });
        mlGcpMarkers.push(m);
      });
    },
    setBuildingsFc(nextBuildingsFc) {
      const safeFc = nextBuildingsFc?.features
        ? nextBuildingsFc
        : { type: "FeatureCollection", features: [] };
      const nextMask = buildSurvivorMaskFeature(safeFc, eraYear);
      runWhenStyleReady(() => {
        const src = mlMap.getSource?.("atlas-buildings");
        if (src && typeof src.setData === "function") {
          src.setData(safeFc);
        }
        if (mlMap.getLayer?.("osm-3d-skyline")) {
          mlMap.setFilter?.(
            "osm-3d-skyline",
            nextMask.geometry.coordinates.length > 0 ? ["!", ["within", nextMask]] : null
          );
        }
      });
    },
    setCorridors(list, visible) {
      cachedCorridors = list || [];
      ribbonsVisible = Boolean(visible);
      refreshCorridorSource();
    },
    setHoveredCorridor(cid) {
      if (styleReady && mlMap.getLayer("corridors-hover")) {
        mlMap.setFilter("corridors-hover", ["==", ["get", "id"], cid || ""]);
      }
    },
    setPinsVisible(v) {
      mlMarkers.forEach((m) => {
        m.getElement().style.display = v ? "inline-flex" : "none";
      });
    },
    setSurvivorsHighlighted(highlighted) {
      runWhenStyleReady(() => {
        if (mlMap.getLayer("survivors-era-3d")) {
          mlMap.setPaintProperty(
            "survivors-era-3d",
            "fill-extrusion-color",
            survivorExtrusionColorExpr(Boolean(highlighted))
          );
          mlMap.setPaintProperty(
            "survivors-era-3d",
            "fill-extrusion-opacity",
            highlighted ? 0.96 : 0.72
          );
        }
      });
    },
    setGhostsVisible(v) {
      runWhenStyleReady(() => {
        if (mlMap.getLayer("lost-era-3d")) {
          mlMap.setLayoutProperty("lost-era-3d", "visibility", v ? "visible" : "none");
        }
      });
    },
    setGhostBayousVisible(v) {
      ghostBayousVisible = Boolean(v);
      refreshCorridorSource();
    },
    setSatelliteVisible(v) {
      runWhenStyleReady(() => {
        if (mlMap.getLayer("base-sat")) {
          mlMap.setLayoutProperty("base-sat", "visibility", v ? "visible" : "none");
        }
        for (const lid of [
          "vec-road-minor-casing",
          "vec-road-major-casing",
          "vec-road-minor",
          "vec-road-major",
          "vec-motorway",
        ]) {
          if (mlMap.getLayer(lid)) {
            mlMap.setPaintProperty(lid, "line-opacity", v ? 0.28 : 1.0);
          }
        }
        if (mlMap.getLayer("water-highlight")) {
          mlMap.setPaintProperty("water-highlight", "fill-opacity", v ? 0.26 : 0.82);
        }
      });
    },
    getDebugState() {
      const ready = Boolean(styleReady || (mlMap.style && mlMap.getLayer("survivors-era-3d")));
      return {
        mounted: true,
        renderer: "webgl2",
        isStyleLoaded: ready,
        padding: typeof mlMap.getPadding === "function" ? mlMap.getPadding() : null,
        osmFilter: ready && mlMap.getLayer("osm-3d-skyline") ? mlMap.getFilter("osm-3d-skyline") : null,
        survivorColor:
          ready && mlMap.getLayer("survivors-era-3d")
            ? mlMap.getPaintProperty("survivors-era-3d", "fill-extrusion-color")
            : null,
        lostVisibility:
          ready && mlMap.getLayer("lost-era-3d")
            ? mlMap.getLayoutProperty("lost-era-3d", "visibility") || "visible"
            : null,
        satVisibility:
          ready && mlMap.getLayer("base-sat")
            ? mlMap.getLayoutProperty("base-sat", "visibility") || "none"
            : null,
      };
    },
    destroy() {
      mlMarkers.forEach((m) => m.remove());
      mlGcpMarkers.forEach((m) => m.remove());
      mlMap.remove();
    },
  };
}

/**
 * Software 3D Perspective Canvas2D Skyline Adapter (used automatically when WebGL is disabled).
 * Uses vector street/bayou geometry + optional `Esri World_Imagery` satellite (`tz <= 18`),
 * iterates ALL exterior rings of `MultiPolygon` footprints, and disposes window listeners on `destroy()`.
 */
function createCanvasSkylineAdapter(container, opts) {
  const {
    eraYear,
    artistCamera,
    buildingsFc,
    lostFc,
    initialCorridors,
    offlineSkyline = null,
  } = opts;

  const wrap = document.createElement("div");
  wrap.className = "canvas-skyline-wrap";
  const canvas = document.createElement("canvas");
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.style.display = "block";
  const pinLayer = document.createElement("div");
  pinLayer.className = "canvas-pin-layer";
  wrap.appendChild(canvas);
  wrap.appendChild(pinLayer);
  container.replaceChildren(wrap);

  const ctx = canvas.getContext("2d");
  let center = [...artistCamera.center];
  let zoom = artistCamera.zoom;
  let bearing = artistCamera.bearing;
  let pitch = artistCamera.pitch;
  let survivorsHighlighted = true;
  let showGhosts = true;
  let showGhostBayous = true;
  let showSatellite = false;
  let pinsVisible = true;
  let corridorsData = initialCorridors || [];
  let hoveredCorridorId = null;
  let ribbonsVisible = true;
  let destroyed = false;

  const listeners = { move: [], moveend: [], click: [], mousemove: [] };
  const markers = [];
  const gcpMarkers = [];
  const gcpWindowCleanups = [];
  const satTileCache = new Map();

  const mLng = HOUSTON_GEODESIC_BASIS.metersPerDegLng;
  const mLat = HOUSTON_GEODESIC_BASIS.metersPerDegLat;

  function scalePxPerMeter() {
    return Math.pow(2, zoom - 15.65) * 0.62;
  }

  function getPerspectiveDenom() {
    const fovDeg = Number.isFinite(artistCamera?.fov)
      ? Math.max(5, Math.min(60, artistCamera.fov))
      : 36.87;
    // Scale focal denominator continuously by cot(fov / 2): 36.87 deg -> ~2600, 11 deg -> ~8980.
    return 866.7 / Math.tan((fovDeg * Math.PI) / 360);
  }

  let activePadding = { top: 0, bottom: 0, left: 0, right: 0 };

  function getCanvasFocalOrigin(w, h) {
    return computeOriginFromPadding(activePadding, w, h, 0.54);
  }

  function project3D(lng, lat, zMeters = 0) {
    const w = canvas.clientWidth || 700;
    const h = canvas.clientHeight || 800;
    const { fx, fy } = getCanvasFocalOrigin(w, h);
    const dxEast = (lng - center[0]) * mLng;
    const dyNorth = (lat - center[1]) * mLat;
    const rad = (bearing * Math.PI) / 180;
    const sinB = Math.sin(rad);
    const cosB = Math.cos(rad);
    const rightM = dxEast * cosB - dyNorth * sinB;
    const fwdM = dxEast * sinB + dyNorth * cosB;

    const s = scalePxPerMeter();
    const pitchRad = (pitch * Math.PI) / 180;
    const cosP = Math.max(0.28, Math.cos(pitchRad));
    const sinP = Math.sin(pitchRad);
    const perspDenom = getPerspectiveDenom();

    const persp = 1 / Math.max(0.45, 1 + (fwdM * sinP) / perspDenom);
    const sx = fx + rightM * s * persp;
    const sy =
      fy -
      fwdM * s * cosP * persp -
      zMeters * s * (0.45 + 0.75 * sinP) * persp;
    return { x: sx, y: sy, depth: fwdM };
  }

  function unproject2D(sx, sy) {
    const w = canvas.clientWidth || 700;
    const h = canvas.clientHeight || 800;
    const { fx, fy } = getCanvasFocalOrigin(w, h);
    const s = scalePxPerMeter();
    const pitchRad = (pitch * Math.PI) / 180;
    const cosP = Math.max(0.28, Math.cos(pitchRad));
    const sinP = Math.sin(pitchRad);
    const perspDenom = getPerspectiveDenom();

    // Exact closed-form rational inverse of `project3D(lng, lat, 0)`:
    // sy = fy - fwdM * s * cosP / Math.max(0.45, 1 + fwdM * sinP / perspDenom)
    const dy = fy - sy;
    const denom = s * cosP - (dy * sinP) / perspDenom;
    let fwdM = denom > 1e-6 ? dy / denom : (0.45 * dy) / (s * cosP);
    if (1 + (fwdM * sinP) / perspDenom < 0.45) {
      fwdM = (0.45 * dy) / (s * cosP);
    }
    const persp = 1 / Math.max(0.45, 1 + (fwdM * sinP) / perspDenom);
    const rightM = (sx - fx) / (s * persp);

    const rad = (bearing * Math.PI) / 180;
    const sinB = Math.sin(rad);
    const cosB = Math.cos(rad);
    const dxEast = rightM * cosB + fwdM * sinB;
    const dyNorth = -rightM * sinB + fwdM * cosB;
    return {
      lng: center[0] + dxEast / mLng,
      lat: center[1] + dyNorth / mLat,
    };
  }

  // Expand ALL Polygon and MultiPolygon exterior rings (`DF-5`)
  const allPolys = [];
  function rebuildPolys(nextBuildingsFc) {
    allPolys.length = 0;
    for (const f of nextBuildingsFc?.features || []) {
      const p = f.properties || {};
      const surv = isBuildingStandingInEra(p, eraYear);
      for (const ring of extractExteriorRings(f.geometry)) {
        if (ring.length >= 3) {
          allPolys.push({
            ring,
            lng: p.lng,
            lat: p.lat,
            h: Number(p.height_m || 8),
            surv,
            ghost: false,
          });
        }
      }
    }
    for (const f of lostFc?.features || []) {
      const p = f.properties || {};
      if (!isBuildingStandingInEra(p, eraYear)) continue;
      for (const ring of extractExteriorRings(f.geometry)) {
        if (ring.length >= 3) {
          allPolys.push({
            ring,
            lng: p.lng,
            lat: p.lat,
            h: Number(p.height_m || 14),
            surv: false,
            ghost: true,
          });
        }
      }
    }
  }
  rebuildPolys(buildingsFc);

  function lngLatToTile(lng, lat, z) {
    const n = Math.pow(2, z);
    const x = Math.floor(((lng + 180) / 360) * n);
    const latRad = (lat * Math.PI) / 180;
    const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
    return [x, y];
  }

  function tileBounds(tx, ty, z) {
    const n = Math.pow(2, z);
    const lng0 = (tx / n) * 360 - 180;
    const lng1 = ((tx + 1) / n) * 360 - 180;
    const n0 = Math.PI - (2 * Math.PI * ty) / n;
    const n1 = Math.PI - (2 * Math.PI * (ty + 1)) / n;
    const lat0 = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n0) - Math.exp(-n0)));
    const lat1 = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n1) - Math.exp(-n1)));
    return [lng0, lat0, lng1, lat1];
  }

  function getSatelliteTile(tx, ty, tz) {
    const key = `${tz}_${tx}_${ty}`;
    if (satTileCache.has(key)) return satTileCache.get(key);
    const img = new Image();
    if (offlineSkyline?.satTilesUrl) {
      const [west, north, east, south] = tileBounds(tx, ty, tz);
      const b = offlineSkyline.satBounds;
      if (Array.isArray(b) && b.length === 4) {
        const [bWest, bSouth, bEast, bNorth] = b;
        if (east < bWest || west > bEast || north < bSouth || south > bNorth) {
          satTileCache.set(key, img);
          return img;
        }
      }
      img.src = offlineSkyline.satTilesUrl
        .replace("{z}", String(tz))
        .replace("{y}", String(ty))
        .replace("{x}", String(tx));
    } else {
      img.crossOrigin = "anonymous";
      img.src = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${tz}/${ty}/${tx}`;
    }
    img.onload = () => scheduleRender();
    satTileCache.set(key, img);
    return img;
  }

  function drawAffineTriangle(img, sx0, sy0, sx1, sy1, sx2, sy2, dx0, dy0, dx1, dy1, dx2, dy2) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(dx0, dy0);
    ctx.lineTo(dx1, dy1);
    ctx.lineTo(dx2, dy2);
    ctx.closePath();
    ctx.clip();
    const denom = sx0 * (sy1 - sy2) + sx1 * (sy2 - sy0) + sx2 * (sy0 - sy1);
    if (Math.abs(denom) > 1e-6) {
      const m11 = (dx0 * (sy1 - sy2) + dx1 * (sy2 - sy0) + dx2 * (sy0 - sy1)) / denom;
      const m12 = (dx0 * (sx2 - sx1) + dx1 * (sx0 - sx2) + dx2 * (sx1 - sx0)) / denom;
      const m13 = (dx0 * (sx1 * sy2 - sx2 * sy1) + dx1 * (sx2 * sy0 - sx0 * sy2) + dx2 * (sx0 * sy1 - sx1 * sy0)) / denom;
      const m21 = (dy0 * (sy1 - sy2) + dy1 * (sy2 - sy0) + dy2 * (sy0 - sy1)) / denom;
      const m22 = (dy0 * (sx2 - sx1) + dy1 * (sx0 - sx2) + dy2 * (sx1 - sx0)) / denom;
      const m23 = (dy0 * (sx1 * sy2 - sx2 * sy1) + dy1 * (sx2 * sy0 - sx0 * sy2) + dy2 * (sx0 * sy1 - sx1 * sy0)) / denom;
      ctx.transform(m11, m21, m12, m22, m13, m23);
      ctx.drawImage(img, 0, 0);
    }
    ctx.restore();
  }

  let rafPending = false;
  function scheduleRender() {
    if (rafPending || destroyed) return;
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      if (!destroyed) render();
    });
  }

  function render() {
    const dpr = globalThis.devicePixelRatio || 1;
    const w = wrap.clientWidth || 700;
    const h = wrap.clientHeight || 800;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    ctx.save();
    ctx.scale(dpr, dpr);

    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, showSatellite ? "#1e293b" : "#dfeaf6");
    grad.addColorStop(0.28, showSatellite ? "#334155" : "#f2eee4");
    grad.addColorStop(1, showSatellite ? "#1e293b" : "#ebe5d8");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    if (showSatellite) {
      const maxSatZ = Number.isFinite(offlineSkyline?.satMaxZoom) ? offlineSkyline.satMaxZoom : 18;
      const minSatZ = Number.isFinite(offlineSkyline?.satMinZoom) ? offlineSkyline.satMinZoom : 14;
      const tz = Math.min(maxSatZ, Math.max(minSatZ, Math.floor(zoom)));
      const span = zoom >= 17.5 ? 1 : 2;
      const [cxT, cyT] = lngLatToTile(center[0], center[1], tz);
      for (let tx = cxT - span; tx <= cxT + span; tx++) {
        for (let ty = cyT - span; ty <= cyT + span; ty++) {
          const img = getSatelliteTile(tx, ty, tz);
          if (!img.complete || !img.naturalWidth) continue;
          const [lng0, lat0, lng1, lat1] = tileBounds(tx, ty, tz);
          const p00 = project3D(lng0, lat0, 0);
          const p10 = project3D(lng1, lat0, 0);
          const p11 = project3D(lng1, lat1, 0);
          const p01 = project3D(lng0, lat1, 0);
          drawAffineTriangle(img, 0, 0, 256, 0, 256, 256, p00.x, p00.y, p10.x, p10.y, p11.x, p11.y);
          drawAffineTriangle(img, 0, 0, 256, 256, 0, 256, p00.x, p00.y, p11.x, p11.y, p01.x, p01.y);
        }
      }
    }

    if (ribbonsVisible && corridorsData.length) {
      for (const c of corridorsData) {
        if (c.waterwayClass === "filled_1891_oxbow" && !showGhostBayous) continue;
        const isHov = c.id === hoveredCorridorId;
        const lines = c.multiCoords || (c.coords ? [c.coords] : []);
        ctx.save();
        if (c.waterwayClass === "filled_1891_oxbow") {
          ctx.strokeStyle = "rgba(6, 182, 212, 0.30)";
          ctx.lineWidth = 14;
          ctx.lineCap = "round";
          for (const ln of lines) {
            ctx.beginPath();
            ln.forEach((pt, idx) => {
              const pr = project3D(pt[0], pt[1], 0.2);
              if (idx === 0) ctx.moveTo(pr.x, pr.y);
              else ctx.lineTo(pr.x, pr.y);
            });
            ctx.stroke();
          }
        }
        ctx.strokeStyle = getCorridorColor(c, isHov);
        ctx.lineWidth = isHov ? 5.5 : c.category === "streetcar" || c.category.startsWith("waterway") ? 3.2 : 2.1;
        ctx.globalAlpha = isHov ? 0.98 : 0.8;
        if (!isHov && (c.category === "vanished" || c.category === "renamed" || c.category === "rail")) {
          ctx.setLineDash([7, 5]);
        }
        for (const ln of lines) {
          ctx.beginPath();
          ln.forEach((pt, idx) => {
            const pr = project3D(pt[0], pt[1], 0.5);
            if (idx === 0) ctx.moveTo(pr.x, pr.y);
            else ctx.lineTo(pr.x, pr.y);
          });
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    const visible = [];
    for (const b of allPolys) {
      if (b.ghost && !showGhosts) continue;
      const cProj = project3D(b.lng, b.lat, 0);
      if (cProj.x < -160 || cProj.x > w + 160 || cProj.y < -120 || cProj.y > h + 260) continue;
      visible.push({ b, depth: cProj.depth });
    }
    visible.sort((a, b) => b.depth - a.depth);

    for (const { b } of visible) {
      const isGold = b.surv && survivorsHighlighted;
      let roofFill;
      let wallFill;
      let strokeCol;
      let alpha;
      if (isGold) {
        roofFill = "#fbbf24";
        wallFill = "#d97706";
        strokeCol = "#92400e";
        alpha = 0.96;
      } else if (b.ghost) {
        roofFill = "#dc2626";
        wallFill = "#991b1b";
        strokeCol = "#7f1d1d";
        alpha = 0.68;
      } else if (b.h >= 120) {
        roofFill = "#60a5fa";
        wallFill = "#3b82f6";
        strokeCol = "#1d4ed8";
        alpha = 0.78;
      } else if (b.h >= 35) {
        roofFill = "#94a3b8";
        wallFill = "#64748b";
        strokeCol = "#475569";
        alpha = 0.75;
      } else {
        roofFill = "#cbd5e1";
        wallFill = "#94a3b8";
        strokeCol = "#64748b";
        alpha = 0.72;
      }

      const basePts = b.ring.map((pt) => project3D(pt[0], pt[1], 0));
      const roofPts = b.ring.map((pt) => project3D(pt[0], pt[1], b.h));

      ctx.save();
      ctx.globalAlpha = alpha;
      if (pitch > 4 && b.h > 2) {
        ctx.fillStyle = wallFill;
        ctx.strokeStyle = strokeCol;
        ctx.lineWidth = 0.6;
        for (let i = 0; i < basePts.length - 1; i++) {
          ctx.beginPath();
          ctx.moveTo(basePts[i].x, basePts[i].y);
          ctx.lineTo(basePts[i + 1].x, basePts[i + 1].y);
          ctx.lineTo(roofPts[i + 1].x, roofPts[i + 1].y);
          ctx.lineTo(roofPts[i].x, roofPts[i].y);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
      }

      ctx.fillStyle = roofFill;
      ctx.strokeStyle = strokeCol;
      ctx.lineWidth = isGold ? 1.4 : 0.7;
      ctx.beginPath();
      roofPts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    for (const m of markers) {
      if (!pinsVisible) {
        m.el.style.display = "none";
        continue;
      }
      const pr = project3D(m.lngLat[0], m.lngLat[1], 12);
      if (pr.x >= 0 && pr.x <= w && pr.y >= 0 && pr.y <= h) {
        m.el.style.display = "inline-flex";
        m.el.style.left = `${pr.x}px`;
        m.el.style.top = `${pr.y}px`;
      } else {
        m.el.style.display = "none";
      }
    }

    for (const gm of gcpMarkers) {
      const pr = project3D(gm.lngLat[0], gm.lngLat[1], 2);
      if (pr.x >= 0 && pr.x <= w && pr.y >= 0 && pr.y <= h) {
        gm.el.style.left = `${pr.x}px`;
        gm.el.style.top = `${pr.y}px`;
        gm.el.style.visibility = "visible";
      } else {
        gm.el.style.visibility = "hidden";
      }
    }

    ctx.restore();
  }

  let isDragging = false;
  let dragStart = [0, 0];
  let movedPx = 0;

  const onCanvasMouseDown = (e) => {
    isDragging = true;
    dragStart = [e.clientX, e.clientY];
    movedPx = 0;
  };

  const onWindowMouseMove = (e) => {
    if (!isDragging) return;
    const dx = e.clientX - dragStart[0];
    const dy = e.clientY - dragStart[1];
    dragStart = [e.clientX, e.clientY];
    movedPx += Math.hypot(dx, dy);

    const { fx, fy } = getCanvasFocalOrigin(canvas.clientWidth || 700, canvas.clientHeight || 800);
    const g0 = unproject2D(fx, fy);
    const g1 = unproject2D(fx - dx, fy - dy);
    center = [center[0] + (g1.lng - g0.lng), center[1] + (g1.lat - g0.lat)];
    scheduleRender();
    listeners.move.forEach((fn) => fn());
  };

  const onWindowMouseUp = () => {
    if (isDragging) {
      isDragging = false;
      listeners.moveend.forEach((fn) => fn());
    }
  };

  const onCanvasMouseMove = (e) => {
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const lngLat = unproject2D(sx, sy);
    listeners.mousemove.forEach((fn) => fn({ lngLat, point: { x: sx, y: sy } }));
  };

  const onCanvasClick = (e) => {
    if (movedPx > 5) return;
    const rect = canvas.getBoundingClientRect();
    const lngLat = unproject2D(e.clientX - rect.left, e.clientY - rect.top);
    listeners.click.forEach((fn) => fn({ lngLat }));
  };

  const onCanvasWheel = (e) => {
    e.preventDefault();
    zoom = Math.max(13.6, Math.min(21.5, zoom - e.deltaY * 0.0018));
    scheduleRender();
    listeners.move.forEach((fn) => fn());
    listeners.moveend.forEach((fn) => fn());
  };

  canvas.addEventListener("mousedown", onCanvasMouseDown);
  window.addEventListener("mousemove", onWindowMouseMove);
  window.addEventListener("mouseup", onWindowMouseUp);
  canvas.addEventListener("mousemove", onCanvasMouseMove);
  canvas.addEventListener("click", onCanvasClick);
  canvas.addEventListener("wheel", onCanvasWheel, { passive: false });
  window.addEventListener("resize", scheduleRender);

  scheduleRender();

  function applyCameraOptions(rawOpts = {}) {
    const o = withUnobstructedPadding(rawOpts, opts.getFocalViewport);
    if (o.padding) {
      activePadding = {
        top: Number(o.padding.top) || 0,
        bottom: Number(o.padding.bottom) || 0,
        left: Number(o.padding.left) || 0,
        right: Number(o.padding.right) || 0,
      };
    }
    if (o.center) center = [o.center[0], o.center[1]];
    if (typeof o.zoom === "number") zoom = o.zoom;
    if (typeof o.bearing === "number") bearing = o.bearing;
    if (typeof o.pitch === "number") pitch = o.pitch;
    scheduleRender();
    listeners.move.forEach((fn) => fn());
    listeners.moveend.forEach((fn) => fn());
  }

  // Keep rendered 2D/3D canvas pixels stationary when asymmetric overlay padding changes.
  function syncPadding() {
    const nextPad = resolveFocalPadding(opts.getFocalViewport) || ZERO_PADDING;
    const w = canvas.clientWidth || 700;
    const h = canvas.clientHeight || 800;
    const { fx: oldFx, fy: oldFy } = getCanvasFocalOrigin(w, h);
    const oldCenter = [center[0], center[1]];
    activePadding = nextPad;
    // Because `project3D(p; c)` depends strictly on `(p - c)`, solving `F(off - oldCenter) + newFocal = oldFocal`
    // via `unproject2D(oldFx, oldFy)` yields `newCenter = 2 * oldCenter - off` with zero perspective foreshortening error.
    const off = unproject2D(oldFx, oldFy);
    center = [2 * oldCenter[0] - off.lng, 2 * oldCenter[1] - off.lat];
    scheduleRender();
  }

  return {
    isCanvasFallback: true,
    getCamera: () => ({ lng: center[0], lat: center[1], zoom, bearing, pitch }),
    getCenter: () => ({ lng: center[0], lat: center[1] }),
    getZoom: () => zoom,
    getBearing: () => bearing,
    getPitch: () => pitch,
    getCanvas: () => canvas,
    project: ([lng, lat]) => project3D(lng, lat, 0),
    unproject: ([x, y]) => unproject2D(x, y),
    resize: () => scheduleRender(),
    syncPadding,
    jumpTo: (o) => applyCameraOptions(o),
    flyTo: (o) => applyCameraOptions(o),
    easeTo: (o) => applyCameraOptions(o),
    on(ev, fn) {
      if (listeners[ev]) listeners[ev].push(fn);
    },
    addHotspotMarker(el, lngLat) {
      pinLayer.appendChild(el);
      markers.push({ el, lngLat });
      scheduleRender();
    },
    setGcpMarkers(gcpList, onDragLngLat) {
      gcpWindowCleanups.forEach((fn) => fn());
      gcpWindowCleanups.length = 0;
      gcpMarkers.forEach((m) => m.el.remove());
      gcpMarkers.length = 0;

      (gcpList || []).forEach((g, idx) => {
        const el = document.createElement("div");
        el.className = "gcp-handle";
        el.dataset.gcpIndex = String(idx);
        el.textContent = String(idx + 1);
        el.title = `GCP #${idx + 1}: ${g.label} (drag to adjust 2026 anchor)`;
        let draggingGcp = false;
        const mObj = { el, lngLat: [...g.lngLat] };

        const onDown = (ev) => {
          ev.stopPropagation();
          draggingGcp = true;
        };
        const onMove = (ev) => {
          if (!draggingGcp) return;
          const rect = canvas.getBoundingClientRect();
          const ll = unproject2D(ev.clientX - rect.left, ev.clientY - rect.top);
          mObj.lngLat = [ll.lng, ll.lat];
          if (typeof onDragLngLat === "function") onDragLngLat(idx, [ll.lng, ll.lat]);
          scheduleRender();
        };
        const onUp = () => {
          draggingGcp = false;
        };

        el.addEventListener("mousedown", onDown);
        window.addEventListener("mousemove", onMove);
        window.addEventListener("mouseup", onUp);
        gcpWindowCleanups.push(() => {
          window.removeEventListener("mousemove", onMove);
          window.removeEventListener("mouseup", onUp);
        });

        pinLayer.appendChild(el);
        gcpMarkers.push(mObj);
      });
      scheduleRender();
    },
    setBuildingsFc(nextBuildingsFc) {
      rebuildPolys(nextBuildingsFc);
      scheduleRender();
    },
    setCorridors(list, visible) {
      corridorsData = list || [];
      ribbonsVisible = Boolean(visible);
      scheduleRender();
    },
    setHoveredCorridor(cid) {
      if (hoveredCorridorId !== cid) {
        hoveredCorridorId = cid;
        scheduleRender();
      }
    },
    setPinsVisible(v) {
      pinsVisible = Boolean(v);
      scheduleRender();
    },
    setSurvivorsHighlighted(highlighted) {
      survivorsHighlighted = Boolean(highlighted);
      scheduleRender();
    },
    setGhostsVisible(v) {
      showGhosts = Boolean(v);
      scheduleRender();
    },
    setGhostBayousVisible(v) {
      showGhostBayous = Boolean(v);
      scheduleRender();
    },
    setSatelliteVisible(v) {
      showSatellite = Boolean(v);
      scheduleRender();
    },
    getDebugState() {
      return {
        mounted: true,
        renderer: "canvas2d",
        isStyleLoaded: true,
        padding: { ...activePadding },
        polygonCount: allPolys.length,
        survivorColor: survivorsHighlighted ? "#fbbf24" : "#cbd5e1",
        lostVisibility: showGhosts ? "visible" : "none",
        satVisibility: showSatellite ? "visible" : "none",
      };
    },
    destroy() {
      destroyed = true;
      gcpWindowCleanups.forEach((fn) => fn());
      gcpWindowCleanups.length = 0;
      window.removeEventListener("mousemove", onWindowMouseMove);
      window.removeEventListener("mouseup", onWindowMouseUp);
      window.removeEventListener("resize", scheduleRender);
      container.replaceChildren();
    },
  };
}

export function createSkylineController(containerEl, opts) {
  const forceCanvas = Boolean(opts.forceCanvasFallback);
  if (canCreateWebGLContext(forceCanvas)) {
    try {
      return createMapLibreSkylineAdapter(containerEl, opts);
    } catch (_err) {
      // Automatically fall back to Canvas2D 3D adapter if WebGL initialization fails.
    }
  }
  return createCanvasSkylineAdapter(containerEl, opts);
}
