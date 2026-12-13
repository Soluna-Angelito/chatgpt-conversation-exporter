/* Exporting the conversation on screen. */

import { networkHooksLive, observeNetwork } from "../../core/network.js";
import { reasonOf } from "../../core/log.js";
import { currentConversationId } from "../../chatgpt/endpoints.js";
import { completeness, linearize, summarize } from "../../chatgpt/conversation.js";
import { actionRow, section, toggleRow } from "../../ui/controls.js";
import { h } from "../../ui/dom.js";
import { toast } from "../../ui/toast.js";
import { borrowedHeaderNames, fetchConversation } from "./api.js";
import { captureObserver, captureReport, currentCapture, keepCapture } from "./captures.js";
import { copyText, download, safeFileName } from "./files.js";
import { toCleanJson, toMarkdown } from "./formats.js";
import { captureLog, exportSettings } from "./settings.js";

const COPY_RETRY_MS = 30_000;
const MISSING_CAPTURE_MS = 9_000;

const FORMATS = {
    raw: { label: "Raw JSON", extension: ".raw.json", type: "application/json", write: json => JSON.stringify(json, null, 2) },
    clean: { label: "Clean JSON", extension: ".json", type: "application/json", write: json => JSON.stringify(toCleanJson(json, exportSettings.value), null, 2) },
    markdown: { label: "Markdown", extension: ".md", type: "text/markdown", write: json => toMarkdown(json, exportSettings.value) },
};

const fetching = new Map();             // id → promise, so repeated clicks share one fetch

function fetchInFull(id) {
    if (!fetching.has(id)) {
        const job = fetchConversation(id, page => {
            if (page === 2) toast("Fetching the older messages from ChatGPT…");
        }).then(json => keepCapture(id, json, completeness(json)));
        fetching.set(id, job);
        job.finally(() => fetching.delete(id)).catch(() => {});
    }
    return fetching.get(id);
}

/* What an export works from: the conversation as the server has it now. A capture
   goes out of date as soon as you send another message, and nothing here can see
   that happen, so it is only used when the server cannot be reached — and then
   the person is told, because a silently short export is worse than none. */
async function conversationForExport() {
    const id = currentConversationId();
    const capture = currentCapture();
    if (!id) return null;
    try {
        return await fetchInFull(id);
    } catch (error) {
        captureLog.warn(`could not fetch the conversation: ${reasonOf(error)}`);
        if (capture) {
            toast(capture.complete
                ? `Couldn't check for newer messages (${reasonOf(error)}). Exporting what was captured earlier.`
                : `Couldn't fetch the older messages (${reasonOf(error)}). Exporting only the ${capture.count} captured so far.`, "error");
        }
        return capture;
    }
}

async function render(format) {
    const capture = await conversationForExport();
    if (!capture) toast("No data for this conversation — refresh the page.", "error");
    return capture && { text: format.write(capture.json), title: capture.json.title || capture.id };
}

async function saveFile(format) {
    const result = await render(format);
    if (!result) return;
    const name = safeFileName(result.title) + format.extension;
    download(name, result.text, format.type);
    toast(`Downloaded ${name}`, "success");
}

/* The browser may refuse a clipboard write that comes long after the click. The
   text is ready by then, so a second click copies it at once. */
let refused = null;                     // { id, format, settings, text, at }

async function copyFormat(format) {
    const id = currentConversationId();
    const settings = exportSettings.value;
    const retry = refused?.id === id && refused.format === format && refused.settings === settings
        && Date.now() - refused.at < COPY_RETRY_MS;
    const text = retry ? refused.text : (await render(format))?.text;
    refused = null;
    if (text === undefined) return;
    if (await copyText(text)) return toast(`${format.label} → clipboard`, "success");
    refused = { id, format, settings, text, at: Date.now() };
    toast("Copy failed — click Copy again (the conversation is loaded now)", "error");
}

function bindShortcut() {
    document.addEventListener("keydown", event => {
        if (!event.ctrlKey || !event.shiftKey || event.altKey || event.code !== "KeyE") return;
        event.preventDefault();
        saveFile(FORMATS.raw);
    });
}

/* Otherwise the only sign of broken capture is a grey button. */
function warnIfNothingArrives() {
    setTimeout(() => {
        const { problem } = captureReport();
        if (problem) captureLog.warn(`nothing captured: ${problem}. Exporting still fetches it from the server.`);
    }, MISSING_CAPTURE_MS);
}

function conversationSummary(capture) {
    if (!capture) {
        return h("p", { class: "empty" }, currentConversationId()
            ? "Nothing captured yet. Exporting fetches the conversation from ChatGPT."
            : "Open a conversation to export it.");
    }
    const info = summarize(capture.json);
    const date = value => value?.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) ?? "—";
    const facts = [
        ["Model", info.model],
        ["Messages", `${info.userCount} user · ${info.replyCount} assistant`],
        ["Created", date(info.created)],
        ["Updated", date(info.updated)],
    ];
    return h("div", {},
        h("div", { class: "title", title: info.title }, info.title),
        h("dl", {}, facts.flatMap(([name, value]) => [h("dt", {}, name), h("dd", {}, value)])),
        !capture.complete && h("div", { class: "notice" },
            h("b", {}, "Partial capture"), ` — ChatGPT has only sent ${capture.count} messages so far. `
            + "Exporting fetches the rest first; no need to scroll."));
}

export const exporterFeature = {
    id: "export",

    start() { observeNetwork(captureObserver); },
    ready() { bindShortcut(); warnIfNothingArrives(); },

    status() {
        const capture = currentCapture();
        if (!capture) return { tone: "idle" };
        return capture.complete ? { tone: "ready" }
            : { tone: "partial", line: `Partial capture: ${capture.count} messages so far (export fetches the rest)` };
    },

    panel() {
        const rows = currentConversationId() ? [
            toggleRow("think", "Include thinking", exportSettings.value.includeThinking, includeThinking => exportSettings.set({ includeThinking })),
            actionRow("code", FORMATS.raw.label, { download: () => saveFile(FORMATS.raw) }),
            actionRow("code", FORMATS.clean.label, { download: () => saveFile(FORMATS.clean), copy: () => copyFormat(FORMATS.clean) }),
            actionRow("markdown", FORMATS.markdown.label, { download: () => saveFile(FORMATS.markdown), copy: () => copyFormat(FORMATS.markdown) }),
        ] : [];
        return { el: section({}, conversationSummary(currentCapture()), ...rows) };
    },

    shortcuts: [["Ctrl+Shift+E", "quick export"]],

    menu: () => [
        ...Object.values(FORMATS).map(format => [`Export ${format.label}`, () => saveFile(format)]),
        [`${exportSettings.value.debug ? "☑" : "☐"} Capture diagnostics in console`, () => exportSettings.set({ debug: !exportSettings.value.debug })],
    ],

    /* names only: header values (the access token among them) never leave api.js */
    report: () => ({ hooks: networkHooksLive(), headersBorrowed: borrowedHeaderNames(), ...captureReport() }),

    api: {
        get current() { return currentCapture(); },
        fetchFull: () => fetchInFull(currentConversationId()),
        toCleanJson, toMarkdown, linearize,
    },
};
