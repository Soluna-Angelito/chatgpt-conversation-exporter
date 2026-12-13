import { h } from "./dom.js";
import { uiRoot } from "./mount.js";

const SHOW_MS = 3000;
const SHOW_ERROR_MS = 6000;

let stack = null;

/* tone: "info" | "success" | "error" */
export function toast(text, tone = "info") {
    const root = uiRoot();
    if (!root) return;
    if (!stack) root.append(stack = h("div", { class: "toasts", role: "status" }));
    const el = h("div", { class: `toast ${tone}` }, text);
    stack.append(el);
    setTimeout(() => {
        el.classList.add("leaving");
        setTimeout(() => el.remove(), 300);
    }, tone === "error" ? SHOW_ERROR_MS : SHOW_MS);
}
