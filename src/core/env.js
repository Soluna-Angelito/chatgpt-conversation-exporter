/* Who we are, and the page we run in. */

export const SCRIPT_NAME = "ChatGPT Exporter";
export const VERSION = "__VERSION__";

/* The page's own window. Hooks must be installed here: the sandbox's window is
   a different object, and patching that would not affect ChatGPT. */
export const w = typeof unsafeWindow !== "undefined" ? unsafeWindow : globalThis;

const BOOT_PREFIX = "__cce_boot_";

/* False if this very version already runs on the page. Other versions are let
   through on purpose (see docs/lessons.md, "Two copies installed"). */
export function claimPage() {
    const flag = `${BOOT_PREFIX}v${VERSION.replace(/\D/g, "")}__`;
    if (w[flag]) return false;
    w[flag] = true;
    return true;
}

export function copiesOnPage() {
    return Object.keys(w).filter(key => key.startsWith(BOOT_PREFIX));
}
