/* Putting a long text into the composer piece by piece, each piece a synthetic
   paste small enough for ChatGPT to leave alone. The history behind the caution
   here is in docs/lessons.md. */

import { w } from "../../core/env.js";
import { reasonOf } from "../../core/log.js";
import { queryComposer } from "../../chatgpt/composer.js";
import { chunkEnd } from "./chunks.js";
import { effectiveChunkSize, pasteLog, pasteSettings } from "./settings.js";

const SMALLER_CHUNKS = [3000, 500];     // tried when ChatGPT's limit seems to have moved down
const FIRST_TRY_MS = 1500;              // generous: slow must not be mistaken for broken
const NEXT_TRY_MS = 800;

const replayedEvents = new WeakSet();

export const replayState = { busy: false, lastFailure: null };
export const isReplayedPaste = event => replayedEvents.has(event);

/* Resolves to { chunks, learned } once everything has been handed over.
   `learned` holds settings that had to change for it to work, or null. */
export async function replayInline(editor, text) {
    replayState.busy = true;
    try {
        const { step, end } = await deliverFirst(editor, text);
        const learned = rememberWhatWorked(step);

        let chunks = 1;
        for (let start = end; start < text.length; chunks++) {
            const next = chunkEnd(text, start, step.size);
            deliver(focusedComposer(editor), text.slice(start, next), step.strategy);
            start = next;
            await nextFrame();
        }
        pasteLog.note(`replayed ${text.length} units in ${chunks} chunk(s) via ${step.strategy}`);
        replayState.lastFailure = null;
        return { chunks, learned };
    } catch (error) {
        replayState.lastFailure = { at: new Date().toISOString(), reason: reasonOf(error) };
        throw error;
    } finally {
        replayState.busy = false;
    }
}

/* The first piece doubles as a probe. If it does not arrive, ChatGPT changed:
   try smaller pieces, then the browser's own insertText command. */
async function deliverFirst(editor, text) {
    const size = effectiveChunkSize();
    const insert = { strategy: "insertText", size };
    const steps = pasteSettings.value.strategy === "insertText" ? [insert] : [
        { strategy: "paste", size },
        ...SMALLER_CHUNKS.filter(smaller => smaller < size).map(smaller => ({ strategy: "paste", size: smaller })),
        insert,
    ];

    for (const [attempt, step] of steps.entries()) {
        const composer = focusedComposer(editor);
        const end = chunkEnd(text, 0, step.size);
        const chunk = text.slice(0, end);
        const before = { text: composer.textContent, selected: selectedLength(composer) };
        deliver(composer, chunk, step.strategy);
        if (await landed(composer, before, chunk, attempt ? NEXT_TRY_MS : FIRST_TRY_MS)) return { step, end };
        pasteLog.note(`no reaction to ${step.strategy} with ${step.size} units`);
    }
    throw new Error("the composer accepted neither a replayed paste nor insertText");
}

/* So that a changed ChatGPT costs one slow paste, not every paste from then on. */
function rememberWhatWorked({ strategy, size }) {
    const learned = {};
    if (strategy === "insertText" && pasteSettings.value.strategy !== "insertText") learned.strategy = strategy;
    if (strategy === "paste" && size < effectiveChunkSize()) learned.chunkSize = size;
    if (!Object.keys(learned).length) return null;
    pasteSettings.set(learned);
    return learned;
}

function deliver(composer, text, strategy) {
    if (strategy === "insertText") {
        document.execCommand("insertText", false, text);
        return;
    }
    const data = new w.DataTransfer();
    data.setData("text/plain", text);
    const event = new w.ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true, composed: true });
    replayedEvents.add(event);
    composer.dispatchEvent(event);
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

/* React may flush a synthetic paste several frames later, so keep looking. */
async function landed(composer, before, chunk, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (!hasArrived(composer, before, chunk)) {
        if (!composer.isConnected || Date.now() >= deadline) return false;
        await new Promise(resolve => setTimeout(resolve, 40));
    }
    return true;
}

/* "Longer than before" is not enough: pasting over a selection can leave the
   text as long as it was, or shorter. Compare with what would remain if the
   selection had only been deleted. An exact comparison is impossible, because
   ProseMirror turns newlines into blocks. */
function hasArrived(composer, before, chunk) {
    const now = composer.textContent;
    if (now !== before.text) return now.length > before.text.length - before.selected;
    // A selection replaced by the same text: only the selection itself is gone.
    const squash = text => text.replace(/\s+/g, "");
    return before.selected > 0 && selectedLength(composer) === 0 && squash(now).includes(squash(chunk));
}

function nextFrame() {
    return new Promise(resolve => {
        w.requestAnimationFrame(resolve);
        setTimeout(resolve, 60);        // background tabs get no animation frames
    });
}
