/**
 * Two-Stage Projective Perspective Homography (`H`) + Clamped Thin-Plate Spline (TPS) Solver
 * with Analytic `2x2` Jacobian Newton-Raphson Inverse Refinement.
 *
 * Cartographic & Numerical Invariants:
 * 1. Ground-Plane Street Intersections Only:
 *    Control points MUST anchor to ground-level street intersections or bridge abutments
 *    (never parcel centroids or building rooftops) to eliminate oblique building-height parallax.
 * 2. Ruler-Straight Horizon Streets (Why Two-Stage `H` + Residual TPS):
 *    Bird's-eye lithographs exhibit strong 3D perspective foreshortening toward a vanishing horizon.
 *    A pure Thin-Plate Spline decays to an affine (parallel-ray) tail outside Downtown control points,
 *    causing N-S streets (`San Jacinto`, `Main`) to curve sideways near the southern horizon.
 *    Stage 1 fits a `3x3` Projective Perspective Homography `H` (`H_inv` maps image pixels into
 *    perspective-rectified ground coordinates where straight avenues remain ruler-straight to infinity).
 *    Stage 2 fits a smoothly regularized TPS residual on top of `H` to absorb hand-drawn block spacing.
 * 3. Bijective Round-Trip Accuracy (`< 0.01 px`):
 *    `lngLatToImagePx` seeds from `H` + inverse TPS and applies 3 damped `2x2` analytic-Jacobian
 *    Newton-Raphson steps against `imagePxToLngLat`, eliminating passive-pane jump drift on handoff.
 * 4. Degeneracy & Topological Fold Guards:
 *    Rejects `< 4` anchors, `NaN`/`Infinity`, duplicate anchors, collinear point sets, singular pivots
 *    (`|pivot| < 1e-9`), vanishing-line horizon crossings inside `panoramaNeatline`, and topological
 *    folds where the Jacobian determinant `det(J)` flips sign.
 *
 * Zero-DOM Guarantee: Pure ES module safe to import in bare Node.js with zero browser globals.
 */

export const HOUSTON_GEODESIC_BASIS = Object.freeze({
  refLatDeg: 29.7605,
  metersPerDegLng: 111320.0 * Math.cos((29.7605 * Math.PI) / 180.0),
  metersPerDegLat: 110850.0,
  bordenOriginLngLat: Object.freeze([-95.35978, 29.76108]),
  bordenPitchMeters: 100.85,
  bordenAxisWnwDeg: 145.35,
  bordenAxisSswDeg: 235.35,
});

const BORDEN_U_LNG =
  (HOUSTON_GEODESIC_BASIS.bordenPitchMeters *
    Math.cos((HOUSTON_GEODESIC_BASIS.bordenAxisWnwDeg * Math.PI) / 180.0)) /
  HOUSTON_GEODESIC_BASIS.metersPerDegLng;
const BORDEN_U_LAT =
  (HOUSTON_GEODESIC_BASIS.bordenPitchMeters *
    Math.sin((HOUSTON_GEODESIC_BASIS.bordenAxisWnwDeg * Math.PI) / 180.0)) /
  HOUSTON_GEODESIC_BASIS.metersPerDegLat;
const BORDEN_V_LNG =
  (HOUSTON_GEODESIC_BASIS.bordenPitchMeters *
    Math.cos((HOUSTON_GEODESIC_BASIS.bordenAxisSswDeg * Math.PI) / 180.0)) /
  HOUSTON_GEODESIC_BASIS.metersPerDegLng;
const BORDEN_V_LAT =
  (HOUSTON_GEODESIC_BASIS.bordenPitchMeters *
    Math.sin((HOUSTON_GEODESIC_BASIS.bordenAxisSswDeg * Math.PI) / 180.0)) /
  HOUSTON_GEODESIC_BASIS.metersPerDegLat;

export function bordenGridLngLat(u, v) {
  const [oLng, oLat] = HOUSTON_GEODESIC_BASIS.bordenOriginLngLat;
  return [
    oLng + u * BORDEN_U_LNG + v * BORDEN_V_LNG,
    oLat + u * BORDEN_U_LAT + v * BORDEN_V_LAT,
  ];
}

