/**
 * Cosine-Scaled Planar Metric Spatial Index & `Polygon`/`MultiPolygon` Containment.
 *
 * Why metric scaling + exact point-in-polygon:
 * At `29.76 deg N` (Houston), `1 deg` of longitude is `~96.6 km` whereas `1 deg` of latitude
 * is `~110.9 km` (a ~15% linear / ~32% squared-distance distortion). Additionally, large Downtown
 * full-block towers and historic sites (e.g., Courthouse Square, Wells Fargo Plaza, Rice Hotel)
 * span `100 m x 100 m`, so naive centroid nearest-neighbor steals clicks near block corners.
 * Testing exact `Polygon` / `MultiPolygon` containment first and falling back to cosine-metric
 * distance resolves both footprints and the six `1896` Charter Wards accurately.
 *
 * Zero-DOM Guarantee: Pure ES module safe to import in bare Node.js.
 */

import { HOUSTON_GEODESIC_BASIS } from "./tpsSolver.js";

export function pointInRing(lng, lat, ring) {
  if (!Array.isArray(ring) || ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersects =
      yi > lat !== yj > lat &&
      lng < ((xj - xi) * (lat - yi)) / (yj - yi || 1e-15) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function pointInGeometry(lng, lat, geometry) {
  if (!geometry || !Array.isArray(geometry.coordinates)) return false;
  if (geometry.type === "Polygon") {
    const rings = geometry.coordinates;
    if (!rings.length || !pointInRing(lng, lat, rings[0])) return false;
    for (let h = 1; h < rings.length; h++) {
      if (pointInRing(lng, lat, rings[h])) return false;
    }
    return true;
  }
  if (geometry.type === "MultiPolygon") {
    for (const poly of geometry.coordinates) {
      if (Array.isArray(poly) && poly.length > 0 && pointInRing(lng, lat, poly[0])) {
        let inHole = false;
        for (let h = 1; h < poly.length; h++) {
          if (pointInRing(lng, lat, poly[h])) {
            inHole = true;
            break;
          }
        }
        if (!inHole) return true;
      }
    }
  }
  return false;
}

export function computeGeometryBbox(geometry) {
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;

  function visitRings(rings) {
    for (const ring of rings) {
      for (const pt of ring) {
        if (pt[0] < minLng) minLng = pt[0];
        if (pt[0] > maxLng) maxLng = pt[0];
        if (pt[1] < minLat) minLat = pt[1];
        if (pt[1] > maxLat) maxLat = pt[1];
      }
    }
  }

  if (!geometry || !Array.isArray(geometry.coordinates)) {
    return [0, 0, 0, 0];
  }
  if (geometry.type === "Polygon") {
    visitRings(geometry.coordinates);
  } else if (geometry.type === "MultiPolygon") {
    for (const poly of geometry.coordinates) {
      visitRings(poly);
    }
  } else if (geometry.type === "Point") {
    const [x, y] = geometry.coordinates;
    return [x, y, x, y];
  }
  return [minLng, minLat, maxLng, maxLat];
}

export function estimateMetersBetween(lngA, latA, lngB, latB) {
  if (
    !Number.isFinite(lngA) ||
    !Number.isFinite(latA) ||
    !Number.isFinite(lngB) ||
    !Number.isFinite(latB)
  ) {
    return null;
  }
  const dx = (lngB - lngA) * HOUSTON_GEODESIC_BASIS.metersPerDegLng;
  const dy = (latB - latA) * HOUSTON_GEODESIC_BASIS.metersPerDegLat;
  return Math.round(Math.hypot(dx, dy));
}

export function pointToSegmentMeters(lng, lat, p0, p1) {
  const mLng = HOUSTON_GEODESIC_BASIS.metersPerDegLng;
  const mLat = HOUSTON_GEODESIC_BASIS.metersPerDegLat;
  const px = (lng - p0[0]) * mLng;
  const py = (lat - p0[1]) * mLat;
  const dx = (p1[0] - p0[0]) * mLng;
  const dy = (p1[1] - p0[1]) * mLat;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-9) return Math.hypot(px, py);
  const t = Math.max(0, Math.min(1, (px * dx + py * dy) / len2));
  return Math.hypot(px - t * dx, py - t * dy);
}

/**
 * Era-neutral temporal status helper:
 * Evaluates `year_built` and `year_demolished` dynamically against `eraYear` (e.g. `1891`).
 */
export function isBuildingStandingInEra(props, eraYear) {
  if (!props) return false;
  const yb = Number(props.year_built || 0);
  if (!(yb > 0 && yb <= eraYear)) return false;
  const yd = Number(props.year_demolished || 0);
  if (yd > 0 && yd < eraYear) return false;
  return true;
}

export function createSpatialIndex({ buildingsFc, lostFc, wards = [] }) {
  const mLng = HOUSTON_GEODESIC_BASIS.metersPerDegLng;
  const mLat = HOUSTON_GEODESIC_BASIS.metersPerDegLat;

  let indexedBuildings = [];
  const buildingByHcad = new Map();

  function setBuildingsFc(nextBuildingsFc) {
    indexedBuildings = (nextBuildingsFc?.features || []).map((f) => ({
      feature: f,
      props: f.properties || {},
      geometry: f.geometry,
      bbox: computeGeometryBbox(f.geometry),
    }));
    buildingByHcad.clear();
    for (const item of indexedBuildings) {
      if (item.props.hcad_num && !buildingByHcad.has(item.props.hcad_num)) {
        buildingByHcad.set(item.props.hcad_num, item.props);
      }
    }
  }

  setBuildingsFc(buildingsFc);

  const indexedLost = (lostFc?.features || []).map((f) => ({
    feature: f,
    props: f.properties || {},
    geometry: f.geometry,
    bbox: computeGeometryBbox(f.geometry),
  }));

  const lostById = new Map();
  for (const item of indexedLost) {
    if (item.props.id && !lostById.has(item.props.id)) {
      lostById.set(item.props.id, item.props);
    }
  }

  const indexedWards = (wards || []).map((w) => ({
    ward: w,
    geometry: w.geometry,
    bbox: computeGeometryBbox(w.geometry),
  }));

  function queryFeatureList(list, lng, lat, maxMeters = 120, filterFn = null) {
    let bestContained = null;
    let bestContainedDist = Infinity;
    let bestNear = null;
    let bestNearDist = maxMeters;

    for (const item of list) {
      if (filterFn && !filterFn(item.props)) continue;
      const [x0, y0, x1, y1] = item.bbox;
      const dCent = Math.hypot((item.props.lng - lng) * mLng, (item.props.lat - lat) * mLat);
      if (lng >= x0 && lng <= x1 && lat >= y0 && lat <= y1) {
        if (pointInGeometry(lng, lat, item.geometry)) {
          if (dCent < bestContainedDist) {
            bestContainedDist = dCent;
            bestContained = item.props;
          }
          continue;
        }
      }
      if (dCent < bestNearDist) {
        bestNearDist = dCent;
        bestNear = item.props;
      }
    }
    return bestContained || bestNear;
  }

  function findBuildingAt(lng, lat, maxMeters = 110, filterFn = null) {
    return queryFeatureList(indexedBuildings, lng, lat, maxMeters, filterFn);
  }

  function findBuildingByHcad(hcad) {
    return hcad ? buildingByHcad.get(hcad) || null : null;
  }

  function findLostAt(lng, lat, maxMeters = 110, filterFn = null) {
    return queryFeatureList(indexedLost, lng, lat, maxMeters, filterFn);
  }

  function findLostById(id) {
    return id ? lostById.get(id) || null : null;
  }

  function findWardAt(lng, lat) {
    for (const item of indexedWards) {
      const [x0, y0, x1, y1] = item.bbox;
      if (lng >= x0 && lng <= x1 && lat >= y0 && lat <= y1) {
        if (pointInGeometry(lng, lat, item.geometry)) {
          return item.ward;
        }
      }
    }
    return null;
  }

  function hitTestCorridors(corridors, lng, lat, maxMeters = 36) {
    if (!Array.isArray(corridors)) return null;
    let best = null;
    let bestD = maxMeters;
    for (const corr of corridors) {
      const lines = corr.multiCoords || (corr.coords ? [corr.coords] : []);
      for (const ln of lines) {
        for (let i = 0; i < ln.length - 1; i++) {
          const d = pointToSegmentMeters(lng, lat, ln[i], ln[i + 1]);
          if (d < bestD) {
            bestD = d;
            best = corr;
          }
        }
      }
    }
    return best;
  }

  return {
    setBuildingsFc,
    getBuildingCount: () => indexedBuildings.length,
    findBuildingAt,
    findBuildingByHcad,
    findLostAt,
    findLostById,
    findWardAt,
    hitTestCorridors,
  };
}
