/* Finding the message box, and how it treats a paste. If long pastes stop being
   intercepted after a ChatGPT update, start here. */

import { w } from "../core/env.js";

/* Most specific first. The last one survives a rename of the composer, yet can
   only match a ProseMirror editor inside a form. */
const COMPOSER_SELECTORS = [
    '#prompt-textarea.ProseMirror[contenteditable="true"]',
    '#prompt-textarea[contenteditable="true"]',
    'form div.ProseMirror[contenteditable="true"]',
];

/* Editing a sent message uses a plain <textarea>, which never converts a paste
   and must be left alone. */
const isPlainField = node => node.tagName === "TEXTAREA" || node.tagName === "INPUT";

export function composerSelectorFor(node) {
    return COMPOSER_SELECTORS.find(selector => node?.matches?.(selector)) ?? null;
}

export function queryComposer() {
    for (const selector of COMPOSER_SELECTORS) {
        const found = document.querySelector(selector);
        if (found) return found;
    }
    return null;
}

/* ChatGPT leaves a paste inline, however long, if Shift is down at that moment.
   It follows the modifier keys through key events on the window. Ours go to the
   document, so that the editor and its shortcuts never see them. */
export function withShiftHeld(action) {
    const shift = (type, shiftKey) => document.dispatchEvent(
        new w.KeyboardEvent(type, { key: "Shift", code: "ShiftLeft", shiftKey, bubbles: true, composed: true }));
    shift("keydown", true);
    try { action(); } finally { shift("keyup", false); }
}

/* The composer an event happened in, or null if it happened anywhere else. */
export function composerOf(event) {
    const path = event.composedPath?.() ?? [event.target];
    for (const node of path) {
        if (node?.nodeType !== 1) continue;
        if (isPlainField(node)) return null;
        if (composerSelectorFor(node)) return node;
    }
    const active = document.activeElement;
    if (!active || isPlainField(active)) return null;
    return active.closest?.(COMPOSER_SELECTORS.join(", ")) ?? null;
}
