/* The building blocks of a panel section. */

import { h } from "./dom.js";
import { icon } from "./icons.js";

const framedIcon = name => h("span", { class: "icon" }, icon(name));

export function section({ icon: name, title }, ...children) {
    return h("section", {}, title && h("div", { class: "heading" }, framedIcon(name), title), ...children);
}

export function iconButton(name, title, onClick) {
    return h("button", { class: "icon-button", type: "button", title, "aria-label": title, onclick: onClick }, icon(name));
}

export function actionRow(name, label, { download, copy }) {
    return h("div", { class: "row" }, framedIcon(name), h("span", { class: "label" }, label),
        iconButton("download", `Download ${label}`, download),
        copy && iconButton("copy", `Copy ${label}`, copy));
}

export function toggleRow(name, label, checked, onChange, hint) {
    const row = h("div", { class: "row" }, name && framedIcon(name), h("span", { class: "label" }, label),
        h("button", { class: "switch", type: "button", role: "switch", "aria-checked": String(checked), "aria-label": label,
                      onclick: () => onChange(!checked) }));
    return hint ? [row, h("p", { class: "row-hint" }, hint)] : row;
}

/* options: [[value, label], …] */
export function segmented(options, selected, onChange) {
    return h("div", { class: "segmented" }, options.map(([value, label]) =>
        h("button", { type: "button", "aria-pressed": String(value === selected), onclick: () => onChange(value) }, label)));
}

/* Numbers side by side, changing while the panel is open. labels: { key: label } */
export function statTiles(labels) {
    const values = Object.fromEntries(Object.keys(labels).map(key => [key, h("b", {}, "—")]));
    return {
        el: h("div", { class: "stats" }, Object.entries(labels).map(([key, label]) => h("div", {}, values[key], label))),
        set(numbers) { for (const [key, n] of Object.entries(numbers)) values[key].textContent = n.toLocaleString(); },
    };
}