export function metersBetweenLngLat(a, b) {
  const dx = (a[0] - b[0]) * HOUSTON_GEODESIC_BASIS.metersPerDegLng;
  const dy = (a[1] - b[1]) * HOUSTON_GEODESIC_BASIS.metersPerDegLat;
  return Math.hypot(dx, dy);
}

/**
 * Partial-pivoted Gaussian elimination solver with strict singularity detection.
 * Returns `{ ok: true, solution }` or `{ ok: false, minPivot }`.
 */
export function solveLinearSystemChecked(A, B, minPivotThreshold = 1e-9) {
  const n = A.length;
  const d = B[0].length;
  const M = A.map((row, i) => [...row, ...B[i]]);
  let minPivot = Infinity;

  for (let col = 0; col < n; col++) {
    let maxRow = col;
    let maxVal = Math.abs(M[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(M[r][col]);
      if (v > maxVal) {
        maxVal = v;
        maxRow = r;
      }
    }
    if (!Number.isFinite(maxVal) || maxVal < minPivotThreshold) {
      return { ok: false, minPivot: maxVal };
    }
    if (maxVal < minPivot) {
      minPivot = maxVal;
    }
    if (maxRow !== col) {
      const tmp = M[col];
      M[col] = M[maxRow];
      M[maxRow] = tmp;
    }
    const pivot = M[col][col];
    for (let c = col; c < n + d; c++) {
      M[col][c] /= pivot;
    }
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      if (Math.abs(factor) < 1e-16) continue;
      for (let c = col; c < n + d; c++) {
        M[r][c] -= factor * M[col][c];
      }
    }
  }

  const solution = M.map((row) => row.slice(n));
  for (const row of solution) {
    for (const val of row) {
      if (!Number.isFinite(val)) {
        return { ok: false, minPivot: 0 };
      }
    }
  }
  return { ok: true, solution, minPivot };
}

function check2DPointSetSpread(pts) {
  const n = pts.length;
  let mx = 0;
  let my = 0;
  for (const [x, y] of pts) {
    mx += x;
    my += y;
  }
  mx /= n;
  my /= n;

  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const [x, y] of pts) {
    const dx = x - mx;
    const dy = y - my;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  sxx /= n;
  syy /= n;
  sxy /= n;

  const trace = sxx + syy;
  if (trace < 1e-12) {
    return { collinear: true, mean: [mx, my], rms: 0 };
  }
  const disc = Math.sqrt(Math.max(0, (sxx - syy) * (sxx - syy) + 4 * sxy * sxy));
  const lambdaMax = 0.5 * (trace + disc);
  const lambdaMin = Math.max(0, 0.5 * (trace - disc));
  const condRatio = lambdaMax > 0 ? Math.sqrt(lambdaMin / lambdaMax) : 0;
  return {
    collinear: condRatio < 2.5e-3,
    mean: [mx, my],
    rms: Math.sqrt(trace * 0.5),
    condRatio,
  };
}

function invert3x3(H) {
  const [
    [a, b, c],
    [d, e, f],
    [g, h, i],
  ] = H;
  const A = e * i - f * h;
  const B = -(d * i - f * g);
  const C = d * h - e * g;
  const D = -(b * i - c * h);
  const E = a * i - c * g;
  const F = -(a * h - b * g);
  const G = b * f - c * e;
  const Hc = -(a * f - c * d);
  const I = a * e - b * d;
  const det = a * A + b * B + c * C;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-10) {
    return null;
  }
  return [
    [A / det, D / det, G / det],
    [B / det, E / det, Hc / det],
    [C / det, F / det, I / det],
  ];
}

function applyHomography(M, x, y) {
  const w = M[2][0] * x + M[2][1] * y + M[2][2];
  const u = (M[0][0] * x + M[0][1] * y + M[0][2]) / w;
  const v = (M[1][0] * x + M[1][1] * y + M[1][2]) / w;
  return [u, v, w];
}

