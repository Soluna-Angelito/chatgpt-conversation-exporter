/* The one element the script adds to the page. Everything visible is inside it. */

import { h } from "./dom.js";
import { STYLES } from "./styles.js";

let host = null;
let root = null;

/* The shadow root to draw into, or null while there is no <body>. ChatGPT may
   re-render the page and drop foreign elements, so every caller asks again. */
export function uiRoot() {
    if (!document.body) return null;
    if (!host) {
        host = h("div", { id: "__cce_ui__" });
        root = host.attachShadow({ mode: "open" });
        addStyles();
    }
    if (!host.isConnected) document.body.append(host);
    host.setAttribute("data-theme", pageIsDark() ? "dark" : "light");
    return root;
}

export function isInsideUi(event) {
    return !!host && event.composedPath().includes(host);
}

/* A constructed sheet is exempt from the page's content security policy; a
   <style> element is the fallback where those are not available. */
function addStyles() {
    try {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(STYLES);
        root.adoptedStyleSheets = [sheet];
    } catch { root.append(h("style", {}, STYLES)); }
}

function pageIsDark() {
    const page = document.documentElement;
    return page.classList.contains("dark") || page.getAttribute("data-theme") === "dark";
}
