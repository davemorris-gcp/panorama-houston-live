/**
 * Single-Source-of-Truth Opaque-Origin Web Worker Normalizer (`x20web` / CSP `sandbox allow-scripts`).
 *
 * Loaded synchronously in `<head>` via `<script src="js/shim/opaqueOriginWorkerBootstrap.js"></script>`
 * BEFORE `maplibre-gl.js` instantiates its Web Worker pool, and re-exported by
 * `opaqueOriginWorkerShim.js` so Node unit tests exercise the exact production code path.
 */
(function bootstrapOpaqueOriginWorkerShim(root) {
  const SHIM_INSTALLED_SYMBOL = Symbol.for("panoramaHouston.opaqueOriginWorkerShimInstalled");

  function normalizeEnvelopeData(payload) {
    if (!payload || typeof payload !== "object" || !("origin" in payload)) {
      return payload;
    }
    if (payload.origin === "file://") {
      return payload;
    }
    return { ...payload, origin: "file://" };
  }

  function createNormalizedMessageEvent(originalEvent) {
    if (!originalEvent || typeof originalEvent !== "object") {
      return originalEvent;
    }
    const data = originalEvent.data;
    if (!data || typeof data !== "object" || !("origin" in data) || data.origin === "file://") {
      return originalEvent;
    }
    const clonedData = normalizeEnvelopeData(data);
    const proxyTarget = Object.create(null);
    return new Proxy(proxyTarget, {
      get(_target, prop) {
        if (prop === "data") {
          return clonedData;
        }
        const val = Reflect.get(originalEvent, prop, originalEvent);
        return typeof val === "function" ? val.bind(originalEvent) : val;
      },
    });
  }

  function installOpaqueOriginWorkerShim(globalTarget = globalThis) {
    if (!globalTarget || typeof globalTarget !== "object") {
      return { installed: false, reason: "invalid_target" };
    }
    if (globalTarget[SHIM_INSTALLED_SYMBOL]) {
      return { installed: true, reason: "already_installed" };
    }
    const isOpaqueOrigin = globalTarget.origin === "null";
    if (!isOpaqueOrigin || typeof globalTarget.Worker !== "function") {
      return { installed: false, reason: isOpaqueOrigin ? "no_worker_ctor" : "standard_origin" };
    }

    const OriginalWorker = globalTarget.Worker;
    const listenerRegistry = new WeakMap();

    function getWorkerListenerMap(workerInstance) {
      let map = listenerRegistry.get(workerInstance);
      if (!map) {
        map = new WeakMap();
        listenerRegistry.set(workerInstance, map);
      }
      return map;
    }

    const ShimmedWorker = function Worker(scriptURL, options) {
      const worker =
        options !== undefined
          ? new OriginalWorker(scriptURL, options)
          : new OriginalWorker(scriptURL);

      const origPostMessage = worker.postMessage.bind(worker);
      worker.postMessage = function postMessage(message, transferOrOptions) {
        const normalized = normalizeEnvelopeData(message);
        if (transferOrOptions !== undefined) {
          return origPostMessage(normalized, transferOrOptions);
        }
        return origPostMessage(normalized);
      };

      const origAdd = worker.addEventListener.bind(worker);
      const origRemove = worker.removeEventListener.bind(worker);

      worker.addEventListener = function addEventListener(type, listener, listenerOptions) {
        if (
          type === "message" &&
          listener &&
          (typeof listener === "function" || typeof listener.handleEvent === "function")
        ) {
          const map = getWorkerListenerMap(worker);
          let wrapped = map.get(listener);
          if (!wrapped) {
            wrapped = function shimmedMessageListener(event) {
              const safeEvent = createNormalizedMessageEvent(event);
              if (typeof listener === "function") {
                return listener.call(this, safeEvent);
              }
              return listener.handleEvent(safeEvent);
            };
            map.set(listener, wrapped);
          }
          return origAdd(type, wrapped, listenerOptions);
        }
        return origAdd(type, listener, listenerOptions);
      };

      worker.removeEventListener = function removeEventListener(type, listener, listenerOptions) {
        if (type === "message" && listener) {
          const map = getWorkerListenerMap(worker);
          if (map.has(listener)) {
            return origRemove(type, map.get(listener), listenerOptions);
          }
        }
        return origRemove(type, listener, listenerOptions);
      };

      let currentOnMessage = null;
      let currentWrappedOnMessage = null;
      Object.defineProperty(worker, "onmessage", {
        configurable: true,
        enumerable: true,
        get() {
          return currentOnMessage;
        },
        set(handler) {
          if (currentWrappedOnMessage) {
            origRemove("message", currentWrappedOnMessage);
            currentWrappedOnMessage = null;
          }
          currentOnMessage = typeof handler === "function" ? handler : null;
          if (currentOnMessage) {
            const fn = currentOnMessage;
            currentWrappedOnMessage = function onMessageWrapper(event) {
              return fn.call(worker, createNormalizedMessageEvent(event));
            };
            origAdd("message", currentWrappedOnMessage);
          }
        },
      });

      return worker;
    };

    ShimmedWorker.prototype = OriginalWorker.prototype;
    globalTarget.Worker = ShimmedWorker;
    globalTarget[SHIM_INSTALLED_SYMBOL] = true;
    return { installed: true, reason: "installed" };
  }

  root.__panoramaInstallOpaqueOriginWorkerShim = installOpaqueOriginWorkerShim;
  if (typeof root.window !== "undefined" && root.window === root) {
    installOpaqueOriginWorkerShim(root);
  }
})(globalThis);
