/* Deciding what happens to a long paste.

   ChatGPT's composer turns a single paste of 10,000 or more characters into a
   file attachment. It looks at each paste event on its own, so we take the long
   one away before ChatGPT sees it and replay it as several short ones. */

import { SCRIPT_NAME, w } from "../../core/env.js";
import { reasonOf } from "../../core/log.js";
import { composerOf, composerSelectorFor, queryComposer } from "../../chatgpt/composer.js";
import { iconButton, section, segmented } from "../../ui/controls.js";
import { h } from "../../ui/dom.js";
import { toast } from "../../ui/toast.js";
import { splitText } from "./chunks.js";
import { isReplayedPaste, replayInline, replayState } from "./replay.js";
import { PASTE_DEFAULTS, PASTE_MODES, effectiveChunkSize, pasteLog, pasteSettings } from "./settings.js";

const ALT_VALID_MS = 1500;
let altPressedAt = 0;

const count = n => n.toLocaleString();
const say = (text, tone) => { if (pasteSettings.value.toasts) toast(text, tone); };

/* Paste events carry no modifier keys, so remember them from the keystroke. */
function onKeyDown(event) {
    if ((event.ctrlKey || event.metaKey) && !event.repeat && (event.code === "KeyV" || event.key?.toLowerCase() === "v")) {
        altPressedAt = event.altKey ? Date.now() : 0;
    }
}

function takeAltOverride() {
    const used = Date.now() - altPressedAt < ALT_VALID_MS;
    altPressedAt = 0;
    return used;
}

/* The text to keep inline, or null to leave this paste to ChatGPT. */
function textToTakeOver(event) {
    const data = event.clipboardData;
    const { threshold, mode, maxInline } = pasteSettings.value;
    if (!data || data.files?.length || Array.from(data.types ?? []).includes("Files")) return null;
    const text = data.getData("text/plain");
    if (text.length < threshold || !composerOf(event)) return null;

    let choice = mode;
    if (takeAltOverride()) choice = mode === "inline" ? "native" : "inline";
    pasteLog.note(`paste of ${text.length} units, ${choice}`);
    if (choice === "ask") choice = askAbout(text.length);
    if (choice !== "inline") return null;

    if (maxInline && text.length > maxInline) {
        say(`Paste is ${count(text.length)} characters — over the inline cap, letting ChatGPT attach it.`);
        return null;
    }
    return text;
}

/* A blocking dialog on purpose: once the paste is cancelled, ChatGPT's own
   attachment path cannot be brought back, so the answer is needed right now. */
function askAbout(length) {
    return w.confirm(`${SCRIPT_NAME}\n\nThis paste is ${count(length)} characters long.\n\n`
        + "OK      →  keep it inline in the composer\n"
        + "Cancel  →  let ChatGPT turn it into a “Pasted text” file") ? "inline" : "native";
}

function onPaste(event) {
    if (replayState.busy || isReplayedPaste(event)) return;
    let text, composer;
    try {
        text = textToTakeOver(event);
        composer = text && composerOf(event);
    } catch (error) {
        pasteLog.warn(`could not inspect a paste, leaving it to ChatGPT: ${reasonOf(error)}`);
        return;
    }
    if (!text) return;

    // Everything is decided; only now take the event away from ChatGPT.
    event.preventDefault();
    event.stopImmediatePropagation();
    queueMicrotask(() => keepInline(composer, text));
}

async function keepInline(composer, text) {
    try {
        const { chunks, learned } = await replayInline(composer, text);
        if (learned?.strategy) say("ChatGPT stopped accepting replayed pastes — switched to the insert fallback.");
        if (learned?.chunkSize) say(`ChatGPT's paste limit appears to have moved — chunk size lowered to ${count(learned.chunkSize)}.`);
        say(`Kept ${count(text.length)} characters inline${chunks > 1 ? ` (${chunks} chunks)` : ""}.`, "success");
    } catch (error) {
        pasteLog.warn(`inline paste failed: ${reasonOf(error)}`);
        say(`Inline paste failed — ${reasonOf(error)}. Clipboard is unchanged, press Ctrl+V again.`, "error");
    }
}

function askForLimits() {
    const { threshold, chunkSize } = pasteSettings.value;
    const newThreshold = w.prompt("Threshold — the length at which ChatGPT converts a paste to a file.\n"
        + `Normally ${PASTE_DEFAULTS.threshold}; only change this if ChatGPT's limit moves.`, threshold);
    if (newThreshold === null) return;
    const newChunkSize = w.prompt("Replay chunk size (kept below the threshold automatically).", chunkSize);
    pasteSettings.set({ threshold: newThreshold, chunkSize: newChunkSize ?? chunkSize });
}

function resetCalibration() {
    pasteSettings.set({ chunkSize: PASTE_DEFAULTS.chunkSize, strategy: PASTE_DEFAULTS.strategy });
    toast("Chunk size and delivery strategy reset to defaults.");
}

export const pasteFeature = {
    id: "paste",

    /* At document-start, so that our window listener runs before ChatGPT's. */
    start() {
        w.addEventListener("paste", onPaste, true);
        w.addEventListener("keydown", onKeyDown, true);
    },

    status: () => ({ line: `Long paste: ${PASTE_MODES[pasteSettings.value.mode].label}` }),

    panel() {
        const { mode, threshold, maxInline } = pasteSettings.value;
        return { el: section({ icon: "paste", title: "Long paste" },
            segmented(Object.entries(PASTE_MODES).map(([value, { label }]) => [value, label]), mode, next => pasteSettings.set({ mode: next })),
            h("p", { class: "hint" }, PASTE_MODES[mode].hint),
            h("div", { class: "footnote" },
                h("span", {}, `threshold ${count(threshold)} · chunks of ${count(effectiveChunkSize())}${maxInline ? ` · cap ${count(maxInline)}` : ""}`),
                iconButton("edit", "Change the threshold and chunk size", askForLimits))) };
    },

    shortcuts: [["Alt+Ctrl+V", "invert one paste"]],

    menu: () => [
        ...Object.entries(PASTE_MODES).map(([mode, { label }]) =>
            [`Long paste: ${pasteSettings.value.mode === mode ? "●" : "○"} ${label}`, () => pasteSettings.set({ mode })]),
        [`${pasteSettings.value.debug ? "☑" : "☐"} Paste diagnostics in console`, () => pasteSettings.set({ debug: !pasteSettings.value.debug })],
        ["Reset paste calibration", resetCalibration],
    ],

    report() {
        const composer = queryComposer();
        return {
            settings: pasteSettings.value,
            composer: composer && { matchedBy: composerSelectorFor(composer), tag: composer.tagName, editable: composer.isContentEditable },
            lastFailure: replayState.lastFailure,
            notes: [...pasteLog.notes],
        };
    },

    api: {
        get busy() { return replayState.busy; },
        get settings() { return pasteSettings.value; },
        set: patch => pasteSettings.set(patch),
        isReplayedPaste, splitText,
    },
};
