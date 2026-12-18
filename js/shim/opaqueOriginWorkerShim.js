/**
 * ES Module Entry Point for Opaque-Origin Web Worker Origin Normalizer (`x20web` / CSP `sandbox`).
 *
 *Why `Actor.receive()` requires `"file://"`:
 * Under `Content-Security-Policy: sandbox allow-scripts` (`window.origin === "null"`),
 * `window.location.origin` is the host origin whereas inside MapLibre's `blob:null/<uuid>`
 * Worker `self.location.origin` is `"null"`. MapLibre's `Actor.receive()` drops messages
 * whenever `msg.origin !== location.origin` unless `msg.origin === "file://"`.
 *
 * Delegates directly to `opaqueOriginWorkerBootstrap.js` (which is also loaded synchronously
 * in `app/index.html` `<head>` prior to `maplibre-gl.js`) so unit tests and browser runtime
 * execute the single canonical implementation with zero duplication.
 */

import "./opaqueOriginWorkerBootstrap.js";

export function installOpaqueOriginWorkerShim(globalTarget = globalThis) {
  return globalThis.__panoramaInstallOpaqueOriginWorkerShim(globalTarget);
}