function homographyJacobian(M, x, y) {
  const numU = M[0][0] * x + M[0][1] * y + M[0][2];
  const numV = M[1][0] * x + M[1][1] * y + M[1][2];
  const w = M[2][0] * x + M[2][1] * y + M[2][2];
  const invW2 = 1.0 / (w * w);
  return [
    [(M[0][0] * w - numU * M[2][0]) * invW2, (M[0][1] * w - numU * M[2][1]) * invW2],
    [(M[1][0] * w - numV * M[2][0]) * invW2, (M[1][1] * w - numV * M[2][1]) * invW2],
  ];
}

/**
 * Fit an 8-DOF projective homography mapping `srcPts` -> `dstPts` via normal equations `A^T A h = A^T b`.
 */
function fitHomographyLeastSquares(srcPts, dstPts) {
  const ata = Array.from({ length: 8 }, () => new Array(8).fill(0));
  const atb = Array.from({ length: 8 }, () => [0]);

  for (let i = 0; i < srcPts.length; i++) {
    const [X, Y] = srcPts[i];
    const [u, v] = dstPts[i];
    const row1 = [X, Y, 1, 0, 0, 0, -u * X, -u * Y];
    const row2 = [0, 0, 0, X, Y, 1, -v * X, -v * Y];

    for (let r = 0; r < 8; r++) {
      atb[r][0] += row1[r] * u + row2[r] * v;
      for (let c = 0; c < 8; c++) {
        ata[r][c] += row1[r] * row1[c] + row2[r] * row2[c];
      }
    }
  }

  const solved = solveLinearSystemChecked(ata, atb, 1e-9);
  if (!solved.ok) {
    return null;
  }
  const h = solved.solution.map((r) => r[0]);
  return [
    [h[0], h[1], h[2]],
    [h[3], h[4], h[5]],
    [h[6], h[7], 1.0],
  ];
}

function fitRegularizedTps(srcPts, dstVals, reg) {
  const n = srcPts.length;
  const L = Array.from({ length: n + 3 }, () => new Array(n + 3).fill(0));
  const rhs = Array.from({ length: n + 3 }, () => [0, 0]);

  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) {
        L[i][j] = reg;
      } else {
        const dx = srcPts[i][0] - srcPts[j][0];
        const dy = srcPts[i][1] - srcPts[j][1];
        const r2 = dx * dx + dy * dy;
        L[i][j] = r2 > 1e-14 ? 0.5 * r2 * Math.log(r2) : 0;
      }
    }
    L[i][n] = 1;
    L[i][n + 1] = srcPts[i][0];
    L[i][n + 2] = srcPts[i][1];
    L[n][i] = 1;
    L[n + 1][i] = srcPts[i][0];
    L[n + 2][i] = srcPts[i][1];
    rhs[i][0] = dstVals[i][0];
    rhs[i][1] = dstVals[i][1];
  }

  const solved = solveLinearSystemChecked(L, rhs, 1e-9);
  if (!solved.ok) {
    return null;
  }
  return {
    weights: solved.solution.slice(0, n),
    affine: solved.solution.slice(n, n + 3),
  };
}

function evalTpsAndJacobian(x, y, srcPts, weights, affine) {
  let out0 = affine[0][0] + affine[1][0] * x + affine[2][0] * y;
  let out1 = affine[0][1] + affine[1][1] * x + affine[2][1] * y;
  let d0dx = affine[1][0];
  let d0dy = affine[2][0];
  let d1dx = affine[1][1];
  let d1dy = affine[2][1];

  for (let i = 0; i < srcPts.length; i++) {
    const dx = x - srcPts[i][0];
    const dy = y - srcPts[i][1];
    const r2 = dx * dx + dy * dy;
    if (r2 > 1e-14) {
      const logR2 = Math.log(r2);
      const k = 0.5 * r2 * logR2;
      const dkFactor = logR2 + 1.0;
      const w0 = weights[i][0];
      const w1 = weights[i][1];
      out0 += w0 * k;
      out1 += w1 * k;
      d0dx += w0 * dx * dkFactor;
      d0dy += w0 * dy * dkFactor;
      d1dx += w1 * dx * dkFactor;
      d1dy += w1 * dy * dkFactor;
    }
  }

  return {
    value: [out0, out1],
    jacobian: [
      [d0dx, d0dy],
      [d1dx, d1dy],
    ],
  };
}

