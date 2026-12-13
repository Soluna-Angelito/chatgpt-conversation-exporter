# Disk writes: what ChatGPT does, and what the script changes

Read from ChatGPT's shipped code and measured on a signed-in profile in December 2026.

## What ChatGPT does

All browser state (settings, unsent drafts, sidebar, caches) is one object in IndexedDB:

```
database  codex-browser-host
store     records
key       codex.browser.persistedAtomState
```

Any change, however small, is saved like this, in one transaction:

1. read the whole record
2. copy it and replace the entries that changed
3. write the whole record back

Saves queue up one after another. Edits to drafts are never merged with each other. There are
two draft lists, `composer-prompt-drafts-v2` and `chatgpt-conversation-prompt-drafts-v2`, each
saved at most every 250 ms, so typing causes up to eight full saves a second. It is not
literally one save per keystroke, but at normal typing speed it comes close.

| Measured on one profile | |
|---|---|
| Size of the record | 8.2 MB, about 3.7 MB on disk after compression |
| Share of the search cache (`chatgpt-search-results-v2`) | about 90 % |
| Saves during 8 s of typing | 37, so roughly 136 MB of write requests |

The search cache holds the text of chats you have opened, so the search box can find them
instantly. Every letter typed rewrote all of it.

How bad is that? Wasteful rather than dangerous. At this size, 5,000 saves a day would be about
19 GB, or 7 TB a year; 2 TB consumer SSDs are typically rated for around 1,200 TB.

## What the script changes

Both parts work at the moment of writing, in `src/features/storage/state-writes.js`. Each has
its own switch in the panel.

**Leave out the search cache.** Dropped from the object on its way to the disk. A save that
concerns nothing else is not written at all. ChatGPT still has the cache in memory until you
reload, and treats a missing one as normal: it has a server-side switch for running without
it. After a reload, search relies on the server until you open chats again.

**Save drafts every 3 s.** While you type, edits to the two draft lists are held in memory and
written together. Meanwhile ChatGPT's reads of the record get the held edits added, so its
read-copy-write cycle always starts from the state it believes it saved. Switching to another
tab or window writes them at once. This part is in `held-drafts.js`.

### What is never held back

| Case | Why |
|---|---|
| A draft being removed (sent or emptied) | it must not reappear |
| The first save of a new draft | see the rule below |
| Any other entry | only drafts change this often |
| A save ChatGPT marks durable (`durability: "strict"`) | it checks the result right after |
| A draft that is not plain data (a file, a date) | it could not be carried over to the next page |
| The record being deleted (sign-out, also in another tab) | held edits are thrown away |

### The rule for several tabs

Each held edit remembers the version of the draft that was on disk before it. If the disk shows
anything else when the edit is to be written, another tab has changed or sent that draft, and
the edit is dropped. For the rule to work there must be an earlier version on disk, which is
why the first save of a new draft is never held.

### When the page closes

There is no time left to read the record, and writing it without reading would undo whatever
other tabs have saved. So the held edits, at most a few seconds of typing, go to `localStorage`
under `__cce_drafts__:…`. The next ChatGPT page takes them from there, applies the same rule
and removes them. Signing out removes them too.

### What can still go wrong

- If the browser or computer **crashes**, up to 3 s of an unsent draft can be lost. ChatGPT
  alone loses up to 0.25 s.
- If the same draft is edited in two windows within 3 s, one of the two edits wins, as it does
  without the script, but not always the later one.
- If writing the held drafts fails, they are tried once more and go along with the next save.
  From then on every save on that page goes straight through.

## Checking on it

- Panel → **Disk writes**: keystrokes, saves ChatGPT asked for, saves written, reads.
- `__cce__.report().storage` in the console. `requestedFor` counts saves per entry name. If
  ChatGPT starts saving something new too often, its name shows up there.
- `test/storage.html` runs the feature against a real IndexedDB: typing, several tabs,
  sign-out, closing a page, failing writes, and 500 random saves compared with the expected
  result.

## If ChatGPT changes this

Names and patterns are all in `src/chatgpt/host-state.js`. If the database or key is renamed,
the feature quietly does nothing: "saves asked" in the panel stays at 0 while you type.
