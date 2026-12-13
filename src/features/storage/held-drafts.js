/* Draft edits that ChatGPT believes are saved but that are not on disk yet.

   Only edits to drafts that already exist on disk are ever held, and each one
   remembers that earlier version. If the disk shows anything else by the time
   the edit is to be written, another tab has changed or removed the draft since,
   and its version stays. That one rule keeps a sent message from coming back.

   When the page goes away there is no time left for the database, so the edits
   are put in localStorage, and the next ChatGPT page takes them up from there. */

import { isDraftList } from "../../chatgpt/host-state.js";

const STASH_PREFIX = "__cce_drafts__:";
const ownStash = STASH_PREFIX + Math.random().toString(36).slice(2);

const held = new Map();                 // draft list → Map(draft id → { draft, onDisk })

const asJson = value => JSON.stringify(value);

/* Edits are kept as JSON copies, so only what JSON can carry may be held. The
   prototype test is by shape because the page's Object is not always ours. */
export function isPlainData(value) {
    if (value === null || value === undefined || typeof value === "string" || typeof value === "boolean") return true;
    if (typeof value === "number") return Number.isFinite(value);
    if (typeof value !== "object") return false;
    const proto = Object.getPrototypeOf(value);
    const plain = Array.isArray(value) || proto === null || Object.getPrototypeOf(proto) === null;
    return plain && Object.values(value).every(isPlainData);
}

export function holdEdit(list, id, draft, onDisk) {
    if (!held.has(list)) held.set(list, new Map());
    const drafts = held.get(list);
    drafts.set(id, { draft: JSON.parse(asJson(draft)), onDisk: drafts.get(id)?.onDisk ?? onDisk });
}

/* The state as ChatGPT should see it, given what is on disk. */
export function withHeldDrafts(stored) {
    let merged = stored;
    for (const [list, id, { draft, onDisk }] of heldEdits()) {
        if (asJson(stored[list]?.[id]) !== asJson(onDisk)) {
            drop(list, id);             // changed elsewhere, or sent
            continue;
        }
        if (merged === stored) merged = { ...stored };
        if (merged[list] === stored[list]) merged[list] = { ...stored[list] };
        delete merged[list][id];        // ChatGPT keeps the latest edit last and evicts from the front
        merged[list][id] = draft;
    }
    return merged;
}

/* [[list, id, { draft, onDisk }], …] */
export function heldEdits() {
    return [...held].flatMap(([list, drafts]) => [...drafts].map(([id, edit]) => [list, id, edit]));
}

/* These edits have reached the disk. One made since then stays held. */
export function releaseEdits(edits) {
    for (const [list, id, edit] of edits) {
        const current = held.get(list)?.get(id);
        if (current === edit) drop(list, id);
        else if (current) current.onDisk = edit.draft;
    }
}

function drop(list, id) {
    held.get(list).delete(id);
    if (!held.get(list).size) held.delete(list);
}

/* ChatGPT's state was wiped: nothing of it may survive here. */
export function forgetDrafts() {
    held.clear();
    for (const key of stashes()) localStorage.removeItem(key);
}

/* ---- across pages --------------------------------------------------- */

const stashes = () => Object.keys(localStorage).filter(key => key.startsWith(STASH_PREFIX));

export function stashDrafts() {
    const edits = heldEdits().map(([list, id, edit]) => ({ list, id, ...edit }));
    if (edits.length) localStorage.setItem(ownStash, asJson(edits));
}

/* Back through the browser's history, with everything still in memory. */
export function discardOwnStash() { localStorage.removeItem(ownStash); }

export function takeUpStashes() {
    for (const key of stashes()) {
        const edits = JSON.parse(localStorage.getItem(key));
        localStorage.removeItem(key);
        for (const { list, id, draft, onDisk } of edits) if (isDraftList(list)) holdEdit(list, id, draft, onDisk);
    }
}
