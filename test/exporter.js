/* Capture, paging and export, run against the built script in a fake page.
   Started by test/run.js. */
import { readFileSync } from "node:fs";
import { resolveObjectURL } from "node:buffer";
import vm from "node:vm";

const SRC = readFileSync(new URL("../ChatGPT Conversation Exporter.user.js", import.meta.url), "utf8");
const ID = "11111111-2222-3333-4444-555555555555";
const ORIGIN = "https://chatgpt.com";

let pass = 0, fail = 0;
function ok(cond, name, extra) {
    if (cond) { pass++; console.log("  ok   " + name); }
    else { fail++; console.log("  FAIL " + name + (extra !== undefined ? "  -> " + JSON.stringify(extra) : "")); }
}

/* ---- a fake conversation: 60 turns = 120 messages, oldest first ---- */
function makeMessages(turns) {
    const out = [];
    for (let t = 1; t <= turns; t++) {
        out.push({ id: `u${t}`, author: { role: "user" }, content: { content_type: "text", parts: [`question ${t}`] }, create_time: 1000 + t });
        out.push({ id: `a${t}`, author: { role: "assistant" }, channel: "final", end_turn: true,
                   metadata: { resolved_model_slug: "gpt-x" }, content: { content_type: "text", parts: [`answer ${t}`] }, create_time: 1000 + t });
    }
    return out;
}

/* Server model following the contract read from ChatGPT's bundle:
   newest page first; before=<start_cursor> gives the page before it;
   older pages have has_next_page:true; start_cursor = first message id. */
function serverPage(all, numTurns, before) {
    let end = all.length;
    if (before) { end = all.findIndex(m => m.id === before); if (end < 0) return null; }
    const start = Math.max(0, end - numTurns * 2);
    const msgs = all.slice(start, end);
    return {
        conversation_id: ID, title: "Test conversation", current_node: all[all.length - 1].id,
        create_time: 1, update_time: 2, default_model_slug: "gpt-x",
        messages: msgs,
        page_info: { start_cursor: msgs[0]?.id ?? null, end_cursor: msgs[msgs.length - 1]?.id ?? null,
                     has_previous_page: start > 0, has_next_page: !!before },
    };
}

function jsonResponse(obj, status = 200) {
    return new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json" } });
}

