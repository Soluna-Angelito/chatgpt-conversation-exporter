/* Entries in the userscript manager's own menu. */

import { changed } from "../core/signal.js";

export function startMenu(entriesOf) {
    if (typeof GM_registerMenuCommand !== "function") return;
    const canRelabel = typeof GM_unregisterMenuCommand === "function";
    let registered = [];

    function draw() {
        if (registered.length && !canRelabel) return;       // keep the first set
        registered.forEach(id => GM_unregisterMenuCommand(id));
        registered = entriesOf().map(([label, run]) => GM_registerMenuCommand(label, run));
    }
    changed.on(draw);
    draw();
}