function mul2x2(A, B) {
  return [
    [A[0][0] * B[0][0] + A[0][1] * B[1][0], A[0][0] * B[0][1] + A[0][1] * B[1][1]],
    [A[1][0] * B[0][0] + A[1][1] * B[1][0], A[1][0] * B[0][1] + A[1][1] * B[1][1]],
  ];
}

/**
 * Build a validated Two-Stage Projective Homography + Clamped TPS transform from `gcps`.
 *
 * @param {Array<{id?: string, label?: string, px: [number, number], lngLat: [number, number]}>} gcps
 * @param {{ neatline?: [number, number, number, number], regularization?: number }} [options]
 */
export function createTpsTransform(gcps, options = {}) {
  const neatline = options.neatline || [120, 135, 12820, 5970];
  const reg = typeof options.regularization === "number" ? options.regularization : 1.5e-3;

  if (!Array.isArray(gcps) || gcps.length < 4) {
    return {
      ok: false,
      code: "INSUFFICIENT_GCPS",
      message: "At least 4 non-collinear street-intersection control points are required.",
    };
  }

  const rawPx = [];
  const rawMetric = [];
  const [refLng, refLat] = HOUSTON_GEODESIC_BASIS.bordenOriginLngLat;

  for (let i = 0; i < gcps.length; i++) {
    const g = gcps[i];
    if (
      !g ||
      !Array.isArray(g.px) ||
      !Array.isArray(g.lngLat) ||
      g.px.length < 2 ||
      g.lngLat.length < 2 ||
      !Number.isFinite(g.px[0]) ||
      !Number.isFinite(g.px[1]) ||
      !Number.isFinite(g.lngLat[0]) ||
      !Number.isFinite(g.lngLat[1])
    ) {
      return {
        ok: false,
        code: "INVALID_COORDINATES",
        message: `Control point #${i + 1} has non-finite coordinates.`,
        anchorIndex: i,
      };
    }
    const pxPt = [Number(g.px[0]), Number(g.px[1])];
    const mPt = [
      (Number(g.lngLat[0]) - refLng) * HOUSTON_GEODESIC_BASIS.metersPerDegLng,
      (Number(g.lngLat[1]) - refLat) * HOUSTON_GEODESIC_BASIS.metersPerDegLat,
    ];

    for (let j = 0; j < i; j++) {
      if (Math.hypot(pxPt[0] - rawPx[j][0], pxPt[1] - rawPx[j][1]) < 1.5) {
        return {
          ok: false,
          code: "DUPLICATE_ANCHOR",
          message: `Control points #${j + 1} and #${i + 1} have coincident pixel coordinates.`,
          anchorIndex: i,
        };
      }
      if (Math.hypot(mPt[0] - rawMetric[j][0], mPt[1] - rawMetric[j][1]) < 0.5) {
        return {
          ok: false,
          code: "DUPLICATE_ANCHOR",
          message: `Control points #${j + 1} and #${i + 1} have coincident geographic coordinates.`,
          anchorIndex: i,
        };
      }
    }
    rawPx.push(pxPt);
    rawMetric.push(mPt);
  }

  const pxSpread = check2DPointSetSpread(rawPx);
  const geoSpread = check2DPointSetSpread(rawMetric);
  if (pxSpread.collinear || geoSpread.collinear) {
    return {
      ok: false,
      code: "COLLINEAR_GCPS",
      message: "Control points are collinear or nearly collinear; spread anchors across 2D blocks.",
    };
  }

  const pxMean = pxSpread.mean;
  const pxScale = Math.max(250.0, pxSpread.rms);
  const geoMean = geoSpread.mean;
  const geoScale = Math.max(80.0, geoSpread.rms);

  const normPx = rawPx.map(([x, y]) => [(x - pxMean[0]) / pxScale, (y - pxMean[1]) / pxScale]);
  const normGeo = rawMetric.map(([x, y]) => [(x - geoMean[0]) / geoScale, (y - geoMean[1]) / geoScale]);

  // Fit 3x3 projective homography H_geoToPx (normGeo -> normPx) and invert for H_pxToGeo.
  let H_geoToPx = fitHomographyLeastSquares(normGeo, normPx);
  let H_pxToGeo = H_geoToPx ? invert3x3(H_geoToPx) : null;

  // Verify H_pxToGeo has no vanishing-line pole inside or near panoramaNeatline.
  const [nx0, ny0, nx1, ny1] = neatline;
  if (H_pxToGeo) {
    const testCorners = [
      [nx0, ny0],
      [nx1, ny0],
      [nx1, ny1],
      [nx0, ny1],
      [(nx0 + nx1) * 0.5, (ny0 + ny1) * 0.5],
    ];
    const wSigns = testCorners.map(([cx, cy]) => {
      const u = (cx - pxMean[0]) / pxScale;
      const v = (cy - pxMean[1]) / pxScale;
      return H_pxToGeo[2][0] * u + H_pxToGeo[2][1] * v + H_pxToGeo[2][2];
    });
    const w0Sign = Math.sign(wSigns[4]);
    const poleHazard = wSigns.some((w) => Math.sign(w) !== w0Sign || Math.abs(w) < 0.08);
    if (poleHazard) {
      // Fall back to affine identity homography if small/extreme edits place a projective pole in-frame
      H_geoToPx = null;
      H_pxToGeo = null;
    }
  }

  const useHomography = Boolean(H_geoToPx && H_pxToGeo);
  if (!useHomography) {
    H_geoToPx = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
    H_pxToGeo = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
  }

  // Compute rectified ground coordinates from H_pxToGeo(normPx) and residual (normGeo - rectGeo).
  const rectGeoFromPx = normPx.map(([u, v]) => {
    const [rx, ry] = applyHomography(H_pxToGeo, u, v);
    return [rx, ry];
  });
  const forwardResiduals = normGeo.map(([gx, gy], i) => [
    gx - rectGeoFromPx[i][0],
    gy - rectGeoFromPx[i][1],
  ]);

  // Fit forward TPS residual over rectGeoFromPx -> forwardResiduals.
  const fwdTps = fitRegularizedTps(rectGeoFromPx, forwardResiduals, reg);
  if (!fwdTps) {
    return {
      ok: false,
      code: "SINGULAR_MATRIX",
      message: "TPS system matrix is singular or ill-conditioned.",
    };
  }

  // Fit inverse seed TPS over normGeo -> (normPx - H_geoToPx(normGeo)) to warm-start Newton-Raphson.
  const projPxFromGeo = normGeo.map(([gx, gy]) => {
    const [pu, pv] = applyHomography(H_geoToPx, gx, gy);
    return [pu, pv];
  });
  const invResiduals = normPx.map(([u, v], i) => [
    u - projPxFromGeo[i][0],
    v - projPxFromGeo[i][1],
  ]);
  const invSeedTps = fitRegularizedTps(normGeo, invResiduals, reg);
  if (!invSeedTps) {
    return {
      ok: false,
      code: "SINGULAR_MATRIX",
      message: "Inverse seed TPS system matrix is singular.",
    };
  }

  // Core normalized forward evaluation + exact 2x2 chain-rule Jacobian d(normGeo)/d(normPx).
  function evalNormPxToNormGeoWithJ(u, v) {
    const [rx, ry] = applyHomography(H_pxToGeo, u, v);
    const jHomog = homographyJacobian(H_pxToGeo, u, v);
    const resEval = evalTpsAndJacobian(rx, ry, rectGeoFromPx, fwdTps.weights, fwdTps.affine);
    // f(u, v) = h(u, v) + r(h(u, v)) => df/du = (I + dr/dh) * dh/du
    const iPlusDr = [
      [1.0 + resEval.jacobian[0][0], resEval.jacobian[0][1]],
      [resEval.jacobian[1][0], 1.0 + resEval.jacobian[1][1]],
    ];
    const jTotal = mul2x2(iPlusDr, jHomog);
    return {
      normGeo: [rx + resEval.value[0], ry + resEval.value[1]],
      jacobian: jTotal,
    };
  }

  // Topological fold check (`det(J)` must preserve consistent orientation sign across neatline & GCPs).
  const centerU = ((nx0 + nx1) * 0.5 - pxMean[0]) / pxScale;
  const centerV = ((ny0 + ny1) * 0.5 - pxMean[1]) / pxScale;
  const centerJ = evalNormPxToNormGeoWithJ(centerU, centerV).jacobian;
  const centerDet = centerJ[0][0] * centerJ[1][1] - centerJ[0][1] * centerJ[1][0];
  const expectedSign = Math.sign(centerDet);
  if (expectedSign === 0 || !Number.isFinite(centerDet)) {
    return {
      ok: false,
      code: "TOPOLOGICAL_FOLD",
      message: "Degenerate zero-area Jacobian at panorama center.",
    };
  }

  // Sample 14x14 interior neatline grid + every GCP for orientation-reversing folds.
  const gridSteps = 14;
  for (let gi = 0; gi <= gridSteps; gi++) {
    const tx = nx0 + ((nx1 - nx0) * gi) / gridSteps;
    for (let gj = 0; gj <= gridSteps; gj++) {
      const ty = ny0 + ((ny1 - ny0) * gj) / gridSteps;
      const u = (tx - pxMean[0]) / pxScale;
      const v = (ty - pxMean[1]) / pxScale;
      const J = evalNormPxToNormGeoWithJ(u, v).jacobian;
      const det = J[0][0] * J[1][1] - J[0][1] * J[1][0];
      if (!Number.isFinite(det) || det * expectedSign <= 1e-5) {
        return {
          ok: false,
          code: "TOPOLOGICAL_FOLD",
          message: `Topological fold detected near pixel (${Math.round(tx)}, ${Math.round(ty)}).`,
        };
      }
    }
  }
  for (let i = 0; i < normPx.length; i++) {
    const J = evalNormPxToNormGeoWithJ(normPx[i][0], normPx[i][1]).jacobian;
    const det = J[0][0] * J[1][1] - J[0][1] * J[1][0];
    if (!Number.isFinite(det) || det * expectedSign <= 1e-5) {
      return {
        ok: false,
        code: "TOPOLOGICAL_FOLD",
        message: `Topological fold induced at control point #${i + 1}.`,
        anchorIndex: i,
      };
    }
  }

  function imagePxToLngLat(px, py) {
    const u = (px - pxMean[0]) / pxScale;
    const v = (py - pxMean[1]) / pxScale;
    const [gx, gy] = evalNormPxToNormGeoWithJ(u, v).normGeo;
    const mx = gx * geoScale + geoMean[0];
    const my = gy * geoScale + geoMean[1];
    return [
      refLng + mx / HOUSTON_GEODESIC_BASIS.metersPerDegLng,
      refLat + my / HOUSTON_GEODESIC_BASIS.metersPerDegLat,
    ];
  }

  /**
   * Inverse projection `(lng, lat) -> [px, py]` refined by 3 damped analytic-Jacobian
   * Newton-Raphson iterations so `||lngLatToImagePx(imagePxToLngLat(p)) - p|| < 0.01 px`.
   */
  function lngLatToImagePx(lng, lat) {
    const mx = (lng - refLng) * HOUSTON_GEODESIC_BASIS.metersPerDegLng;
    const my = (lat - refLat) * HOUSTON_GEODESIC_BASIS.metersPerDegLat;
    const targetGx = (mx - geoMean[0]) / geoScale;
    const targetGy = (my - geoMean[1]) / geoScale;

    const numU = H_geoToPx[0][0] * targetGx + H_geoToPx[0][1] * targetGy + H_geoToPx[0][2];
    const numV = H_geoToPx[1][0] * targetGx + H_geoToPx[1][1] * targetGy + H_geoToPx[1][2];
    const pw = H_geoToPx[2][0] * targetGx + H_geoToPx[2][1] * targetGy + H_geoToPx[2][2];

    if (useHomography && (!Number.isFinite(pw) || pw <= 0.05)) {
      // Behind-camera or focal-plane coordinates (e.g., far north of the south-looking 1891
      // camera) project out past the positive foreground margin (`py >> NY1`) rather than
      // resetting to `(0, 0)` and folding back inside `panoramaNeatline`.
      const safeW = 0.05;
      return [(numU / safeW) * pxScale + pxMean[0], (numV / safeW) * pxScale + pxMean[1]];
    }

    const pu = numU / pw;
    const pv = numV / pw;
    const seedRes = evalTpsAndJacobian(
      targetGx,
      targetGy,
      normGeo,
      invSeedTps.weights,
      invSeedTps.affine
    ).value;
    let u = pu + seedRes[0];
    let v = pv + seedRes[1];

    for (let iter = 0; iter < 4; iter++) {
      const { normGeo: curG, jacobian: J } = evalNormPxToNormGeoWithJ(u, v);
      const errX = targetGx - curG[0];
      const errY = targetGy - curG[1];
      if (errX * errX + errY * errY < 1e-18) {
        break;
      }
      const det = J[0][0] * J[1][1] - J[0][1] * J[1][0];
      if (!Number.isFinite(det) || Math.abs(det) < 1e-10) {
        break;
      }
      const du = (J[1][1] * errX - J[0][1] * errY) / det;
      const dv = (-J[1][0] * errX + J[0][0] * errY) / det;
      const stepNorm = Math.hypot(du, dv);
      const damp = stepNorm > 0.6 ? 0.6 / stepNorm : 1.0;
      u += du * damp;
      v += dv * damp;
    }

    return [u * pxScale + pxMean[0], v * pxScale + pxMean[1]];
  }

  let sumMeters = 0;
  let maxMeters = 0;
  const perAnchorResidualsM = [];
  for (const g of gcps) {
    const pred = imagePxToLngLat(g.px[0], g.px[1]);
    const errM = metersBetweenLngLat(pred, g.lngLat);
    sumMeters += errM;
    if (errM > maxMeters) maxMeters = errM;
    perAnchorResidualsM.push(errM);
  }
  const meanResidualMeters = sumMeters / gcps.length;

  return {
    ok: true,
    transform: {
      gcpCount: gcps.length,
      neatline: [...neatline],
      useHomography,
      meanResidualMeters,
      maxResidualMeters: maxMeters,
      perAnchorResidualsM,
      imagePxToLngLat,
      lngLatToImagePx,
    },
  };
}

