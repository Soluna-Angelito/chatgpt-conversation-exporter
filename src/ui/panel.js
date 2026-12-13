/* The round button in the corner and the panel it opens. */

import { SCRIPT_NAME, VERSION } from "../core/env.js";
import { changed } from "../core/signal.js";
import { onNavigate } from "../core/navigation.js";
import { h } from "./dom.js";
import { icon } from "./icons.js";
import { isInsideUi, uiRoot } from "./mount.js";

const UPDATE_MS = 1000;

export function startPanel(features) {
    const fab = h("button", { type: "button", onclick: () => toggle() }, icon("download"));
    let panel = null;
    let updates = [];
    let ticking = null;

    function draw() {
        const root = uiRoot();
        const states = features.map(feature => feature.status?.() ?? {});
        fab.className = `fab ${states.find(state => state.tone)?.tone ?? ""}`;
        fab.title = [`${SCRIPT_NAME} v${VERSION}`, ...states.map(state => state.line).filter(Boolean)].join("\n");
        if (fab.parentNode !== root) root.append(fab);
        if (panel) drawPanel();
    }

    function drawPanel() {
        const parts = features.map(feature => feature.panel());
        const scroll = panel.scrollTop;
        panel.replaceChildren(
            h("header", {}, h("b", {}, SCRIPT_NAME), h("span", { class: "version" }, `v${VERSION}`),
                h("button", { type: "button", title: "Close", "aria-label": "Close", onclick: close }, icon("close"))),
            ...parts.map(part => part.el),
            h("footer", {}, features.flatMap(feature => feature.shortcuts ?? [])
                .flatMap(([keys, what], index) => [index ? " · " : "", h("kbd", {}, keys), ` ${what}`])));
        panel.scrollTop = scroll;
        updates = parts.map(part => part.update).filter(Boolean);
        update();
    }

    function update() { for (const refresh of updates) refresh(); }

    function open() {
        panel = h("div", { class: "panel", role: "dialog", "aria-label": SCRIPT_NAME });
        uiRoot().append(panel);
        drawPanel();
        ticking = setInterval(update, UPDATE_MS);
    }

    function close() {
        clearInterval(ticking);
        panel?.remove();
        panel = null;
    }

    function toggle() { panel ? close() : open(); }

    changed.on(draw);
    onNavigate(draw);
    document.addEventListener("click", event => { if (panel && !isInsideUi(event)) close(); }, true);
    draw();
}