function makeEnv(opts = {}) {
    const env = { serverDown: !!opts.serverDown };
    const all = makeMessages(opts.turns ?? 60);
    const net = [];             // every request the "browser" saw
    const downloads = [];
    const appended = [];
    let clipboard = null;
    const menu = {};
    const store = {};

    const server = async (input, init) => {
        const url = new URL(typeof input === "string" ? input : (input.url || input.href), ORIGIN);
        const headers = new Headers((init && init.headers) || (input && input.headers) || {});
        net.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), auth: headers.get("authorization"),
                   target: headers.get("x-openai-target-path"), });
        if (url.pathname === "/api/auth/session") {
            return jsonResponse({ accessToken: "FRESH", account: { id: "acct", structure: "personal" } });
        }
        if (env.serverDown && url.searchParams.get("num_turns") === "100") {
            return jsonResponse({ detail: "boom" }, 500);
        }
        if (opts.rejectToken && headers.get("authorization") === `Bearer ${opts.rejectToken}`) {
            return jsonResponse({ detail: "expired" }, 401);
        }
        if (env.next) { const body = env.next; env.next = null; return jsonResponse(body); }
        const isMsgs = url.pathname === `/backend-api/conversations/${ID}/messages`;
        if (url.pathname === `/backend-api/conversations/${ID}` || isMsgs || url.pathname === `/backend-api/conversations/${ID}/history`) {
            const p = serverPage(all, Number(url.searchParams.get("num_turns") || 10), url.searchParams.get("before"));
            if (p && opts.ambiguousOlder) p.page_info.has_next_page = false;
            if (!p) return jsonResponse({ detail: "bad cursor" }, 400);
            // live shape of the sub-resource: no title, no current_node, no conversation_id
            return jsonResponse(isMsgs ? { blocked_urls: [], messages: p.messages, page_info: p.page_info, safe_urls: [] } : p);
        }
        return jsonResponse({});
    };

    /* Just enough DOM for the panel to be built; its looks are checked in a browser. */
    function el(tag) {
        return {
            tagName: String(tag).toUpperCase(), nodeType: 1, style: {}, attributes: {}, children: [], isConnected: true,
            classList: { contains: () => false, add() {}, remove() {} },
            setAttribute(name, value) { this.attributes[name] = value; }, getAttribute(name) { return this.attributes[name] ?? null; },
            append(...nodes) { for (const node of nodes) { this.children.push(node); appended.push(node); } },
            appendChild(node) { this.append(node); return node; },
            replaceChildren(...nodes) { this.children = nodes; },
            attachShadow() { return el("shadow"); },
            remove() {}, addEventListener() {}, matches() { return false; }, closest() { return null; },
            select() {}, focus() {},
            click() { if (this.download) downloads.push({ name: this.download, href: this.href }); },
        };
    }
    const body = el("body");
    const document = {
        readyState: "complete", body, documentElement: Object.assign(el("html"), { lang: "en-US" }),
        cookie: "oai-did=device-123; other=x", activeElement: null,
        createElement: el, createElementNS: (ns, tag) => el(tag), querySelector: () => null, getElementById: () => null,
        addEventListener() {}, execCommand: () => false, createRange: () => ({ selectNodeContents() {}, collapse() {} }),
    };

    const sandbox = {
        console: { log() {}, warn() {}, error() {}, info() {} },   // keep the run quiet
        setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
        performance: { getEntriesByType: () => [] },
        URL, URLSearchParams, Headers, Request, Response, Blob,
        document,
        location: new URL(`${ORIGIN}/c/${ID}`),
        history: { pushState() {}, replaceState() {} },
        navigator: { clipboard: { writeText: async t => { clipboard = t; } } },
        localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } },
        requestAnimationFrame: cb => setTimeout(cb, 0),
        addEventListener() {}, confirm: () => true, prompt: () => null,
        XMLHttpRequest: class { open() {} send() {} addEventListener() {} },
        GM_registerMenuCommand: (label, fn) => { menu[label.replace(/^[☑☐●○]\s*/, "")] = fn; return label; },
        GM_unregisterMenuCommand() {},
        GM_getValue: () => null, GM_setValue() {},
        fetch: server,
    };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(SRC, sandbox, { filename: "exporter.user.js" });

    const toasts = () => appended.filter(e => /^toast /.test(e.attributes?.class ?? "")).map(e => e.children.join(""));
    const lastDownload = async () => {
        const d = downloads[downloads.length - 1];
        return d ? { name: d.name, text: await resolveObjectURL(d.href).text() } : null;
    };
    return { env, w: sandbox, api: sandbox.__cce__.export, all, net, menu, toasts, lastDownload, get clipboard() { return clipboard; } };
}

const tick = (ms = 20) => new Promise(r => setTimeout(r, ms));
const PAGE0 = `/backend-api/conversations/${ID}?include_has_versions=true&num_turns=10`;
const AUTH = { headers: { Authorization: "Bearer PAGE", "OAI-Device-Id": "device-123", "X-OpenAI-Target-Path": `/backend-api/conversations/${ID}` } };

function mdOrder(md) {
    return [...md.matchAll(/^(question|answer) (\d+)$/gm)].map(m => (m[1] === "question" ? "u" : "a") + m[2]);
}
const expectedOrder = n => makeMessages(n).map(m => m.id);

