/* Where ChatGPT's web app keeps its state in the browser: one IndexedDB record
   holding every setting, draft and cache, read and rewritten as a whole for each
   change. Full notes in docs/storage-writes.md. */

export const STATE_DB = "codex-browser-host";
export const STATE_STORE = "records";
export const STATE_KEY = "codex.browser.persistedAtomState";

/* Copies of opened chats for instant search: about nine tenths of the record. */
export const isSearchCache = atom => /^chatgpt-search-results-v\d+$/.test(atom);

/* Unsent text, { <draft id>: draft }. Two separate lists, each saved up to four
   times a second while you type. */
export const isDraftList = atom => /^(?:composer|chatgpt-conversation)-prompt-drafts-v\d+$/.test(atom);
