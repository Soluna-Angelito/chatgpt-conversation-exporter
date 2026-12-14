/* Putting a long text into the composer as ordinary text: in one paste if
   ChatGPT allows it, in pieces if not. The history behind the caution here is in
   docs/lessons.md. */

import { w } from "../../core/env.js";
import { reasonOf } from "../../core/log.js";
import { queryComposer, withShiftHeld } from "../../chatgpt/composer.js";
import { chunkEnd } from "./chunks.js";
import { pasteLog } from "./settings.js";

/* Fastest first. Every step but the first is for a ChatGPT that has changed. */
const STEPS = [
    { by: "paste", size: Infinity },
    { by: "paste", size: 4500 },        // below the 5,000 at which ChatGPT attaches
    { by: "paste", size: 500 },
    { by: "insertText", size: 4500 },   // slow: the browser types it line by line
];
const FIRST_TRY_MS = 1500;              // generous: slow must not be mistaken for broken
const NEXT_TRY_MS = 800;

const replayedEvents = new WeakSet();
let firstStep = 0;                      // the fastest one not yet refused on this page

export const replayState = { busy: false, lastFailure: null, get step() { return STEPS[firstStep]; } };
export const isReplayedPaste = event => replayedEvents.has(event);
export const forgetRefusals = () => { firstStep = 0; };

/* Resolves to { pieces, refused } once everything has been handed over.
   `refused` says that ChatGPT did not take the text the way it used to. */
export async function replayInline(editor, text) {
    replayState.busy = true;
    const startedAt = performance.now();
    try {
        const { step, end, refused } = await deliverFirst(editor, text);
        let pieces = 1;
        for (let start = end; start < text.length; pieces++) {
            const next = chunkEnd(text, start, step.size);
            deliver(focusedComposer(editor), text.slice(start, next), step.by);
            start = next;
            await nextFrame();
        }
        pasteLog.note(`${text.length} units in ${pieces} piece(s) via ${step.by}, ${Math.round(performance.now() - startedAt)} ms`);
        replayState.lastFailure = null;
        return { pieces, refused };
    } catch (error) {
        replayState.lastFailure = { at: new Date().toISOString(), reason: reasonOf(error) };
        throw error;
    } finally {
        replayState.busy = false;
    }
}

/* The first piece doubles as a probe: if it does not arrive, take the next step.
   What was refused is remembered for this page only, never stored. */
async function deliverFirst(editor, text) {
    const startStep = firstStep;
    for (let i = startStep; i < STEPS.length; i++) {
        const step = STEPS[i];
        const composer = focusedComposer(editor);
        const end = chunkEnd(text, 0, step.size);
        const piece = text.slice(0, end);
        const before = { text: composer.textContent, selected: selectedLength(composer) };
        deliver(composer, piece, step.by);
        if (await landed(composer, before, piece, i === startStep ? FIRST_TRY_MS : NEXT_TRY_MS)) {
            firstStep = i;
            return { step, end, refused: i > startStep };
        }
        pasteLog.warn(`ChatGPT did not take ${piece.length} units via ${step.by}`);
    }
    throw new Error("the composer accepted neither a replayed paste nor insertText");
}

function deliver(composer, text, by) {
    if (by === "insertText") {
        document.execCommand("insertText", false, text);
        return;
    }
    const data = new w.DataTransfer();
    data.setData("text/plain", text);
    const event = new w.ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true, composed: true });
    replayedEvents.add(event);
    withShiftHeld(() => composer.dispatchEvent(event));
}

/* ChatGPT may re-render the composer halfway through; carry on in the new one. */
function focusedComposer(editor) {
    const composer = editor.isConnected ? editor : queryComposer();
    if (!composer) throw new Error("the composer went away");
    if (document.activeElement !== composer) composer.focus({ preventScroll: true });
    if (composer !== editor) moveCaretToEnd(composer);
    return composer;
}

function moveCaretToEnd(composer) {
    const range = document.createRange();
    range.selectNodeContents(composer);
    range.collapse(false);
    const selection = w.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
}

function selectedLength(composer) {
    const selection = w.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return 0;
    const range = selection.getRangeAt(0);
    return composer.contains(range.commonAncestorContainer) ? range.toString().length : 0;
}

/* React may flush a synthetic paste several frames later, so keep looking; if it
   replaced the composer meanwhile, look in the new one. */
async function landed(editor, before, piece, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const composer = editor.isConnected ? editor : queryComposer();
        if (composer && hasArrived(composer, before, piece)) return true;
        if (Date.now() >= deadline) return false;
        await new Promise(resolve => setTimeout(resolve, 40));
    }
}

/* "Longer than before" is not enough: pasting over a selection can leave the
   text as long as it was, or shorter. Compare with what would remain if the
   selection had only been deleted. An exact comparison is impossible, because
   ProseMirror turns newlines into blocks. */
function hasArrived(composer, before, piece) {
    const now = composer.textContent;
    if (now !== before.text) return now.length > before.text.length - before.selected;
    // A selection replaced by the same text: only the selection itself is gone.
    const squash = text => text.replace(/\s+/g, "");
    return before.selected > 0 && selectedLength(composer) === 0 && squash(now).includes(squash(piece));
}

function nextFrame() {
    return new Promise(resolve => {
        w.requestAnimationFrame(resolve);
        setTimeout(resolve, 60);        // background tabs get no animation frames
    });
}
