/* One settings object per feature, kept by the userscript manager. */

import { changed } from "./signal.js";

const hasGM = typeof GM_getValue === "function" && typeof GM_setValue === "function";

function readStored(key) {
    try {
        const raw = hasGM ? GM_getValue(key, null) : localStorage.getItem(key);
        return typeof raw === "string" ? JSON.parse(raw) : raw;
    } catch { return null; }             // blocked or corrupt: defaults will do
}

function writeStored(key, value) {
    const raw = JSON.stringify(value);
    try { hasGM ? GM_setValue(key, raw) : localStorage.setItem(key, raw); }
    catch { /* the setting still applies to this page */ }
}

/* `sanitize` turns anything at all into a valid settings object, so neither a
   corrupt store nor a typo in a prompt can break a feature. `legacy` supplies
   values an older version kept elsewhere. */
export function createSettings(key, sanitize, legacy = () => null) {
    let current = sanitize(readStored(key) ?? legacy() ?? {});
    return {
        get value() { return current; },
        set(patch) {
            current = sanitize({ ...current, ...patch });
            writeStored(key, current);
            changed.emit();
            return current;
        },
    };
}

export function clampInt(value, min, max, fallback) {
    const n = Math.trunc(Number(value));
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

export function readLocalFlag(key) {
    try { return localStorage.getItem(key) === "1"; } catch { return false; }
}
