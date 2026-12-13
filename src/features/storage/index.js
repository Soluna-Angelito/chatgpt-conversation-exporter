/* Sparing the disk: fewer and smaller saves while you type. */

import { composerOf } from "../../chatgpt/composer.js";
import { section, statTiles, toggleRow } from "../../ui/controls.js";
import { h } from "../../ui/dom.js";
import { SAVE_EVERY_MS, flushHeldDrafts, heldDraftCount, installStateWrites, recordSize, writeStats } from "./state-writes.js";
import { storageLog, storageSettings } from "./settings.js";

let typed = 0;

function describeSaves(size) {
    const { requested, written } = writeStats;
    return [
        "On this page so far",
        requested > written && `${Math.round(100 * (1 - written / requested))}% fewer writes`,
        size && `about ${Math.ceil(size / 1000).toLocaleString()} KB each`,
    ].filter(Boolean).join(" · ");
}

export const storageFeature = {
    id: "storage",

    start() {
        installStateWrites();
        document.addEventListener("input", event => { if (composerOf(event)) typed++; }, true);
    },

    panel() {
        const { dropSearchCache, batchDrafts } = storageSettings.value;
        const tiles = statTiles({ typed: "keystrokes", requested: "saves asked", written: "written", reads: "reads" });
        const summary = h("p", { class: "hint" });
        const size = recordSize();      // costly, so once per drawing
        return {
            el: section({ icon: "disk", title: "Disk writes" }, tiles.el, summary,
                toggleRow(null, "Leave out the search cache", dropSearchCache, on => storageSettings.set({ dropSearchCache: on }),
                    "Most of every save. Search asks the server instead."),
                toggleRow(null, `Save drafts every ${SAVE_EVERY_MS / 1000} s`, batchDrafts, on => storageSettings.set({ batchDrafts: on }),
                    "Instead of several times a second while you type.")),
            update() {
                const { requested, written, reads } = writeStats;
                tiles.set({ typed, requested, written, reads });
                summary.textContent = describeSaves(size);
            },
        };
    },

    menu: () => [
        [`${storageSettings.value.debug ? "☑" : "☐"} Disk-write diagnostics in console`, () => storageSettings.set({ debug: !storageSettings.value.debug })],
    ],

    report: () => ({
        settings: storageSettings.value, typed, ...writeStats,
        recordCharacters: recordSize(), draftsWaiting: heldDraftCount(), notes: [...storageLog.notes],
    }),

    api: {
        get stats() { return { typed, ...writeStats, waiting: heldDraftCount() }; },
        set: patch => storageSettings.set(patch),
        flush: flushHeldDrafts,
    },
};
