# What ChatGPT has taught this script

ChatGPT's site changes without notice. Each rule below is here because something broke. The
code stays short; the reasons live here. Read the relevant part before simplifying anything.

## Long paste

**Shift means "keep it as text".** (3.0.1) ChatGPT does not attach a paste, however long, while
Shift is down. It follows the modifier keys through `keydown`, `keyup` and `pointerdown` on the
window, and does not ask whether an event is genuine. So the script announces Shift, pastes the
whole text once, and releases it. 184,000 characters take about 0.1 s, and one undo removes them.

**The limit is 5,000 UTF-16 units** for one paste event. (3.0.1) It used to be 10,000, so the
9,000-character pieces of older versions no longer fit. ChatGPT can raise it per account, but
its code never attaches anything shorter.

**`insertText` is typing.** (3.0.1) `execCommand("insertText")` fires an `input` event for every
line and paragraph: 2,505 of them for a 184,000-character note, each one a change that ChatGPT
processes and saves. It also turns spaces at the start of a line into non-breaking ones, which
damages code and nested lists. It is the last resort only.

**Never store what one failure taught.** (3.0.1) Up to 3.0 a single paste that failed, for
whatever reason, switched the script to `insertText` for good, and every long paste was slow from
then on. A refusal is now remembered only until the page is reloaded.

**Slow is not broken.** (2.4.1) A synthetic paste is not a user gesture, so React may show the
text several frames later. The script once checked after one frame and gave up on pastes that
were about to succeed. It now keeps looking for 1.5 s.

**Longer is not the test for success.** (2.6.1) Pasting over a selection can leave the text
shorter. Treating that as failure inserted the first piece twice. The comparison is with what
would be left if the selection had only been deleted.

**Never compare the result with the source exactly.** ProseMirror turns newlines into blocks,
so `textContent` differs even when everything worked.

**If the text does not arrive, try other ways before giving up:** pieces below the limit (Shift
may have stopped working), smaller pieces (the limit may have dropped), then `insertText`
(synthetic pastes may have stopped working).

**The "Ask me" dialog has to block.** Once the paste is cancelled, ChatGPT's own attachment
path cannot be recreated, so the answer is needed during the event. A nicer, asynchronous
dialog cannot work.

**Leave plain text fields alone.** Editing a sent message uses a `<textarea>`, which never
converts anything.

## Capturing conversations

**Endpoints get renamed.** (2.4.2) `/backend-api/conversation/<id>` became
`/conversations/<id>`. Both are accepted. Requests that mention the open conversation but are
not understood are listed under `unrecognisedRequests` in the report; a future rename will
show up there first.

**Conversations arrive in pages.** The first response holds the latest ten turns. Scrolling up
loads older ones from `/conversations/<id>/messages?before=<cursor>`, which carry no title.
(2.6.0: that second address was missed, so scrolling up never completed an export.)

**The payload shape changed from a tree to a list.** (2.5.0) `mapping` became `messages`. Both
are still read.

**Never sort by `create_time`.** It does not always increase. The order of the array is right.

**The newest page is the truth for the stretch it covers.** (3.0.0) After a message is edited,
messages held from before may belong to a branch that is no longer shown.

**A complete capture does not stay complete.** (3.0.0) Replies you receive after the page
loaded are streamed, not fetched as a conversation, and may come over a WebSocket where the
script cannot see them. So every export asks the server, with no exception for "just now", and
uses the capture only if that fails, with a warning.

## ChatGPT's saved state

**Never write the state record without reading it in the same transaction.** (3.0.0) All tabs
share that one record. An early version of the disk-write feature wrote its last known copy
when the page closed, which undid what other tabs had saved, and could even undo a sign-out.

**A delayed write needs to know what it replaces.** Otherwise a draft sent from one tab comes
back from another. [storage-writes.md](storage-writes.md) explains the rule.

**A save that fails must fail in ChatGPT's hands.** An error raised by ChatGPT's own data is
passed on, not treated as a fault of the script.

## Network hooks

**Installed is not the same as still in place.** (2.4.4) Monitoring scripts replace
`window.fetch` after us. It is therefore an accessor: whatever is assigned gets wrapped.

**`fetch` also takes `URL` and `Request` objects.** A `URL` has `.href`, not `.url`.

**Clone a response before the page reads it,** in the first callback, with no `await` before.

## Two copies installed

(2.4.3) An older version left enabled next to a new one is a common cause of strange
behaviour. Each version marks the page with its own flag, so both run and the script can say
so. A flag without a version let the older copy silently block the newer one.

## Export formats

**Citation numbers run through the whole document.** (3.0.0) Markdown keeps only the first
definition of `[1]`, so restarting at 1 for each message made later links point to the first
message's source.

**A reference whose marker is a single space is a list of sources,** not a place in the text.
Removing "the marker" would delete the first space of the message.
