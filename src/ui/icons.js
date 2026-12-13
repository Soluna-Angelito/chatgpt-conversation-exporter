/* Line icons on a 24 × 24 grid: one path each. */

import { svg } from "./dom.js";

const ICONS = {
    download: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3",
    close: "M18 6 6 18M6 6l12 12",
    copy: "M11 9h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2zM5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1",
    markdown: "M2 4h20v16H2zM6 15V9l3 3 3-3v6M17 9v6M15 13l2 2 2-2",
    code: "m16 18 6-6-6-6M8 6l-6 6 6 6",
    think: "M12 2a7 7 0 0 0-4 12.7V16a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1v-1.3A7 7 0 0 0 12 2zM9 18h6M10 21h4",
    paste: "M9 2h6a1 1 0 0 1 1 1v2a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2M8 12h8M8 16h5",
    edit: "M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4z",
    disk: "M22 12H2M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1zM6 16h.01M10 16h.01",
};

export function icon(name) {
    return svg("svg", {
        viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "aria-hidden": "true",
        "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round",
    }, svg("path", { d: ICONS[name] }));
}
