/* Fetching a whole conversation, the way ChatGPT's own client does:

     GET /backend-api/conversations/<id>?num_turns=N             newest page
     GET /backend-api/conversations/<id>?num_turns=N&before=C    the page before it,
         C = page_info.start_cursor of the page already held
     until page_info.has_previous_page is false

   Pages arrive newest first and do not overlap. */

import { w } from "../../core/env.js";
import { plainFetch } from "../../core/network.js";
import { conversationIdOf } from "../../chatgpt/endpoints.js";
import { completeness, isMappingTree } from "../../chatgpt/conversation.js";

const TURNS_PER_PAGE = 100;     // what ChatGPT's own full-history reader asks for
const MAX_PAGES = 200;          // a guard against looping, not a real limit

/* Headers ChatGPT sent on its own requests (bearer token, device and workspace
   ids), replayed on ours. They stay in this variable: never logged, never stored,
   never sent anywhere but chatgpt.com. */
let borrowed = null;            // { headers, fromConversation }
const NOT_REPLAYED = /^(?:content-type|content-length|x-openai-target-(?:path|route))$/i;

export function rememberApiHeaders(url, input, init) {
    const method = init?.method ?? (typeof input === "object" ? input?.method : null) ?? "GET";
    const source = init?.headers ?? (typeof input?.url === "string" ? input.headers : null);
    if (!source || String(method).toUpperCase() !== "GET") return;

    const fromConversation = conversationIdOf(url) !== null;
    if (borrowed?.fromConversation && !fromConversation) return;     // already have the best template

    const headers = {};
    new w.Headers(source).forEach((value, key) => { if (!NOT_REPLAYED.test(key)) headers[key] = value; });
    if (headers.authorization) borrowed = { headers, fromConversation };
}

export function borrowedHeaderNames() {
    return borrowed ? Object.keys(borrowed.headers) : [];
}

/* For when no request has shown us its headers yet, or their token has expired. */
async function sessionHeaders() {
    const response = await plainFetch("/api/auth/session", { credentials: "same-origin", cache: "no-store" });
    if (!response.ok) throw new Error(`session lookup failed (HTTP ${response.status})`);
    const session = await response.json();
    if (!session?.accessToken) throw new Error("not signed in");

    const headers = { authorization: `Bearer ${session.accessToken}` };
    const device = document.cookie.match(/(?:^|;\s*)oai-did=([^;]*)/)?.[1];
    if (device) headers["oai-device-id"] = decodeURIComponent(device);
    if (document.documentElement.lang) headers["oai-language"] = document.documentElement.lang;
    if (session.account?.id && session.account.structure && session.account.structure !== "personal") {
        headers["chatgpt-account-id"] = session.account.id;
    }
    return headers;
}

function requestPage(id, before, headers) {
    const path = `/backend-api/conversations/${id}`;
    const url = new URL(path, location.origin);
    url.searchParams.set("include_has_versions", "true");
    url.searchParams.set("num_turns", String(TURNS_PER_PAGE));
    if (before) url.searchParams.set("before", before);
    return plainFetch(url.href, {
        credentials: "same-origin",
        cache: "no-store",
        headers: {
            accept: "application/json", ...headers,
            "x-openai-target-path": path,
            "x-openai-target-route": "/backend-api/conversations/{conversation_id}",
        },
    });
}

export async function fetchConversation(id, onPage = () => {}) {
    let headers = borrowed?.headers;
    let fresh = !headers;
    if (fresh) headers = await sessionHeaders();

    const pages = [];
    const cursors = new Set();
    let before = null;

    do {
        if (pages.length === MAX_PAGES) throw new Error(`gave up after ${MAX_PAGES} pages`);
        let response = await requestPage(id, before, headers);
        if ((response.status === 401 || response.status === 403) && !fresh) {
            headers = await sessionHeaders();
            fresh = true;
            response = await requestPage(id, before, headers);
        }
        if (!response.ok) throw new Error(`ChatGPT answered HTTP ${response.status}`);
        const page = await response.json();

        if (!pages.length && isMappingTree(page) && !Array.isArray(page.messages)) {
            if (!completeness(page).complete) throw new Error("the server sent an incomplete tree");
            return page;
        }
        if (!Array.isArray(page?.messages) || !page.page_info) {
            throw new Error(`unexpected page shape, keys: ${Object.keys(page ?? {}).slice(0, 12)}`);
        }
        if (page.conversation_id && page.conversation_id !== id) throw new Error("the server answered for a different conversation");
        pages.push(page);
        onPage(pages.length);

        before = page.page_info.has_previous_page === true ? page.page_info.start_cursor : null;
        if (page.page_info.has_previous_page === true && (!before || cursors.has(before))) {
            throw new Error("paging cursor missing or repeated");
        }
        cursors.add(before);
    } while (before);

    return joinPages(pages);
}

function joinPages(newestFirst) {
    const byId = new Map();
    for (const { messages } of [...newestFirst].reverse()) {
        for (const message of messages) {
            const key = message?.id ?? Symbol();
            if (message && !byId.has(key)) byId.set(key, message);
        }
    }
    const newest = newestFirst[0];
    return {
        ...newest,
        messages: [...byId.values()],
        page_info: { ...newest.page_info, has_previous_page: false, start_cursor: newestFirst.at(-1).page_info.start_cursor ?? null },
    };
}
