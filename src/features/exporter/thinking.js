/* Reasoning, collected from the many places ChatGPT has kept it over the years:
   "Thinking" tool messages, `thoughts` and `reasoning_recap` contents, and
   preamble messages. Each bit is attached to the answer that follows it. */

import { isFinalAnswer, isPreamble, messageText } from "../../chatgpt/conversation.js";

const THOUGHT_FOR = /^(?:\d+\S*\s+동안\s+)?(?:\*\*)?Thought\s+(?:for|about)\b/i;

/* → Map(index of the answer in `messages` → { summary, duration_seconds, preambles, content, thoughts }) */
export function thinkingByAnswer(messages) {
    const result = new Map();
    let pending = null;                 // what has been gathered for the next answer
    let summaryIsFinal = false;         // a measured duration beats a thought's headline

    const gather = () => (pending ??= { summary: "Thinking" });
    const addContent = text => {
        const target = gather();
        target.content = target.content ? `${target.content}\n\n${text}` : text;
    };

    messages.forEach((message, index) => {
        const type = message.content?.content_type;
        const role = message.author?.role;
        const seconds = message.metadata?.finished_duration_sec;

        if (isThinkingTool(message)) {
            pending = { summary: thinkingHeadline(message.metadata?.finished_text), content: thinkingBody(message) };
            if (seconds) pending.duration_seconds = seconds;
            summaryIsFinal = !!seconds;
        } else if (type === "reasoning_recap") {
            const summary = message.content.content || describeDuration(seconds);
            gather();
            if (summary) pending.summary = summary;
            if (seconds) pending.duration_seconds = seconds;
        } else if (type === "thoughts") {
            const thoughts = message.content.thoughts;
            if (Array.isArray(thoughts) && thoughts.length) {
                addThoughts(gather(), thoughts, addContent);
                const headline = thoughts.findLast(t => t.summary)?.summary;
                if (headline && !summaryIsFinal) pending.summary = headline;
            } else if (messageText(message).trim()) {
                addContent(messageText(message).trim());
            }
        } else if (role === "user") {
            pending = null;
            summaryIsFinal = false;
        } else if (role === "assistant") {
            const text = messageText(message).trim();
            if (isPreamble(message)) {
                if (text) (gather().preambles ??= []).push(text);
            } else if (type === "code" && message.metadata?.reasoning_status === "is_reasoning") {
                // a tool call made while reasoning
            } else if (seconds && !text) {
                Object.assign(gather(), { summary: describeDuration(seconds), duration_seconds: seconds });
                summaryIsFinal = true;
            } else if (isFinalAnswer(message)) {
                if (pending) result.set(index, pending);
                pending = null;
                summaryIsFinal = false;
            }
        }
    });
    return result;
}

function addThoughts(target, thoughts, addContent) {
    target.thoughts ??= [];
    for (const { summary, content, chunks } of thoughts) {
        const hasChunks = Array.isArray(chunks) && chunks.length > 0;
        if (!content && !hasChunks) continue;
        target.thoughts.push({ ...(summary && { summary }), ...(content && { content }), ...(hasChunks && { chunks }) });
        if (content) addContent(content);
    }
}

/* finished_text is localised: "Thought for 5 seconds", "5초 동안 Thought for …". */
function isThinkingTool(message) {
    if (message.author?.role !== "tool") return false;
    const finished = message.metadata?.finished_text ?? "";
    return message.metadata?.initial_text === "Thinking"
        || /^(?:.*동안\s+)?(?:\*\*)?Thought\s+(?:for|about)\b/i.test(finished)
        || /(?:Thought\s+for|동안)\s*$/i.test(finished);
}

function isHeadline(line) {
    return THOUGHT_FOR.test(line) || /^\d+\S*\s+동안(?:\s|$)/i.test(line) || /^Thinking$/i.test(line);
}

function thinkingHeadline(finishedText) {
    const text = (finishedText ?? "").replaceAll("**", "");
    const first = text.split("\n")[0].trim();
    if (!first) return "Thinking";
    if (first.length <= 80) return first;
    const english = text.match(/^(?:\d+\S*\s+동안\s+)?Thought\s+(?:for|about)\b[^\n]{0,80}/i);
    if (english) return english[0].trim();
    const seconds = text.match(/(?:Thought\s+)?for\s+(\d+)\s+seconds?\s*$/i);
    if (seconds) return `Thought for ${seconds[1]} seconds`;
    const korean = text.match(/(\d+)\S*\s+동안/);
    return korean ? `Thought for ${korean[1]}s` : "Thinking";
}

/* Some models put the whole reasoning into finished_text, below the headline. */
function thinkingBody(message) {
    const text = messageText(message).trim();
    if (text) return text;
    const finished = message.metadata?.finished_text ?? "";
    const newline = finished.indexOf("\n");
    if (finished.length < 150 || newline < 0) return null;
    const rest = finished.slice(newline).trim();
    if (!rest) return null;
    return isHeadline(finished.slice(0, newline).trim().replaceAll("**", "")) ? rest : finished;
}

export function describeDuration(seconds) {
    if (!seconds) return null;
    const total = Math.round(seconds);
    if (total < 2) return "Thought briefly";
    const minutes = Math.floor(total / 60);
    return minutes ? `Thought for ${minutes}m ${total % 60}s` : `Thought for ${total} seconds`;
}
