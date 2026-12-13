/* Finding the message box. If long pastes stop being intercepted after a
   ChatGPT update, start here. */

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
