import { clampInt, createSettings } from "../../core/settings.js";
import { createLog } from "../../core/log.js";

export const PASTE_MODES = {
    native: { label: "Attach file", hint: "ChatGPT's own behaviour: a long paste becomes a “Pasted text” attachment." },
    inline: { label: "Keep inline", hint: "Long pastes stay in the composer as ordinary text — no attachment." },
    ask: { label: "Ask me", hint: "You're asked once per long paste which of the two should happen." },
};

export const PASTE_DEFAULTS = {
    mode: "inline",
    threshold: 10_000,      // where ChatGPT converts a paste, in UTF-16 units
    chunkSize: 9_000,       // size of the replayed pieces
    maxInline: 0,           // above this, leave the paste to ChatGPT; 0 = no limit
    strategy: "auto",       // auto | insertText (learned when replayed pastes stop working)
    toasts: true,
    debug: false,
};

export const pasteSettings = createSettings("__cce_paste__", raw => ({
    mode: Object.hasOwn(PASTE_MODES, raw.mode) ? raw.mode : PASTE_DEFAULTS.mode,
    threshold: clampInt(raw.threshold, 200, 10_000_000, PASTE_DEFAULTS.threshold),
    chunkSize: clampInt(raw.chunkSize, 100, 10_000_000, PASTE_DEFAULTS.chunkSize),
    maxInline: clampInt(raw.maxInline, 0, 100_000_000, PASTE_DEFAULTS.maxInline),
    strategy: raw.strategy === "insertText" ? "insertText" : "auto",
    toasts: raw.toasts ?? true,
    debug: !!raw.debug,
}));

/* Whatever the settings say, a piece must stay below ChatGPT's threshold. */
export function effectiveChunkSize() {
    const { chunkSize, threshold } = pasteSettings.value;
    return Math.min(chunkSize, threshold - 1);
}

export const pasteLog = createLog("paste", () => pasteSettings.value.debug);
