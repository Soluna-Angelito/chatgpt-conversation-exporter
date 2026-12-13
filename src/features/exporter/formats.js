/* A captured payload → something to read or process. */

import { isFinalAnswer, isPreamble, linearize, messageText, summarize } from "../../chatgpt/conversation.js";
import { createCitationLinks, stripCitations } from "./citations.js";
import { describeDuration, thinkingByAnswer } from "./thinking.js";

export function toCleanJson(json, { includeThinking = false } = {}) {
    const messages = linearize(json);
    const info = summarize(json, messages);
    const thinking = includeThinking ? thinkingByAnswer(messages) : new Map();

    const entries = [];
    messages.forEach((message, index) => {
        const role = message.author?.role;
        if (role !== "user" && !(role === "assistant" && isFinalAnswer(message))) return;
        const content = stripCitations(messageText(message)).trim();
        if (!content) return;

        const { resolved_model_slug: model, token_count: tokens } = message.metadata ?? {};
        const entry = { role, content };
        if (message.create_time) entry.timestamp = new Date(message.create_time * 1000).toISOString();
        if (model) entry.model = model;
        if (tokens) entry.tokens = tokens;
        if (thinking.has(index)) entry.thinking = cleanThinking(thinking.get(index));
        entries.push(entry);
    });

    return {
        title: info.title, id: info.id, model: info.model,
        created_at: info.created?.toISOString() ?? null,
        updated_at: info.updated?.toISOString() ?? null,
        messages: entries,
    };
}

function cleanThinking({ summary, duration_seconds, preambles, content, thoughts }) {
    return {
        summary,
        ...(duration_seconds && { duration_seconds }),
        ...(preambles?.length && { preambles }),
        ...(content && { content }),
        ...(thoughts?.length && { thoughts }),
    };
}

export function toMarkdown(json, { includeThinking = false } = {}) {
    const messages = linearize(json);
    const info = summarize(json, messages);
    const thinking = includeThinking ? thinkingByAnswer(messages) : new Map();
    const citations = createCitationLinks();

    const facts = [`**Model:** ${info.model}`];
    if (info.created) facts.push(`**Created:** ${info.created.toLocaleString()}`);
    if (info.updated) facts.push(`**Updated:** ${info.updated.toLocaleString()}`);
    facts.push(`**Messages:** ${info.userCount} user · ${info.replyCount} assistant`);
    const lines = [`# ${info.title}`, "", facts.join("  \n"), "", "---", ""];

    let asides = [];                    // preambles and recaps, printed above the answer
    messages.forEach((message, index) => {
        const role = message.author?.role;
        const type = message.content?.content_type;

        if (type === "reasoning_recap") {
            const recap = message.content.content || describeDuration(message.metadata?.finished_duration_sec);
            if (recap && !includeThinking) asides.push(recap);
            return;
        }
        if (role === "assistant" && isPreamble(message)) {
            const text = messageText(message).trim();
            if (text) asides.push(text);
            return;
        }

        if (role === "user") {
            lines.push("# You", "");
        } else if (role === "assistant" && type !== "thoughts" && isFinalAnswer(message)) {
            lines.push(`# ChatGPT *(${message.metadata?.resolved_model_slug ?? info.model})*`, "");
            if (asides.length) lines.push(...asides.flatMap(text => [`*${text}*`, ""]), "");
            if (thinking.has(index)) lines.push(...markdownThinking(thinking.get(index)));
        } else return;
        asides = [];

        let text = messageText(message);
        if (type === "code") text = `\`\`\`${message.content.language ?? ""}\n${text}\n\`\`\``;
        text = citations.link(text, message.metadata?.content_references).trim();
        if (!text) return;
        lines.push(text, "");
        const definitions = citations.takeDefinitions();
        if (definitions.length) lines.push(...definitions, "");
        lines.push("---", "");
    });
    return lines.join("\n");
}

function markdownThinking({ summary, content, thoughts }) {
    if (!content && !thoughts?.length) return summary ? [`*${summary}*`, ""] : [];
    const body = thoughts?.length
        ? thoughts.flatMap(t => [...(t.summary ? [`**${t.summary}**`, ""] : []), ...(t.content ? [t.content, ""] : [])])
        : [content, ""];
    return ["<details>", `<summary><b>${escapeHtml(summary)}</b></summary>`, "", ...body, "</details>", ""];
}

function escapeHtml(text) {
    return String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
