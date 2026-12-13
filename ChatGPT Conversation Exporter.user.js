// export.js
// ==UserScript==
// @name         ChatGPT Conversation Exporter
// @namespace    chatgpt.conversation.exporter
// @version      2.6.1
// @description  Capture and export ChatGPT conversations in multiple formats (Raw JSON, Clean JSON, Markdown) with an in-page UI panel — plus a switch for ChatGPT's "long paste becomes a file attachment" behaviour.
// @match        https://chatgpt.com/*
// @match        https://chat.openai.com/*
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @run-at       document-start
// @noframes
// ==/UserScript==

(function () {
    "use strict";

    const w = typeof unsafeWindow !== "undefined" ? unsafeWindow : window;

    const BOOT = "__cce_boot_v261__";
    if (w[BOOT]) return;
    w[BOOT] = true;

    const SCRIPT_NAME = "ChatGPT Exporter";
    const VERSION = "2.6.1";

    /* =================================================================
       State — keyed by conversation ID so we survive SPA navigations
       ================================================================= */
    if (!w.__cce_captures__) w.__cce_captures__ = new Map();
    const captures = w.__cce_captures__;

    /* Thinking/reasoning toggle — persisted per browser */
    let includeThinking = false;
    try { includeThinking = localStorage.getItem("__cce_think__") === "1"; } catch {}
    function setIncludeThinking(v) {
        includeThinking = v;
        try { localStorage.setItem("__cce_think__", v ? "1" : "0"); } catch {}
    }

    /* Capture diagnostics. Off by default. Logs request paths and the
       *shape* of a JSON payload (top-level keys) — never message content. */
    let captureDebug = false;
    try { captureDebug = localStorage.getItem("__cce_capdbg__") === "1"; } catch {}
    function setCaptureDebug(v) {
        captureDebug = v;
        try { localStorage.setItem("__cce_capdbg__", v ? "1" : "0"); } catch {}
        refreshMenu();
        if (v) reportEnvironment();
    }
    function capLog(...a) { if (captureDebug) console.log(`[${SCRIPT_NAME}/capture]`, ...a); }

    /* Notes that print even with diagnostics off, for the first handful of
       conversation responses only. Shapes and status codes, never content. */
    let capNoteBudget = 5;
    function capNote(...a) {
        if (captureDebug) { capLog(...a); return; }
        if (capNoteBudget <= 0) return;
        capNoteBudget--;
        console.log(`[${SCRIPT_NAME}/capture]`, ...a,
            capNoteBudget ? "" : "(further notes silenced; enable Capture diagnostics for all of them)");
    }

    /* How many payloads actually reached store(), as opposed to how many
       requests the wrappers merely saw go by. */
    let storeCalls = 0;

    /* Which copies of this script are live on the page, and who owns the
       network hooks. A second, older installation is the usual reason
       capture goes quiet: it can claim the hooks before this one runs. */
    function reportEnvironment() {
        const instances = Object.keys(w).filter(k => /^__cce_boot_/.test(k));
        const report = {
            thisVersion: VERSION,
            exporterInstancesOnPage: instances,
            fetchHookOwner: w.__cce_fetch_hook__ || null,
            xhrHookOwner: w.__cce_xhr_hook__ || null,
            /* installed-and-still-live, which is the part that matters */
            fetchHookLive: fetchHookLive(),
            xhrHookLive: xhrHookLive(),
            conversationRequestsSeenByHooks: seenByHook.size,
            payloadsThatReachedStore: storeCalls,
            conversationRequestsSeenByBrowser: seenByTiming.size,
            /* empty here means this script cannot see the page's JS globals,
               i.e. it is running in an isolated world and patching fetch
               could never have affected the page */
            pageWorldGlobals: ["__NEXT_DATA__", "next", "__remixContext", "webpackChunk_N_E", "__oai_SSR_HTML"]
                .filter(k => { try { return k in w; } catch { return false; } }),
            pageConversationId: currentConvId(),
            captured: captures.size,
            /* names only — values (the bearer token among them) never print */
            apiHeadersSeen: apiHeaders ? Object.keys(apiHeaders) : null,
            apiHeadersFromConversationRequest: apiHeadersFromConversation,
            unrecognisedConversationRequests: [...unrecognised],
        };
        console.log(`[${SCRIPT_NAME}/capture] environment`, report);
        if (instances.length > 1) {
            console.warn(`[${SCRIPT_NAME}] More than one copy of the exporter is `
                + `installed (${instances.join(", ")}). Disable the older one in `
                + `Tampermonkey — two copies fight over the network hooks.`);
        }
        return report;
    }

    /* #################################################################
       ###                                                           ###
       ###   LONG-PASTE CONTROL                                      ###
       ###                                                           ###
       ###   ChatGPT's composer form installs a capture-phase paste  ###
       ###   handler. When one paste carries `text/plain` whose      ###
       ###   UTF-16 length is >= 10,000 it swallows the paste and    ###
       ###   turns it into a "Pasted text" attachment instead of     ###
       ###   inserting it into the editor.                           ###
       ###                                                           ###
       ###   The check is per paste event, not per editor content —  ###
       ###   two 6,000-unit pastes stay inline while one 12,000-unit ###
       ###   paste does not. That is the lever:                      ###
       ###                                                           ###
       ###     window (capture, us)                                  ###
       ###       → ChatGPT form (capture)                            ###
       ###           → ProseMirror                                   ###
       ###                                                           ###
       ###   Cancel the oversized paste at the window, then replay   ###
       ###   the exact same text as several sub-threshold synthetic  ###
       ###   paste events. No React internals, no minified helpers,  ###
       ###   no DOM surgery on ProseMirror. "Attach file" mode       ###
       ###   simply means we never intercept.                        ###
       ###                                                           ###
       ###   Clipboard text lives in a local variable for the length  ###
       ###   of one paste: never logged, stored, or transmitted.     ###
       ###                                                           ###
       ################################################################# */

    const PASTE_KEY = "__cce_paste__";
    const PASTE_MODES = ["native", "inline", "ask"];
    const STRATEGIES = ["auto", "paste", "insertText"];
    const PASTE_MODE_SHORT = { native: "Attach file", inline: "Keep inline", ask: "Ask me" };
    const PASTE_MODE_HINT = {
        native: "ChatGPT's own behaviour: a long paste becomes a “Pasted text” attachment.",
        inline: "Long pastes stay in the composer as ordinary text — no attachment.",
        ask: "You're asked once per long paste which of the two should happen.",
    };
    const PASTE_DEFAULTS = {
        mode: "inline",     // native | inline | ask
        threshold: 10000,   // ChatGPT's conversion boundary, in UTF-16 units
        chunkSize: 9000,    // replay chunk size; always forced below threshold
        maxInline: 0,       // 0 = no cap. Above this, hand back to ChatGPT.
        strategy: "auto",   // auto | paste | insertText — how chunks reach the editor
        toasts: true,
        debug: false,
    };

    const hasGM = typeof GM_getValue === "function" && typeof GM_setValue === "function";

    function pasteClampInt(v, min, max, fallback) {
        const n = Math.trunc(Number(v));
        if (!Number.isFinite(n)) return fallback;
        return Math.min(max, Math.max(min, n));
    }

    function pasteSanitize(raw) {
        const s = Object.assign({}, PASTE_DEFAULTS, raw && typeof raw === "object" ? raw : {});
        if (!PASTE_MODES.includes(s.mode)) s.mode = PASTE_DEFAULTS.mode;   // unknown → fail open
        if (!STRATEGIES.includes(s.strategy)) s.strategy = "auto";
        s.threshold = pasteClampInt(s.threshold, 200, 10_000_000, PASTE_DEFAULTS.threshold);
        s.chunkSize = pasteClampInt(s.chunkSize, 100, 10_000_000, PASTE_DEFAULTS.chunkSize);
        s.maxInline = pasteClampInt(s.maxInline, 0, 100_000_000, PASTE_DEFAULTS.maxInline);
        s.toasts = !!s.toasts;
        s.debug = !!s.debug;
        return s;
    }

    let pasteCfg = (function loadPasteCfg() {
        let raw = null;
        try { raw = hasGM ? GM_getValue(PASTE_KEY, null) : localStorage.getItem(PASTE_KEY); }
        catch { /* storage blocked — defaults are fine */ }
        if (typeof raw === "string") { try { raw = JSON.parse(raw); } catch { raw = null; } }
        return pasteSanitize(raw);
    })();

    function setPasteCfg(patch) {
        pasteCfg = pasteSanitize(Object.assign({}, pasteCfg, patch));
        const json = JSON.stringify(pasteCfg);
        try {
            if (hasGM) GM_setValue(PASTE_KEY, json);
            else localStorage.setItem(PASTE_KEY, json);
        } catch { /* non-fatal: the setting still applies for this page */ }
        refreshFab();
        refreshMenu();
        return pasteCfg;
    }

    /* Effective chunk size can never reach ChatGPT's boundary. */
    function pasteChunk() { return Math.max(64, Math.min(pasteCfg.chunkSize, pasteCfg.threshold - 1)); }
    function pasteDebug(...a) { if (pasteCfg.debug) console.log(`[${SCRIPT_NAME}/paste]`, ...a); }

    /* ---- composer detection ------------------------------------------
       Ordered most specific → most tolerant. The loose fallback keeps the
       script alive if OpenAI renames the composer, but can only ever match a
       ProseMirror contenteditable inside a <form>; native text controls are
       rejected before any selector is tried, which is what keeps the
       Edit-message <textarea> (a plain textarea with no conversion
       behaviour of its own) completely untouched. */
    const COMPOSER_SELECTORS = [
        '#prompt-textarea.ProseMirror[contenteditable="true"]',
        '#prompt-textarea[contenteditable="true"]',
        'form div.ProseMirror[contenteditable="true"]',
    ];

    function matchComposer(node) {
        if (!node || node.nodeType !== 1 || typeof node.matches !== "function") return null;
        for (const sel of COMPOSER_SELECTORS) {
            try { if (node.matches(sel)) return node; } catch { /* odd nodes */ }
        }
        return null;
    }

    function queryComposer() {
        for (const sel of COMPOSER_SELECTORS) {
            const el = document.querySelector(sel);
            if (el) return el;
        }
        return null;
    }

    function findComposer(ev) {
        let path = [];
        try { path = typeof ev.composedPath === "function" ? ev.composedPath() : []; } catch {}
        if (!path.length && ev.target) path = [ev.target];

        for (const node of path) {
            if (!node || node.nodeType !== 1) continue;
            const tag = node.tagName;
            if (tag === "TEXTAREA" || tag === "INPUT") return null;   // Edit-message field &c.
            if (tag === "BODY" || tag === "HTML") break;
            const hit = matchComposer(node);
            if (hit) return hit;
        }

        const act = document.activeElement;
        if (act && act.tagName !== "TEXTAREA" && act.tagName !== "INPUT") {
            const hit = matchComposer(act) || (typeof act.closest === "function"
                ? COMPOSER_SELECTORS.reduce((f, s) => f || act.closest(s), null) : null);
            if (hit) return hit;
        }
        return null;
    }

    /* ---- chunking -----------------------------------------------------
       Every chunk must stay under ChatGPT's threshold and must not split a
       UTF-16 surrogate pair; breaks prefer a newline or space for tidiness.
       Concatenating the chunks always reproduces the source exactly. */
    /* Where one chunk should end: under `max`, never inside a UTF-16
       surrogate pair, and preferring a newline or space nearby. Split out of
       splitText() so the replay can take chunks one at a time and change its
       mind about the size partway through. */
    function chunkEnd(text, start, max) {
        const len = text.length;
        let end = Math.min(start + max, len);

        if (end < len) {
            const lookback = Math.min(2048, Math.max(1, max >> 2));
            let cut = text.lastIndexOf("\n", end - 1);
            if (cut <= start || end - cut > lookback) cut = text.lastIndexOf(" ", end - 1);
            if (cut > start && end - cut <= lookback) end = cut + 1;

            const prev = text.charCodeAt(end - 1);
            const next = text.charCodeAt(end);
            if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--;
        }

        if (end <= start) end = Math.min(start + max, len);   // never loop forever
        return end;
    }

    function splitText(text, max) {
        const out = [];
        let start = 0;
        while (start < text.length) {
            const end = chunkEnd(text, start, max);
            out.push(text.slice(start, end));
            start = end;
        }
        return out;
    }

    /* ---- replay -------------------------------------------------------- */
    let replaying = false;
    const SYNTHETIC = "__cce_replay__";   // marks the events we dispatch ourselves

    function nextFrame() {
        return new Promise(resolve => {
            let done = false;
            const fin = () => { if (!done) { done = true; resolve(); } };
            try { w.requestAnimationFrame(fin); } catch { /* fall through to timer */ }
            setTimeout(fin, 60);   // background tabs never fire rAF
        });
    }

    function makePasteEvent(text) {
        const DT = w.DataTransfer || DataTransfer;
        const CE = w.ClipboardEvent || ClipboardEvent;
        const dt = new DT();
        dt.setData("text/plain", text);

        const ev = new CE("paste", { clipboardData: dt, bubbles: true, cancelable: true, composed: true });
        if (ev.clipboardData !== dt) {
            try { Object.defineProperty(ev, "clipboardData", { value: dt, configurable: true }); } catch {}
        }
        try { ev[SYNTHETIC] = true; } catch { /* the replaying flag still covers us */ }
        return ev;
    }

    /* Recovery only: put the caret back after the text already inserted.
       Moving the DOM selection inside a contenteditable is exactly what a
       click does, so ProseMirror picks it up normally. */
    function placeCaretAtEnd(el) {
        try {
            const sel = w.getSelection();
            if (!sel) return;
            const range = document.createRange();
            range.selectNodeContents(el);
            range.collapse(false);
            sel.removeAllRanges();
            sel.addRange(range);
        } catch { /* best effort */ }
    }

    /* ---- delivery strategies ------------------------------------------
       "paste" replays a synthetic ClipboardEvent — the supported editor path.
       "insertText" is the fallback for the day ChatGPT stops honouring
       synthetic pastes: it goes through the browser's own editing pipeline
       (beforeinput/input), which ProseMirror also handles, rather than
       touching ProseMirror's DOM directly. */
    const MIN_CHUNK = 500;

    function insertViaExecCommand(el, text) {
        try {
            if (document.activeElement !== el) {
                try { el.focus({ preventScroll: true }); } catch { el.focus(); }
            }
            return document.execCommand("insertText", false, text) === true;
        } catch { return false; }
    }

    function deliverChunk(el, text, strategy) {
        if (strategy === "insertText") return insertViaExecCommand(el, text);
        el.dispatchEvent(makePasteEvent(text));
        return true;   // dispatch reports nothing; landing is checked separately
    }

    /* How much of the composer's text the paste is about to replace. */
    function selectedLength(el) {
        try {
            const sel = w.getSelection();
            if (!sel || !sel.rangeCount || sel.isCollapsed) return 0;
            const range = sel.getRangeAt(0);
            return el.contains(range.commonAncestorContainer) ? range.toString().length : 0;
        } catch { return 0; }
    }

    const squash = s => s.replace(/\s+/g, "");

    /* Did the chunk arrive? With nothing selected that means "the text got
       longer". A paste over a selection replaces it, so the text can end up
       the same length or shorter and still have landed: measure against what
       would be left if the selection had merely been deleted. Comparing with
       the old length instead used to read a working replacement as a failure
       and deliver the beginning of the text a second time. */
    function chunkLanded(el, before, chunk) {
        const now = el.textContent;
        if (now !== before.text) return now.length > before.text.length - before.selected;
        // Replacing a selection with the very same text changes nothing but
        // the selection itself.
        return before.selected > 0 && selectedLength(el) === 0
            && squash(now).includes(squash(chunk));
    }

    /* Wait for a delivered chunk to show up in the composer.

       This used to be a single requestAnimationFrame, and that was the bug: a
       synthetic event dispatched from a microtask is not a discrete user
       gesture, so React is free to schedule the flush rather than run it
       inline. One frame later the text may genuinely not be there yet — and
       the old code called that a failure and aborted a paste that was about
       to succeed. Poll patiently instead. */
    function waitForLanding(el, before, chunk, timeoutMs) {
        return new Promise(resolve => {
            const t0 = Date.now();
            const poll = () => {
                try { if (chunkLanded(el, before, chunk)) return resolve(true); }
                catch { return resolve(false); }
                if (!el.isConnected) return resolve(false);
                if (Date.now() - t0 >= timeoutMs) return resolve(false);
                setTimeout(poll, 40);
            };
            poll();
        });
    }

    /* The composer that is on the page right now, focused and ready. */
    function liveComposer(editor) {
        if (editor && editor.isConnected) {
            if (document.activeElement !== editor) {
                try { editor.focus({ preventScroll: true }); } catch { editor.focus(); }
            }
            return editor;
        }
        const el = queryComposer();
        if (!el) return null;
        // Re-rendered mid-replay: focus() alone would drop the caret at the
        // start of the replacement node.
        try { el.focus({ preventScroll: true }); } catch { el.focus(); }
        placeCaretAtEnd(el);
        return el;
    }

    let lastFailure = null;

    /* Deliver the text to the composer in sub-threshold pieces.

       The first piece is a probe: if it does not land, the mechanism has
       changed under us, so walk a ladder — smaller chunks first (ChatGPT's
       limit may have moved down), then the insertText fallback (synthetic
       pastes may no longer be honoured). Whatever works is remembered, so a
       changed ChatGPT costs at most one awkward paste rather than every
       paste from then on. */
    async function replayInline(editor, text) {
        replaying = true;
        try {
            let el = liveComposer(editor);
            if (!el) throw new Error("the composer went away before the replay started");

            const startLen = el.textContent.length;
            const wantSize = pasteChunk();
            const wantStrategy = pasteCfg.strategy === "insertText" ? "insertText" : "paste";

            const ladder = [{ strategy: wantStrategy, size: wantSize }];
            if (wantStrategy === "paste") {
                if (wantSize > 3000) ladder.push({ strategy: "paste", size: 3000 });
                if (wantSize > MIN_CHUNK) ladder.push({ strategy: "paste", size: MIN_CHUNK });
                ladder.push({ strategy: "insertText", size: wantSize });
            }

            let landed = null;
            let pos = 0;
            for (let s = 0; s < ladder.length; s++) {
                el = liveComposer(el);
                if (!el) throw new Error("the composer went away during the replay");
                const step = ladder[s];
                const end = chunkEnd(text, 0, step.size);
                const chunk = text.slice(0, end);
                const before = { text: el.textContent, selected: selectedLength(el) };
                deliverChunk(el, chunk, step.strategy);
                // Generous on the first attempt: a slow flush must never be
                // mistaken for a broken one.
                if (await waitForLanding(el, before, chunk, s === 0 ? 1500 : 800)) {
                    landed = step;
                    pos = end;
                    break;
                }
                pasteDebug("probe failed - strategy=" + step.strategy + " size=" + step.size);
            }

            if (!landed) {
                throw new Error("the composer accepted neither a replayed paste nor insertText");
            }

            // Remember what worked.
            const patch = {};
            if (landed.strategy === "insertText" && pasteCfg.strategy !== "insertText") {
                patch.strategy = "insertText";
            }
            if (landed.strategy === "paste" && landed.size < wantSize) {
                patch.chunkSize = landed.size;
            }
            if (Object.keys(patch).length) {
                setPasteCfg(patch);
                pasteToast(patch.strategy
                    ? "ChatGPT stopped accepting replayed pastes — switched to the insert fallback."
                    : "ChatGPT's paste limit appears to have moved — chunk size lowered to "
                      + landed.size.toLocaleString() + ".",
                    "info");
            }

            let count = 1;
            while (pos < text.length) {
                el = liveComposer(el);
                if (!el) throw new Error("the composer went away during the replay");
                const end = chunkEnd(text, pos, landed.size);
                deliverChunk(el, text.slice(pos, end), landed.strategy);
                pos = end;
                count++;
                await nextFrame();
            }

            /* Informational only, and deliberately never fatal. ProseMirror
               turns newlines into block boundaries, so textContent can never be
               compared exactly against the source — and a bad comparison here
               is precisely what used to break working pastes. */
            pasteDebug("replay done - " + text.length + " units in " + count + " chunk(s) via "
                + landed.strategy + ", textContent +"
                + ((el ? el.textContent.length : startLen) - startLen));

            lastFailure = null;
            return { chunks: count, strategy: landed.strategy, size: landed.size };
        } catch (err) {
            lastFailure = { at: new Date().toISOString(), message: String((err && err.message) || err) };
            throw err;
        } finally {
            replaying = false;
        }
    }

    /* One-shot report for when something changes on ChatGPT's side. Prints to
       the console and contains no clipboard content. */
    function diagnose() {
        const el = queryComposer();
        let matched = null;
        if (el) {
            for (const sel of COMPOSER_SELECTORS) {
                try { if (el.matches(sel)) { matched = sel; break; } } catch {}
            }
        }
        const report = {
            script: SCRIPT_NAME + " v" + VERSION,
            settings: Object.assign({}, pasteCfg),
            effectiveChunkSize: pasteChunk(),
            composerFound: !!el,
            composerMatchedSelector: matched,
            composerTag: el ? el.tagName : null,
            composerId: el ? el.id : null,
            composerIsContentEditable: el ? el.isContentEditable : null,
            lastFailure,
        };
        console.log(`[${SCRIPT_NAME}]`, "diagnostics", report);
        pasteToast(el
            ? "Diagnostics written to the browser console (F12 → Console)."
            : "No ChatGPT composer found on this page.", el ? "info" : "error");
        return report;
    }

    /* ---- modifier tracking ---------------------------------------------
       ClipboardEvent carries no modifier state, so remember the modifiers of
       the Ctrl/Cmd+V keystroke that is about to produce the paste.
       Alt+Ctrl+V inverts the current mode for that one paste. */
    const lastPasteKey = { t: 0, alt: false };

    function takeAltOverride() {
        const fresh = Date.now() - lastPasteKey.t < 1500 && lastPasteKey.alt;
        lastPasteKey.t = 0;
        lastPasteKey.alt = false;
        return fresh;
    }

    /* ---- the interception itself ---------------------------------------- */
    function onPasteCapture(ev) {
        let text = null;
        let editor = null;

        try {
            if (replaying || ev[SYNTHETIC]) return;       // never re-enter our own replay

            const clip = ev.clipboardData;
            if (!clip) return;

            // Anything file-ish stays with ChatGPT, untouched.
            if (clip.files && clip.files.length) return;
            try {
                if (clip.types && Array.prototype.indexOf.call(clip.types, "Files") !== -1) return;
            } catch { /* exotic types object — keep going */ }

            text = clip.getData("text/plain");
            if (!text) return;
            if (text.length < pasteCfg.threshold) return;  // ChatGPT would keep it inline anyway

            editor = findComposer(ev);
            if (!editor) return;

            const alt = takeAltOverride();
            let decision = pasteCfg.mode;
            if (alt) decision = decision === "inline" ? "native" : "inline";

            pasteDebug("paste " + text.length + " units - mode=" + pasteCfg.mode + (alt ? " (Alt override)" : ""));

            if (decision === "ask") {
                // Must be synchronous: after preventDefault() the trusted, native
                // attachment path can no longer be reproduced faithfully.
                decision = w.confirm(
                    SCRIPT_NAME + "\n\n" +
                    "This paste is " + text.length.toLocaleString() + " characters long.\n\n" +
                    "OK      \u2192  keep it inline in the composer\n" +
                    "Cancel  \u2192  let ChatGPT turn it into a \u201cPasted text\u201d file"
                ) ? "inline" : "native";
            }

            if (decision !== "inline") return;            // native / unknown → hands off

            if (pasteCfg.maxInline > 0 && text.length > pasteCfg.maxInline) {
                pasteToast("Paste is " + text.length.toLocaleString()
                    + " chars — over the inline cap, letting ChatGPT attach it.", "info");
                return;
            }
        } catch (err) {
            console.warn(`[${SCRIPT_NAME}]`, "paste inspection failed, leaving it to ChatGPT:", err);
            return;                                       // fail open, always
        }

        // Validated — only now is it safe to take the event away from ChatGPT.
        ev.preventDefault();
        ev.stopImmediatePropagation();

        const payload = text;
        const total = text.length;
        text = null;                                      // release the outer binding

        queueMicrotask(() => {
            replayInline(editor, payload)
                .then(res => {
                    pasteToast(res.chunks > 1
                        ? "Kept " + total.toLocaleString() + " characters inline (" + res.chunks + " chunks)."
                        : "Kept " + total.toLocaleString() + " characters inline.", "success");
                })
                .catch(err => {
                    console.error(`[${SCRIPT_NAME}]`, err);
                    pasteToast("Inline paste failed — " + err.message
                        + ". Clipboard is unchanged, press Ctrl+V again.", "error");
                });
        });
    }

    function onPasteKeyDown(e) {
        if ((e.ctrlKey || e.metaKey) && !e.repeat && (e.code === "KeyV" || e.key === "v" || e.key === "V")) {
            lastPasteKey.t = Date.now();
            lastPasteKey.alt = !!e.altKey;
        }
    }

    function pasteToast(msg, type) { if (pasteCfg.toasts) toast(msg, type); }

    /* Registered immediately, before ChatGPT's own bundle is parsed. */
    w.addEventListener("paste", onPasteCapture, true);
    w.addEventListener("keydown", onPasteKeyDown, true);

    /* =================================================================
       URL helpers
       ================================================================= */
    function toUrl(raw) {
        try { return new URL(String(raw), location.origin); }
        catch { return null; }
    }

    function currentConvId() {
        const m = location.pathname.match(/\/c\/([0-9a-f-]{36})(?:[/?#]|$)/i);
        return m ? m[1] : null;
    }

    /* ChatGPT renamed this endpoint from the singular /conversation/<id> to
       the plural /conversations/<id>, so accept both spellings. Query strings
       (?include_has_versions=true&num_turns=10) are not part of pathname and
       need no handling here. */
    /* Scrolling back loads older turns from a sub-resource, confirmed on
       the live site:

         /backend-api/conversations/<id>/messages?before=<cursor>&num_turns=10

       Its body is just { messages, page_info, safe_urls, blocked_urls } — same
       message objects, no title or current_node. Up to 2.5.0 only the bare
       /conversations/<id> path matched, so every scrolled-in page was dropped
       and the export stayed at the first ten turns however far you scrolled. */
    function apiConvId(raw) {
        const u = toUrl(raw);
        if (!u) return null;
        const m = u.pathname.match(/^\/backend-api\/conversations?\/([0-9a-f-]{36})(?:\/messages)?\/?$/i);
        return m ? m[1] : null;
    }

    function isMessagesPage(raw) {
        const u = toUrl(raw);
        return !!u && /\/messages\/?$/i.test(u.pathname);
    }

    /* The URL a fetch() call is for. fetch accepts a string, a Request, or
       a URL object — and a URL has .href, not .url, so the old
       `req?.url ?? ""` turned every fetch(new URL(...)) into "" and the
       request went by unseen. Checked by shape, not instanceof, because the
       page's Request/URL come from a different realm than ours. */
    function reqUrl(req) {
        if (typeof req === "string") return req;
        if (!req) return "";
        try {
            if (typeof req.url === "string") return req.url;     // Request
            if (typeof req.href === "string") return req.href;   // URL
            return String(req);
        } catch { return ""; }
    }

    /* A response to `?before=<cursor>` is, by definition, the page that
       comes before what we hold. That is a far better signal than guessing
       from page_info, so pass it along. */
    function isBeforePage(raw) {
        const u = toUrl(raw);
        try { return !!u && u.searchParams.has("before"); } catch { return false; }
    }

    /* =================================================================
       Validation & caching
       ================================================================= */
    /* Two payload shapes are in the wild:

         legacy  { mapping: { <id>: { id, parent, children, message } }, current_node }
         current { messages: [ <message>, … ], current_node, page_info }

       In the current shape the array items are the message objects
       themselves (the old mapping[id].message, plus an id), the server has
       already flattened the active branch, and the array ends at
       current_node. Everything downstream of linearize() works on message
       objects, so supporting it is mostly a matter of not walking a tree
       that is no longer there. */
    function isMessageList(o) {
        return !!o && Array.isArray(o.messages) && o.messages.length > 0;
    }

    function isMappingTree(o) {
        return !!o && o.mapping && typeof o.mapping === "object"
            && Object.keys(o.mapping).length > 0;
    }

    function isConversation(o) {
        return !!o && typeof o === "object" && !Array.isArray(o)
            && (isMappingTree(o) || isMessageList(o));
    }

    /* Does the message chain from current_node reach a root, or does it run
       off the end of a partly-loaded mapping?

       ChatGPT now fetches a conversation a page of turns at a time
       (?num_turns=10), so one response is often just the tail. linearize()
       stops as soon as a parent is missing, which would quietly produce a
       truncated export — this is what makes that visible. */
    function chainStatus(json) {
        const mapping = json && json.mapping;
        const start = json && json.current_node;
        if (!mapping || !start || !mapping[start]) return { complete: false, depth: 0 };

        const seen = new Set();
        let id = start, depth = 0;
        while (id && mapping[id] && !seen.has(id)) {
            seen.add(id);
            depth++;
            const parent = mapping[id].parent;
            if (!parent) return { complete: true, depth };      // reached the root
            if (!mapping[parent]) return { complete: false, depth };
            id = parent;
        }
        return { complete: false, depth };
    }

    /* How much of the conversation we hold, for whichever shape arrived.
       For the paged message list that is "have we seen the page that says
       there is nothing before it", which has to persist across responses. */
    function payloadStatus(json, prevReachedStart) {
        if (isMessageList(json)) {
            const reachedStart = prevReachedStart === true
                || json.page_info?.has_previous_page === false;
            return { complete: !!reachedStart, depth: json.messages.length,
                     reachedStart: !!reachedStart, unit: "messages" };
        }
        const st = chainStatus(json);
        return { complete: st.complete, depth: st.depth,
                 reachedStart: st.complete, unit: "nodes" };
    }

    /* Merge a newly arrived page into what we already hold, preserving the
       server's ordering. Pages extend backwards as you scroll up, so a page
       that overlaps our head — or ends on a message we already have — goes
       in front. */
    function mergeMessageList(prevJson, json, olderHint) {
        const merged = Object.assign({}, prevJson, json);   // newest metadata wins
        const oldMsgs = Array.isArray(prevJson?.messages) ? prevJson.messages : [];
        const newMsgs = Array.isArray(json.messages) ? json.messages : [];

        if (!oldMsgs.length) { merged.messages = newMsgs.slice(); return merged; }

        const have = new Set(oldMsgs.map(m => m && m.id));
        const newIds = new Set(newMsgs.map(m => m && m.id));

        /* A page that already contains everything we hold supersedes it —
           take its ordering wholesale rather than trying to splice. */
        if (oldMsgs.every(m => newIds.has(m && m.id))) {
            merged.messages = newMsgs.slice();
            return merged;
        }

        const fresh = newMsgs.filter(m => m && !have.has(m.id));
        if (!fresh.length) { merged.messages = oldMsgs; return merged; }

        const firstOld = oldMsgs[0] && oldMsgs[0].id;
        const lastOld = oldMsgs[oldMsgs.length - 1] && oldMsgs[oldMsgs.length - 1].id;
        const pi = json.page_info || {};

        /* Which side does this page belong on? Overlap answers it outright;
           otherwise has_next_page does — a page with something after it
           cannot be the tail. */
        let isOlderPage;
        if (newIds.has(firstOld)) isOlderPage = true;
        else if (newIds.has(lastOld)) isOlderPage = false;
        else if (olderHint) isOlderPage = true;
        else if (pi.has_next_page === true) isOlderPage = true;
        else if (have.has(pi.end_cursor)) isOlderPage = true;
        else isOlderPage = false;

        merged.messages = isOlderPage ? fresh.concat(oldMsgs) : oldMsgs.concat(fresh);
        return merged;
    }

    function store(rawUrl, json) {
        storeCalls++;
        const reqId = apiConvId(rawUrl);
        if (!reqId) return;

        /* Deliberately NOT gated on the address bar already naming this
           conversation. During a client-side navigation the fetch can happen
           before the pushState, and the previous version dropped the payload
           on the floor when that raced the wrong way. Store it under the id
           the response itself carries; active() does the matching, and
           refreshFab() runs again on every navigation. */
        if (!isConversation(json)) {
            /* Keys only. If ChatGPT wraps the payload (say
               { conversation: {...} }) this is the line that shows it. */
            capNote("ignored — payload has no usable mapping. top-level keys:",
                json && typeof json === "object" ? Object.keys(json).slice(0, 40) : typeof json,
                "| mapping:", typeof (json && json.mapping),
                "| current_node:", typeof (json && json.current_node));
            return;
        }

        /* Accumulate rather than replace: successive responses carry different
           slices of the same tree, so scrolling back through a long
           conversation fills in what the first response left out. */
        const prev = captures.get(reqId);

        /* An older page can only extend a capture that already holds the
           newest one. On its own it could read as "complete" (it is the page
           with nothing before it) while missing everything after it. */
        if (!prev && isMessagesPage(rawUrl)) {
            capLog("older page arrived with no capture to extend — left to the export's backfill");
            return;
        }

        let merged = json;
        if (isMessageList(json)) {
            merged = mergeMessageList(prev?.json, json, isBeforePage(rawUrl));
        } else if (prev?.json?.mapping) {
            merged = Object.assign({}, prev.json, json);
            merged.mapping = Object.assign({}, prev.json.mapping, json.mapping);
        }

        const status = payloadStatus(merged, prev?.reachedStart);

        /* Nothing new? Say nothing. More than one of our wrappers can end up
           in the fetch chain once a page script has reassigned window.fetch,
           and ChatGPT refetches a conversation on its own — neither deserves
           a duplicate log line and toast. */
        const sig = captureSig(merged, status);
        if (prev && prev.sig === sig) return;

        putCapture(reqId, rawUrl, merged, status, sig);

        console.log(`[${SCRIPT_NAME}] captured ${reqId} — `
            + `${status.depth} ${status.unit}, `
            + (status.complete ? "complete" : "PARTIAL — the rest is fetched on export"));

        if (reqId !== currentConvId()) {
            /* Arrived before the address bar caught up, or a sidebar
               prefetch. Either way it is banked; the navigation watcher
               repaints the button when the URL settles. */
            capLog("stored ahead of navigation — page is currently", currentConvId());
            return;
        }
        refreshFab();
        repaintPanel();
        /* Only the first capture of a conversation and the moment it becomes
           complete are worth a toast; every scrolled-in page is not. */
        if (!prev || (status.complete && !prev.complete)) {
            toast(status.complete
                ? "Conversation captured"
                : `Captured the latest ${status.depth} messages — the rest is fetched when you export`,
                status.complete ? "success" : "info");
        }
    }

    function captureSig(json, status) {
        return status.depth + ":" + json.current_node
            + ":" + (json.update_time ?? "") + ":" + status.complete;
    }

    function putCapture(id, rawUrl, json, status, sig) {
        captures.set(id, {
            id, url: String(rawUrl), ts: Date.now(), sig,
            json, complete: status.complete, depth: status.depth,
            reachedStart: status.reachedStart,
        });

        /* A long session can touch many conversations; keep only a handful,
           and never evict the one on screen. */
        if (captures.size > 8) {
            const here = currentConvId();
            let oldestId = null, oldestTs = Infinity;
            for (const [k, v] of captures) {
                if (k !== here && v.ts < oldestTs) { oldestTs = v.ts; oldestId = k; }
            }
            if (oldestId) captures.delete(oldestId);
        }
    }

    function active() {
        const id = currentConvId();
        const cap = id ? captures.get(id) ?? null : null;
        /* An older copy of the script sharing __cce_captures__ writes entries
           without the completeness fields; fill them in rather than treating
           the capture as partial. */
        if (cap && cap.complete === undefined) {
            const st = payloadStatus(cap.json, undefined);
            cap.complete = st.complete;
            cap.depth = st.depth;
        }
        return cap;
    }

    /* =================================================================
       Network hooks — installed at document-start
       -----------------------------------------------------------------
       Two things here are defensive rather than decorative:

       · The wrappers are tagged, so we can tell "we installed a hook" from
         "our hook is still the live one". A plain `w.fetch = ...` is easy for
         a later page script (an instrumentation SDK, a polyfill) to replace,
         and the old code had no way to notice that had happened.

       · window.fetch is installed as an accessor, so anything assigned to it
         afterwards gets re-wrapped instead of evicting us.
       ================================================================= */
    const HOOK_TAG = "__cce_hook_version__";

    /* Conversation requests this script's wrappers actually saw, versus the
       ones the browser's resource timeline says the page made. A gap between
       them means the hooks are being bypassed. */
    const seenByHook = new Set();
    const seenByTiming = new Set();

    function fetchHookLive() {
        try { return typeof w.fetch === "function" && w.fetch[HOOK_TAG] === VERSION; }
        catch { return false; }
    }
    function xhrHookLive() {
        try { return w.XMLHttpRequest?.prototype?.open?.[HOOK_TAG] === VERSION; }
        catch { return false; }
    }

    /* The fetch that existed before any wrapper — ours or the page's — went
       on. The exporter's own requests go through this, so they never echo
       back into store() as if ChatGPT had made them. */
    const pristineFetch = w.fetch;
    const OWN_REQUEST = "__cce_own_request__";

    /* The headers ChatGPT itself sends to /backend-api (bearer token, device
       id, client version, workspace id). The exporter replays them on its own
       same-origin requests for the missing pages — they never leave the page,
       and are never logged or stored. A GET for the conversation itself is
       the best template; any other authorised backend-api GET will do until
       one is seen. */
    let apiHeaders = null;
    let apiHeadersFromConversation = false;
    const NOT_REPLAYED = /^(content-type|content-length|x-openai-target-(path|route))$/i;

    function rememberApiHeaders(req, init) {
        try {
            const url = reqUrl(req);
            const u = toUrl(url);
            if (!u || u.origin !== location.origin || !u.pathname.startsWith("/backend-api/")) return;
            const method = String((init && init.method) || (req && typeof req === "object" && req.method) || "GET");
            if (method.toUpperCase() !== "GET") return;
            const fromConv = !!apiConvId(url);
            if (apiHeadersFromConversation && !fromConv) return;

            const src = (init && init.headers)
                || (req && typeof req === "object" && typeof req.url === "string" ? req.headers : null);
            if (!src) return;
            const h = new (w.Headers || Headers)(src);
            if (!h.get("authorization")) return;
            const out = {};
            h.forEach((v, k) => { if (!NOT_REPLAYED.test(k)) out[k] = v; });
            apiHeaders = out;
            apiHeadersFromConversation = fromConv;
        } catch { /* never disrupt the page */ }
    }

    /* Requests whose path names the conversation on screen but which the
       capture does not recognise. Reported once each (path shape and query
       parameter names only), because a new endpoint is exactly how capture
       has broken before. */
    const unrecognised = new Set();
    function noteUnrecognised(raw, via) {
        try {
            const here = currentConvId();
            const u = toUrl(raw);
            if (!here || !u || !u.pathname.startsWith("/backend-api/")) return;
            if (!u.pathname.includes(here) && u.searchParams.get("conversation_id") !== here) return;
            const shape = u.pathname.split(here).join("{id}")
                + (u.search ? " ?" + [...u.searchParams.keys()].join("&") : "");
            if (unrecognised.has(shape)) return;
            unrecognised.add(shape);
            capNote(`${via} request for this conversation that capture does not read:`, shape);
        } catch { /* diagnostics only */ }
    }

    (function hookFetch() {
        /* Version-stamped, not a bare boolean: an older copy of this script
           that is still installed must not be able to claim the hook and
           leave the current one blind. Wrapping an existing wrapper is
           harmless — store() merges, so a double delivery is a no-op. */
        if (w.__cce_fetch_hook__ === VERSION) return;
        w.__cce_fetch_hook__ = VERSION;

        function wrapFetch(orig) {
            if (typeof orig !== "function") return orig;
            if (orig[HOOK_TAG] === VERSION) return orig;      // already ours

            const wrapped = function (...a) {
                const p = orig.apply(this, a);
                try {
                    if (!p || typeof p.then !== "function") return p;
                    if (a[1] && a[1][OWN_REQUEST]) return p;          // the exporter's own
                    rememberApiHeaders(a[0], a[1]);
                    p.then(res => {
                        try {
                            const url = reqUrl(a[0]);
                            const id = apiConvId(url);
                            if (captureDebug && /backend-api/.test(String(url))) {
                                capLog("fetch", (toUrl(url) || {}).pathname || String(url),
                                    "| id:", id,
                                    "| ok:", res?.ok,
                                    "| type:", ((res?.headers?.get("content-type")) || "").split(";")[0]);
                            }
                            if (!id) { noteUnrecognised(url, "fetch"); return; }
                            seenByHook.add(id);
                            const ct = ((res?.headers?.get("content-type")) || "").split(";")[0];
                            capNote("conversation response", (toUrl(url) || {}).pathname,
                                "| ok:", res?.ok, "| status:", res?.status, "| type:", ct);
                            if (!res?.ok) return;
                            if (!ct.includes("application/json")) return;
                            res.clone().json()
                                .then(j => store(url, j))
                                .catch(e => capNote("response body could not be parsed as JSON:",
                                    String((e && e.message) || e)));
                        } catch { /* never disrupt the page */ }
                    }).catch(() => {});
                } catch { /* ditto */ }
                return p;
            };
            try { wrapped[HOOK_TAG] = VERSION; } catch {}
            return wrapped;
        }

        let current = wrapFetch(w.fetch);
        try {
            Object.defineProperty(w, "fetch", {
                configurable: true,
                enumerable: true,
                get() { return current; },
                /* Anything the page installs later is wrapped rather than
                   allowed to evict us — instrumentation SDKs replace fetch
                   long after document-start. */
                set(v) {
                    current = wrapFetch(v);
                    capLog("window.fetch was reassigned by the page — re-wrapped");
                },
            });
        } catch {
            if (typeof current === "function") w.fetch = current;   // not configurable
        }
    })();

    (function hookXhr() {
        if (w.__cce_xhr_hook__ === VERSION) return;
        w.__cce_xhr_hook__ = VERSION;
        const X = w.XMLHttpRequest;
        if (!X?.prototype) return;
        const oOpen = X.prototype.open;
        const oSend = X.prototype.send;

        X.prototype.open = function (m, url, ...r) {
            this.__cce_u__ = url;
            return oOpen.call(this, m, url, ...r);
        };
        try { X.prototype.open[HOOK_TAG] = VERSION; } catch {}
        X.prototype.send = function (...a) {
            this.addEventListener("load", function () {
                try {
                    const url = this.__cce_u__;
                    if (captureDebug && /backend-api/.test(String(url))) {
                        capLog("xhr", (toUrl(url) || {}).pathname || String(url),
                            "| id:", apiConvId(url), "| status:", this.status);
                    }
                    if (!apiConvId(url)) { noteUnrecognised(url, "xhr"); return; }
                    seenByHook.add(apiConvId(url));
                    if (this.status < 200 || this.status >= 300) return;
                    if (this.responseType && this.responseType !== "" && this.responseType !== "text") return;
                    store(url, JSON.parse(this.responseText));
                } catch { /* silent */ }
            });
            return oSend.apply(this, a);
        };
    })();

    /* The browser's resource timeline records every request this document
       made, whether or not our wrappers were in the way. If a conversation
       request shows up here but never reached the hooks, they are being
       bypassed — a completely different problem from a changed payload, and
       one we previously had no way to tell apart. */
    (function observeTimings() {
        if (typeof PerformanceObserver !== "function") return;
        try {
            const po = new PerformanceObserver(list => {
                for (const e of list.getEntries()) {
                    const id = apiConvId(e.name);
                    if (!id) continue;
                    seenByTiming.add(e.name);
                    capLog("resource timing saw", (toUrl(e.name) || {}).pathname,
                        seenByHook.has(id) ? "(hooks saw it too)" : "— THE HOOKS DID NOT SEE THIS");
                }
            });
            po.observe({ type: "resource", buffered: true });
        } catch { /* resource timing unavailable; diagnostics only */ }
    })();

    /* =================================================================
       Backfill — fetch whatever the page has not loaded
       -----------------------------------------------------------------
       Passive capture only ever holds what ChatGPT chose to request, and
       when the scroll-back requests do not reach (or are not recognised
       by) the hooks, scrolling to the top fills the screen but not the
       export. So an export of a partial capture now asks the server for
       the conversation itself, using the same contract ChatGPT's own
       client uses (read from its shipped bundle):

         GET /backend-api/conversations/<id>?num_turns=N            newest page
         GET /backend-api/conversations/<id>?num_turns=N&before=C   the page before
             C = page_info.start_cursor of the page you already have
         stop when page_info.has_previous_page === false

       Pages come back newest first and are disjoint; the transcript is the
       pages oldest-first, each in server order. Nothing is sorted.
       ================================================================= */
    const PAGE_TURNS = 100;      // what ChatGPT's own full-history reader asks for
    const MAX_PAGES = 200;       // 20,000 turns; a loop guard, not a real limit

    function readCookie(name) {
        try {
            const m = document.cookie.match(new RegExp("(?:^|;\\s*)" + name + "=([^;]*)"));
            return m ? decodeURIComponent(m[1]) : null;
        } catch { return null; }
    }

    /* Only needed when no ChatGPT request has shown us its headers yet. */
    async function sessionHeaders() {
        const res = await pristineFetch.call(w, "/api/auth/session", {
            credentials: "same-origin", cache: "no-store", [OWN_REQUEST]: true,
        });
        if (!res.ok) throw new Error(`session lookup failed (HTTP ${res.status})`);
        const s = await res.json();
        if (!s || typeof s.accessToken !== "string" || !s.accessToken) {
            throw new Error("not signed in (no access token in the session)");
        }
        const h = { authorization: `Bearer ${s.accessToken}` };
        const did = readCookie("oai-did");
        if (did) h["oai-device-id"] = did;
        if (document.documentElement.lang) h["oai-language"] = document.documentElement.lang;
        if (s.account?.id && s.account.structure && s.account.structure !== "personal") {
            h["chatgpt-account-id"] = s.account.id;
        }
        return h;
    }

    async function getPage(id, before, headers) {
        const u = new URL(`/backend-api/conversations/${id}`, location.origin);
        u.searchParams.set("include_has_versions", "true");
        u.searchParams.set("num_turns", String(PAGE_TURNS));
        if (before) u.searchParams.set("before", before);
        return pristineFetch.call(w, u.href, {
            method: "GET",
            credentials: "same-origin",
            cache: "no-store",
            headers: Object.assign({ accept: "application/json" }, headers, {
                "x-openai-target-path": `/backend-api/conversations/${id}`,
                "x-openai-target-route": "/backend-api/conversations/{conversation_id}",
            }),
            [OWN_REQUEST]: true,
        });
    }

    async function fetchFullConversation(id, onProgress) {
        let headers = apiHeaders;
        let fromSession = false;
        if (!headers) { headers = await sessionHeaders(); fromSession = true; }

        const pages = [];
        const cursors = new Set();
        let before = null;
        let count = 0;

        for (let i = 0; i < MAX_PAGES; i++) {
            let res = await getPage(id, before, headers);
            /* Headers borrowed from an earlier request can carry a token
               that has since been rotated: get a fresh one, once. */
            if ((res.status === 401 || res.status === 403) && !fromSession) {
                headers = await sessionHeaders();
                fromSession = true;
                res = await getPage(id, before, headers);
            }
            if (!res.ok) throw new Error(`ChatGPT answered HTTP ${res.status}`);
            const j = await res.json();

            /* Legacy whole-tree shape: one response is the whole thing. */
            if (i === 0 && isMappingTree(j) && !Array.isArray(j.messages)) {
                if (!chainStatus(j).complete) throw new Error("the server sent an incomplete tree");
                return j;
            }

            if (!j || typeof j !== "object" || !Array.isArray(j.messages)
                || !j.page_info || typeof j.page_info !== "object") {
                throw new Error("unexpected page shape — keys: "
                    + (j && typeof j === "object" ? Object.keys(j).slice(0, 12).join(",") : typeof j));
            }
            if (j.conversation_id && j.conversation_id !== id) throw new Error("the server answered for a different conversation");

            pages.push(j);
            count += j.messages.length;
            if (onProgress) onProgress(pages.length, count);

            const pi = j.page_info;
            if (pi.has_previous_page !== true) break;
            const c = pi.start_cursor;
            if (typeof c !== "string" || !c || cursors.has(c)) throw new Error("paging cursor missing or repeated");
            cursors.add(c);
            before = c;
            if (i === MAX_PAGES - 1) throw new Error(`gave up after ${MAX_PAGES} pages`);
        }

        const seen = new Set();
        const messages = [];
        for (let p = pages.length - 1; p >= 0; p--) {
            for (const m of pages[p].messages) {
                if (!m || typeof m !== "object") continue;
                if (m.id != null && seen.has(m.id)) continue;
                if (m.id != null) seen.add(m.id);
                messages.push(m);
            }
        }
        const newest = pages[0];
        const oldest = pages[pages.length - 1];
        return Object.assign({}, newest, {
            messages,
            page_info: Object.assign({}, newest.page_info, {
                has_previous_page: false,
                start_cursor: oldest.page_info.start_cursor ?? null,
            }),
        });
    }

    /* One backfill per conversation at a time; repeated clicks share it. */
    const backfills = new Map();

    function backfill(id) {
        if (backfills.has(id)) return backfills.get(id);
        const job = (async () => {
            let announced = false;
            const full = await fetchFullConversation(id, (pages, n) => {
                if (pages === 2 && !announced) {
                    announced = true;
                    toast("Fetching the older messages from ChatGPT…", "info");
                }
                capLog(`backfill page ${pages}: ${n} messages so far`);
            });
            const status = payloadStatus(full, true);
            putCapture(id, `/backend-api/conversations/${id}`, full, status, captureSig(full, status));
            console.log(`[${SCRIPT_NAME}] fetched ${id} in full — ${status.depth} ${status.unit}`);
            if (id === currentConvId()) { refreshFab(); repaintPanel(); }
            return captures.get(id);
        })();
        backfills.set(id, job);
        job.then(() => backfills.delete(id), () => backfills.delete(id));
        return job;
    }

    /* What an export should use: the capture if it is complete, otherwise
       the whole conversation fetched from the server. If that fetch fails,
       fall back to the partial capture and say so plainly — a silently
       short export is the bug this exists to prevent. */
    async function exportable() {
        const id = currentConvId();
        const cap = active();
        if (!id || (cap && cap.complete)) return cap;
        try {
            return await backfill(id);
        } catch (err) {
            const why = String((err && err.message) || err);
            console.warn(`[${SCRIPT_NAME}] could not fetch the full conversation:`, why);
            if (!cap) return null;
            toast(`Couldn't fetch the older messages (${why}). Exporting only the `
                + `${cap.depth} captured so far.`, "error");
            return cap;
        }
    }

    /* =================================================================
       Conversation tree → linear message list + metadata
       ================================================================= */
    function linearize(json) {
        if (!isConversation(json)) return [];

        /* Current shape: already in order, and deliberately NOT re-sorted —
           create_time is not monotonic across a conversation, so sorting by
           it would scramble the transcript. */
        if (isMessageList(json)) {
            return json.messages.filter(
                m => m && !m.metadata?.is_visually_hidden_from_conversation);
        }

        const { mapping, current_node } = json;
        if (!current_node || !mapping[current_node]) return [];

        const chain = [];
        let id = current_node;
        while (id && mapping[id]) {
            chain.push(mapping[id]);
            id = mapping[id].parent;
        }
        chain.reverse();

        return chain
            .filter(n => n.message && !n.message.metadata?.is_visually_hidden_from_conversation)
            .map(n => n.message);
    }

    function meta(json, msgs) {
        if (!msgs) msgs = linearize(json);
        const users = msgs.filter(m => m.author?.role === "user");
        const bots = msgs.filter(m => m.author?.role === "assistant");
        const last = bots[bots.length - 1];
        const model = last?.metadata?.model_slug
            ?? last?.metadata?.resolved_model_slug
            ?? json.default_model_slug ?? "unknown";

        return {
            title: json.title || "Untitled",
            id: json.conversation_id,
            model,
            created: json.create_time ? new Date(json.create_time * 1000) : null,
            updated: json.update_time ? new Date(json.update_time * 1000) : null,
            userCount: users.length,
            botCount: bots.length,
        };
    }

    /* =================================================================
       Formatters
       ================================================================= */

    /*  ChatGPT wraps citation markers with Private Use Area characters:
            U+E200 = start delimiter
            U+E202 = internal separator (between "cite"/"turn" groups)
            U+E201 = end delimiter
        We handle both PUA-wrapped and bare markers for robustness. */
    const PUA = "\uE200-\uE202";
    const CITE_STRIP_RE = new RegExp(
        `[${PUA}]*cite[${PUA}]*turn[${PUA}\\d]*view[${PUA}\\d]+` +
        `(?:[${PUA}]*turn[${PUA}\\d]*view[${PUA}\\d]+)*[${PUA}]*`, "g"
    );

    function stripCites(text) {
        CITE_STRIP_RE.lastIndex = 0;
        return text.replace(CITE_STRIP_RE, "");
    }

    function extractText(msg) {
        const ct = msg.content?.content_type;
        const parts = Array.isArray(msg.content?.parts) ? msg.content.parts : null;

        // `multimodal_text` is common for prompts with uploads/images.
        // Keep only user-visible text parts and ignore asset pointer objects.
        if ((ct === "text" || ct === "multimodal_text") && parts) {
            return parts.filter(p => typeof p === "string").join("\n");
        }
        if (ct === "code") return msg.content.text ?? "";
        return "";
    }

    function isRenderedAssistant(msg) {
        if (msg.metadata?.is_thinking_preamble_message) return false;
        if (msg.channel === "commentary") return false;
        if (msg.metadata?.reasoning_status === "is_reasoning") return false;
        return msg.channel === "final" || msg.end_turn;
    }

    /* ---- Thinking / reasoning extraction ---- */
    function isThinkingToolMsg(msg) {
        if (msg.author?.role !== "tool") return false;
        if (msg.metadata?.initial_text === "Thinking") return true;
        const ft = msg.metadata?.finished_text;
        if (ft && /^(?:.*동안\s+)?(?:\*\*)?Thought\s+(?:for|about)\b/i.test(ft)) return true;
        if (ft && /(?:Thought\s+for|동안)\s*$/i.test(ft)) return true;
        return false;
    }

    function isThinkingSummaryLine(line) {
        return /^(?:\d+\S*\s+동안\s+)?(?:\*\*)?Thought\s+(?:for|about)\b/i.test(line)
            || /^\d+\S*\s+동안\b/i.test(line)
            || /^Thinking$/i.test(line);
    }

    function parseThinkingSummary(text) {
        if (!text) return "Thinking";
        const clean = text.replace(/\*\*/g, "");
        const first = clean.split("\n")[0].trim();
        if (first.length <= 80 && isThinkingSummaryLine(first)) return first;
        if (first.length <= 80) return first;
        const m = clean.match(/^(?:\d+\S*\s+동안\s+)?Thought\s+(?:for|about)\b[^\n]{0,80}/i);
        if (m) return m[0].trim();
        const dur = clean.match(/(?:Thought\s+)?for\s+(\d+)\s+seconds?\s*$/i);
        if (dur) return `Thought for ${dur[1]} seconds`;
        const k = clean.match(/(\d+)\S*\s+동안/);
        if (k) return `Thought for ${k[1]}s`;
        return "Thinking";
    }

    function extractThinkingContent(msg) {
        const text = extractText(msg).trim();
        if (text) return text;
        const ft = msg.metadata?.finished_text;
        if (!ft || ft.length < 150) return null;
        const nlIdx = ft.indexOf("\n");
        if (nlIdx < 0) return null;
        const firstLine = ft.substring(0, nlIdx).trim();
        const rest = ft.substring(nlIdx).replace(/^\n+/, "").trim();
        if (!rest) return null;
        if (isThinkingSummaryLine(firstLine.replace(/\*\*/g, ""))) return rest;
        return ft;
    }

    function fmtThinkingDuration(sec) {
        if (!sec) return null;
        sec = Math.round(sec);
        if (sec < 2) return "Thought briefly";
        const m = Math.floor(sec / 60), s = sec % 60;
        if (m > 0) return `Thought for ${m}m ${s}s`;
        return `Thought for ${sec} seconds`;
    }

    function buildThinkingMap(msgs) {
        const map = new Map();
        let pending = null;
        for (let i = 0; i < msgs.length; i++) {
            const msg = msgs[i];
            const ct = msg.content?.content_type;
            if (isThinkingToolMsg(msg)) {
                const content = extractThinkingContent(msg);
                const sec = msg.metadata?.finished_duration_sec;
                pending = { summary: parseThinkingSummary(msg.metadata?.finished_text), content };
                if (sec) { pending.duration_seconds = sec; pending._durSummary = true; }
                continue;
            }
            if (ct === "reasoning_recap") {
                const sec = msg.metadata?.finished_duration_sec;
                const s = msg.content?.content || fmtThinkingDuration(sec);
                pending = pending || {};
                if (s) pending.summary = s;
                else if (!pending.summary) pending.summary = "Thinking";
                if (sec) pending.duration_seconds = sec;
                continue;
            }
            if (ct === "thoughts") {
                const rawThoughts = msg.content?.thoughts;
                if (Array.isArray(rawThoughts) && rawThoughts.length > 0) {
                    pending = pending || { summary: "Thinking" };
                    if (!pending.thoughts) pending.thoughts = [];
                    for (const t of rawThoughts) {
                        if (!t.content && !(Array.isArray(t.chunks) && t.chunks.length)) continue;
                        const entry = {};
                        if (t.summary) entry.summary = t.summary;
                        if (t.content) entry.content = t.content;
                        if (Array.isArray(t.chunks) && t.chunks.length > 0) entry.chunks = t.chunks;
                        pending.thoughts.push(entry);
                        if (t.content) {
                            pending.content = pending.content
                                ? pending.content + "\n\n" + t.content : t.content;
                        }
                    }
                    if (!pending._durSummary) {
                        let last = null;
                        for (const t of rawThoughts) if (t.summary) last = t.summary;
                        if (last) pending.summary = last;
                    }
                } else {
                    const text = extractText(msg).trim();
                    if (text) {
                        pending = pending || { summary: "Thinking" };
                        pending.content = pending.content
                            ? pending.content + "\n\n" + text : text;
                    }
                }
                continue;
            }
            if (msg.author?.role === "assistant") {
                if (msg.metadata?.is_thinking_preamble_message || msg.channel === "commentary") {
                    const text = extractText(msg).trim();
                    if (text) {
                        pending = pending || { summary: "Thinking" };
                        if (!pending.preambles) pending.preambles = [];
                        pending.preambles.push(text);
                    }
                    continue;
                }
                if (ct === "code" && msg.metadata?.reasoning_status === "is_reasoning") continue;
                if (msg.metadata?.finished_duration_sec && !extractText(msg).trim()) {
                    const sec = msg.metadata.finished_duration_sec;
                    const s = fmtThinkingDuration(sec);
                    pending = pending || {};
                    if (s) { pending.summary = s; pending._durSummary = true; }
                    if (sec) pending.duration_seconds = sec;
                    continue;
                }
                if (isRenderedAssistant(msg)) {
                    if (pending) {
                        delete pending._durSummary;
                        map.set(i, pending);
                        pending = null;
                    }
                    continue;
                }
            }
            if (msg.author?.role === "user") pending = null;
        }
        return map;
    }

    /* ---- Clean JSON ---- */
    function toCleanJson(json) {
        const msgs = linearize(json);
        const m = meta(json, msgs);
        const thinkingMap = includeThinking ? buildThinkingMap(msgs) : null;
        const out = [];

        for (let i = 0; i < msgs.length; i++) {
            const msg = msgs[i];
            const role = msg.author?.role;
            if (role !== "user" && role !== "assistant") continue;
            const ct = msg.content?.content_type;
            if (ct === "reasoning_recap" || ct === "thoughts") continue;

            if (role === "assistant" && !isRenderedAssistant(msg)) continue;

            const text = stripCites(extractText(msg)).trim();
            if (!text) continue;

            const entry = { role, content: text };
            if (msg.create_time) entry.timestamp = new Date(msg.create_time * 1000).toISOString();
            if (msg.metadata?.resolved_model_slug) entry.model = msg.metadata.resolved_model_slug;
            if (msg.metadata?.token_count) entry.tokens = msg.metadata.token_count;
            if (thinkingMap?.has(i)) {
                const th = thinkingMap.get(i);
                entry.thinking = { summary: th.summary };
                if (th.duration_seconds) entry.thinking.duration_seconds = th.duration_seconds;
                if (th.preambles?.length) entry.thinking.preambles = th.preambles;
                if (th.content) entry.thinking.content = th.content;
                if (th.thoughts?.length) entry.thinking.thoughts = th.thoughts;
            }
            out.push(entry);
        }

        return {
            title: m.title, id: m.id, model: m.model,
            created_at: m.created?.toISOString() ?? null,
            updated_at: m.updated?.toISOString() ?? null,
            messages: out,
        };
    }

    /* ---- Citation resolver (mirrors ChatGPT's copy-message format) ---- */
    function createCiteResolver() {
        const urlToNum = new Map();
        const footnotes = [];
        let counter = 0;

        return {
            resolve(text, contentRefs) {
                if (!Array.isArray(contentRefs) || contentRefs.length === 0) {
                    return stripCites(text);
                }

                for (const ref of contentRefs) {
                    const mt = ref?.matched_text;
                    if (typeof mt !== "string" || !text.includes(mt)) continue;

                    const item = ref.items?.[0];
                    if (!item?.url) { text = text.replace(mt, ""); continue; }

                    const { url, title, attribution } = item;
                    let num;
                    if (urlToNum.has(url)) {
                        num = urlToNum.get(url);
                    } else {
                        num = ++counter;
                        urlToNum.set(url, num);
                        footnotes.push({ num, url, title: title || url });
                    }
                    text = text.replace(mt, ` ([${attribution || "Source"}][${num}])`);
                }
                return stripCites(text);
            },

            getFootnotes() {
                return footnotes.map(f => `[${f.num}]: ${f.url} "${f.title}"`);
            },
            hasFootnotes() { return footnotes.length > 0; },
        };
    }

    /* ---- Markdown ---- */
    function toMarkdown(json) {
        const msgs = linearize(json);
        const m = meta(json, msgs);
        const thinkingMap = includeThinking ? buildThinkingMap(msgs) : null;
        const lines = [];
        let preambleBuf = [];

        lines.push(`# ${m.title}`, "");
        const info = [];
        if (m.model) info.push(`**Model:** ${m.model}`);
        if (m.created) info.push(`**Created:** ${m.created.toLocaleString()}`);
        if (m.updated) info.push(`**Updated:** ${m.updated.toLocaleString()}`);
        info.push(`**Messages:** ${m.userCount} user · ${m.botCount} assistant`);
        lines.push(info.join("  \n"), "", "---", "");

        for (let i = 0; i < msgs.length; i++) {
            const msg = msgs[i];
            const role = msg.author?.role;
            const ct = msg.content?.content_type;

            if (role === "system" || role === "tool") continue;
            if (ct === "thoughts") continue;

            if (ct === "reasoning_recap") {
                if (!includeThinking) {
                    const recapText = msg.content?.content
                        || fmtThinkingDuration(msg.metadata?.finished_duration_sec);
                    if (recapText) preambleBuf.push(recapText);
                }
                continue;
            }

            if (role === "assistant") {
                if (msg.metadata?.is_thinking_preamble_message || msg.channel === "commentary") {
                    const t = extractText(msg).trim();
                    if (t) preambleBuf.push(t);
                    continue;
                }
                if (ct === "code" && msg.metadata?.reasoning_status === "is_reasoning") continue;
                if (!(msg.channel === "final" || msg.end_turn)) continue;

                const model = msg.metadata?.resolved_model_slug ?? m.model;
                lines.push(`# ChatGPT *(${model})*`, "");

                if (preambleBuf.length) {
                    // for (const p of preambleBuf) lines.push(`> *${p}*`, "");
                    for (const p of preambleBuf) lines.push(`*${p}*`, "");
                    lines.push("");
                    preambleBuf = [];
                }

                if (thinkingMap?.has(i)) {
                    const th = thinkingMap.get(i);
                    if (th.content || th.thoughts?.length) {
                        lines.push("<details>", `<summary><b>${escHtml(th.summary)}</b></summary>`, "");
                        if (th.thoughts?.length) {
                            for (const t of th.thoughts) {
                                if (t.summary) lines.push(`**${t.summary}**`, "");
                                if (t.content) lines.push(t.content, "");
                            }
                        } else if (th.content) {
                            lines.push(th.content, "");
                        }
                        lines.push("</details>", "");
                    } else if (th.summary) {
                        lines.push(`*${th.summary}*`, "");
                    }
                }
            } else if (role === "user") {
                lines.push("# You", "");
                preambleBuf = [];
            }

            let text = extractText(msg);
            if (ct === "code") {
                text = "```" + (msg.content.language ?? "") + "\n" + text + "\n```";
            }

            const cite = createCiteResolver();
            text = cite.resolve(text, msg.metadata?.content_references).trim();
            if (text) {
                lines.push(text, "");
                if (cite.hasFootnotes()) lines.push(...cite.getFootnotes(), "");
                lines.push("---", "");
            }
        }

        return lines.join("\n");
    }

    /* =================================================================
       File / clipboard helpers
       ================================================================= */
    function safeName(n) {
        return String(n || "conversation")
            .replace(/[\\/:*?"<>|]+/g, "_")
            .replace(/\s+/g, " ")
            .trim()
            .slice(0, 120);
    }

    function download(name, content, mime) {
        const blob = new Blob([content], { type: mime });
        const url = URL.createObjectURL(blob);
        const a = Object.assign(document.createElement("a"), { href: url, download: name });
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 3000);
    }

    async function clip(text) {
        try { await navigator.clipboard.writeText(text); return true; }
        catch {
            try {
                const t = Object.assign(document.createElement("textarea"), { value: text });
                t.style.cssText = "position:fixed;opacity:0;pointer-events:none";
                document.body.appendChild(t);
                t.select();
                const ok = document.execCommand("copy");
                t.remove();
                return ok;
            } catch { return false; }
        }
    }

    /* =================================================================
       Export actions
       ================================================================= */
    function noData() { toast("No data captured for this conversation — refresh the page.", "error"); }

    /* Every export goes through exportable(), so a partial capture is
       completed from the server first instead of being exported short. */
    async function dlRaw() {
        const c = await exportable();
        if (!c) return noData();
        const n = safeName(c.json.title ?? c.id);
        download(`${n}.raw.json`, JSON.stringify(c.json, null, 2), "application/json");
        toast(`Downloaded ${n}.raw.json`, "success");
    }

    async function dlClean() {
        const c = await exportable();
        if (!c) return noData();
        const obj = toCleanJson(c.json);
        const n = safeName(obj.title);
        download(`${n}.json`, JSON.stringify(obj, null, 2), "application/json");
        toast(`Downloaded ${n}.json`, "success");
    }

    async function dlMarkdown() {
        const c = await exportable();
        if (!c) return noData();
        const n = safeName(c.json.title ?? c.id);
        download(`${n}.md`, toMarkdown(c.json), "text/markdown");
        toast(`Downloaded ${n}.md`, "success");
    }

    /* The clipboard may refuse a write that lands long after the click
       (a slow backfill); by then the full conversation is cached, so a
       second click copies instantly. */
    function copyFailed() { toast("Copy failed — click Copy again (the conversation is loaded now)", "error"); }

    async function cpClean() {
        const c = await exportable();
        if (!c) return noData();
        const ok = await clip(JSON.stringify(toCleanJson(c.json), null, 2));
        ok ? toast("Clean JSON → clipboard", "success") : copyFailed();
    }

    async function cpMarkdown() {
        const c = await exportable();
        if (!c) return noData();
        const ok = await clip(toMarkdown(c.json));
        ok ? toast("Markdown → clipboard", "success") : copyFailed();
    }

    /* =================================================================
       UI — Toast notifications
       ================================================================= */
    let toastBox = null;

    function toast(msg, type = "info") {
        if (!document.body) return;
        if (!toastBox || !toastBox.isConnected) {
            toastBox = document.createElement("div");
            Object.assign(toastBox.style, {
                position: "fixed", top: "50px", right: "16px", zIndex: "2147483647",
                display: "flex", flexDirection: "column", gap: "8px", pointerEvents: "none",
            });
            document.body.appendChild(toastBox);
        }

        const bg = { success: "#10a37f", error: "#ef4444", info: "#3b82f6" }[type] ?? "#3b82f6";
        const el = document.createElement("div");
        el.textContent = msg;
        Object.assign(el.style, {
            background: bg, color: "#fff",
            padding: "10px 16px", borderRadius: "8px",
            font: '13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif',
            boxShadow: "0 4px 12px rgba(0,0,0,.3)",
            opacity: "0", transform: "translateX(20px)",
            transition: "all .3s ease", pointerEvents: "auto",
            maxWidth: "340px", wordBreak: "break-word",
        });
        toastBox.appendChild(el);
        requestAnimationFrame(() => { el.style.opacity = "1"; el.style.transform = "translateX(0)"; });
        setTimeout(() => {
            el.style.opacity = "0";
            el.style.transform = "translateX(20px)";
            setTimeout(() => el.remove(), 300);
        }, 3000);
    }

    /* =================================================================
       UI — SVG icons
       ================================================================= */
    const svgAttrs = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
    const ICONS = {
        download: `<svg ${svgAttrs}><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
        close:    `<svg ${svgAttrs}><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`,
        copy:     `<svg ${svgAttrs}><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
        md:       `<svg ${svgAttrs}><path d="M2 4h20v16H2z"/><path d="M6 12V8l2 2 2-2v4"/><path d="M18 12l-2-2v4"/><path d="M16 10v4"/></svg>`,
        json:     `<svg ${svgAttrs}><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>`,
        think:    `<svg ${svgAttrs}><path d="M12 2a7 7 0 0 0-4 12.7V16a1 1 0 0 0 1 1h6a1 1 0 0 0 1-1v-1.3A7 7 0 0 0 12 2z"/><line x1="9" y1="18" x2="15" y2="18"/><line x1="10" y1="21" x2="14" y2="21"/></svg>`,
        paste:    `<svg ${svgAttrs}><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><line x1="8" y1="12" x2="16" y2="12"/><line x1="8" y1="16" x2="13" y2="16"/></svg>`,
        edit:     `<svg ${svgAttrs}><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L12 15l-4 1 1-4z"/></svg>`,
    };

    function icon(name, size = 16) {
        const span = document.createElement("span");
        span.innerHTML = ICONS[name] ?? "";
        Object.assign(span.style, { display: "inline-flex", width: `${size}px`, height: `${size}px`, flexShrink: "0" });
        return span;
    }

    /* =================================================================
       UI — Theme detection
       ================================================================= */
    function getTheme() {
        const dark = document.documentElement.classList.contains("dark")
            || document.documentElement.getAttribute("data-theme") === "dark"
            || (getComputedStyle(document.body).backgroundColor.match(/rgb\((\d+)/) ?? [])[1] < 50;

        return dark
            ? { bg: "#2f2f2f", surface: "#383838", text: "#e8e8e8", dim: "#9a9a9a", border: "#4a4a4a", btn: "#424242", btnH: "#4f4f4f" }
            : { bg: "#ffffff", surface: "#f7f7f8", text: "#1a1a1a", dim: "#666666", border: "#e5e5e5", btn: "#f0f0f0", btnH: "#e0e0e0" };
    }

    /* =================================================================
       UI — Floating Action Button & Panel
       ================================================================= */
    let fab = null;
    let panel = null;
    let panelVisible = false;

    function createFab() {
        if (fab) return;
        document.getElementById("__cce_fab__")?.remove();
        fab = document.createElement("div");
        fab.id = "__cce_fab__";
        fab.innerHTML = ICONS.download;
        Object.assign(fab.style, {
            position: "fixed", bottom: "30px", right: "40px", zIndex: "2147483646",
            width: "40px", height: "40px", borderRadius: "50%",
            background: "#6e6e80", color: "#fff", cursor: "pointer",
            display: "flex", alignItems: "center", justifyContent: "center",
            boxShadow: "0 2px 10px rgba(0,0,0,.35)",
            transition: "all .25s ease", padding: "11px", userSelect: "none",
        });
        fab.addEventListener("mouseenter", () => {
            fab.style.transform = "scale(1.08)";
            fab.style.boxShadow = "0 4px 16px rgba(0,0,0,.45)";
        });
        fab.addEventListener("mouseleave", () => {
            fab.style.transform = "scale(1)";
            fab.style.boxShadow = "0 2px 10px rgba(0,0,0,.35)";
        });
        fab.addEventListener("click", () => { panelVisible ? closePanel() : openPanel(); });
        document.body.appendChild(fab);
    }

    function refreshFab() {
        if (!fab) return;
        const cap = active();
        fab.style.background = !cap ? "#6e6e80" : cap.complete ? "#10a37f" : "#d97706";
        fab.title = `${SCRIPT_NAME} v${VERSION}`
            + (cap && !cap.complete ? `\nPartial capture: ${cap.depth} messages so far (export fetches the rest)` : "")
            + `\nLong paste: ${PASTE_MODE_SHORT[pasteCfg.mode]}`;
    }

    function escHtml(s) { const d = document.createElement("div"); d.textContent = s; return d.innerHTML; }
    function fmtDate(d) { return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }); }

    /* ---- "Long paste" panel section ---- */
    function makePasteSection(T) {
        const box = document.createElement("div");
        Object.assign(box.style, { padding: "12px 16px 14px", borderTop: `1px solid ${T.border}` });

        const head = document.createElement("div");
        Object.assign(head.style, { display: "flex", alignItems: "center", gap: "8px", marginBottom: "9px" });
        const title = Object.assign(document.createElement("span"), { textContent: "Long paste" });
        Object.assign(title.style, { flex: "1", fontWeight: "600", fontSize: "13px" });
        head.append(icon("paste", 16), title);

        /* segmented control */
        const seg = document.createElement("div");
        Object.assign(seg.style, {
            display: "flex", gap: "2px", background: T.surface, borderRadius: "9px",
            padding: "3px", border: `1px solid ${T.border}`,
        });

        const hint = document.createElement("div");
        Object.assign(hint.style, { fontSize: "11.5px", color: T.dim, marginTop: "8px", minHeight: "30px" });

        const foot = document.createElement("div");
        Object.assign(foot.style, {
            display: "flex", alignItems: "center", gap: "6px",
            fontSize: "11px", color: T.dim, marginTop: "6px",
        });

        const btns = {};
        for (const m of PASTE_MODES) {
            const b = Object.assign(document.createElement("div"), { textContent: PASTE_MODE_SHORT[m] });
            Object.assign(b.style, {
                flex: "1", textAlign: "center", padding: "5px 2px", borderRadius: "7px",
                fontSize: "11.5px", fontWeight: "500", cursor: "pointer", userSelect: "none",
                transition: "background .15s, color .15s", whiteSpace: "nowrap",
            });
            b.onclick = () => { setPasteCfg({ mode: m }); paint(); };
            b.onmouseenter = () => { if (pasteCfg.mode !== m) b.style.background = T.btn; };
            b.onmouseleave = () => { if (pasteCfg.mode !== m) b.style.background = "transparent"; };
            btns[m] = b;
            seg.appendChild(b);
        }

        const limits = document.createElement("span");
        limits.style.flex = "1";

        const editBtn = document.createElement("div");
        editBtn.appendChild(icon("edit", 12));
        editBtn.title = "Change the threshold and chunk size";
        Object.assign(editBtn.style, {
            width: "22px", height: "22px", borderRadius: "5px", display: "flex",
            alignItems: "center", justifyContent: "center", cursor: "pointer",
            background: T.btn, flexShrink: "0",
        });
        editBtn.onmouseenter = () => editBtn.style.background = T.btnH;
        editBtn.onmouseleave = () => editBtn.style.background = T.btn;
        editBtn.onclick = () => {
            const t = w.prompt(
                "Threshold — the length at which ChatGPT converts a paste to a file.\n" +
                "ChatGPT's current value is 10000; only change this if it moves.",
                String(pasteCfg.threshold));
            if (t === null) return;
            const c = w.prompt(
                "Replay chunk size (kept below the threshold automatically).",
                String(pasteCfg.chunkSize));
            setPasteCfg({ threshold: t, chunkSize: c === null ? pasteCfg.chunkSize : c });
            paint();
        };
        foot.append(limits, editBtn);

        function paint() {
            for (const m of PASTE_MODES) {
                const on = pasteCfg.mode === m;
                btns[m].style.background = on ? "#10a37f" : "transparent";
                btns[m].style.color = on ? "#fff" : T.dim;
                btns[m].style.fontWeight = on ? "600" : "500";
            }
            hint.textContent = PASTE_MODE_HINT[pasteCfg.mode];
            limits.textContent =
                `threshold ${pasteCfg.threshold.toLocaleString()} · chunks of ${pasteChunk().toLocaleString()}` +
                (pasteCfg.maxInline ? ` · cap ${pasteCfg.maxInline.toLocaleString()}` : "");
        }
        paint();

        box.append(head, seg, hint, foot);
        return box;
    }

    /* The panel is built from a snapshot; rebuild it in place when the
       capture changes underneath it, so a "Partial" banner cannot outlive
       the partial capture. */
    function repaintPanel() {
        if (panelVisible && panel) openPanel(false);
    }

    function openPanel(animate = true) {
        if (panel) panel.remove();
        panelVisible = true;
        const T = getTheme();
        const cap = active();
        const m = cap ? meta(cap.json) : null;

        panel = document.createElement("div");
        Object.assign(panel.style, {
            position: "fixed", bottom: "90px", right: "40px", zIndex: "2147483646",
            width: "360px", background: T.bg, color: T.text,
            border: `1px solid ${T.border}`, borderRadius: "14px",
            boxShadow: "0 8px 32px rgba(0,0,0,.35)",
            font: '13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif',
            opacity: "0", transform: "translateY(10px) scale(.97)",
            transition: "all .2s cubic-bezier(.4,0,.2,1)",
            overflowX: "hidden", overflowY: "auto",
            maxHeight: "calc(100vh - 130px)",   // the panel grew a section; stay on screen
        });

        /* ---- header ---- */
        const hdr = document.createElement("div");
        Object.assign(hdr.style, {
            display: "flex", alignItems: "center", justifyContent: "space-between",
            padding: "14px 16px", borderBottom: `1px solid ${T.border}`,
        });

        const hLeft = document.createElement("div");
        Object.assign(hLeft.style, { display: "flex", alignItems: "center" });
        const hTitle = Object.assign(document.createElement("span"), { textContent: SCRIPT_NAME });
        Object.assign(hTitle.style, { fontWeight: "600", fontSize: "15px" });
        const verBadge = Object.assign(document.createElement("span"), { textContent: `v${VERSION}` });
        Object.assign(verBadge.style, { fontSize: "10px", padding: "2px 6px", borderRadius: "4px", background: T.surface, color: T.dim, marginLeft: "8px" });
        hLeft.append(hTitle, verBadge);

        const closeBtn = document.createElement("div");
        closeBtn.innerHTML = ICONS.close;
        Object.assign(closeBtn.style, { width: "22px", height: "22px", cursor: "pointer", opacity: ".5", transition: "opacity .15s", padding: "1px" });
        closeBtn.onmouseenter = () => closeBtn.style.opacity = "1";
        closeBtn.onmouseleave = () => closeBtn.style.opacity = ".5";
        closeBtn.onclick = closePanel;
        hdr.append(hLeft, closeBtn);

        /* ---- info ---- */
        const info = document.createElement("div");
        Object.assign(info.style, { padding: "14px 16px" });

        if (m) {
            info.innerHTML = `
                <div style="font-weight:600;font-size:14px;margin-bottom:10px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(m.title)}</div>
                <div style="display:grid;grid-template-columns:auto 1fr;gap:4px 12px;font-size:12px">
                    <span style="color:${T.dim}">Model</span>  <span>${escHtml(m.model)}</span>
                    <span style="color:${T.dim}">Messages</span><span>${m.userCount} user · ${m.botCount} assistant</span>
                    <span style="color:${T.dim}">Created</span> <span>${m.created ? fmtDate(m.created) : "—"}</span>
                    <span style="color:${T.dim}">Updated</span> <span>${m.updated ? fmtDate(m.updated) : "—"}</span>
                    ${m.id ? `<span style="color:${T.dim}">ID</span><span style="font-family:monospace;font-size:11px;opacity:.7;overflow:hidden;text-overflow:ellipsis">${escHtml(m.id)}</span>` : ""}
                </div>`;
        } else {
            const hint = currentConvId()
                ? "No data captured yet. <b>Refresh</b> this page to capture."
                : "Navigate to a conversation to begin.";
            info.innerHTML = `<div style="color:${T.dim};text-align:center;padding:12px 0">${hint}</div>`;
        }

        if (cap && !cap.complete) {
            const warn = document.createElement("div");
            Object.assign(warn.style, {
                margin: "0 16px 12px", padding: "8px 10px", borderRadius: "8px",
                background: "rgba(217,119,6,.12)", border: "1px solid rgba(217,119,6,.45)",
                color: T.text, fontSize: "11.5px", lineHeight: "1.45",
            });
            warn.innerHTML =
                `<b style="color:#d97706">Partial capture</b> — ChatGPT has only sent `
                + `${cap.depth} message${cap.depth === 1 ? "" : "s"} so far. Exporting fetches `
                + `the rest of the conversation first; no need to scroll.`;
            info.appendChild(warn);
        }

        /* ---- export rows ---- */
        const actions = document.createElement("div");
        Object.assign(actions.style, { padding: "0 16px 6px", borderTop: `1px solid ${T.border}` });

        function makeRow(label, iconName, onDl, onCopy) {
            const row = document.createElement("div");
            Object.assign(row.style, { display: "flex", alignItems: "center", gap: "8px", padding: "7px 0", borderBottom: `1px solid ${T.border}` });

            const lbl = Object.assign(document.createElement("span"), { textContent: label });
            Object.assign(lbl.style, { flex: "1", fontWeight: "500", fontSize: "13px" });

            function actionBtn(ico, title, fn) {
                const b = document.createElement("div");
                b.appendChild(icon(ico, 15));
                b.title = title;
                Object.assign(b.style, {
                    width: "30px", height: "30px", borderRadius: "6px",
                    display: "flex", alignItems: "center", justifyContent: "center",
                    cursor: "pointer", background: T.btn, transition: "background .15s",
                });
                b.onmouseenter = () => b.style.background = T.btnH;
                b.onmouseleave = () => b.style.background = T.btn;
                b.onclick = e => { e.stopPropagation(); fn(); };
                return b;
            }

            row.append(icon(iconName, 16), lbl, actionBtn("download", `Download ${label}`, onDl));
            if (onCopy) row.appendChild(actionBtn("copy", `Copy ${label}`, onCopy));
            return row;
        }

        function makeToggleRow() {
            const row = document.createElement("div");
            Object.assign(row.style, {
                display: "flex", alignItems: "center", gap: "8px",
                padding: "7px 0", borderBottom: `1px solid ${T.border}`,
            });

            row.appendChild(icon("think", 16));
            const lbl = Object.assign(document.createElement("span"), { textContent: "Include thinking" });
            Object.assign(lbl.style, { flex: "1", fontWeight: "500", fontSize: "13px" });
            row.appendChild(lbl);

            const sw = document.createElement("div");
            Object.assign(sw.style, {
                width: "36px", height: "20px", borderRadius: "10px",
                background: includeThinking ? "#10a37f" : T.btn, cursor: "pointer",
                transition: "background .2s ease", position: "relative", flexShrink: "0",
            });
            const knob = document.createElement("div");
            Object.assign(knob.style, {
                width: "16px", height: "16px", borderRadius: "50%",
                background: "#fff", position: "absolute", top: "2px",
                left: includeThinking ? "18px" : "2px",
                transition: "left .2s ease", boxShadow: "0 1px 3px rgba(0,0,0,.3)",
            });
            sw.appendChild(knob);
            sw.addEventListener("click", () => {
                setIncludeThinking(!includeThinking);
                knob.style.left = includeThinking ? "18px" : "2px";
                sw.style.background = includeThinking ? "#10a37f" : T.btn;
            });
            row.appendChild(sw);
            return row;
        }

        if (m) {
            actions.append(
                makeToggleRow(),
                makeRow("Raw JSON",   "json", dlRaw, null),
                makeRow("Clean JSON", "json", dlClean, cpClean),
                makeRow("Markdown",   "md",   dlMarkdown, cpMarkdown),
            );
            actions.lastChild.style.borderBottom = "none";
        }

        /* ---- footer ---- */
        const foot = document.createElement("div");
        Object.assign(foot.style, { padding: "8px 16px", textAlign: "center", fontSize: "11px", color: T.dim, borderTop: `1px solid ${T.border}`, background: T.surface });
        foot.innerHTML =
            `<kbd style="padding:1px 4px;border:1px solid ${T.border};border-radius:3px;font-size:10px;font-family:inherit">Ctrl+Shift+E</kbd> quick export · ` +
            `<kbd style="padding:1px 4px;border:1px solid ${T.border};border-radius:3px;font-size:10px;font-family:inherit">Alt+Ctrl+V</kbd> invert one paste`;

        panel.append(hdr, info);
        if (m) panel.appendChild(actions);
        panel.appendChild(makePasteSection(T));
        panel.appendChild(foot);
        document.body.appendChild(panel);
        if (animate) {
            const ref = panel;
            requestAnimationFrame(() => { ref.style.opacity = "1"; ref.style.transform = "translateY(0) scale(1)"; });
        } else {
            panel.style.transition = "none";
            panel.style.opacity = "1";
            panel.style.transform = "none";
        }
    }

    function closePanel() {
        panelVisible = false;
        if (!panel) return;
        panel.style.opacity = "0";
        panel.style.transform = "translateY(10px) scale(.97)";
        const ref = panel;
        setTimeout(() => ref.remove(), 220);
        panel = null;
    }

    /* =================================================================
       Keyboard shortcut & SPA navigation
       ================================================================= */
    function bindKeys() {
        document.addEventListener("keydown", e => {
            if (e.ctrlKey && e.shiftKey && !e.altKey && e.code === "KeyE") {
                e.preventDefault();
                dlRaw();
            }
        });
    }

    function watchNav() {
        let last = location.href;
        const check = () => {
            if (location.href !== last) {
                last = location.href;
                refreshFab();
                if (panelVisible) { closePanel(); setTimeout(openPanel, 240); }
            }
        };
        const origPush = history.pushState;
        const origReplace = history.replaceState;
        history.pushState = function (...a) { origPush.apply(this, a); check(); };
        history.replaceState = function (...a) { origReplace.apply(this, a); check(); };
        w.addEventListener("popstate", check);
    }

    function bindClickAway() {
        document.addEventListener("click", e => {
            if (!panelVisible || !panel) return;
            if (panel.contains(e.target) || fab?.contains(e.target)) return;
            closePanel();
        }, true);
    }

    /* If a conversation page produces no payload at all, say so once —
       otherwise the only symptom is a grey button and a silent console. */
    let captureHintArmed = false;
    function armCaptureHint() {
        if (captureHintArmed) return;
        captureHintArmed = true;
        setTimeout(() => {
            if (!currentConvId() || active()) return;
            if (seenByTiming.size && !seenByHook.size) {
                console.warn(`[${SCRIPT_NAME}] v${VERSION}: the browser DID request the `
                    + `conversation (${seenByTiming.size}x) but it never reached this `
                    + `script's network hooks — they are being bypassed. `
                    + `fetch hook live: ${fetchHookLive()}, xhr hook live: ${xhrHookLive()}.`);
            } else if (!seenByTiming.size) {
                console.warn(`[${SCRIPT_NAME}] v${VERSION}: no conversation request was `
                    + `observed at all — the page may be serving it from a worker, a `
                    + `service worker, or a cache.`);
            } else if (!storeCalls) {
                console.warn(`[${SCRIPT_NAME}] v${VERSION}: the hooks saw the request but no `
                    + `body ever reached the parser — look for the "conversation response" `
                    + `note above for its status and content-type.`);
            } else {
                console.warn(`[${SCRIPT_NAME}] v${VERSION}: ${storeCalls} payload(s) were `
                    + `parsed but none were usable — see the "ignored —" note above, which `
                    + `names the shape ChatGPT actually sent.`);
            }
            reportEnvironment();
        }, 9000);
    }

    /* =================================================================
       Tampermonkey menu
       ================================================================= */
    const menuIds = [];

    function refreshMenu() {
        if (typeof GM_registerMenuCommand !== "function") return;
        if (typeof GM_unregisterMenuCommand === "function") {
            while (menuIds.length) { try { GM_unregisterMenuCommand(menuIds.pop()); } catch {} }
        } else if (menuIds.length) {
            return;   // manager can't refresh labels; keep the first set
        }

        const add = (label, fn) => { try { menuIds.push(GM_registerMenuCommand(label, fn)); } catch {} };

        add("Export Raw JSON", dlRaw);
        add("Export Clean JSON", dlClean);
        add("Export Markdown", dlMarkdown);
        for (const m of PASTE_MODES) {
            add(`Long paste: ${pasteCfg.mode === m ? "●" : "○"} ${PASTE_MODE_SHORT[m]}`, () => {
                setPasteCfg({ mode: m });
                toast(`Long paste: ${PASTE_MODE_HINT[m]}`, "info");
            });
        }
        add(`${pasteCfg.debug ? "☑" : "☐"} Paste diagnostics in console`, () => setPasteCfg({ debug: !pasteCfg.debug }));
        add(`${captureDebug ? "☑" : "☐"} Capture diagnostics in console`, () => setCaptureDebug(!captureDebug));
        add("Report exporter environment…", reportEnvironment);
        add("Diagnose long paste…", diagnose);
        add("Reset paste calibration", () => {
            setPasteCfg({ chunkSize: PASTE_DEFAULTS.chunkSize, strategy: "auto" });
            toast("Chunk size and delivery strategy reset to defaults.", "info");
        });
    }

    /* =================================================================
       Init
       ================================================================= */
    function boot() {
        if (!document.body) {
            if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot, { once: true });
            else setTimeout(boot, 50);
            return;
        }
        createFab();
        refreshFab();
        bindKeys();
        watchNav();
        bindClickAway();
        refreshMenu();
        armCaptureHint();
        if (captureDebug) reportEnvironment();
        pasteDebug(`ready · mode=${pasteCfg.mode} threshold=${pasteCfg.threshold} chunk=${pasteChunk()}`);
    }

    boot();

    /* Narrow test hook used by paste-test-harness.html. Exposes no clipboard
       data — only the pure helpers and the settings object. */
    /* Exporter diagnostics, callable from the console:  __cce__.report()  */
    w.__cce__ = {
        version: VERSION,
        report: reportEnvironment,
        get captures() { return captures; },
        get active() { return active(); },
        setDebug: setCaptureDebug,
        /* the real formatters, so an export can be checked without
           downloading it */
        toCleanJson, toMarkdown, linearize,
        /* fetch the whole conversation on screen now, as an export would:
           (await __cce__.fetchFull()).depth  */
        fetchFull: () => { const id = currentConvId(); return id ? backfill(id) : Promise.resolve(null); },
    };

    w.__clpc__ = {
        version: VERSION,
        get busy() { return replaying; },
        get settings() { return Object.assign({}, pasteCfg); },
        set(patch) { return setPasteCfg(patch); },
        splitText,
        chunkEnd,
        findComposer,
        diagnose,
        effChunk: pasteChunk,
    };

})();
