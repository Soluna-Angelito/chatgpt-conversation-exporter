/* Console logging that stays quiet unless asked, yet can still explain itself.

   Notes are always remembered (the last few, as text) and shown by the
   diagnostics report; they are printed live only while the feature's diagnostics
   are on. Rule for every caller: shapes, sizes and paths — never the content of
   a conversation, a paste or a draft. */

import { SCRIPT_NAME } from "./env.js";

const KEEP_NOTES = 40;

export function createLog(tag, isVerbose) {
    const prefix = `[${SCRIPT_NAME}/${tag}]`;
    const notes = [];
    const remember = text => {
        notes.push(`${new Date().toISOString().slice(11, 23)} ${text}`);
        if (notes.length > KEEP_NOTES) notes.shift();
    };
    return {
        notes,
        note(text) { remember(text); if (isVerbose()) console.log(prefix, text); },
        warn(text) { remember(text); console.warn(prefix, text); },
    };
}

export function reasonOf(error) {
    return String(error?.message || error);
}
