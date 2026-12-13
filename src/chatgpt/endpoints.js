/* ChatGPT's addresses. If capture goes quiet after a ChatGPT update, start here.

     page        /c/<id>
     newest page /backend-api/conversations/<id>?num_turns=10           (first load)
     older pages /backend-api/conversations/<id>/messages?before=<cursor>  (scrolling up)
     legacy      /backend-api/conversation/<id>                         (whole tree) */

export function toUrl(raw) {
    try { return new URL(String(raw), location.origin); } catch { return null; }
}

export function currentConversationId() {
    return location.pathname.match(/\/c\/([0-9a-f-]{36})(?:\/|$)/i)?.[1] ?? null;
}

export function conversationIdOf(raw) {
    return toUrl(raw)?.pathname
        .match(/^\/backend-api\/conversations?\/([0-9a-f-]{36})(?:\/messages)?\/?$/i)?.[1] ?? null;
}

/* The scroll-back resource: messages only, no title and no current_node. */
export function isMessagesPage(raw) {
    return /\/messages\/?$/i.test(toUrl(raw)?.pathname ?? "");
}

/* Older pages are requested with ?before=<cursor>. Null for the newest page. */
export function beforeCursorOf(raw) {
    return toUrl(raw)?.searchParams.get("before") ?? null;
}

export function isBackendApi(raw) {
    const url = toUrl(raw);
    return !!url && url.origin === location.origin && url.pathname.startsWith("/backend-api/");
}

/* A path with ids blanked out, safe to print. */
export function describeRequest(raw, id) {
    const url = toUrl(raw);
    if (!url) return "";
    const query = [...url.searchParams.keys()].join("&");
    return url.pathname.split(id).join("{id}") + (query ? ` ?${query}` : "");
}
