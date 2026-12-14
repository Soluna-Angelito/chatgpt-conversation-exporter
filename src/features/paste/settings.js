import { clampInt, createSettings } from "../../core/settings.js";
import { createLog } from "../../core/log.js";

export const PASTE_MODES = {
    native: { label: "Attach file", hint: "ChatGPT's own behaviour: a long paste becomes a “Pasted text” attachment." },
    inline: { label: "Keep inline", hint: "Long pastes stay in the composer as ordinary text — no attachment." },
    ask: { label: "Ask me", hint: "You're asked once per long paste which of the two should happen." },
};

export const PASTE_DEFAULTS = {
    mode: "inline",
    longFrom: 5_000,        // where ChatGPT starts to attach a paste, in UTF-16 units
    maxInline: 0,           // above this, leave the paste to ChatGPT; 0 = no limit
    toasts: true,
    debug: false,
};

/* Versions up to 3.0 also stored `threshold`, `chunkSize` and `strategy`. They
   described a ChatGPT that has since changed, so they are dropped on purpose. */
export const pasteSettings = createSettings("__cce_paste__", raw => ({
    mode: Object.hasOwn(PASTE_MODES, raw.mode) ? raw.mode : PASTE_DEFAULTS.mode,
    longFrom: clampInt(raw.longFrom, 200, 10_000_000, PASTE_DEFAULTS.longFrom),
    maxInline: clampInt(raw.maxInline, 0, 100_000_000, PASTE_DEFAULTS.maxInline),
    toasts: raw.toasts ?? true,
    debug: !!raw.debug,
}));

export const pasteLog = createLog("paste", () => pasteSettings.value.debug);
