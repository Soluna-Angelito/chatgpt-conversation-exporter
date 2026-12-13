/* Thinning out ChatGPT's writes to disk.

   ChatGPT keeps its whole browser state in one IndexedDB record. Every change,
   a keystroke included, reads the record, replaces one entry and writes all of
   it back. Two things are done about that, both at the point of writing:

     · The search cache, most of the record, is left out.
     · Edits to unsent drafts are held back (held-drafts.js) and written together
       every few seconds. Until then, ChatGPT's reads get the held edits added
       in, so it always sees the state it believes it has saved.

   Anything else passes straight through: other entries, new drafts, deletions
   (a sent or emptied draft must not come back), and saves ChatGPT asks to be
   durable. If anything looks unfamiliar or fails, the original call runs
   unchanged.

   docs/storage-writes.md has the measurements and the reasoning. */

import { w } from "../../core/env.js";
import { reasonOf } from "../../core/log.js";
import { STATE_DB, STATE_KEY, STATE_STORE, isDraftList, isSearchCache } from "../../chatgpt/host-state.js";
import { discardOwnStash, forgetDrafts, heldEdits, holdEdit, isPlainData, releaseEdits, stashDrafts, takeUpStashes, withHeldDrafts } from "./held-drafts.js";
import { storageLog, storageSettings } from "./settings.js";

export const SAVE_EVERY_MS = 3000;

export const writeStats = { reads: 0, requested: 0, written: 0, requestedFor: {} };

const native = {};                      // the real IDBObjectStore methods
let nativeResult = null;                // the real getter of IDBRequest.result

const views = new WeakMap();            // transaction → { state, hasSearchCache } last read in it
let lastState = null;                   // the newest full state ChatGPT asked to save
let lastWriteAt = -Infinity;            // on performance.now(), which no clock change can move
let flushTimer = null;
let batchingWorks = true;

const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const isStateStore = store => store.name === STATE_STORE && store.transaction.db.name === STATE_DB;

export function installStateWrites() {
    const proto = w.IDBObjectStore.prototype;
    for (const method of ["get", "put", "delete", "clear", "getKey"]) native[method] = proto[method];
    nativeResult = Object.getOwnPropertyDescriptor(w.IDBRequest.prototype, "result").get;

    proto.get = function (key) {
        const request = native.get.apply(this, arguments);
        if (key === STATE_KEY) attempt(() => { if (isStateStore(this)) showHeldDrafts(request, this.transaction); });
        return request;
    };

    proto.put = function (value, key) {
        let save = null;
        if (key === STATE_KEY) attempt(() => { if (isStateStore(this) && isRecord(value)) save = planSave(this, value); });
        /* Outside attempt(): a value that cannot be stored is ChatGPT's error to see. */
        return save ? save() : native.put.apply(this, arguments);
    };

    /* ChatGPT resets its state on sign-out. Nothing held may outlive that. */
    proto.delete = function (key) {
        if (key === STATE_KEY) attempt(() => { if (isStateStore(this)) stateWiped(); });
        return native.delete.apply(this, arguments);
    };
    proto.clear = function () {
        attempt(() => { if (isStateStore(this)) stateWiped(); });
        return native.clear.apply(this, arguments);
    };

    /* Leaving this tab or window is when another one may start on the same draft. */
    document.addEventListener("visibilitychange", () => { if (document.hidden) flushHeldDrafts(); });
    w.addEventListener("blur", () => { flushHeldDrafts(); });
    w.addEventListener("pagehide", () => attempt(stashDrafts));
    w.addEventListener("pageshow", event => { if (event.persisted) attempt(discardOwnStash); });

    attempt(takeUpStashes);
    flushHeldDrafts();
}

/* Our own failure must never become ChatGPT's. */
function attempt(work) {
    try { work(); } catch (error) {
        batchingWorks = false;
        storageLog.warn(`stepping aside after an error: ${reasonOf(error)}`);
    }
}

function stateWiped() {
    forgetDrafts();
    lastState = null;
}

/* ---- reading -------------------------------------------------------- */

function showHeldDrafts(request, transaction) {
    writeStats.reads++;
    let shown;
    Object.defineProperty(request, "result", {
        configurable: true,
        get() {
            const stored = nativeResult.call(request);      // throws while pending, as it should
            if (shown === undefined) {
                shown = stored;
                attempt(() => {
                    if (request.error) return;
                    if (!isRecord(stored)) return stateWiped();       // perhaps by another tab
                    shown = withHeldDrafts(stored);
                    views.set(transaction, { state: shown, hasSearchCache: Object.keys(stored).some(isSearchCache) });
                });
            }
            return shown;
        },
    });
    /* Settled the moment it arrives: looked at later, what was read could be
       older than what is held, and would pass for another tab's change. */
    request.addEventListener("success", () => { void request.result; });
}

/* ---- writing -------------------------------------------------------- */

/* Decides what becomes of a save. Returns the function that does it, which
   returns the request to hand back to ChatGPT. */