(async () => {
    console.log("\n[1] the reported bug: scroll-back requests the hook does not read; export must still be complete");
    {
        const e = makeEnv();
        await e.w.fetch(PAGE0, AUTH); await tick();
        let cap = e.api.current;
        ok(cap && cap.complete === false && cap.count === 20, "initial page captured as partial (20 msgs)", cap && { c: cap.complete, d: cap.count });
        // a future endpoint the filter does not know about
        await e.w.fetch(`/backend-api/conversations/${ID}/history?before=u51&num_turns=10`, AUTH); await tick();
        cap = e.api.current;
        ok(cap.count === 20, "unrecognised scroll-back is not merged (still 20)");
        ok(e.w.__cce__.report().export.unrecognisedRequests.some(s => s.startsWith("/backend-api/conversations/{id}/history")),
            "the unrecognised path is reported (shape only)", e.w.__cce__.report().export.unrecognisedRequests);

        const before = e.net.length;
        await e.menu["Export Markdown"](); await tick();
        const dl = await e.lastDownload();
        const order = dl ? mdOrder(dl.text) : [];
        ok(dl && dl.name === "Test conversation.md", "markdown downloaded", dl && dl.name);
        ok(JSON.stringify(order) === JSON.stringify(expectedOrder(60)), "export has all 120 messages in order", { n: order.length, head: order.slice(0, 4), tail: order.slice(-2) });
        ok(/\*\*Messages:\*\* 60 user · 60 assistant/.test(dl.text), "header counts 60 user · 60 assistant");
        const own = e.net.slice(before);
        ok(own.length === 1 && own[0].query.num_turns === "100" && !own[0].query.before,
            "60 turns fit one 100-turn page: exactly one backfill request", own.map(r => r.query));
        ok(own.every(r => r.auth === "Bearer PAGE" && r.target === `/backend-api/conversations/${ID}`),
            "backfill reuses the page's own auth header and sets the target path");
        cap = e.api.current;
        ok(cap.complete === true && cap.count === 120, "capture is now complete (button turns green)", { c: cap.complete, d: cap.count });

        const n = e.net.length;
        await e.menu["Export Clean JSON"](); await tick();
        const cj = JSON.parse((await e.lastDownload()).text);
        ok(e.net.length === n + 1, "a second export asks the server again: something may have been said since");
        ok(cj.messages.length === 120 && cj.messages[0].content === "question 1" && cj.messages[119].content === "answer 60",
            "Clean JSON has all 120, oldest first");
    }

    console.log("\n[1b] the live scroll-back endpoint (/messages?before=) is now read passively");
    {
        const e = makeEnv();
        await e.w.fetch(PAGE0, AUTH); await tick();
        let cursor = "u51";
        for (let i = 0; i < 6; i++) {           // scroll to the top: 5 pages of 10 turns
            await e.w.fetch(`/backend-api/conversations/${ID}/messages?before=${cursor}&num_turns=10&include_has_versions=true`, AUTH);
            await tick();
            const cap = e.api.current;
            cursor = e.api.linearize(cap.json)[0].id;
            if (cap.complete) break;
        }
        const cap = e.api.current;
        ok(cap.complete === true && cap.count === 120, "scrolling to the top completes the capture", { c: cap.complete, d: cap.count });
        ok(cap.json.title === "Test conversation" && cap.json.current_node === "a60", "title and current_node survive the title-less pages");
        const ids = e.api.linearize(cap.json).map(m => m.id);
        ok(JSON.stringify(ids) === JSON.stringify(expectedOrder(60)), "merged order is oldest -> newest");
        const n = e.net.length;
        await e.menu["Export Markdown"](); await tick();
        ok(e.net.length === n + 1, "the export checks with the server once");
        ok(mdOrder((await e.lastDownload()).text).length === 120, "markdown has all 120");
    }

    console.log("\n[1c] a /messages page with no capture to extend is not mistaken for the whole conversation");
    {
        const e = makeEnv();
        await e.w.fetch(`/backend-api/conversations/${ID}/messages?before=u11&num_turns=10`, AUTH); await tick();
        ok(e.api.current === null, "not stored on its own (it would read as complete)");
    }

    console.log("\n[2] multi-page backfill (250 turns -> 3 pages of 100)");
    {
        const e = makeEnv({ turns: 250 });
        await e.w.fetch(PAGE0, AUTH); await tick();
        const before = e.net.length;
        await e.menu["Export Markdown"](); await tick();
        const own = e.net.slice(before);
        ok(own.length === 3 && !own[0].query.before && own[1].query.before === "u151" && own[2].query.before === "u51",
            "pages requested newest-first with before=<start_cursor>", own.map(r => r.query.before || "-"));
        const order = mdOrder((await e.lastDownload()).text);
        ok(JSON.stringify(order) === JSON.stringify(expectedOrder(250)), "all 500 messages, in order", { n: order.length });
    }

    console.log("\n[3] fetch(new URL(...)) used to be invisible to the hook");
    {
        const e = makeEnv();
        await e.w.fetch(new URL(PAGE0, ORIGIN), AUTH); await tick();
        const cap = e.api.current;
        ok(cap && cap.count === 20, "URL-object request captured", cap && cap.count);
        await e.w.fetch(new Request(`${ORIGIN}/backend-api/conversations/${ID}?num_turns=10&before=u51`, AUTH)); await tick();
        ok(e.api.current.count === 40, "Request-object older page merged", e.api.current.count);
    }

    console.log("\n[4] passive capture via the real endpoint still works, and ?before= decides the side");
    {
        const e = makeEnv({ ambiguousOlder: true });   // older pages: no overlap, has_next_page false
        await e.w.fetch(PAGE0, AUTH); await tick();
        await e.w.fetch(`/backend-api/conversations/${ID}?num_turns=10&before=u51`, AUTH); await tick();
        const ids = e.api.linearize(e.api.current.json).map(m => m.id);
        ok(ids[0] === "u41" && ids[ids.length - 1] === "a60" && ids.length === 40, "older page prepended, not appended", ids.slice(0, 2).concat(ids.slice(-2)));
    }

    console.log("\n[5] borrowed token rejected -> one fresh session token, then success");
    {
        const e = makeEnv({ rejectToken: "PAGE" });
        // the page's own request succeeded earlier with the same token, which has since expired:
        // simulate by capturing headers from a request that the server now rejects
        await e.w.fetch(PAGE0, AUTH); await tick();
        const before = e.net.length;
        await e.menu["Export Markdown"](); await tick();
        const reqs = e.net.slice(before);
        ok(reqs.some(r => r.path === "/api/auth/session"), "session endpoint consulted after 401", reqs.map(r => r.path));
        ok(reqs.filter(r => r.path.startsWith("/backend-api")).pop().auth === "Bearer FRESH", "retried with the fresh token");
        const dl = await e.lastDownload();
        ok(dl && mdOrder(dl.text).length === 120, "export complete after the refresh", dl && mdOrder(dl.text).length);
    }

    console.log("\n[6] no capture at all (grey button) -> export fetches it anyway");
    {
        const e = makeEnv();
        await e.menu["Export Markdown"](); await tick();
        const dl = await e.lastDownload();
        ok(dl && mdOrder(dl.text).length === 120, "full export with nothing captured beforehand", dl && mdOrder(dl.text).length);
        ok(e.net[0].path === "/api/auth/session", "used the session token since no page headers were seen");
    }

    console.log("\n[7] server failure -> partial export, with a visible warning (never silently short)");
    {
        const e = makeEnv({ serverDown: true });
        await e.w.fetch(PAGE0, AUTH); await tick();
        await e.menu["Export Markdown"](); await tick();
        const dl = await e.lastDownload();
        ok(dl && mdOrder(dl.text).length === 20, "falls back to the 20 captured messages", dl && mdOrder(dl.text).length);
        ok(e.toasts().some(t => /Couldn't fetch the older messages \(ChatGPT answered HTTP 500\)\. Exporting only the 20/.test(t)),
            "error toast says the export is partial", e.toasts());
    }

    console.log("\n[8] copy goes through the same path");
    {
        const e = makeEnv();
        await e.w.fetch(PAGE0, AUTH); await tick();
        // menu has no copy entry; drive it through the exposed API instead
        await e.api.fetchFull();
        const md = e.api.toMarkdown(e.api.current.json);
        ok(mdOrder(md).length === 120, "fetchFull() completes the capture for copy/markdown");
    }

    console.log("\n[9] a complete capture goes stale when the conversation moves on");
    {
        const e = makeEnv({ turns: 5 });
        await e.w.fetch(PAGE0, AUTH); await tick();
        ok(e.api.current.complete === true && e.api.current.count === 10, "short conversation captured in full");
        e.all.push(...makeMessages(6).slice(10));            // another turn; ChatGPT streams it, no refetch
        await e.menu["Export Markdown"](); await tick();
        ok(mdOrder((await e.lastDownload()).text).length === 12, "the next export includes the new turn", mdOrder((await e.lastDownload()).text));

        e.env.serverDown = true;
        await e.menu["Export Markdown"](); await tick();
        ok(mdOrder((await e.lastDownload()).text).length === 12
            && e.toasts().some(t => /Couldn't check for newer messages/.test(t)), "server unreachable: the capture is exported, with a warning", e.toasts());
    }

    console.log("\n[10] merging never mixes branches or hides a gap");
    {
        const page = (messages, info) => ({ conversation_id: ID, title: "T", current_node: messages.at(-1).id, messages,
            page_info: { has_previous_page: false, has_next_page: false, start_cursor: messages[0].id, end_cursor: messages.at(-1).id, ...info } });
        const deliver = async (e, body, query = "") => {
            e.env.next = body;
            await e.w.fetch(`/backend-api/conversations/${ID}?num_turns=10${query}`, AUTH); await tick();
            return e.api.current && e.api.linearize(e.api.current.json).map(m => m.id).join(" ");
        };
        const m = makeMessages(8);

        let e = makeEnv();
        await deliver(e, page(m.slice(0, 6)));
        const edited = { ...m[4], id: "u3-edited" };
        ok(await deliver(e, page([...m.slice(2, 4), edited], { has_previous_page: true })) === "u1 a1 u2 a2 u3-edited",
            "an edited message replaces the branch it was on", e.api.current.json.messages.map(x => x.id));
        ok(e.api.current.complete === true, "and the capture still knows it reaches the start");

        e = makeEnv();
        await deliver(e, page(m.slice(0, 4)));
        ok(await deliver(e, page(m.slice(10), { has_previous_page: true })) === "u6 a6 u7 a7 u8 a8" && e.api.current.complete === false,
            "a newest page that does not reach what is held makes the capture partial again");
        ok(await deliver(e, page(m.slice(0, 2), { has_next_page: true }), "&before=u2") === "u6 a6 u7 a7 u8 a8",
            "an older page that does not connect is left out");
        ok(await deliver(e, page(m.slice(8, 10), { has_next_page: true, has_previous_page: true }), "&before=u6") === "u5 a5 u6 a6 u7 a7 u8 a8",
            "one that connects is put in front");
    }

    console.log("\n[11] the payload changes shape while the page is open");
    {
        const e = makeEnv({ turns: 3 });
        await e.w.fetch(PAGE0, AUTH); await tick();
        const messages = makeMessages(4);
        const mapping = Object.fromEntries(messages.map((message, i) => [message.id, { id: message.id, message, parent: messages[i - 1]?.id ?? null }]));
        e.env.next = { conversation_id: ID, title: "T", current_node: "a4", mapping };
        await e.w.fetch(PAGE0, AUTH); await tick();
        ok(e.api.linearize(e.api.current.json).length === 8 && e.api.current.count === 8, "a tree arriving after a list replaces it", e.api.current.count);
        await e.w.fetch(PAGE0, AUTH); await tick();
        ok(e.api.linearize(e.api.current.json).length === 6, "and the other way round");
    }

    console.log("\n[12] citations");
    {
        const e = makeEnv();
        const cited = (id, url, text, refs) => ({ id, author: { role: "assistant" }, channel: "final", end_turn: true,
            content: { content_type: "text", parts: [text] },
            metadata: { content_references: refs ?? [{ matched_text: "@@", items: [{ url, title: "t", attribution: "$& Co" }] }] } });
        const md = e.api.toMarkdown({ title: "T", current_node: "c", messages: [
            cited("a", "https://one.example", "first @@"), cited("b", "https://two.example", "second @@"), cited("c", "https://one.example", "again @@"),
            cited("d", "", "keep the spaces", [{ type: "sources_footnote", matched_text: " " }])] });
        ok(/first {2}\(\[\$& Co\]\[1\]\)/.test(md) && /second {2}\(\[\$& Co\]\[2\]\)/.test(md) && /again {2}\(\[\$& Co\]\[1\]\)/.test(md),
            "one numbering for the whole document", md.match(/.*Co.*/g));
        ok(md.match(/^\[\d\]: /gm).length === 2, "each source is defined once");
        ok(md.includes("keep the spaces"), "a footnote marker that is only a space does not eat the text");
    }

    console.log(`\n${pass} passed, ${fail} failed`);
    process.exit(fail ? 1 : 0);
})().catch(err => { console.error(err); process.exit(2); });
