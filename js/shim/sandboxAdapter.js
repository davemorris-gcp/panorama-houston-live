/**
 * Capability-safe browser wrappers for opaque-origin (`Content-Security-Policy: sandbox`)
 * and headless environments where `localStorage`, `history.replaceState`, or `navigator.clipboard`
 * may throw `SecurityError` (`DOMException`).
 */

export function createSandboxAdapter(env = globalThis) {
  const memoryStore = new Map();
  let lastHashWriteMode = null;

  function safeStorageGet(key) {
    try {
      if (env && env.localStorage && typeof env.localStorage.getItem === "function") {
        const val = env.localStorage.getItem(key);
        if (val !== null && val !== undefined) {
          return val;
        }
      }
    } catch (_err) {
      // Opaque origin blocks localStorage; fall back to in-memory map.
    }
    return memoryStore.has(key) ? memoryStore.get(key) : null;
  }

  function safeStorageSet(key, value) {
    const strVal = String(value);
    memoryStore.set(key, strVal);
    try {
      if (env && env.localStorage && typeof env.localStorage.setItem === "function") {
        env.localStorage.setItem(key, strVal);
        return true;
      }
    } catch (_err) {
      // Ignore SecurityError in sandboxed frames.
    }
    return false;
  }

  function safeHistoryReplaceHash(hashString) {
    const normalized = hashString.startsWith("#") ? hashString : `#${hashString}`;
    try {
      if (env && env.history && typeof env.history.replaceState === "function") {
        env.history.replaceState(null, "", normalized);
        lastHashWriteMode = "replaceState";
        return true;
      }
    } catch (_err) {
      // CSP sandbox without allow-same-origin can reject replaceState; try location.hash fallback.
    }
    try {
      if (env && env.location && typeof env.location === "object") {
        env.location.hash = normalized;
        lastHashWriteMode = "locationHash";
        return true;
      }
    } catch (_err2) {
      // Ignore if location mutation is restricted.
    }
    lastHashWriteMode = null;
    return false;
  }

  function getLastHashWriteMode() {
    return lastHashWriteMode;
  }

  function readLocationHash() {
    try {
      if (env && env.location && typeof env.location.hash === "string") {
        return env.location.hash;
      }
    } catch (_err) {
      // Ignore restricted location reads.
    }
    return "";
  }

  async function safeClipboardWrite(text) {
    const payload = String(text);
    try {
      if (
        env &&
        env.navigator &&
        env.navigator.clipboard &&
        typeof env.navigator.clipboard.writeText === "function"
      ) {
        await env.navigator.clipboard.writeText(payload);
        return { ok: true, method: "clipboard_api" };
      }
    } catch (_err) {
      // Fall through to execCommand fallback if DOM is available.
    }

    try {
      const doc = env && env.document;
      if (doc && typeof doc.createElement === "function" && doc.body) {
        const ta = doc.createElement("textarea");
        ta.value = payload;
        ta.setAttribute("readonly", "readonly");
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        ta.style.pointerEvents = "none";
        doc.body.appendChild(ta);
        if (typeof ta.select === "function") {
          ta.select();
        }
        const ok = typeof doc.execCommand === "function" ? Boolean(doc.execCommand("copy")) : false;
        ta.remove();
        if (ok) {
          return { ok: true, method: "exec_command" };
        }
      }
    } catch (_err2) {
      // Ignore sandbox copy failure and surface { ok: false } cleanly.
    }
    return { ok: false, method: "unavailable" };
  }

  return {
    safeStorageGet,
    safeStorageSet,
    safeHistoryReplaceHash,
    getLastHashWriteMode,
    readLocationHash,
    safeClipboardWrite,
  };
}