function planSave(store, state) {
    const { dropSearchCache } = storageSettings.value;
    const { transaction } = store;
    const view = views.get(transaction);
    const changes = view ? changedEntries(view.state, state) : null;

    writeStats.requested++;
    for (const name of changes ?? []) countRequest(name);
    lastState = state;

    if (view && transaction.durability !== "strict") {
        const worthSaving = changes.filter(name => !(dropSearchCache && isSearchCache(name)));
        const shrinksRecord = dropSearchCache && view.hasSearchCache;
        if (!worthSaving.length && !shrinksRecord) return () => pretendSaved(store);

        const edits = canHold() ? draftEdits(view.state, state, worthSaving) : null;
        if (edits) {
            for (const edit of edits) holdEdit(...edit);
            if (edits.length) flushIn(lastWriteAt + SAVE_EVERY_MS - performance.now());
            return () => pretendSaved(store);
        }
    }
    return () => writeState(store, state, !!view);
}

function changedEntries(before, after) {
    const names = new Set([...Object.keys(before), ...Object.keys(after)]);
    return [...names].filter(name => !Object.is(before[name], after[name]) || Object.hasOwn(before, name) !== Object.hasOwn(after, name));
}

function canHold() {
    return storageSettings.value.batchDrafts && batchingWorks && !document.hidden
        && performance.now() - lastWriteAt < SAVE_EVERY_MS;
}

/* [[list, id, draft, earlier draft], …] if nothing but the content of existing
   drafts has changed, otherwise null. Unchanged values keep their identity, so
   === is enough. */
function draftEdits(before, after, names) {
    const edits = [];
    for (const name of names) {
        const [old, now] = [before[name], after[name]];
        if (!isDraftList(name) || !isRecord(old) || !isRecord(now)) return null;
        const ids = Object.keys(now);
        if (ids.length !== Object.keys(old).length) return null;
        for (const id of ids) {
            if (!Object.hasOwn(old, id) || old[id] === undefined || now[id] === undefined) return null;
            if (old[id] === now[id]) continue;
            if (!isPlainData(now[id])) return null;
            edits.push([name, id, now[id], old[id]]);
        }
    }
    return edits;
}

/* put() yields the key on success, and so does this, without touching the record. */
function pretendSaved(store) {
    return native.getKey.call(store, STATE_KEY);
}

/* `includesHeld`: the state was built on a read that had the held drafts in it. */
function writeState(store, state, includesHeld) {
    const request = native.put.call(store, withoutSearchCache(state), STATE_KEY);
    writeStats.written++;
    const previousWriteAt = lastWriteAt;
    lastWriteAt = performance.now();
    const settled = includesHeld ? heldEdits() : [];
    store.transaction.addEventListener("complete", () => releaseEdits(settled));
    store.transaction.addEventListener("abort", () => { lastWriteAt = previousWriteAt; });
    return request;
}

function withoutSearchCache(state) {
    if (!storageSettings.value.dropSearchCache) return state;
    return Object.fromEntries(Object.entries(state).filter(([name]) => !isSearchCache(name)));
}

/* ---- writing what was held ------------------------------------------ */

function flushIn(ms) {
    flushTimer ??= setTimeout(flushHeldDrafts, Math.max(0, ms));
}

/* Reads the record again and adds the held drafts, so that whatever another tab
   has saved in the meantime stays. */
export async function flushHeldDrafts() {
    clearTimeout(flushTimer);
    flushTimer = null;
    if (!heldDraftCount()) return;
    let db = null;
    try {
        db = await openStateDb();
        if (db) await writeHeld(db);
        else stateWiped();
    } catch (error) {
        /* Saves go straight through from here on, taking along what is held. */
        storageLog.warn(`could not write held drafts: ${reasonOf(error)}`);
        if (batchingWorks) flushIn(SAVE_EVERY_MS);      // in case no other save follows
        batchingWorks = false;
    } finally { db?.close(); }
}

function writeHeld(db) {
    return new Promise((resolve, reject) => {
        const transaction = db.transaction(STATE_STORE, "readwrite");
        transaction.oncomplete = resolve;
        transaction.onabort = () => reject(transaction.error);
        const store = transaction.objectStore(STATE_STORE);
        const reading = native.get.call(store, STATE_KEY);
        reading.onsuccess = () => attempt(() => {
            if (!isRecord(reading.result)) return stateWiped();
            const state = withHeldDrafts(reading.result);
            if (heldDraftCount()) writeState(store, state, true);
        });
    });
}

/* null if there is no such database: opening must never create one. */
function openStateDb() {
    return new Promise((resolve, reject) => {
        const opening = w.indexedDB.open(STATE_DB);     // no version: whatever ChatGPT has
        let missing = false;
        opening.onupgradeneeded = () => { missing = true; opening.transaction.abort(); };
        opening.onerror = () => (missing ? resolve(null) : reject(opening.error));
        opening.onsuccess = () => {
            const db = opening.result;
            db.onversionchange = () => db.close();      // never stand in the way of ChatGPT's own upgrade
            resolve(db);
        };
    });
}

/* ---- for the panel and the report ----------------------------------- */

/* Names only, ids blanked: shows which entry is to blame if ChatGPT starts
   saving something else too often. */
function countRequest(name) {
    const label = name.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, "{id}");
    writeStats.requestedFor[label] = (writeStats.requestedFor[label] ?? 0) + 1;
}

/* Serialising is the only way to know, so this runs only when someone looks. */
export function recordSize() {
    return lastState && JSON.stringify(withoutSearchCache(lastState)).length;
}

export function heldDraftCount() {
    return heldEdits().length;
}