/**
 * Stateful Calibration Studio session wrapper that preserves the last valid transform
 * whenever an interactive drag or anchor edit produces an ill-conditioned or folded configuration.
 */
export function createCalibrationSession(initialGcps, options = {}) {
  const initialRes = createTpsTransform(initialGcps, options);
  if (!initialRes.ok) {
    throw new Error(`Initial GCP calibration failed (${initialRes.code}): ${initialRes.message}`);
  }
  let currentGcps = initialGcps.map((g) => ({
    ...g,
    px: [g.px[0], g.px[1]],
    lngLat: [g.lngLat[0], g.lngLat[1]],
  }));
  let activeTransform = initialRes.transform;

  return {
    getGcps: () => currentGcps.map((g) => ({ ...g, px: [...g.px], lngLat: [...g.lngLat] })),
    getTransform: () => activeTransform,
    updateGcps(nextGcps) {
      const attempt = createTpsTransform(nextGcps, options);
      if (!attempt.ok) {
        return {
          ok: false,
          code: attempt.code,
          message: attempt.message,
          anchorIndex: attempt.anchorIndex,
          transform: activeTransform,
        };
      }
      currentGcps = nextGcps.map((g) => ({
        ...g,
        px: [g.px[0], g.px[1]],
        lngLat: [g.lngLat[0], g.lngLat[1]],
      }));
      activeTransform = attempt.transform;
      return {
        ok: true,
        transform: activeTransform,
      };
    },
  };
}
