/* Watches the page's own fetch/XHR traffic without getting in its way.

   An observer is { onRequest(url, input, init), wantsJson(url), onJson(url, json),
   onSkipped(url, reason) }. A response body is only parsed when some observer
   wants that URL; everything else passes through untouched. */

import { w } from "./env.js";
import { reasonOf } from "./log.js";

const observers = [];
const ourFetches = new WeakSet();       // wrappers we made
const handled = new WeakSet();          // responses already parsed
const xhrUrls = new WeakMap();
let ourXhrOpen = null;
let originalFetch = null;

/* fetch as it was before any wrapper, so our own requests are not observed. */
export function plainFetch(url, init) {
    return originalFetch.call(w, url, init);
}

export function observeNetwork(observer) {
    observers.push(observer);
    if (observers.length > 1) return;
    originalFetch = w.fetch;
    hookFetch();
    hookXhr();
}

/* Installed is not the same as still in place: a page script may have replaced
   the hook since. */
export function networkHooksLive() {
    return { fetch: ourFetches.has(w.fetch), xhr: !!ourXhrOpen && w.XMLHttpRequest?.prototype?.open === ourXhrOpen };
}

/* fetch() takes a string, a Request (.url) or a URL (.href). Checked by shape,
   because instanceof fails across realms. */
export function requestUrl(input) {
    if (typeof input === "string") return input;
    try { return String(input?.url ?? input?.href ?? input ?? ""); } catch { return ""; }
}

function tell(event, ...args) {
    for (const observer of observers) {
        try { observer[event]?.(...args); } catch { /* never disrupt the page */ }
    }
}

function isWanted(url) {
    return observers.some(observer => { try { return observer.wantsJson(url); } catch { return false; } });
}

function hookFetch() {
    let current = wrapFetch(w.fetch);
    try {
        /* An accessor, because instrumentation SDKs assign their own fetch long
           after document-start. A plain property would let them evict us; this
           way theirs is wrapped instead. */
        Object.defineProperty(w, "fetch", {
            configurable: true,
            enumerable: true,
            get: () => current,
            set(next) { current = wrapFetch(next); },
        });
    } catch { w.fetch = current; }
}

function wrapFetch(original) {
    if (typeof original !== "function" || ourFetches.has(original)) return original;
    const wrapped = function (...args) {
        const response = original.apply(this, args);
        try { watchFetch(args[0], args[1], response); } catch { /* ditto */ }
        return response;
    };
    ourFetches.add(wrapped);
    return wrapped;
}

function watchFetch(input, init, pending) {
    const url = requestUrl(input);
    tell("onRequest", url, input, init);
    if (!isWanted(url) || typeof pending?.then !== "function") return;

    pending.then(response => {
        /* Two of our wrappers can sit in one chain once a page script has
           wrapped ours; parse a large conversation once, not twice. */
        if (!response || handled.has(response)) return;
        handled.add(response);

        const type = (response.headers.get("content-type") ?? "").split(";")[0];
        if (!response.ok || !type.includes("application/json")) {
            tell("onSkipped", url, `HTTP ${response.status}, ${type || "no content type"}`);
            return;
        }
        // clone() must happen now, before the page starts reading the body
        response.clone().json().then(
            json => tell("onJson", url, json),
            error => tell("onSkipped", url, `not JSON: ${reasonOf(error)}`));
    }).catch(() => {});
}

function hookXhr() {
    const proto = w.XMLHttpRequest?.prototype;
    if (!proto) return;
    const { open, send } = proto;

    ourXhrOpen = proto.open = function (method, url, ...rest) {
        xhrUrls.set(this, requestUrl(url));
        return open.call(this, method, url, ...rest);
    };
    proto.send = function (...args) {
        const url = xhrUrls.get(this) ?? "";
        tell("onRequest", url);
        if (isWanted(url)) this.addEventListener("load", () => readXhr(url, this));
        return send.apply(this, args);
    };
}

function readXhr(url, xhr) {
    try {
        if (xhr.status < 200 || xhr.status >= 300) return tell("onSkipped", url, `HTTP ${xhr.status}`);
        if (xhr.responseType === "json") return tell("onJson", url, xhr.response);
        if (xhr.responseType === "" || xhr.responseType === "text") tell("onJson", url, JSON.parse(xhr.responseText));
    } catch (error) { tell("onSkipped", url, `not JSON: ${reasonOf(error)}`); }
}
