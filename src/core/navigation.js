/* ChatGPT is a single-page app: the address changes without a page load. */

import { w } from "./env.js";

export function onNavigate(listener) {
    let last = location.href;
    const check = () => {
        if (location.href === last) return;
        last = location.href;
        listener();
    };
    for (const method of ["pushState", "replaceState"]) {
        const original = w.history[method];
        w.history[method] = function (...args) {
            const result = original.apply(this, args);
            check();
            return result;
        };
    }
    w.addEventListener("popstate", check);
}

export function whenBodyExists(callback) {
    if (document.body) callback();
    else document.addEventListener("DOMContentLoaded", callback, { once: true });
}
