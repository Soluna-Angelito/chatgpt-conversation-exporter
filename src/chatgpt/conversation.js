/* The shape of a conversation payload. Two are in the wild:

     current  { messages: [message, …], current_node, page_info }
     legacy   { mapping: { <id>: { parent, message } }, current_node }

   In the current shape the server has already flattened the active branch, and
   array order is authoritative: create_time is not monotonic, so nothing here
   may ever sort by it. */

export function isMessageList(json) {
    return Array.isArray(json?.messages) && json.messages.length > 0;
}

export function isMappingTree(json) {
    return !!json?.mapping && typeof json.mapping === "object" && Object.keys(json.mapping).length > 0;
}

export function isConversation(json) {
    return isMessageList(json) || isMappingTree(json);
}

/* From current_node up to the root, or as far as a partly loaded tree goes. */
function walkTree({ mapping, current_node }) {
    const chain = [];
    const seen = new Set();
    let id = current_node;
    while (id && mapping[id] && !seen.has(id)) {
        seen.add(id);
        chain.push(mapping[id]);
        id = mapping[id].parent;
    }
    return { chain: chain.reverse(), complete: chain.length > 0 && !id };
}

/* How much of the conversation this payload holds. */
export function completeness(json) {
    if (isMessageList(json)) {
        const info = json.page_info;
        return { complete: info?.has_previous_page === false && info.has_next_page !== true, count: json.messages.length };
    }
    const { chain, complete } = walkTree(json);
    return { complete, count: chain.length };
}

/* Adds a newly arrived payload to what is held. `before` is the cursor the
   payload was requested with, if it was an older page. The result always covers
   one unbroken stretch: whatever cannot be attached without a gap is left out. */
export function mergeConversation(held, incoming, before = null) {
    if (!held) return incoming;
    if (isMessageList(held) !== isMessageList(incoming)) return incoming;     // two shapes cannot be joined
    if (!isMessageList(incoming)) {
        return { ...held, ...incoming, mapping: { ...held.mapping, ...incoming.mapping } };
    }
    return before !== null || incoming.page_info?.has_next_page === true
        ? prependPage(held, incoming, before)
        : replaceTail(held, incoming);
}

function prependPage(held, page, before) {
    const heldIds = new Set(held.messages.map(m => m?.id));
    const older = page.messages.filter(m => m && !heldIds.has(m.id));
    const attached = before === held.page_info?.start_cursor || older.length < page.messages.length;
    if (!attached || !older.length) return held;
    return {
        ...page, ...held,               // an older page knows nothing newer than what is held
        messages: [...older, ...held.messages],
        page_info: startingLike(held.page_info, page.page_info),
    };
}

/* The newest page is the truth for the stretch it covers: after an edit, the
   messages held there may belong to a branch that is no longer active. */
function replaceTail(held, page) {
    const pageIds = new Set(page.messages.map(m => m?.id));
    const overlap = held.messages.findIndex(m => pageIds.has(m?.id));
    if (overlap <= 0) return { ...held, ...page };      // covers everything held, or leaves a gap
    return {
        ...held, ...page,
        messages: [...held.messages.slice(0, overlap), ...page.messages],
        page_info: startingLike(page.page_info, held.page_info),
    };
}

function startingLike(info, older) {
    return { ...info, start_cursor: older?.start_cursor, has_previous_page: older?.has_previous_page };
}

/* The messages of the active branch, oldest first, minus the ones ChatGPT hides. */
export function linearize(json) {
    if (!isConversation(json)) return [];
    const messages = isMessageList(json) ? json.messages : walkTree(json).chain.map(node => node.message);
    return messages.filter(m => m && !m.metadata?.is_visually_hidden_from_conversation);
}

export function summarize(json, messages = linearize(json)) {
    const byRole = role => messages.filter(m => m.author?.role === role);
    const replies = byRole("assistant");
    const last = replies.at(-1)?.metadata;
    const date = seconds => (seconds ? new Date(seconds * 1000) : null);
    return {
        title: json.title || "Untitled",
        id: json.conversation_id,
        model: last?.model_slug ?? last?.resolved_model_slug ?? json.default_model_slug ?? "unknown",
        created: date(json.create_time),
        updated: date(json.update_time),
        userCount: byRole("user").length,
        replyCount: replies.length,
    };
}

/* What a person would see of a message. Uploads and images arrive as
   multimodal_text with asset pointers between the text parts; only text stays. */
export function messageText({ content }) {
    const type = content?.content_type;
    if ((type === "text" || type === "multimodal_text") && Array.isArray(content.parts)) {
        return content.parts.filter(part => typeof part === "string").join("\n");
    }
    return type === "code" ? content.text ?? "" : "";
}

/* Remarks ChatGPT makes before its answer ("Let me look that up"). */
export function isPreamble(message) {
    return !!message.metadata?.is_thinking_preamble_message || message.channel === "commentary";
}

/* The answer itself, as opposed to preambles, tool calls and reasoning steps. */
export function isFinalAnswer(message) {
    return !isPreamble(message)
        && message.metadata?.reasoning_status !== "is_reasoning"
        && (message.channel === "final" || !!message.end_turn);
}
