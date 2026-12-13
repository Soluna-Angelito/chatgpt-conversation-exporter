/* Conversations collected from ChatGPT's own responses, by id. */

import { beforeCursorOf, conversationIdOf, currentConversationId, describeRequest, isBackendApi, isMessagesPage, toUrl } from "../../chatgpt/endpoints.js";
import { completeness, isConversation, mergeConversation } from "../../chatgpt/conversation.js";
import { changed } from "../../core/signal.js";
import { toast } from "../../ui/toast.js";
import { rememberApiHeaders } from "./api.js";
import { captureLog } from "./settings.js";

const KEEP_CONVERSATIONS = 8;

const captures = new Map();             // id → { id, json, complete, count }
const unrecognised = new Set();         // request shapes naming this conversation that we cannot read
const requested = new Set();            // conversation ids the hooks saw a request for

export function currentCapture() {
    return captures.get(currentConversationId()) ?? null;
}

export function keepCapture(id, json, status) {
    captures.delete(id);                // re-insert: the Map's order is our age order
    captures.set(id, { id, json, ...status });
    if (captures.size > KEEP_CONVERSATIONS) {
        const here = currentConversationId();
        captures.delete([...captures.keys()].find(other => other !== here));
    }
    changed.emit();
    return captures.get(id);
}

export const captureObserver = {
    wantsJson: url => conversationIdOf(url) !== null,

    onRequest(url, input, init) {
        if (!isBackendApi(url)) return;
        rememberApiHeaders(url, input, init);
        const id = conversationIdOf(url);
        if (id) requested.add(id);
        else noteUnrecognised(url);
    },

    onSkipped(url, reason) { captureLog.note(`${describeRequest(url, conversationIdOf(url))}: ${reason}`); },

    onJson(url, json) {
        const id = conversationIdOf(url);
        if (!isConversation(json)) {
            captureLog.note(`unknown payload shape, top-level keys: ${json && typeof json === "object" ? Object.keys(json).slice(0, 40) : typeof json}`);
            return;
        }

        /* Not required to match the address bar: during in-app navigation the
           response can arrive before the address changes. */
        const held = captures.get(id);

        /* On its own, the oldest page looks complete (nothing before it) while
           missing everything after it. Exporting fetches the rest anyway. */
        if (!held && isMessagesPage(url)) return;

        const merged = mergeConversation(held?.json, json, beforeCursorOf(url));
        const status = completeness(merged);
        if (held && isSameCapture(held, merged, status)) return;      // ChatGPT refetches on its own

        captureLog.note(`captured ${status.count} messages, ${status.complete ? "complete" : "partial"}`);
        keepCapture(id, merged, status);
        if (id === currentConversationId() && (!held || (status.complete && !held.complete))) {
            status.complete
                ? toast("Conversation captured", "success")
                : toast(`Captured the latest ${status.count} messages — the rest is fetched when you export`);
        }
    },
};

function isSameCapture(held, json, status) {
    return held.complete === status.complete && held.count === status.count
        && held.json.current_node === json.current_node && held.json.update_time === json.update_time;
}

/* A renamed endpoint is how capture has broken before. Remember the shape of any
   request that names this conversation but is not one we read. */
function noteUnrecognised(url) {
    const id = currentConversationId();
    const parsed = toUrl(url);
    if (!id || !(parsed.pathname.includes(id) || parsed.searchParams.get("conversation_id") === id)) return;
    const shape = describeRequest(url, id);
    if (unrecognised.has(shape)) return;
    unrecognised.add(shape);
    captureLog.note(`request for this conversation that capture does not read: ${shape}`);
}

/* Why is nothing captured? The browser's own request log settles whether the
   page asked at all, whatever happened to our hooks. */
export function captureReport() {
    const seenByBrowser = performance.getEntriesByType("resource").filter(entry => conversationIdOf(entry.name)).length;
    const problem = currentCapture() || !currentConversationId() ? null
        : requested.size ? "requests were seen but no usable payload came back — see notes"
        : seenByBrowser ? "the page requested the conversation but the network hooks were bypassed"
        : "the page never requested the conversation (worker or cache?)";
    return {
        problem,
        captured: captures.size,
        current: currentCapture() && { complete: currentCapture().complete, messages: currentCapture().count },
        requestsSeenByHooks: requested.size,
        requestsSeenByBrowser: seenByBrowser,
        unrecognisedRequests: [...unrecognised],
        notes: [...captureLog.notes],
    };
}
